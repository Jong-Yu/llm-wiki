"""한 사람의 알림 목록: 조회·읽음·목록에서 빼기·오래된 소식 정리.

호출자가 원본 잠금과 권한 확인을 마치고 연 트랜잭션 안에서만 쓴다. 승인과 작업 상태는 바꾸지 않는다.
"""
from datetime import datetime, timedelta, timezone
import base64
import json

from core.common.json_codec import canonical_json_hash
from core.modules.analysis_jobs import contracts as limits
from core.modules.analysis_jobs.contracts import JobValidationError

READ_RETENTION_DAYS = 7
MAX_TIDY_PER_LIST = 500
# 목록·건수·자동 정리가 함께 쓰는 조건. 알림 표의 별칭은 n이고, _AWAITING에는 사용자 범위 세 값을 넘긴다.
_VISIBLE = ('NOT EXISTS (SELECT 1 FROM notification_dismissals d WHERE d.tenant=n.tenant AND d.user_id=n.user_id '
            'AND d.profile=n.profile AND d.notification_id=n.notification_id)')
_AWAITING = ("(n.kind='approval_required' AND n.workflow_id IN (SELECT workflow_id FROM workflows "
             "WHERE tenant=? AND user_id=? AND profile=? AND state='review'))")


def identity(*values):
    return canonical_json_hash(list(values))[:32]


def read_cursor(cursor, scope, filter):
    """이어 볼 위치. 다른 사용자나 다른 거르기 조건에서 받은 커서는 거부한다."""
    if not cursor:
        return 2**63 - 1
    try:
        decoded = json.loads(base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4)))
        if decoded['scope'] != identity(*scope, filter) or type(decoded['before']) is not int:
            raise ValueError()
        return decoded['before']
    except (ValueError, KeyError, TypeError):
        raise JobValidationError('Invalid notification cursor.') from None


def _cursor(scope, filter, before):
    value = json.dumps(dict(scope=identity(*scope, filter), before=before)).encode()
    return base64.urlsafe_b64encode(value).decode().rstrip('=')


def record_change(db, scope):
    """목록을 이어 받는 화면이 바뀐 줄을 알도록 새 변경 순번을 만든다."""
    return db.execute('INSERT INTO changes(tenant,user_id,profile) VALUES(?,?,?)', scope).lastrowid


