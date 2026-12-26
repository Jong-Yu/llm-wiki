"""Indexed, personal notifications; originals and conversion reports stay immutable.

The tenant source lock orders source/report checks and SQLite CAS transactions. Only
references, page decisions and execution grants are copied here, never source text.
"""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from heapq import nsmallest
import base64
import json
import os
import re
import sqlite3
from uuid import uuid4

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.read_metrics import increment, span
from core.modules.analysis_jobs import contracts as limits, records
from core.modules.analysis_jobs.contracts import JobConflictError, JobValidationError
from core.modules.sources import files
from core.modules.sources.contracts import SourceCorruptError
from core.modules.sources.store import SourceStore
from core.modules.analysis_plans.corrections import target, target_key, review_targets, selection_revision

LOW = 'ocr_low_or_missing_confidence_text_retained_manual_review_required'
PAGE = re.compile(r'^page ([1-9][0-9]*): ' + LOW + r'$')
READ_RETENTION_DAYS = 7
MAX_TIDY_PER_LIST = 500
MAX_DETAIL_BYTES = 8 * 1024 * 1024 - 16384
SOURCE_KEYS = ('source_id', 'source_version', 'source_sha256', 'registration_revision')


def identity(*values):
    return canonical_json_hash(list(values))[:32]


def claim_expiry(execution):
    return datetime.fromisoformat(execution['claimed_at']) + timedelta(minutes=5)


def interrupted_start(job, grant):
    return job['state'] == 'awaiting_cli' and grant.get('consumed') and grant.get('run_id') != job['run_id']


def completion_time(jobs, job, summary):
    # 현재 기준에서 저장이 확인된 결과만 작업 이력 순서로 대조한다.
    saved = {item['request_id']: item for item in summary['results']
             if item['basis_current'] and item['state'] == 'complete' and item['saved']}
    remaining = {(target['document'], output) for target in job['targets'] for output in job['outputs']}
    for event in job['events']:
        details = event['details']
        if details.get('operation') != 'result_saved':
            continue
        item = saved.get(details['request_id'])
        if item is None:
            continue
        remaining.discard((item['document'], 'wiki' if item['stage'] == 'prepare_wiki' else 'ontology'))
        if not remaining:
            path = jobs.job_root(job['job_id']) / 'results' / item['request_id'] / 'saved.json'
            return records.read(jobs, path)['receipt'].get('recorded_at')
    return None


def report_only(value):
    return (value['state'] in ('failed', 'stopped') and value['conversion_ref'] is not None
            and not value['pages'] and not value['approval'] and not value['execution']
            and not value.get('blocked_reason'))


def review_pages(manifest, components):
    """Only retained low-confidence pages are human-approvable; gaps/errors are not."""
    if manifest.get('complete') or not manifest.get('unread_ranges'):
        return []
    pages = []
    for warning in manifest['unread_ranges']:
        match = PAGE.fullmatch(warning)
        if not match:
            return []
        page = int(match[1])
        units = [unit for unit in manifest['units'] if unit['location'].get('kind') == 'pages'
                 and unit['location'].get('start') == page and unit['location'].get('end') == page]
        if len(units) != 1 or not components.get(units[0]['unit_id'], '').strip():
            return []
        pages.append(page)
    return sorted(set(pages))


