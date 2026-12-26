"""소식: 최근 7일 안에 다른 사람이 저장한 문서와 관계 추출 결과 요약을 사람마다 모아 보여 준다.

원래 기록(작성 이력·추출 그래프·검토함)은 읽기만 한다. 사람마다 ‘어디까지 봤는지’와 ‘지운 소식’만
개인 폴더(news-state.json)에 두며, 7일이 지난 소식은 목록에서 빠지고 지운 표시도 함께 정리된다.
"""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import stat

from core.common.storage_layout import personal_root
from core.modules.documents import changes
from core.modules.documents.listing import _scan
from core.modules.ontology.store import OntologyStore
from core.modules.sources import files
from .tenant_aggregation import MAX_TENANT_RESOURCES, tenant_collect
from .todo import todo_kind

NEWS_DAYS = 7
MAX_NEWS_ITEMS = 200
MAX_DISMISSED = 500
MAX_KEY = 600


def _instant(value):
    try:
        moment = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return moment.astimezone(timezone.utc) if moment.tzinfo else None


def _from_ns(value):
    return datetime.fromtimestamp(value / 1e9, timezone.utc)


class NewsStore:
    def __init__(self, store, actor, *, clock=None):
        self.store, self.actor = store, actor
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _state_path(self):
        return files.checked(self.store, personal_root(self.store.data_dir, self.actor["user_id"]) / "news-state.json")

    def _read_state(self):
        path = self._state_path()
        if not path.exists():
            return {"seen_until": None, "dismissed": {}}
        value = files.read_json(self.store, path)
        if (type(value) is not dict or set(value) != {"schema_version", "seen_until", "dismissed"}
                or value["schema_version"] != 1 or type(value["dismissed"]) is not dict
                or len(value["dismissed"]) > MAX_DISMISSED
                or (value["seen_until"] is not None and _instant(value["seen_until"]) is None)
                or any(type(key) is not str or _instant(at) is None for key, at in value["dismissed"].items())):
            raise ValueError("Invalid news state")
        return {"seen_until": value["seen_until"], "dismissed": value["dismissed"]}

    def _write_state(self, state):
        files.write_json(self.store, self._state_path(), {"schema_version": 1, **state})

    def _window(self):
        now = self.clock().astimezone(timezone.utc)
        return now, now - timedelta(days=NEWS_DAYS)

    def _saved(self, documents, since, skipped):
        """다른 사람이 저장한 문서. 문서마다 가장 최근 저장 하나와 7일 안 저장 횟수를 둔다."""
        items = []
        for document in documents:
            try:
                path = self.store._document_path(self.store.history_dir, document) / "changes.json"
                self.store._check_path(path)
                info = path.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            except (OSError, ValueError):
                skipped.append({"kind": "document_saved", "reference": document, "code": "unreadable"})
                continue
            if not stat.S_ISREG(info.st_mode) or _from_ns(info.st_mtime_ns) < since:
                continue
            try:
                ledger = changes.load(self.store, document)
            except (OSError, ValueError):
                skipped.append({"kind": "document_saved", "reference": document, "code": "unreadable"})
                continue
            latest, count = None, 0
            for entry in ledger["entries"]:
                status = entry["status"]
                if status == "pending":
                    # 공개 뒤 기록 확정만 실패했을 수 있다. 원장을 고치지 않고 현재 판본과 이력을 대조한다.
                    try:
                        status = changes._status(self.store, document, entry, self.store.read(document).revision)
                    except (OSError, ValueError):
                        skipped.append({"kind": "document_saved", "reference": document, "code": "unreadable"})
                        continue
                moment = _instant(entry["recorded_at"])
                actor = entry["actor"] or {}
                if (status != "committed" or moment is None or moment < since
                        or actor.get("user_id") == self.actor["user_id"]):
                    continue
                count += 1
                if latest is None or moment >= latest[0]:
                    latest = (moment, entry)
            if latest is None:
                continue
            moment, entry = latest
            actor = entry["actor"] or {}
            items.append({"key": f"saved:{document}:{entry['change_id']}", "kind": "document_saved",
                          "document": document, "time": moment.isoformat(), "count": count,
                          "actor_name": actor.get("display_name") or actor.get("user_id"),
                          "origin": entry["origin"].get("kind", "unknown"), "reason": entry["reason"]})
        return items

    def _relations(self, since, skipped):
        """최근 7일 안에 추출된 문서마다 판단이 필요한 관계 수를 ‘할 일에 올림’ 소식으로 만든다."""
        queue, _, missing, _ = tenant_collect(self.store, self.actor, kind="review_queue", states=["unreviewed"])
        skipped.extend(missing)
        counts = {}
        for item in queue:
            ref = item["ref"]
            if ref["kind"] == "document" and todo_kind(item) == "relation":
                key = (ref["reference"], ref["graph_revision"])
                counts[key] = counts.get(key, 0) + 1
        ontology, items = OntologyStore(self.store), []
        for (document, revision), count in counts.items():
            # 검토함을 읽은 뒤 그래프가 바뀌면 이전 건수에 새 추출 시각을 붙이지 않는다.
            with self.store._write_lock():
                try:
                    path = ontology._path(document)
                    info = path.stat(follow_symlinks=False)
                    raw = ontology._read_bytes(path)
                except (OSError, ValueError):
                    skipped.append({"kind": "relations_ready", "reference": document, "code": "unreadable"})
                    continue
                if raw is None or sha256(raw).hexdigest() != revision:
                    skipped.append({"kind": "relations_ready", "reference": document, "code": "snapshot_changed"})
                    continue
            moment = _from_ns(info.st_mtime_ns)
            if moment < since:
                continue
            items.append({"key": f"relations:{document}:{info.st_mtime_ns}", "kind": "relations_ready",
                          "document": document, "time": moment.isoformat(), "count": count})
        return items

    def query(self, *, limit=50):
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError("Invalid news page size")
        now, since = self._window()
        skipped = []
        with self.store._write_lock():
            entries, unavailable, _, truncated = _scan(self.store)
            documents = [entry[0] for entry in entries[:MAX_TENANT_RESOURCES]]
            if truncated or len(entries) > MAX_TENANT_RESOURCES:
                skipped.append({"kind": "document", "reference": "tenant", "code": "resource_scan_limit"})
            skipped.extend({"kind": "document", "reference": item["document"], "code": item["code"]} for item in unavailable)
            items = self._saved(documents, since, skipped)
        with files.coordination(self.store, create=True):
            state = self._read_state()
        items.extend(self._relations(since, skipped))
        seen = _instant(state["seen_until"])
        visible = sorted((item for item in items if item["key"] not in state["dismissed"]),
                         key=lambda item: (item["time"], item["key"]), reverse=True)[:MAX_NEWS_ITEMS]
        for item in visible:
            item["unread"] = seen is None or _instant(item["time"]) > seen
        return {"items": visible[:limit], "total_count": len(visible),
                "unread_count": sum(item["unread"] for item in visible),
                "window_days": NEWS_DAYS, "since": since.isoformat(), "seen_until": state["seen_until"],
                "skipped": skipped[:50], "complete": not skipped}

    def mark_seen(self):
        """지금까지의 소식을 모두 읽음으로 둔다(사람마다 따로)."""
        now, since = self._window()
        with files.coordination(self.store, create=True):
            state = self._read_state()
            seen = _instant(state["seen_until"])
            if seen is None or now > seen:
                state["seen_until"] = now.isoformat()
            state["dismissed"] = self._pruned(state["dismissed"], since)
            self._write_state(state)
        return {"seen_until": state["seen_until"]}

    def dismiss(self, keys):
        """고른 소식을 목록에서 뺀다. 원래 기록은 그대로 두며 7일 뒤 지운 표시도 정리한다."""
        if type(keys) is not list or not 1 <= len(keys) <= 100 or any(
                type(key) is not str or not key or len(key) > MAX_KEY for key in keys):
            raise ValueError("Select news to dismiss")
        now, since = self._window()
        with files.coordination(self.store, create=True):
            state = self._read_state()
            dismissed = self._pruned(state["dismissed"], since)
            added = [key for key in dict.fromkeys(keys) if key not in dismissed]
            dismissed.update({key: now.isoformat() for key in added})
            if len(dismissed) > MAX_DISMISSED:
                oldest = sorted(dismissed, key=lambda key: dismissed[key])
                for key in oldest[:len(dismissed) - MAX_DISMISSED]:
                    del dismissed[key]
            state["dismissed"] = dismissed
            self._write_state(state)
        return {"updated": len(added)}

    @staticmethod
    def _pruned(dismissed, since):
        return {key: at for key, at in dismissed.items() if _instant(at) >= since}