class Inbox:
    def __init__(self, db, scope, clock):
        self.db, self.scope, self.clock = db, scope, clock

    def page(self, filter, limit, before, after_seq, after_change_seq, workflow):
        """새 소식부터 limit개와 전체 건수. workflow는 알림이 가리키는 등록의 현재 상태를 읽는다."""
        db, scope = self.db, self.scope
        scoped = 'n.tenant=? AND n.user_id=? AND n.profile=? AND ' + _VISIBLE
        clause = {'unread': ' AND n.read_at IS NULL', 'approval': ' AND ' + _AWAITING}.get(filter, '')
        rows = db.execute('SELECT * FROM notifications n WHERE ' + scoped + ' AND n.sequence<? AND n.sequence>? '
                          'AND n.change_sequence>?' + clause + ' ORDER BY n.sequence DESC LIMIT ?',
                          (*scope, before, after_seq or 0, after_change_seq or 0,
                           *(scope if filter == 'approval' else ()), limit + 1)).fetchall()
        items = []
        for row in rows[:limit]:
            current = workflow(row['workflow_id'])
            items.append(dict(json.loads(row['value']), read_at=row['read_at'], sequence=row['sequence'],
                              change_sequence=row['change_sequence'], state=current['state'], title=current['title'],
                              **({'blocked_reason': current['blocked_reason']} if current.get('blocked_reason') else {})))
        return dict(items=items, next_cursor=None if len(rows) <= limit else _cursor(scope, filter, rows[limit - 1]['sequence']),
                    **self._totals(scoped, after_change_seq))

    def _totals(self, scoped, after_change_seq):
        db, scope = self.db, self.scope
        counts = db.execute('SELECT count(*) AS total, coalesce(sum(n.read_at IS NULL),0) AS unread '
                            'FROM notifications n WHERE ' + scoped, scope).fetchone()
        approvals = db.execute('SELECT count(DISTINCT n.workflow_id) FROM notifications n WHERE ' + scoped
                               + ' AND ' + _AWAITING, (*scope, *scope)).fetchone()[0]
        latest = db.execute('SELECT coalesce(max(sequence),0) FROM notifications WHERE tenant=? AND user_id=? '
                            'AND profile=?', scope).fetchone()[0]
        latest_change = db.execute('SELECT coalesce(max(sequence),0) FROM changes WHERE tenant=? AND user_id=? '
                                   'AND profile=?', scope).fetchone()[0]
        # Incremental consumers must replace their list when a previously
        # visible item was dismissed; absence alone cannot remove a cache row.
        refresh_required = after_change_seq is not None and db.execute(
            'SELECT 1 FROM notifications n JOIN notification_dismissals d '
            'ON d.tenant=n.tenant AND d.user_id=n.user_id AND d.profile=n.profile '
            'AND d.notification_id=n.notification_id WHERE n.tenant=? AND n.user_id=? '
            'AND n.profile=? AND n.change_sequence>? LIMIT 1',
            (*scope, after_change_seq)).fetchone() is not None
        return dict(total_count=counts['total'], unread_count=counts['unread'], approval_count=approvals,
                    latest_sequence=latest, latest_change_sequence=latest_change, refresh_required=refresh_required)

    def tidy_read(self):
        """읽은 지 7일이 지난 소식을 목록에서 뺀다. 원래 알림·작업은 그대로 두고 지운 표시만 더한다.

        아직 내용 확인을 기다리는 등록 알림은 읽었어도 남긴다(할 일과 어긋나지 않게).
        """
        limit = self.clock().astimezone(timezone.utc) - timedelta(days=READ_RETENTION_DAYS)
        rows = self.db.execute(
            'SELECT n.notification_id, n.read_at FROM notifications n WHERE n.tenant=? AND n.user_id=? AND n.profile=? '
            'AND n.read_at IS NOT NULL AND n.read_at<? AND ' + _VISIBLE + ' AND NOT ' + _AWAITING + ' ORDER BY n.sequence LIMIT ?',
            (*self.scope, limit.isoformat(), *self.scope, MAX_TIDY_PER_LIST)).fetchall()
        expired = []
        for row in rows:
            try:
                moment = datetime.fromisoformat(row['read_at'])
            except (TypeError, ValueError):
                continue
            if moment.tzinfo is not None and moment < limit:
                expired.append(row['notification_id'])
        if not expired:
            return
        change = record_change(self.db, self.scope)
        now = self.clock().isoformat()
        for identifier in expired:
            self._hide(identifier, now)
            self._touch(identifier, change)

    def mark(self, identifiers, read):
        """읽음 표시를 바꾸고 실제로 바꾼 수를 준다."""
        updated = 0
        for identifier in identifiers:
            limits.identifier(identifier)
            updated += self.db.execute(
                'UPDATE notifications SET read_at=?,change_sequence=? WHERE tenant=? AND user_id=? AND profile=? '
                'AND notification_id=?', (self.clock().isoformat() if read else None, record_change(self.db, self.scope),
                                          *self.scope, identifier)).rowcount
        return updated

    def dismiss(self, identifiers):
        """목록에서 빼고 새로 뺀 수를 준다."""
        updated = 0
        for identifier in identifiers:
            if self._hide(identifier, self.clock().isoformat()):
                self._touch(identifier, record_change(self.db, self.scope))
                updated += 1
        return updated

    def _hide(self, identifier, now):
        """지운 표시를 더한다. 이 사용자의 알림이 아니거나 이미 지웠으면 0."""
        return self.db.execute(
            'INSERT OR IGNORE INTO notification_dismissals SELECT tenant,user_id,profile,notification_id,? '
            'FROM notifications WHERE tenant=? AND user_id=? AND profile=? AND notification_id=?',
            (now, *self.scope, identifier)).rowcount

    def _touch(self, identifier, change):
        self.db.execute('UPDATE notifications SET change_sequence=? WHERE tenant=? AND user_id=? AND profile=? '
                        'AND notification_id=?', (change, *self.scope, identifier))
