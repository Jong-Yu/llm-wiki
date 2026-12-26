"""등록 원본의 휴지통 상태.

D-175: 휴지통에 30일 넘게 있던 원본은 목록을 읽을 때 모든 판본과 함께 영구 삭제한다.
"""

from datetime import datetime, timezone
import json
import os
import shutil

from core.common.cleanup import cleanup_details
from core.common.read_changes import before_change
from core.modules.documents.trash import PURGE_AFTER, log_purge, purge_at, write_record
from . import files, queries, validation
from .contracts import SourceConflictError, SourceCorruptError, identifier, HEX, ID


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
    return _logged(self, source_id)


def _logged(self, source_id, *, catalog=None, deleted_at=None):
    try:
        with files.open_regular(self.store, self.store.data_dir / "_trash/purge-log-sources.jsonl") as stream:
            for line in stream:
                entry = json.loads(line, object_pairs_hook=files._object)
                if (type(entry) is dict and entry.get("kind") == "source" and entry.get("source_id") == source_id
                        and set(entry) == {"kind", "source_id", "title", "deleted_at", "purged_at", "versions"}
                        and type(entry["title"]) is str and type(entry["versions"]) is int and entry["versions"] > 0
                        and (deleted_at is None or entry["deleted_at"] == deleted_at)
                        and (catalog is None or (entry["title"] == catalog["title"]
                                                 and entry["versions"] == len(catalog["versions"])))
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


def _pending_sources(self, pending, failed):
    """이전 저장기가 임의 이름으로 분리한 폴더도 카탈로그로 식별한다."""
    store = self.store
    found = {}
    for name in files.entries(store, pending):
        try:
            directory = pending / identifier(name)
            contents = files.entries(store, directory)
            if not contents and was_purged(self, name):
                directory.rmdir()
                continue
            if "catalog.json" in contents:
                raw = files.read_json(store, directory / "catalog.json")
                source_id = identifier(raw.get("source_id"))
                catalog = validation.catalog(raw, source_id)
                if self._catalog_path(source_id).exists():
                    found[source_id] = None
                    raise SourceCorruptError("분리된 원본과 같은 등록이 있습니다.")
            else:
                # 구형 배치는 판본만 분리되고 카탈로그는 _registrations에 남을 수 있다.
                if not contents or not all(ID.fullmatch(item) for item in contents):
                    raise SourceCorruptError("분리된 원본을 확인할 수 없습니다.")
                manifests = [validation.manifest(files.read_json(store, directory / version / "manifest.json"),
                                                 source_version=version) for version in contents]
                source_id = manifests[0]["source_id"]
                catalog = queries.get_source_locked(self, source_id, include_deleted=True)
                if any(item not in catalog["versions"] for item in manifests):
                    raise SourceCorruptError("분리된 판본과 등록이 일치하지 않습니다.")
            if (self.sources_dir / source_id).exists() or source_id in found:
                found[source_id] = None
                raise SourceCorruptError("같은 원본의 폴더가 여러 개 있습니다.")
            if not path(self, source_id).exists():
                # 표식을 지운 직후 중단된 경우 마지막 카탈로그만 정리한다.
                if contents != ["catalog.json"] or not _logged(self, source_id, catalog=catalog):
                    raise SourceCorruptError("분리된 원본의 삭제 기록을 확인할 수 없습니다.")
                (directory / "catalog.json").unlink()
                directory.rmdir()
                continue
            found[source_id] = (directory, catalog)
        except (OSError, ValueError, TypeError) as error:
            failed.append({"code": "purge_failed", "detail": type(error).__name__})
    return found


def purge_expired(self, now=None):
    """30일이 지난 휴지통 원본의 판본·카탈로그·표식을 지운다. 호출자는 조정 잠금을 가지고 있어야 한다."""
    now = now or datetime.now(timezone.utc)
    store = self.store
    root = store.data_dir / "_trash" / "sources"
    purged, failed = [], []
    pending = store.data_dir / "_trash" / "_purging-sources"
    try:
        detached = _pending_sources(self, pending, failed)
    except (OSError, ValueError) as error:
        return {"purged": [], "failed": [{"code": "purge_failed", "detail": type(error).__name__}]}
    for name in files.entries(store, root):
        try:
            if not name.endswith(".json"):
                continue
            source_id = identifier(name[:-5])
            record = state(self, source_id)
            if record["state"] != "trashed" or datetime.fromisoformat(record["deleted_at"]) + PURGE_AFTER > now:
                continue
            resuming = source_id in detached
            if resuming:
                if detached[source_id] is None:
                    continue
                directory, catalog = detached[source_id]
            else:
                catalog = queries.get_source_locked(self, source_id, include_deleted=True)
                directory = pending / source_id
                if directory.exists():
                    raise SourceCorruptError("원본을 분리할 위치가 이미 사용 중입니다.")
            if catalog["registration_revision"] != record["registration_revision"]:
                raise SourceCorruptError("휴지통 표식과 등록 판본이 일치하지 않습니다.")
            catalog_path = self._catalog_path(source_id)
            before_change(store, "registration", catalog_path.relative_to(store.data_dir).as_posix())
            before_change(store, "registration", path(self, source_id).relative_to(store.data_dir).as_posix())
            if not resuming:
                files.mkdir(store, pending)
                if not (self.sources_dir / source_id).is_dir():
                    raise SourceCorruptError("원본 판본 폴더를 확인할 수 없습니다.")
                os.rename(self.sources_dir / source_id, directory)
            if catalog_path.parent == self.registrations_dir:
                os.rename(catalog_path, directory / "catalog.json")
            # 판본 삭제가 중단돼도 표식과 대조할 카탈로그는 마지막까지 남긴다.
            versions = [entry for entry in files.entries(store, directory) if entry != "catalog.json"]
            if any(entry != "versions" and not ID.fullmatch(entry) for entry in versions):
                raise SourceCorruptError("분리된 원본에 알 수 없는 항목이 있습니다.")
            for entry in versions:
                shutil.rmtree(directory / entry)
            if not resuming or not _logged(self, source_id, catalog=catalog, deleted_at=record["deleted_at"]):
                log_purge(store, {"kind": "source", "source_id": source_id, "title": catalog["title"],
                    "deleted_at": record["deleted_at"], "purged_at": now.isoformat(),
                    "versions": len(catalog["versions"])}, "purge-log-sources.jsonl")
            os.unlink(path(self, source_id))
            os.unlink(directory / "catalog.json")
            directory.rmdir()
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