class NotificationStore:
    def __init__(self, store, actor, *, rulesets=None, clock=None):
        self.store, self.actor, self.rulesets = store, actor, rulesets
        self.sources = SourceStore(store)
        self.scope = (actor['tenant'], actor['user_id'], actor['profile_id'])
        self.root = store.data_dir / '_notifications'
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def now(self):
        return self.clock().isoformat()

    @contextmanager
    def database(self):
        files.mkdir(self.store, self.root)
        path = self.root / 'notifications.sqlite3'
        for suffix in ('', '-wal', '-shm', '-journal'):
            files.checked(self.store, path.with_name(path.name + suffix))
        connection = None
        try:
            connection = sqlite3.connect(path, timeout=5)
            connection.row_factory = sqlite3.Row
            connection.executescript('''
              PRAGMA foreign_keys=ON;
              CREATE TABLE IF NOT EXISTS workflows (
                tenant TEXT NOT NULL, user_id TEXT NOT NULL, profile TEXT NOT NULL,
                workflow_id TEXT NOT NULL, job_id TEXT, state TEXT NOT NULL, value TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile,workflow_id));
              CREATE INDEX IF NOT EXISTS workflow_job ON workflows(tenant,user_id,profile,job_id);
              CREATE INDEX IF NOT EXISTS workflow_state ON workflows(tenant,user_id,profile,state);
              CREATE TABLE IF NOT EXISTS notifications (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL,
                user_id TEXT NOT NULL, profile TEXT NOT NULL, notification_id TEXT NOT NULL,
                workflow_id TEXT NOT NULL, kind TEXT NOT NULL, read_at TEXT, change_sequence INTEGER NOT NULL, value TEXT NOT NULL,
                UNIQUE(tenant,user_id,profile,notification_id));
              CREATE INDEX IF NOT EXISTS notification_page ON notifications(tenant,user_id,profile,sequence DESC);
              CREATE INDEX IF NOT EXISTS notification_unread ON notifications(tenant,user_id,profile,read_at,sequence DESC);
              CREATE INDEX IF NOT EXISTS notification_kind ON notifications(tenant,user_id,profile,kind,sequence DESC);
              CREATE INDEX IF NOT EXISTS notification_changes ON notifications(tenant,user_id,profile,change_sequence);
              CREATE TABLE IF NOT EXISTS notification_dismissals (
                tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL,
                notification_id TEXT NOT NULL,dismissed_at TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile,notification_id));
              CREATE TABLE IF NOT EXISTS changes (
                sequence INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL);
              CREATE INDEX IF NOT EXISTS changes_scope ON changes(tenant,user_id,profile,sequence DESC);
              CREATE TABLE IF NOT EXISTS reconciliation (
                tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL,after_workflow TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile));
              CREATE TABLE IF NOT EXISTS conversion_heads (
                tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL,source_id TEXT NOT NULL,
                source_version TEXT NOT NULL,conversion_id TEXT NOT NULL,created_at TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile,source_id,source_version));
              CREATE TABLE IF NOT EXISTS events (
                tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL,
                workflow_id TEXT NOT NULL,event_id TEXT NOT NULL,value TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile,workflow_id,event_id));
              CREATE TABLE IF NOT EXISTS requests (
                tenant TEXT NOT NULL,user_id TEXT NOT NULL,profile TEXT NOT NULL,
                request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,response TEXT NOT NULL,
                PRIMARY KEY(tenant,user_id,profile,request_id));
            ''')
            connection.execute('BEGIN IMMEDIATE')
            yield connection
            connection.commit()
        except sqlite3.Error as error:
            if connection:
                connection.rollback()
            raise OSError('Notification metadata is unavailable') from error
        finally:
            if connection:
                connection.close()

    def _get(self, db, workflow_id):
        limits.identifier(workflow_id)
        row = db.execute('SELECT value FROM workflows WHERE tenant=? AND user_id=? AND profile=? AND workflow_id=?',
                         (*self.scope, workflow_id)).fetchone()
        if row is None:
            raise FileNotFoundError(workflow_id)
        return json.loads(row['value'])

    def _changed(self, db):
        return db.execute('INSERT INTO changes(tenant,user_id,profile) VALUES(?,?,?)', self.scope).lastrowid

    def _put(self, db, value):
        value.pop('revision', None)
        value['corrections_revision'] = selection_revision(value['pages'])
        value['revision'] = canonical_json_hash(value)
        execution = value.get('execution') or {}
        db.execute('INSERT INTO workflows VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant,user_id,profile,workflow_id) '
                   'DO UPDATE SET value=excluded.value,job_id=excluded.job_id,state=excluded.state',
                   (*self.scope, value['workflow_id'], execution.get('job_id'), value['state'], json.dumps(value)))
        db.execute('UPDATE notifications SET change_sequence=? WHERE tenant=? AND user_id=? AND profile=? AND workflow_id=?',
                   (self._changed(db), *self.scope, value['workflow_id']))
        return value

    def _event(self, db, workflow, kind, event_id, *, timestamp=None, notify=False, origin='server', details=None):
        created = timestamp or self.now()
        value = dict(event_id=event_id, kind=kind, created_at=created, actor=self.actor, origin=origin, details=details or {})
        db.execute('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?)',
                   (*self.scope, workflow['workflow_id'], event_id, json.dumps(value)))
        if notify:
            item = dict(notification_id=identity(workflow['workflow_id'], event_id, kind),
                        workflow_id=workflow['workflow_id'], kind=kind, created_at=created,
                        title=workflow['title'], state=workflow['state'], warning_count=len(workflow['pages']),
                        source_ref=workflow['source_ref'], conversion_ref=workflow['conversion_ref'], origin=origin)
            db.execute('INSERT OR IGNORE INTO notifications(tenant,user_id,profile,notification_id,workflow_id,kind,change_sequence,value) '
                       'VALUES(?,?,?,?,?,?,?,?)', (*self.scope, item['notification_id'], workflow['workflow_id'], kind, self._changed(db), json.dumps(item)))

    def _source(self, reference):
        catalog = self.sources._get_source_locked(reference['source_id'])
        current = catalog['versions'][-1]
        if (catalog['registration_revision'] != reference['registration_revision']
                or catalog['current_version'] != reference['source_version']
                or current['source_sha256'] != reference['source_sha256']):
            raise JobConflictError('source_basis_changed')
        return catalog

    def _conversion(self, reference):
        from core.modules.analysis_plans.store import PlanStore
        manifest, revision, components = PlanStore(self.store, self.actor)._load_locked(
            'conversions', reference['conversion_id'], reference['conversion_revision'])
        return dict(manifest=manifest, revision=revision, components=components)

    def _basis_reason(self, value, *, source=True, db=None, cache=None):
        """Observe only current source/head metadata, without scanning old reports."""
        if value.get('blocked_reason'):
            return value['blocked_reason']
        cache = {} if cache is None else cache
        if source:
            key = ('source', canonical_json_hash(value['source_ref']))
            if key not in cache:
                try:
                    self._source(value['source_ref'])
                    cache[key] = None
                except (FileNotFoundError, JobConflictError):
                    cache[key] = 'source_changed'
            if cache[key]:
                return cache[key]
        if value['conversion_ref']:
            # This tiny publication pointer is written before the report. Even if
            # SQLite delivery is down/backlogged, a newer published report blocks
            # approval of an older report. An unpublished intent changes nothing: the
            # last report known to be published before it is checked instead.
            head_path = self._head_path(value['source_ref'])
            key = ('head', str(head_path))
            if key not in cache:
                try:
                    cache[key] = files.read_json(self.store, head_path)
                except FileNotFoundError:
                    cache[key] = None
            for conversion_id in self._head_candidates(cache[key]):
                if conversion_id == value['conversion_ref']['conversion_id']:
                    break
                key = ('manifest', conversion_id)
                if key not in cache:
                    try:
                        cache[key] = files.read_json(self.store, self._conversion_manifest_path(conversion_id))
                    except FileNotFoundError:
                        cache[key] = None
                newer = cache[key]
                if newer:
                    if newer['source_ref'] == value['source_ref']:
                        return 'report_changed'
                    break
            if db is not None:
                head = db.execute('SELECT conversion_id FROM conversion_heads WHERE tenant=? AND user_id=? AND profile=? '
                    'AND source_id=? AND source_version=?', (*self.scope, value['source_ref']['source_id'], value['source_ref']['source_version'])).fetchone()
                if head and head['conversion_id'] != value['conversion_ref']['conversion_id']:
                    return 'report_changed'
        return None

    def _check(self, value, *, source=True, db=None):
        records.check_access(value['actor'], self.actor)
        if value['actor']['profile_id'] != self.actor['profile_id']:
            raise JobConflictError('access_basis_changed')
        reason = self._basis_reason(value, source=source, db=db)
        if reason:
            raise JobConflictError('source_basis_changed' if reason == 'source_changed' else 'conversion_basis_changed',
                                   blocked_reason=reason)
        if value['conversion_ref']:
            report = self._conversion(value['conversion_ref'])
            if report['manifest']['source_ref'] != value['source_ref']:
                raise JobConflictError('conversion_basis_changed')

    def _obsolete(self, db, value, reason):
        """Keep the approval and decision history; withdraw only an unstarted request."""
        execution = value.get('execution') or {}
        unstarted_claim = value['state'] == 'claimed' and not execution.get('consumed')
        if value.get('blocked_reason') or (value['state'] not in ('review', 'approved') and not unstarted_claim):
            return value
        value.update(state='stopped', blocked_reason=reason, updated_at=self.now())
        self._put(db, value)
        self._event(db, value, 'approval_obsolete', identity(value['workflow_id'], 'approval_obsolete'),
                    details={'blocked_reason': reason, 'source_ref': value['source_ref'],
                             'conversion_ref': value['conversion_ref']})
        return value

    def _reconcile_approvals_locked(self):
        # The state index selects only live approval requests, never historical
        # events/completed workflows. Source/head reads are shared within this pass.
        with self.database() as db:
            waiting = db.execute("SELECT value FROM workflows WHERE tenant=? AND user_id=? AND profile=? "
                                 "AND state IN ('review','approved','claimed')", self.scope).fetchall()
            cache = {}
            for row in waiting:
                value = json.loads(row['value'])
                reason = self._basis_reason(value, db=db, cache=cache)
                if reason:
                    self._obsolete(db, value, reason)
                else:
                    self._refresh_review_targets(db, value)
            prelaunch = db.execute("SELECT value FROM workflows WHERE tenant=? AND user_id=? AND profile=? "
                                   "AND state='claimed'", self.scope).fetchall()
            for row in prelaunch:
                value = json.loads(row['value'])
                execution = value['execution']
                if execution.get('consumed'):
                    continue
                expires = claim_expiry(execution)
                if expires <= self.clock():
                    value.update(state='stopped', updated_at=self.now())
                    self._put(db, value)
                    self._event(db, value, 'stopped', identity(execution['claim_id'], 'prelaunch_expired'),
                                timestamp=expires.isoformat(), notify=True,
                                details={'reason': 'execution_not_started', 'claim_id': execution['claim_id']})

    def _refresh_review_targets(self, db, value):
        """구버전이 만든 미판단 전체 입력만 실제 단위로 복원하고 사용자 선택·보고는 보존한다."""
        if (value['state'] != 'review' or value.get('approval') or value.get('execution')
                or not value.get('conversion_ref') or len(value['pages']) != 1):
            return
        prior = value['pages'][0]
        if (not prior.get('whole_document') or prior['state'] != 'pending' or prior.get('correction_ref')):
            return
        # 사용자가 보류했다 되돌린 기록까지 보존한다. 자동 생성된 대기 상태만 갱신한다.
        events = db.execute('SELECT value FROM events WHERE tenant=? AND user_id=? AND profile=? AND workflow_id=?',
                            (*self.scope, value['workflow_id'])).fetchall()
        if any(json.loads(row['value'])['kind'] != 'approval_required' for row in events):
            return
        report = self._conversion(value['conversion_ref'])
        selected = review_targets(report['manifest'], report['components'])
        if not selected or any('whole_document' in item for item in selected):
            return
        from core.modules.analysis_plans.corrections import needs_input
        pages = [dict(item, state='pending', input_required=needs_input(report, item)) for item in selected]
        value.update(pages=pages, updated_at=self.now())
        self._put(db, value)
        self._event(db, value, 'review_targets_updated', identity(value['workflow_id'], 'review_targets_updated'),
                    details=dict(previous_pages=[prior], pages=pages, conversion_ref=value['conversion_ref']))

    def _new(self, workflow_id, source_ref, conversion_ref, title, pages, target=None):
        now = self.now()
        return dict(workflow_id=workflow_id, source_ref=source_ref, conversion_ref=conversion_ref,
                    title=title, pages=[dict(**(dict(page=page) if isinstance(page, int) else page), state='pending') for page in pages],
                    state='review' if pages else 'running', target_document=target,
                    actor=self.actor, approval=None, execution=None,
                    resume_request_id=identity('resume', *self.scope, workflow_id), created_at=now, updated_at=now)

    def ensure_locked(self, reference, *, title=None, target=None, origin='existing_report'):
        report = self._conversion(reference)
        manifest = report['manifest']
        pages = review_targets(manifest, report['components'])
        if manifest.get('complete'):
            from core.modules.analysis_plans.corrections import unit_target
            pages = [unit_target(unit) for unit in manifest['units']]
        if not pages:
            raise JobValidationError('This report requires file, environment, or interrupted-conversion recovery.')
        from core.modules.analysis_plans.corrections import needs_input
        pages = [dict(item, input_required=needs_input(report, item)) for item in pages]
        with self.database() as db:
            try:
                value = self._get(db, reference['conversion_id'])
            except FileNotFoundError:
                value = self._new(reference['conversion_id'], manifest['source_ref'], reference,
                                  title or '문자 변환 확인', pages, self._target(target) if target else None)
            else:
                if value['conversion_ref'] != reference or value['source_ref'] != manifest['source_ref']:
                    raise JobConflictError('conversion_basis_changed')
                reason = self._basis_reason(value, db=db)
                if reason:
                    return self._obsolete(db, value, reason)
                self._check(value, db=db)
                if title and value['title'] == '문자 변환 확인':
                    value['title'] = title
                    value['updated_at'] = self.now()
                    self._put(db, value)
                if target:
                    if value['target_document'] not in (None, target):
                        raise JobConflictError('target_changed')
                    if value['target_document'] is None:
                        value['target_document'] = self._target(target)
                        value['updated_at'] = self.now()
                        self._put(db, value)
                if not report_only(value):
                    return value
                # 먼저 도착한 실패 신고의 사건과 영수증은 그대로 두고 검토만 시작한다.
                value.update(state='review', pages=[dict(page, state='pending') for page in pages],
                             title=title or '문자 변환 확인', updated_at=self.now())
            self._put(db, value)
            self._event(db, value, 'approval_required', identity('review', value['workflow_id']),
                        notify=True, details={'initialization': origin})
            reason = self._basis_reason(value, db=db)
            if reason:
                self._obsolete(db, value, reason)
            return value

    def _target(self, value):
        records.validate_targets(type('TargetStore', (), {'store': self.store})(), [value], ['wiki'])
        return value

    def create(self, body, authorize):
        payload = body.model_dump(exclude={'profile'})
        with self.sources._coordination_lock(create=True):
            self.actor = records.authorized(authorize, *self.scope[:2])
            self.reconcile_locked()
            digest = canonical_json_hash(payload)
            with self.database() as db:
                previous = db.execute('SELECT * FROM requests WHERE tenant=? AND user_id=? AND profile=? AND request_id=?',
                    (*self.scope, body.request_id)).fetchone()
                if previous:
                    if previous['payload_hash'] != digest:
                        raise JobConflictError('request_conflict')
                    return dict(workflow=self._get(db, payload['conversion_ref']['conversion_id']), replayed=True)
            report = self._conversion(payload['conversion_ref'])
            if report['manifest']['source_ref'] != payload['source_ref']:
                raise JobConflictError('conversion_basis_changed')
            value = self.ensure_locked(payload['conversion_ref'], title=payload['title'], target=payload.get('target_document'))
            with self.database() as db:
                db.execute('INSERT INTO requests VALUES(?,?,?,?,?,?)', (*self.scope, body.request_id, digest, '{}'))
            return dict(workflow=value, replayed=False)

    def detail(self, workflow_id, *, include_content=True, compact=False):
        with self.sources._coordination_lock(create=True):
            self.reconcile_locked()
            with self.database() as db:
                value = self._get(db, workflow_id)
            if (value.get('execution') or {}).get('job_id'):
                self.sync_job_locked(value['execution']['job_id'])
            with self.database() as db:
                value = self._get(db, workflow_id)
                events = [json.loads(row['value']) for row in db.execute(
                    'SELECT value FROM events WHERE tenant=? AND user_id=? AND profile=? AND workflow_id=? ORDER BY rowid',
                    (*self.scope, workflow_id))]
            conversion = self._conversion(value['conversion_ref']) if value['conversion_ref'] else None
            corrections = self._corrections(value, conversion) if conversion else []
            # 미리보기 형식은 변환기의 이름에서 추정하지 않고 고정 원본에서 읽는다.
            source_format = None
            try:
                catalog = self._source(value['source_ref'])
                source_format = catalog['versions'][-1]['format']
            except (FileNotFoundError, JobConflictError):
                pass  # 바뀐 원본의 과거 검토 내용은 읽되 새 미리보기로 대체하지 않는다.
            result = dict(workflow=value, events=events, conversion=conversion, corrections=corrections,
                          corrections_revision=selection_revision(value['pages']), content_included=include_content,
                          source_format=source_format)
            if not include_content:
                result = self._summary(result, compact=compact)
            self._check_detail_size(result)
            return result

    def _summary(self, result, *, compact):
        from hashlib import sha256
        result = dict(result, content_included=False)
        if result.get('conversion'):
            result['conversion'] = dict(result['conversion'], components={})
            manifest = result['conversion']['manifest']
            if compact and 'parts' in manifest:
                # 부분 조회 때 합성한 단위만 빼면 판본 해시의 대상인 원래 manifest가 된다.
                result['conversion']['manifest'] = {key: value for key, value in manifest.items() if key != 'units'}
        result['corrections'] = [dict(**{key: value for key, value in item.items() if key != 'content'},
            content_sha256=sha256(item['content'].encode()).hexdigest(), size_bytes=len(item['content'].encode()),
            total_characters=len(item['content'])) for item in result['corrections']]
        return result

    def content(self, workflow_id, query):
        """한 workflow 판본의 원문/선택 문자를 잘라 읽는다. 보관 내용은 절단하지 않는다."""
        from hashlib import sha256
        from core.modules.analysis_plans.corrections import binding, effective_units, unit_target
        with self.sources._coordination_lock(create=True):
            self.reconcile_locked()
            with self.database() as db:
                value = self._get(db, workflow_id)
                self._check(value, db=db)
            if value['revision'] != query.expected_revision:
                raise JobConflictError('conflict', current_revision=value['revision'])
            selected_target = target(query)
            report = self._conversion(value['conversion_ref'])
            correction_ref = None
            if selected_target.get('whole_document'):
                units, parts = report['manifest']['units'], report['components']
                if query.variant == 'selected':
                    corrections = self._corrections(value, report)
                    units, parts = effective_units(report, corrections)
                    correction_ref = next((item['correction_ref'] for item in corrections if item.get('whole_document')), None)
                text = '\n\n'.join(parts[unit['unit_id']] for unit in units)
                exists = True
            else:
                bound = binding(report, selected_target, allow_page_unit=True)
                text = report['components'].get(bound['unit_id'], '')
                exists = bound['unit_id'] is not None
                if query.variant == 'selected':
                    correction_target = unit_target(bound)
                    key = target_key(correction_target)
                    item = next((item for item in value['pages'] if target_key(item) == key), None)
                    if item and item.get('correction_ref'):
                        from core.modules.analysis_plans.store import PlanStore
                        from core.modules.analysis_plans.corrections import load
                        correction = load(PlanStore(self.store, self.actor), item['correction_ref'],
                            workflow_id=workflow_id, source_ref=value['source_ref'], conversion_ref=value['conversion_ref'],
                            report=report, selected_target=correction_target)
                        text, correction_ref, exists = correction['content'], correction['correction_ref'], True
            if query.offset > len(text):
                raise JobValidationError('The content offset exceeds this exact text.')
            end = min(len(text), query.offset + query.limit)
            return dict(workflow_revision=value['revision'], target=selected_target, variant=query.variant,
                correction_ref=correction_ref, exists=exists, content=text[query.offset:end], content_sha256=sha256(text.encode()).hexdigest(),
                size_bytes=len(text.encode()), total_characters=len(text), next_offset=end if end < len(text) else None)

    def _corrections(self, value, report):
        """원보고와 별도로 선택된 불변 보정만 현재 허용 관점에서 읽는다."""
        from core.modules.analysis_plans.store import PlanStore
        from core.modules.analysis_plans.corrections import selected
        return selected(PlanStore(self.store, self.actor), value, report)

    def _check_detail_size(self, result):
        """앱의 응답 경계를 넘는 본문은 자르지 않고 명시 거부한다."""
        from core.modules.analysis_inputs.contracts import InputLimitError
        if len(canonical_json_bytes(result)) > MAX_DETAIL_BYTES:
            raise InputLimitError('The page review response exceeds its byte limit; no text was truncated.')

    def _correct(self, db, value, body, authorize):
        """새 본문을 먼저 불변 공개하고 같은 DB 트랜잭션에서 확인 전 참조를 연결한다."""
        from core.modules.analysis_plans.store import PlanStore, stable_id
        from core.modules.analysis_plans import corrections
        if value['state'] != 'review':
            raise JobConflictError('approval_already_final')
        selected_target = target(body)
        key = target_key(selected_target)
        report = self._conversion(value['conversion_ref'])
        if not report['manifest']['complete'] and not review_targets(report['manifest'], report['components']):
            raise JobValidationError('The original conversion requires recovery before content selection.')
        bound = corrections.binding(report, selected_target)
        if bound['unit_id'] is None and 'page' in selected_target:
            catalog = self._source(value['source_ref'])
            if catalog['versions'][-1]['format'] != 'pdf':
                raise JobValidationError('Only a PDF report may identify an absent page.')
        plans = PlanStore(self.store, self.actor)
        selected = [item for item in corrections.selected(plans, value, report)
                    if target_key(item) != key and not item.get('whole_document')]
        if selected_target.get('whole_document'):
            selected = []
        now = self.now()
        candidate = dict(**selected_target, content=body.content, method=body.method,
                         warnings=list(body.warnings), created_at=now, request_id=body.request_id,
                         correction_ref=dict(correction_id=stable_id('corrections', *self.scope[:2], body.request_id),
                                             correction_revision='0' * 64))
        selected.append(candidate)
        corrections.effective_parts(report, selected)
        events = [json.loads(row['value']) for row in db.execute(
            'SELECT value FROM events WHERE tenant=? AND user_id=? AND profile=? AND workflow_id=? ORDER BY rowid',
            (*self.scope, value['workflow_id']))]
        # 다음 사건/참조의 최대 길이를 포함한 응답을 공개 전에 검사한다.
        self._check_detail_size(self._summary(dict(workflow=value, conversion=report, corrections=selected, events=[*events,
            dict(actor=self.actor, kind='corrections', created_at=now, event_id=body.request_id,
                 details=dict(**selected_target, method=body.method, warnings=body.warnings,
                              correction_ref=candidate['correction_ref'], source_ref=value['source_ref'],
                              conversion_ref=value['conversion_ref'], resulting_revision='0' * 64,
                              request_id=body.request_id, expected_revision=body.expected_revision))]), compact=True))

        def reauthorize():
            current = records.authorized(authorize, *self.scope[:2])
            records.check_access(value['actor'], current)
            if current['profile_id'] != self.scope[2]:
                raise JobConflictError('access_basis_changed')
            self.actor = plans.actor = current

        stored = corrections.publish(plans, value, report, body, reauthorize, now)
        reauthorize()
        reference = dict(correction_id=stored['manifest']['id'], correction_revision=stored['revision'])
        if selected_target.get('whole_document'):
            value['pages'] = [dict(**selected_target, state='pending', correction_ref=reference, input_required=False)]
        else:
            pages = value['pages']
            if any(item.get('whole_document') and item.get('correction_ref') for item in pages):
                pages = [dict(**item, state='pending', input_required=corrections.needs_input(report, item))
                         for item in review_targets(report['manifest'], report['components'])]
            found = any(target_key(item) == key for item in pages)
            value['pages'] = [dict(item, state='pending', correction_ref=reference, input_required=False)
                             if target_key(item) == key else item for item in pages]
            if not found:
                value['pages'].append(dict(**selected_target, state='pending', correction_ref=reference, input_required=False))
        return reference

    def list(self, *, filter='all', limit=30, cursor=None, after_seq=None, after_change_seq=None):
        if filter not in ('all', 'unread', 'approval') or not 1 <= limit <= 100:
            raise JobValidationError('Invalid notification filter or limit.')
        before = 2**63 - 1
        if cursor:
            try:
                decoded = json.loads(base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4)))
                if decoded['scope'] != identity(*self.scope, filter) or type(decoded['before']) is not int:
                    raise ValueError()
                before = decoded['before']
            except (ValueError, KeyError, TypeError):
                raise JobValidationError('Invalid notification cursor.') from None
        with self.sources._coordination_lock(create=True):
            self.reconcile_locked()
            with self.database() as db:
                self._tidy_read(db)
                visible = (' AND NOT EXISTS (SELECT 1 FROM notification_dismissals d WHERE '
                           'd.tenant=notifications.tenant AND d.user_id=notifications.user_id '
                           'AND d.profile=notifications.profile AND d.notification_id=notifications.notification_id)')
                clause = " AND read_at IS NULL" if filter == 'unread' else " AND kind='approval_required' AND workflow_id IN (SELECT workflow_id FROM workflows WHERE tenant=? AND user_id=? AND profile=? AND state='review')" if filter == 'approval' else ''
                rows = db.execute('SELECT * FROM notifications WHERE tenant=? AND user_id=? AND profile=? '
                                  'AND sequence<? AND sequence>? AND change_sequence>?' + visible + clause + ' ORDER BY sequence DESC LIMIT ?',
                                  (*self.scope, before, after_seq or 0, after_change_seq or 0, *(self.scope if filter == 'approval' else ()), limit + 1)).fetchall()
                counts = db.execute('SELECT count(*) AS total, coalesce(sum(read_at IS NULL),0) AS unread '
                                    'FROM notifications WHERE tenant=? AND user_id=? AND profile=?' + visible,
                                    self.scope).fetchone()
                approvals = db.execute("SELECT count(DISTINCT workflow_id) FROM notifications WHERE tenant=? AND user_id=? AND profile=? "
                                       "AND kind='approval_required'" + visible + " AND workflow_id IN (SELECT workflow_id FROM workflows "
                                       "WHERE tenant=? AND user_id=? AND profile=? AND state='review')", (*self.scope, *self.scope)).fetchone()[0]
                latest = db.execute('SELECT coalesce(max(sequence),0) FROM notifications WHERE tenant=? AND user_id=? '
                                    'AND profile=?', self.scope).fetchone()[0]
                latest_change = db.execute('SELECT coalesce(max(sequence),0) FROM changes WHERE tenant=? AND user_id=? AND profile=?', self.scope).fetchone()[0]
                # Incremental consumers must replace their list when a previously
                # visible item was dismissed; absence alone cannot remove a cache row.
                refresh_required = after_change_seq is not None and db.execute(
                    'SELECT 1 FROM notifications n JOIN notification_dismissals d '
                    'ON d.tenant=n.tenant AND d.user_id=n.user_id AND d.profile=n.profile '
                    'AND d.notification_id=n.notification_id WHERE n.tenant=? AND n.user_id=? '
                    'AND n.profile=? AND n.change_sequence>? LIMIT 1',
                    (*self.scope, after_change_seq)).fetchone() is not None
                items = []
                for row in rows[:limit]:
                    current = self._get(db, row['workflow_id'])
                    items.append(dict(json.loads(row['value']), read_at=row['read_at'], sequence=row['sequence'], change_sequence=row['change_sequence'],
                                      state=current['state'], title=current['title'],
                                      **({'blocked_reason': current['blocked_reason']} if current.get('blocked_reason') else {})))
                next_cursor = None if len(rows) <= limit else base64.urlsafe_b64encode(json.dumps(
                    dict(scope=identity(*self.scope, filter), before=rows[limit - 1]['sequence'])).encode()).decode().rstrip('=')
                return dict(items=items, next_cursor=next_cursor, total_count=counts['total'], unread_count=counts['unread'],
                            approval_count=approvals, latest_sequence=latest, latest_change_sequence=latest_change,
                            refresh_required=refresh_required)

    def _tidy_read(self, db):
        """읽은 지 7일이 지난 소식을 목록에서 뺀다. 원래 알림·작업은 그대로 두고 지운 표시만 더한다.

        아직 내용 확인을 기다리는 등록 알림은 읽었어도 남긴다(할 일과 어긋나지 않게).
        """
        limit = self.clock().astimezone(timezone.utc) - timedelta(days=READ_RETENTION_DAYS)
        rows = db.execute(
            'SELECT n.notification_id, n.read_at FROM notifications n WHERE n.tenant=? AND n.user_id=? AND n.profile=? '
            'AND n.read_at IS NOT NULL AND n.read_at<? AND NOT EXISTS (SELECT 1 FROM notification_dismissals d WHERE d.tenant=n.tenant '
            'AND d.user_id=n.user_id AND d.profile=n.profile AND d.notification_id=n.notification_id) '
            "AND NOT (n.kind='approval_required' AND n.workflow_id IN (SELECT workflow_id FROM workflows "
            "WHERE tenant=? AND user_id=? AND profile=? AND state='review')) ORDER BY n.sequence LIMIT ?",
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
            return 0
        now, change = self.now(), self._changed(db)
        for identifier in expired:
            db.execute('INSERT OR IGNORE INTO notification_dismissals VALUES (?,?,?,?,?)', (*self.scope, identifier, now))
            db.execute('UPDATE notifications SET change_sequence=? WHERE tenant=? AND user_id=? AND profile=? '
                       'AND notification_id=?', (change, *self.scope, identifier))
        return len(expired)

    def read_flags(self, body, authorize):
        with self.sources._coordination_lock(create=True):
            records.authorized(authorize, *self.scope[:2])
            with self.database() as db:
                updated = 0
                for identifier in set(body.notification_ids):
                    limits.identifier(identifier)
                    updated += db.execute('UPDATE notifications SET read_at=?,change_sequence=? WHERE tenant=? AND user_id=? AND profile=? '
                                          'AND notification_id=?', (self.now() if body.read else None, self._changed(db), *self.scope, identifier)).rowcount
                return dict(updated=updated)

    def dismiss(self, body, authorize):
        """Hide personal inbox entries while preserving original events and work."""
        identifiers = set(body.notification_ids)
        for identifier in identifiers:
            limits.identifier(identifier)
        with self.sources._coordination_lock(create=True):
            records.authorized(authorize, *self.scope[:2])
            with self.database() as db:
                updated = 0
                for identifier in identifiers:
                    inserted = db.execute('INSERT OR IGNORE INTO notification_dismissals '
                        'SELECT tenant,user_id,profile,notification_id,? FROM notifications '
                        'WHERE tenant=? AND user_id=? AND profile=? AND notification_id=?',
                        (self.now(), *self.scope, identifier)).rowcount
                    if inserted:
                        db.execute('UPDATE notifications SET change_sequence=? WHERE tenant=? AND user_id=? '
                                   'AND profile=? AND notification_id=?', (self._changed(db), *self.scope, identifier))
                        updated += inserted
                return dict(updated=updated)

    def mutate(self, workflow_id, operation, body, authorize):
        payload = body.model_dump(exclude={'profile'})
        payload = {key: item for key, item in payload.items() if key not in ('page', 'unit_id', 'whole_document') or item is not None}
        # 새 선택 필드를 생략한 구 요청의 멱등 지문을 바꾸지 않는다.
        if operation == 'pages':
            payload['decisions'] = [{key: item for key, item in decision.items()
                                    if key not in ('correction_ref', 'page', 'unit_id', 'whole_document') or item is not None}
                                   for decision in payload['decisions']]
        if operation == 'approve' and payload.get('correction_refs') is None:
            payload.pop('correction_refs', None)
        if operation == 'approve':
            if payload.get('corrections_revision') is None:
                payload.pop('corrections_revision', None)
            if payload.get('correction_refs') is not None:
                payload['correction_refs'] = [dict(**target(item), correction_ref=item['correction_ref']) for item in payload['correction_refs']]
        digest = canonical_json_hash(dict(workflow_id=workflow_id, operation=operation, **payload))
        with self.sources._coordination_lock(create=True):
            self.actor = records.authorized(authorize, *self.scope[:2])
            self.reconcile_locked()
            with self.database() as db:
                previous = db.execute('SELECT * FROM requests WHERE tenant=? AND user_id=? AND profile=? AND request_id=?',
                                      (*self.scope, body.request_id)).fetchone()
                if previous:
                    if previous['payload_hash'] != digest:
                        raise JobConflictError('request_conflict')
                    value = self._get(db, workflow_id)
                    if (operation in ('corrections', 'pages')
                            and json.loads(previous['response'])['workflow']['revision'] != value['revision']):
                        raise JobConflictError('conflict', current_revision=value['revision'])
                    return dict(workflow=value, replayed=True)
                value = self._get(db, workflow_id)
                self._check(value, db=db)
                if value['revision'] != body.expected_revision:
                    raise JobConflictError('conflict', current_revision=value['revision'])
                if operation == 'pages':
                    if value['state'] != 'review':
                        raise JobConflictError('approval_already_final')
                    decisions = {target_key(entry): entry.state for entry in body.decisions}
                    if len(decisions) != len(body.decisions) or set(decisions) - {target_key(p) for p in value['pages']}:
                        raise JobValidationError('Only distinct workflow content targets may be selected.')
                    by_page = {target_key(page): page for page in value['pages']}
                    from core.modules.analysis_plans.corrections import needs_input
                    report = self._conversion(value['conversion_ref'])
                    for entry in body.decisions:
                        current_ref = by_page[target_key(entry)].get('correction_ref')
                        observed_ref = entry.correction_ref.model_dump() if entry.correction_ref else None
                        if ((entry.state == 'usable' and current_ref != observed_ref)
                                or (observed_ref is not None and current_ref != observed_ref)):
                            raise JobConflictError('correction_basis_changed')
                        if entry.state == 'usable' and current_ref is None and needs_input(report, target(entry)):
                            raise JobConflictError('content_input_required')
                    value['pages'] = [dict(p, state=decisions.get(target_key(p), p['state'])) for p in value['pages']]
                elif operation == 'corrections':
                    correction_ref = self._correct(db, value, body, authorize)
                elif operation == 'approve':
                    if value['state'] != 'review' or not value['pages'] or any(p['state'] != 'usable' for p in value['pages']):
                        raise JobConflictError('page_approval_required')
                    expected_corrections = [dict(**target(page), correction_ref=page['correction_ref'])
                                            for page in value['pages'] if page.get('correction_ref')]
                    observed_corrections = [item.model_dump(exclude_none=True) for item in body.correction_refs or []]
                    if body.corrections_revision is not None:
                        if body.corrections_revision != selection_revision(value['pages']):
                            raise JobConflictError('correction_basis_changed')
                    elif sorted(expected_corrections, key=target_key) != sorted(observed_corrections, key=target_key):
                        raise JobConflictError('correction_basis_changed')
                    if body.correction_refs is not None and sorted(expected_corrections, key=target_key) != sorted(observed_corrections, key=target_key):
                        raise JobConflictError('correction_basis_changed')
                    if body.target_document:
                        if value['target_document'] not in (None, body.target_document):
                            raise JobConflictError('target_changed')
                        value['target_document'] = self._target(body.target_document)
                    if not value['target_document']:
                        raise JobValidationError('An explicit target document is required before approval.')
                    from core.modules.analysis_plans.corrections import effective_parts
                    report = self._conversion(value['conversion_ref'])
                    effective_parts(report, self._corrections(value, report))
                    value['approval'] = dict(request_id=body.request_id, approved_at=self.now(), actor=self.actor,
                        device_id=body.device_id, device_name=body.device_name, source_ref=value['source_ref'],
                        conversion_ref=value['conversion_ref'], target_document=value['target_document'],
                        pages=[dict(page) for page in value['pages']])
                    value['state'] = 'approved'
                elif operation == 'claim':
                    if value['state'] == 'approved' and not body.reclaim:
                        pass
                    elif body.reclaim and value['state'] in ('claimed', 'failed', 'stopped', 'running'):
                        execution = value.get('execution') or {}
                        if not value.get('approval') or not execution.get('claim_id') or not execution.get('claimed_at'):
                            raise JobConflictError('approval_required')
                        if execution.get('job_id'):
                            from core.modules.analysis_jobs.store import JobStore
                            from core.modules.analysis_jobs import queries
                            jobs = JobStore(self.store, rulesets=self.rulesets, clock=self.clock)
                            job = records.owned_state(jobs, execution['job_id'], *self.scope[:2])
                            if job['state'] == 'cancelled':
                                raise JobConflictError('job_cancelled')
                            status = queries.project(jobs, job)
                            if status['result_summary']['status'] == 'complete':
                                raise JobConflictError('already_completed')
                            if status['lease_status'] == 'active' and job['reported_status'] not in ('failed', 'stopped'):
                                raise JobConflictError('already_claimed')
                        if not execution.get('consumed') and claim_expiry(execution) > self.clock():
                            raise JobConflictError('already_claimed')
                    else:
                        raise JobConflictError('already_claimed' if value.get('execution') else 'approval_required')
                    prior = value.get('execution') or {}
                    value['execution'] = dict(claim_id=uuid4().hex, device_id=body.device_id, device_name=body.device_name,
                        claimed_at=self.now(), job_id=prior.get('job_id'), consumed=False, run_id=None)
                    value['state'] = 'claimed'
                elif operation == 'execution':
                    execution = value.get('execution') or {}
                    if execution.get('claim_id') != body.claim_id:
                        raise JobConflictError('execution_claim_changed')
                    from core.modules.analysis_jobs.store import JobStore
                    from core.modules.analysis_jobs.registration import registration
                    jobs = JobStore(self.store, rulesets=self.rulesets, clock=self.clock)
                    job = records.owned_state(jobs, body.job_id, *self.scope[:2])
                    registered = registration(job)
                    if (not registered or registered['conversion_ref'] != value['conversion_ref']
                            or {k: job['source_ref'][k] for k in SOURCE_KEYS} != value['source_ref']
                            or job['request_id'] != value['resume_request_id']
                            or job['targets'][0]['document'] != value['target_document']):
                        raise JobConflictError('execution_basis_changed')
                    if execution.get('job_id') not in (None, body.job_id):
                        raise JobConflictError('execution_already_linked')
                    execution['job_id'] = body.job_id
                else:
                    raise JobValidationError('Unknown notification operation.')
                value['updated_at'] = self.now()
                self._put(db, value)
                event_payload = {key: item for key, item in payload.items() if key != 'content'}
                if operation == 'corrections':
                    event_payload['correction_ref'] = correction_ref
                self._event(db, value, operation, body.request_id, details={**event_payload,
                    'source_ref': value['source_ref'], 'conversion_ref': value['conversion_ref'],
                    'resulting_revision': value['revision']})
                response = dict(workflow=value, replayed=False)
                db.execute('INSERT INTO requests VALUES(?,?,?,?,?,?)', (*self.scope, body.request_id, digest, json.dumps(response)))
                return response

    def require_approval_locked(self, manifest, reference, *, request_id=None, target=None):
        """New marked reports and explicitly adopted old reports share the same gate."""
        with self.database() as db:
            try:
                value = self._get(db, reference['conversion_id'])
            except FileNotFoundError:
                if manifest.get('approval_workflow_id'):
                    raise JobConflictError('approval_required', workflow_id=reference['conversion_id'])
                return None
            if not value['pages'] and not manifest.get('approval_workflow_id'):
                return None
            self._check(value, db=db)
            if value['conversion_ref'] != reference or not value['approval']:
                raise JobConflictError('approval_required', workflow_id=value['workflow_id'])
            if any(value['approval'].get(key) != value[key]
                   for key in ('source_ref', 'conversion_ref', 'pages', 'target_document')):
                raise JobConflictError('approval_basis_changed', workflow_id=value['workflow_id'])
            report = self._conversion(reference)
            self._corrections(value, report)
            if request_id is not None and request_id != value['resume_request_id']:
                raise JobConflictError('resume_request_required', workflow_id=value['workflow_id'])
            if target is not None and target != value['target_document']:
                raise JobConflictError('target_changed')
            return value

    def consume_claim_locked(self, job, claim_id, run_id=None):
        from core.modules.analysis_jobs.registration import registration
        registration_value = registration(job)
        if not registration_value or not registration_value['conversion_ref']:
            if claim_id:
                raise JobConflictError('execution_claim_invalid')
            return
        reference = registration_value['conversion_ref']
        report = self._conversion(reference)
        value = self.require_approval_locked(report['manifest'], reference,
            request_id=job['request_id'], target=job['targets'][0]['document'])
        if value is None:
            if claim_id:
                raise JobConflictError('execution_claim_invalid')
            return
        with self.database() as db:
            value = self._get(db, value['workflow_id'])
            execution = value.get('execution') or {}
            if not claim_id or execution.get('claim_id') != claim_id or execution.get('job_id') != job['job_id']:
                raise JobConflictError('execution_claim_required', workflow_id=value['workflow_id'])
            if execution.get('consumed'):
                raise JobConflictError('execution_claim_consumed', workflow_id=value['workflow_id'])
            if value['state'] != 'claimed' or claim_expiry(execution) <= self.clock():
                raise JobConflictError('execution_claim_required', workflow_id=value['workflow_id'])
            if run_id is None:
                return
            execution.update(consumed=True, run_id=run_id)
            value['state'] = 'running'; value['updated_at'] = self.now()
            self._put(db, value)
            self._event(db, value, 'execution_started', identity(claim_id, run_id), details=dict(execution))

    def _head_path(self, source_ref):
        return self.root / 'heads' / identity(*self.scope, source_ref['source_id'])

    def _conversion_manifest_path(self, conversion_id):
        from core.modules.analysis_plans.store import PlanStore
        return PlanStore(self.store, self.actor)._path('conversions', conversion_id) / 'manifest.json'

    @staticmethod
    def _head_candidates(head):
        """최근 변환부터 돌려준다. 예전 포인터에는 직전에 발행된 변환이 없다."""
        return [head[key] for key in ('conversion_id', 'published_conversion_id') if head and head.get(key)]

    def _published_head(self, head):
        """실제로 발행된 가장 최근 변환. 발행 전에 끊긴 변환은 건너뛴다."""
        return next((value for value in self._head_candidates(head)
                     if files.checked(self.store, self._conversion_manifest_path(value)).is_file()), None)

    def stage_conversion_head_locked(self, source_ref, conversion_id):
        """발행 직전에 새 변환을 가리킨다. 발행이 끊겨도 직전에 발행된 변환을 잃지 않게 함께 남긴다."""
        path = self._head_path(source_ref)
        try:
            published = self._published_head(files.read_json(self.store, path))
        except (FileNotFoundError, SourceCorruptError):
            published = None  # 손상된 포인터는 전처럼 새 포인터로 바꾼다.
        files.write_json(self.store, path, dict(conversion_id=conversion_id,
            **({'published_conversion_id': published} if published else {})))

    def pending_path(self, kind, identifier, event_id=None):
        key = identity(*self.scope, kind, identifier, event_id or '')
        return self.root / 'outbox' / identity(*self.scope) / (key + '.json')

    def stage_locked(self, kind, identifier, *, event_id=None):
        """Write a small durable pointer before canonical publication, never raw text."""
        path = self.pending_path(kind, identifier, event_id)
        files.write_json(self.store, path, dict(actor=self.actor, kind=kind, identifier=identifier, event_id=event_id))
        return path

    def deliver_locked(self, path):
        """Notification delivery cannot turn a successful canonical save into failure."""
        try:
            pointer = files.read_json(self.store, path)
            service = NotificationStore(self.store, pointer['actor'], rulesets=self.rulesets, clock=self.clock)
            reason = service._deliver(pointer)
            if reason:
                settled = service.root / 'outbox_settled' / identity(*service.scope) / path.name
                try:
                    previous = files.read_json(self.store, settled)
                except FileNotFoundError:
                    files.write_json(self.store, settled, dict(outbox=pointer, delivery_state='obsolete',
                        blocked_reason=reason, settled_at=self.now()))
                else:
                    if previous['outbox'] != pointer:
                        raise JobValidationError('The settled notification intent must not be overwritten.')
            files.checked(self.store, path).unlink(missing_ok=True)
            return True
        except (OSError, ValueError, KeyError, JobConflictError):
            # Rotate failed delivery attempts so one stale pointer cannot starve newer events.
            try:
                os.utime(files.checked(self.store, path), None)
            except OSError:
                pass
            return False

    def _recover_reported_approvals_locked(self, rows):
        # 구버전에서 전달 완료로 처리한 최신 변환 중 실패 신고만 남은 경우를 복원한다.
        from core.modules.analysis_inputs.contracts import InputConflictError
        from core.modules.analysis_plans.store import PlanStore
        plans = PlanStore(self.store, self.actor)
        for row in rows:
            value = json.loads(row['value'])
            if not report_only(value):
                continue
            path = plans._path('conversions', value['workflow_id']) / 'manifest.json'
            try:
                if files.read_json(self.store, path).get('approval_workflow_id') == value['workflow_id']:
                    self.ensure_locked(value['conversion_ref'], origin='conversion_published')
            except (OSError, ValueError, JobConflictError, InputConflictError):
                continue

    def reconcile_locked(self):
        directory = self.root / 'outbox' / identity(*self.scope)

        def pending():
            try:
                with span('scan'), os.scandir(files.checked(self.store, directory)) as entries:
                    for entry in entries:
                        increment('scanned')
                        if entry.is_symlink():
                            raise SourceCorruptError('알림 전달 대기 폴더에 심볼릭 링크가 있습니다.')
                        if re.fullmatch(r'[a-f0-9]{32}\.json', entry.name) and entry.is_file(follow_symlinks=False):
                            yield entry.stat(follow_symlinks=False).st_mtime_ns, entry.name
            except FileNotFoundError:
                return

        # 대기 건수와 관계없이 가장 오래된 100건만 메모리에 둔다.
        for _, name in nsmallest(100, pending()):
            path = directory / name
            pointer = files.read_json(self.store, path)
            actor = pointer['actor']
            if (actor['tenant'], actor['user_id'], actor['profile_id']) == self.scope:
                self.deliver_locked(path)

        self._reconcile_approvals_locked()
        with self.database() as db:
            reported = db.execute("SELECT w.value FROM conversion_heads h JOIN workflows w "
                                  "ON w.tenant=h.tenant AND w.user_id=h.user_id AND w.profile=h.profile "
                                  "AND w.workflow_id=h.conversion_id WHERE h.tenant=? AND h.user_id=? AND h.profile=? "
                                  "AND w.state IN ('failed','stopped') AND w.job_id IS NULL", self.scope).fetchall()
            cursor = db.execute('SELECT after_workflow FROM reconciliation WHERE tenant=? AND user_id=? AND profile=?', self.scope).fetchone()
            after = cursor['after_workflow'] if cursor else ''
            query = ("SELECT workflow_id,job_id,value FROM workflows WHERE tenant=? AND user_id=? AND profile=? "
                     "AND state IN ('running','claimed') AND job_id IS NOT NULL AND workflow_id>? ORDER BY workflow_id LIMIT 100")
            active = db.execute(query, (*self.scope, after)).fetchall()
            if not active and after:
                active = db.execute(query, (*self.scope, '')).fetchall()
            db.execute('INSERT INTO reconciliation VALUES(?,?,?,?) ON CONFLICT(tenant,user_id,profile) '
                       'DO UPDATE SET after_workflow=excluded.after_workflow', (*self.scope, active[-1]['workflow_id'] if active else ''))
        if reported:
            self._recover_reported_approvals_locked(reported)
        from core.modules.analysis_jobs.store import JobStore
        jobs = JobStore(self.store, rulesets=self.rulesets, clock=self.clock)
        for row in active:
            job = records.owned_state(jobs, row['job_id'], *self.scope[:2])
            lease = records.lease(jobs, job)
            if ((lease and limits.instant(lease['expires_at']) <= self.clock())
                    or (not lease and interrupted_start(job, json.loads(row['value'])['execution']))):
                self.sync_job_locked(row['job_id'])

    def _deliver(self, pointer):
        if pointer['kind'] == 'conversion':
            from core.modules.analysis_plans.store import PlanStore
            try:
                manifest, revision, _ = PlanStore(self.store, self.actor)._load_locked('conversions', pointer['identifier'])
            except FileNotFoundError:
                return  # Interrupted before publication; a retry stages its own intent.
            # 원본 잠금 안에서 발행을 확인한 최신 보고만 색인한다. 서버 시각은 발행 순서를 보장하지 않는다.
            try:
                head = files.read_json(self.store, self._head_path(manifest['source_ref']))
            except FileNotFoundError:
                head = None
            if self._published_head(head) == manifest['id']:
                with self.database() as db:
                    db.execute('INSERT INTO conversion_heads VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant,user_id,profile,source_id,source_version) '
                               'DO UPDATE SET conversion_id=excluded.conversion_id,created_at=excluded.created_at',
                               (*self.scope, manifest['source_ref']['source_id'], manifest['source_ref']['source_version'],
                                manifest['id'], manifest.get('created_at', self.now())))
            if manifest.get('approval_workflow_id'):
                self.ensure_locked(dict(conversion_id=manifest['id'], conversion_revision=revision), origin='conversion_published')
            self._reconcile_approvals_locked()
            with self.database() as db:
                return self._basis_reason(dict(source_ref=manifest['source_ref'],
                    conversion_ref=dict(conversion_id=manifest['id'], conversion_revision=revision)), db=db)
        elif pointer['kind'] == 'job':
            self.sync_job_locked(pointer['identifier'], event_id=pointer.get('event_id'))

    def _job_workflow(self, db, job, registered):
        job_id = job['job_id']
        reference = registered['conversion_ref']
        source = {key: job['source_ref'][key] for key in SOURCE_KEYS}
        document = job['targets'][0]['document']
        if reference:
            try:
                value = self._get(db, reference['conversion_id'])
            except FileNotFoundError:
                pass
            else:
                linked = (value.get('execution') or {}).get('job_id')
                approval = value.get('approval')
                # 구버전의 독립 등록은 이미 연결된 작업에 한해 기존 알림 ID를 유지한다.
                if not value['pages'] and linked == job_id:
                    return value
                frozen = registered.get('approval_ref')
                if (approval and linked in (None, job_id) and job['request_id'] == value['resume_request_id']
                        and (not frozen or frozen['approval_revision'] == canonical_json_hash(approval))
                        and approval['pages'] == value['pages']
                        and approval['conversion_ref'] == value['conversion_ref'] == reference
                        and approval['source_ref'] == value['source_ref'] == source
                        and approval['target_document'] == value['target_document'] == document):
                    return value
        workflow_id = identity('job', job_id)
        try:
            return self._get(db, workflow_id)
        except FileNotFoundError:
            return self._new(workflow_id, source, reference, registered['title'], [], document)

    def sync_job_locked(self, job_id, *, event_id=None):
        from core.modules.analysis_jobs.store import JobStore
        from core.modules.analysis_jobs.registration import registration
        from core.modules.analysis_jobs import queries
        jobs = JobStore(self.store, rulesets=self.rulesets, clock=self.clock)
        try:
            job = records.owned_state(jobs, job_id, *self.scope[:2])
        except FileNotFoundError:
            return
        registered = registration(job)
        if not registered:
            return
        observed = queries.project(jobs, job)
        expired = (job['state'] == 'claimed' and observed['lease_status'] == 'expired'
                   and job['reported_status'] not in ('failed', 'stopped'))
        state = ('complete' if observed['result_summary']['status'] == 'complete' else
                 'stopped' if expired or job['state'] == 'cancelled' or job['reported_status'] == 'stopped' else
                 'failed' if job['reported_status'] == 'failed' else 'running')
        with self.database() as db:
            value = self._job_workflow(db, job, registered)
            grant = value.get('execution') or {}
            if grant.get('job_id') not in (None, job_id):
                raise JobConflictError('execution_already_linked')
            if value['pages'] and value['state'] == 'claimed' and not grant.get('job_id'):
                return
            previous = canonical_json_hash(value)
            interrupted = interrupted_start(job, grant)
            if interrupted:
                state = 'stopped'
            execution = value.get('execution') or dict(claim_id=None, device_id=None, device_name=None,
                                                       claimed_at=None, consumed=False, run_id=None)
            execution['job_id'] = job_id
            value['execution'] = execution
            # Job registration before CLI claim retains the server-issued grant state.
            awaiting_current_executor = value['pages'] and not execution.get('consumed') and job['state'] != 'cancelled'
            if value.get('blocked_reason') or awaiting_current_executor:
                state = value['state']
            elif value['state'] not in ('review', 'approved', 'claimed') or state in ('complete', 'failed', 'stopped'):
                value['state'] = state
            if canonical_json_hash(value) != previous:
                value['updated_at'] = self.now()
                self._put(db, value)
            event = next((e for e in job['events'] if e['event_id'] == event_id), None)
            reported = event and event['details'].get('reported_status')
            if event and (event['kind'] == 'cancelled' or reported in ('failed', 'stopped')):
                self._event(db, value, 'stopped' if event['kind'] == 'cancelled' else reported,
                            event_id, timestamp=event['timestamp'], notify=True)
            elif state == 'complete':
                self._event(db, value, 'completed', identity(job_id, 'complete'),
                            timestamp=completion_time(jobs, job, observed['result_summary']), notify=True)
            elif interrupted:
                self._event(db, value, 'stopped', identity(job_id, execution.get('claim_id'), 'start_unconfirmed'),
                            notify=True)
            elif expired:
                self._event(db, value, 'stopped', identity(job_id, job['run_id'], 'expired'),
                            timestamp=observed['lease_expires_at'], notify=True)

    def reported_event(self, body, authorize):
        """Client failure reports remain labeled reports, never evidence of completion."""
        payload = body.model_dump(exclude={'profile'})
        # 진단을 보내지 않던 기존 요청의 payload 지문과 재전송 영수증을 유지한다.
        if payload.get('diagnostic_codes') is None:
            payload.pop('diagnostic_codes', None)
        with self.sources._coordination_lock(create=True):
            self.actor = records.authorized(authorize, *self.scope[:2])
            with self.database() as db:
                digest = canonical_json_hash(payload)
                previous = db.execute('SELECT payload_hash FROM requests WHERE tenant=? AND user_id=? AND profile=? AND request_id=?',
                                      (*self.scope, body.request_id)).fetchone()
                if previous:
                    if previous['payload_hash'] != digest:
                        raise JobConflictError('request_conflict')
                    return dict(replayed=True)
                # 새 신고에만 현재 원본·작업·변환 기준을 적용한다.
                self._source(payload['source_ref'])
                if payload.get('job_id'):
                    from core.modules.analysis_jobs.store import JobStore
                    job = records.owned_state(JobStore(self.store), payload['job_id'], *self.scope[:2])
                    if {key: job['source_ref'][key] for key in SOURCE_KEYS} != payload['source_ref']:
                        raise JobConflictError('execution_basis_changed')
                if payload.get('conversion_ref'):
                    report = self._conversion(payload['conversion_ref'])
                    if report['manifest']['source_ref'] != payload['source_ref']:
                        raise JobConflictError('conversion_basis_changed')
                workflow_id = payload['conversion_ref']['conversion_id'] if payload.get('conversion_ref') else identity('reported', body.request_id)
                try:
                    value = self._get(db, workflow_id)
                except FileNotFoundError:
                    value = self._new(workflow_id, payload['source_ref'], payload.get('conversion_ref'), body.title, [])
                    value['state'] = body.kind
                    self._put(db, value)
                self._event(db, value, body.kind, body.request_id, notify=True, origin='client_reported', details=payload)
                db.execute('INSERT INTO requests VALUES(?,?,?,?,?,?)', (*self.scope, body.request_id, digest, '{}'))
                return dict(replayed=False)
