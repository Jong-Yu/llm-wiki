"""등록 원본의 휴지통 상태.

D-175: 휴지통에 30일 넘게 있던 원본은 목록을 읽을 때 모든 판본과 함께 영구 삭제한다.
"""

from datetime import datetime, timezone
import json
import os

from core.common.cleanup import cleanup_details
from core.common.read_changes import before_change
from core.modules.documents.trash import (PURGE_AFTER, finish_pending, log_purge, purge_at,
    remove_tree, write_record)
from . import files, queries, validation
from .contracts import SourceConflictError, SourceCorruptError, identifier, HEX


def path(self, source_id):
    identifier(source_id)
    return files.checked(self.store, self.store.data_dir / "_trash" / "sources" / (source_id + ".json"))


def state(self, source_id):
    """등록 메타정보를 바꾸지 않고 별도 상태를 엄격하게 읽는다."""
    try:
        value = files.read_json(self.store, path(self, source_id))
    except FileNotFoundError:
        return None
    if (set(value) != {"source_id", "registration_revision", "state", "deleted_at", "actor"}
            or value["source_id"] != source_id or type(value["state"]) is not str
            or value["state"] not in {"trashed", "restored"}
            or type(value["registration_revision"]) is not str or not HEX.fullmatch(value["registration_revision"])
            or type(value["deleted_at"]) is not str or type(value["actor"]) is not dict):
        raise SourceCorruptError("Invalid source trash record")
    try:
        if datetime.fromisoformat(value["deleted_at"]).tzinfo is None:
            raise ValueError()
        validation.actor(value["actor"], value["actor"]["tenant"], value["actor"]["user_id"])
    except (ValueError, TypeError, KeyError) as error:
        raise SourceCorruptError("Invalid source trash provenance") from error
    return value


def is_trashed(self, source_id):
    value = state(self, source_id)
    return value is not None and value["state"] == "trashed"


def was_purged(self, source_id):
    """카탈로그 유실과 구분하기 위해 원본 폴더까지 사라진 등록의 삭제 기록을 검증한다."""
    if (self.sources_dir / identifier(source_id)).exists() or path(self, source_id).exists():
        return False
    try:
        with files.open_regular(self.store, self.store.data_dir / "_trash/purge-log-sources.jsonl") as stream:
            for line in stream:
                entry = json.loads(line, object_pairs_hook=files._object)
                if (type(entry) is dict and entry.get("kind") == "source" and entry.get("source_id") == source_id
                        and set(entry) == {"kind", "source_id", "title", "deleted_at", "purged_at", "versions"}
                        and type(entry["title"]) is str and type(entry["versions"]) is int and entry["versions"] > 0
                        and datetime.fromisoformat(entry["deleted_at"]).tzinfo is not None
                        and datetime.fromisoformat(entry["purged_at"]).tzinfo is not None):
                    return True
    except FileNotFoundError:
        return False
    except (TypeError, ValueError, RecursionError) as error:
        raise SourceCorruptError("원본 영구 삭제 기록이 올바르지 않습니다.") from error
    return False


def _project(catalog, record):
    return {"kind": "source", "source_id": catalog["source_id"], "title": catalog["title"],
            "registration_revision": catalog["registration_revision"], "deleted_at": record["deleted_at"],
            "documents": catalog["documents"], "state": record["state"]}


def set_state(self, source_id, expected_registration_revision, *, restore=False, authorize):
    """기준 판본과 현재 권한을 같은 조정 잠금에서 검사한 뒤 표식만 교체한다."""
    if type(expected_registration_revision) is not str or not HEX.fullmatch(expected_registration_revision):
        raise ValueError("A registration revision is required")
    failures = []
    try:
        with self._coordination_lock():
            catalog = queries.get_source_locked(self, source_id, include_deleted=True)
            previous = state(self, source_id)
            if expected_registration_revision != catalog["registration_revision"]:
                raise SourceConflictError("conflict", source_id=source_id)
            if restore and (previous is None or previous["state"] != "trashed"):
                raise SourceConflictError("conflict", source_id=source_id)
            access = authorize()
            actor = validation.actor(access, access["tenant"], access["user_id"])
            if not restore and previous is not None and previous["state"] == "trashed":
                return {**_project(catalog, previous), "cleanup_failures": []}
            record = {"source_id": source_id, "registration_revision": catalog["registration_revision"],
                      "state": "restored" if restore else "trashed",
                      "deleted_at": previous["deleted_at"] if restore else datetime.now(timezone.utc).isoformat(),
                      "actor": actor}
            before_change(self.store, "registration", path(self, source_id).relative_to(self.store.data_dir).as_posix())
            # 원본 기준을 투영하는 기존 작업 목록의 관측도 무효화한다.
            before_change(self.store, "registration", self._catalog_path(source_id).relative_to(self.store.data_dir).as_posix())
            write_record(self.store, path(self, source_id), record, failures)
    except Exception as error:
        if failures:
            error.cleanup_failures = cleanup_details(self.store.data_dir, failures)
        raise
    return {**_project(catalog, record), "cleanup_failures": cleanup_details(self.store.data_dir, failures)}


def purge_expired(self, now=None):
    """30일이 지난 휴지통 원본의 판본·카탈로그·표식을 지운다. 호출자는 조정 잠금을 가지고 있어야 한다."""
    now = now or datetime.now(timezone.utc)
    store = self.store
    root = store.data_dir / "_trash" / "sources"
    purged, failed = [], []
    finish_pending(store, "_purging-sources")
    for name in files.entries(store, root):
        try:
            if not name.endswith(".json"):
                continue
            source_id = identifier(name[:-5])
            record = state(self, source_id)
            if record["state"] != "trashed" or datetime.fromisoformat(record["deleted_at"]) + PURGE_AFTER > now:
                continue
            catalog = queries.get_source_locked(self, source_id, include_deleted=True)
            catalog_path = self._catalog_path(source_id)
            before_change(store, "registration", catalog_path.relative_to(store.data_dir).as_posix())
            before_change(store, "registration", path(self, source_id).relative_to(store.data_dir).as_posix())
            # 판본 파일(새·옛 배치 모두 _sources/<id> 아래)을 먼저 떼어 낸 뒤 옛 카탈로그와 표식을 지운다.
            remove_tree(store, self.sources_dir / source_id, "_purging-sources")
            if catalog_path.parent == self.registrations_dir and catalog_path.exists():
                os.unlink(catalog_path)
            os.unlink(path(self, source_id))
            log_purge(store, {"kind": "source", "source_id": source_id, "title": catalog["title"],
                "deleted_at": record["deleted_at"], "purged_at": now.isoformat(),
                "versions": len(catalog["versions"])}, "purge-log-sources.jsonl")
            purged.append(source_id)
        except (OSError, ValueError, TypeError) as error:
            failed.append({"code": "purge_failed", "detail": type(error).__name__})
    return {"purged": purged, "failed": failed}


def list_trash(self):
    """원본 본문·판본을 건드리지 않고 휴지통의 현재 등록 항목만 반환한다."""
    items, skipped, scanned = [], [], 0
    with self._coordination_lock():
        purge = purge_expired(self)
        root = self.store.data_dir / "_trash" / "sources"
        for name in files.entries(self.store, root):
            scanned += 1
            try:
                if not name.endswith(".json"):
                    raise SourceCorruptError("Unexpected trash entry")
                source_id = identifier(name[:-5])
                record = state(self, source_id)
                if record["state"] == "trashed":
                    catalog = queries.get_source_locked(self, source_id, include_deleted=True)
                    items.append({**_project(catalog, record), "purge_at": purge_at(record["deleted_at"])})
            except (OSError, ValueError, TypeError):
                skipped.append({"code": "unreadable_trash_entry"})
    items.sort(key=lambda item: (item["deleted_at"], item["source_id"]), reverse=True)
    return {"items": items, "complete": not skipped, "truncated": False, "skipped": skipped,
            "scanned": scanned, "next_cursor": None,
            "purged": len(purge["purged"]), "purge_failures": purge["failed"]}
