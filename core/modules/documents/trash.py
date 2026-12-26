"""현재 문서만 휴지통으로 옮긴다. 파생 지식 기록은 그대로 둔다.

D-175: 휴지통에서 30일이 지난 문서는 목록을 읽을 때 영구 삭제한다. 같은 이름의 현재 문서가 없으면
그 문서의 지난 버전(_history)도 함께 지운다. 지운 사실은 `_trash/purge-log.jsonl`에 남긴다.
"""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import os
import re
import shutil
from uuid import uuid4

from core.common.cleanup import cleanup_details
from core.common.json_codec import canonical_json_bytes
from core.common.read_changes import before_change
from . import changes
from .metadata import parse_document
from .store import RevisionConflictError

MAX_TRASH_ITEMS = 1000
PURGE_AFTER = timedelta(days=30)
_HEX = re.compile(r"[0-9a-f]{64}")


def _location(store, document):
    """검증된 논리 문서 이름을 충돌 없는 휴지통 위치에 연결한다."""
    store._document_path(store.wiki_dir, document)
    path = store.data_dir / "_trash" / "documents" / sha256(document.encode("utf-8")).hexdigest()
    store._check_path(path / "content.md")
    store._check_path(path / "record.json")
    return path


def _existing_location(store, document):
    location = _location(store, document)
    # 예전 휴지통 키는 원장의 요청 표기로 만들었다. 같은 이력 폴더로 검증한 표기만 찾는다.
    if (not (location / "content.md").exists() and not (store.wiki_dir / document).is_file()
            and store._document_path(store.history_dir, document).is_dir()):
        previous = changes.load(store, document)["document"]
        if previous != document:
            legacy = _location(store, previous)
            if (legacy / "content.md").exists():
                return legacy
    return location


def directory(store, document):
    location = _location(store, document)
    if (location / "content.md").exists() or (store.wiki_dir / document).is_file():
        return location
    return _existing_location(store, store._canonical_document(document))


def is_trashed(store, document):
    return (directory(store, document) / "content.md").exists()


def reserved(store, document, *, ancestors_only=False):
    """휴지통 경로와 그 아래의 신규 폴더 생성을 함께 막는다."""
    parts = document.split("/")
    return any((_existing_location(store, "/".join(parts[:index + 1])) / "content.md").exists()
               for index, part in enumerate(parts[:-1] if ancestors_only else parts) if part.endswith(".md"))


def is_deleted(store, document):
    """휴지통에 있거나, 영구 삭제된 뒤 같은 이름의 문서가 새로 생기지 않았다.

    남아 있는 판단·관계는 보존하되 일반 발견에서 빼는 기준이다. 새 저장을 막는 기준은 is_trashed다.
    """
    location = directory(store, document)
    if (location / "content.md").exists():
        return True
    return (location / "purged.json").exists() and not store._document_path(store.wiki_dir, document).is_file()


def write_record(store, path, value, failures):
    """메타정보 공개 뒤 임시 정리 실패를 성공 결과와 구분한다."""
    store._mkdir(path.parent)
    store._check_path(path)
    with store._staged_file(path.parent, canonical_json_bytes(value), failures) as staged:
        os.replace(staged.path, path)
        staged.consumed = True


def _record(store, location, *, detached=False):
    from core.modules.sources.files import read_json, open_regular
    from core.modules.sources.contracts import SourceCorruptError
    from .history import validate_history_id
    pending = location / "purging.json"
    store._check_path(pending)
    record = read_json(store, pending if pending.exists() else location / "record.json")
    try:
        if (set(record) != {"kind", "document", "title", "revision", "deleted_at", "actor", "history_id"}
                or record["kind"] != "wiki"
                or any(type(record[key]) is not str for key in ("document", "title", "revision", "deleted_at", "history_id"))
                or not _HEX.fullmatch(record["revision"])
                or (not detached and _location(store, record["document"]) != location)
                or datetime.fromisoformat(record["deleted_at"]).tzinfo is None):
            raise ValueError()
        validate_history_id(record["history_id"])
        changes.provenance(record["actor"], "human", None)
    except (ValueError, TypeError, KeyError) as error:
        raise SourceCorruptError("Invalid document trash record") from error
    with open_regular(store, location / "content.md") as stream:
        raw = stream.read()
    if store._revision(raw) != record["revision"]:
        raise SourceCorruptError("Trashed document differs from its recorded revision")
    raw.decode("utf-8")
    return record, raw


def move_to_trash(store, document, expected_revision, *, actor=None, before_commit=None):
    """CAS·권한·전체 이력을 확보한 뒤 현재 파일의 이름만 원자 이동한다."""
    failures = []
    actor, _, _ = changes.provenance(actor, "human", None)
    try:
        with store._write_lock():
            document = store._canonical_document(document)
            location = _location(store, document)
            snapshot = store.read(document)
            if expected_revision != snapshot.revision:
                raise RevisionConflictError(document, expected_revision, snapshot.revision)
            if (location / "content.md").exists() or (location / "purging.json").exists():
                raise RevisionConflictError(document, expected_revision, None)
            if before_commit is not None:
                before_commit()
            changes.reconcile(store, document, snapshot.revision, failures)
            before_change(store, "wiki", "wiki/" + document)
            history = store._archive(document, snapshot.content.encode("utf-8"), failures)
            parsed = parse_document(snapshot.content)
            record = {"kind": "wiki", "document": document,
                "title": parsed.display_metadata.get("title") or document,
                "revision": snapshot.revision, "deleted_at": datetime.now(timezone.utc).isoformat(),
                "actor": actor, "history_id": history.name}
            write_record(store, location / "record.json", record, failures)
            # 큰 전체 이력의 보존 중에도 권한이 회수될 수 있다. 실제 이동 바로 전에 다시 확인한다.
            if before_commit is not None:
                before_commit()
            os.rename(store._document_path(store.wiki_dir, document), location / "content.md")
    except Exception as error:
        if failures:
            error.cleanup_failures = cleanup_details(store.data_dir, failures)
        raise
    return {**record, "state": "trashed", "cleanup_failures": cleanup_details(store.data_dir, failures)}


def restore(store, document, expected_revision, *, before_commit=None):
    """휴지통에서 읽은 기준의 바이트를 비어 있는 원래 경로로 복원한다."""
    with store._write_lock():
        location = directory(store, document)
        document = store._canonical_document(document)
        record, raw = _record(store, location)
        target = store._document_path(store.wiki_dir, document)
        if expected_revision != record["revision"]:
            raise RevisionConflictError(document, expected_revision, record["revision"])
        if target.exists() or (location / "purging.json").exists() or reserved(store, document, ancestors_only=True):
            raise RevisionConflictError(document, None, store.read(document).revision if target.is_file() else None)
        if before_commit is not None:
            before_commit()
        store._validate_metadata(document, raw.decode("utf-8"), None, restoring=True)
        before_change(store, "wiki", "wiki/" + document)
        store._mkdir(target.parent)
        # 본문·중복 ID 검사와 디렉터리 준비 이후의 최신 권한으로만 공개한다.
        if before_commit is not None:
            before_commit()
        # 모든 협력 쓰기는 같은 잠금 아래에 있고 외부 직접 편집은 저장 계약 밖이다.
        os.rename(location / "content.md", target)
    return {**record, "state": "restored", "cleanup_failures": []}


def purge_at(deleted_at):
    """휴지통에 넣은 시각으로 영구 삭제 예정 시각을 계산한다."""
    return (datetime.fromisoformat(deleted_at) + PURGE_AFTER).isoformat()


def remove_tree(store, path, pending_name="_purging"):
    """자료 루트 안의 실제 폴더만 다른 이름으로 떼어 낸 뒤 지운다. 중간에 멈추면 다음 정리가 잇는다."""
    store._check_path(path)
    if not path.exists():
        return
    if path.is_symlink() or not path.is_dir():
        raise ValueError("Purge target is not a directory")
    pending = store.data_dir / "_trash" / pending_name
    store._mkdir(pending)
    detached = pending / uuid4().hex
    os.rename(path, detached)
    shutil.rmtree(detached)


def finish_pending(store, pending_name="_purging"):
    """이전 정리가 떼어 내고 못 지운 폴더를 마저 지운다. 잠금마다 다른 대기 폴더를 쓴다."""
    pending = store.data_dir / "_trash" / pending_name
    store._check_path(pending)
    if not pending.exists():
        return
    with os.scandir(pending) as entries:
        for entry in entries:
            if not entry.is_symlink() and entry.is_dir() and re.fullmatch(r"[0-9a-f]{32}", entry.name):
                detached = pending / entry.name
                if pending_name == "_purging" and (detached / "record.json").exists():
                    # 예전 저장기가 휴지통 전체를 먼저 분리했다면 검증한 기록을 원위치에서 마저 처리한다.
                    record, _ = _record(store, detached, detached=True)
                    location = _location(store, record["document"])
                    if location.exists():
                        raise ValueError("같은 경로의 휴지통 기록이 이미 있습니다.")
                    os.rename(detached, location)
                else:
                    shutil.rmtree(detached)


def log_purge(store, value, name="purge-log.jsonl"):
    """영구 삭제한 대상의 이름·시각만 한 줄씩 남긴다(본문은 남기지 않는다)."""
    path = store.data_dir / "_trash" / name
    store._check_path(path)
    store._mkdir(path.parent)
    with open(path, "a", encoding="utf-8") as stream:
        stream.write(json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n")


def _remove_history(store, history):
    if not history.exists():
        return
    # 예전에는 휴지통 문서 아래에도 문서를 만들 수 있었다. 하위 문서의 이력 폴더는 보존한다.
    with os.scandir(history) as entries:
        if not any(entry.is_dir(follow_symlinks=False) for entry in entries):
            remove_tree(store, history)
            return
    with os.scandir(history) as entries:
        for entry in entries:
            if entry.is_file(follow_symlinks=False) and (entry.name == "changes.json" or entry.name.endswith(".md")):
                os.unlink(entry.path)


def _already_logged(store, record):
    from core.modules.sources.files import open_regular
    try:
        with open_regular(store, store.data_dir / "_trash/purge-log.jsonl") as stream:
            for line in stream:
                entry = json.loads(line)
                if (type(entry) is dict and entry.get("kind") == "wiki" and entry.get("document") == record["document"]
                        and entry.get("deleted_at") == record["deleted_at"]):
                    return True
    except FileNotFoundError:
        pass
    return False


def purge_expired(store, now=None):
    """30일이 지난 휴지통 문서를 지운다. 호출자는 쓰기 잠금을 가지고 있어야 한다."""
    now = now or datetime.now(timezone.utc)
    root = store.data_dir / "_trash" / "documents"
    purged, failed = [], []
    store._check_path(root)
    try:
        finish_pending(store)
    except (OSError, ValueError) as error:
        return {"purged": [], "failed": [{"code": "purge_failed", "detail": type(error).__name__}]}
    if not root.exists():
        return {"purged": purged, "failed": failed}
    with os.scandir(root) as entries:
        names = [entry.name for entry in entries if _HEX.fullmatch(entry.name) and not entry.is_symlink()]
    for name in names:
        location = root / name
        try:
            pending = location / "purging.json"
            store._check_path(pending)
            content = location / "content.md"
            if not content.exists():
                if pending.exists() and (location / "purged.json").is_file():
                    pending.unlink()
                continue
            record, _ = _record(store, location)
            resuming = pending.exists()
            if not resuming and datetime.fromisoformat(record["deleted_at"]) + PURGE_AFTER > now:
                continue
            document = store._canonical_document(record["document"])
            live = store._document_path(store.wiki_dir, document).is_file()
            before_change(store, "wiki", "wiki/" + document)
            # 원래 기록과 본문을 같은 위치에 유지한다. 본문이 있는 동안 경로는 예약 상태다.
            if not resuming:
                os.rename(location / "record.json", pending)
            # 같은 이름으로 다시 만든 문서가 있으면 그 문서의 지난 버전이므로 남긴다.
            history = store._document_path(store.history_dir, document)
            history_removed = not live and (history.exists() or resuming)
            if history_removed:
                _remove_history(store, history)
            if not resuming or not _already_logged(store, record):
                write_record(store, _location(store, document) / "purged.json", {"document": document,
                    "purged_at": now.isoformat()}, [])
                log_purge(store, {"kind": "wiki", "document": record["document"], "title": record["title"],
                    "deleted_at": record["deleted_at"], "purged_at": now.isoformat(),
                    "history_removed": history_removed})
            content.unlink()
            pending.unlink()
            purged.append(document)
        except (OSError, ValueError, TypeError) as error:
            failed.append({"code": "purge_failed", "detail": type(error).__name__})
    return {"purged": purged, "failed": failed}


def list_trash(store):
    """삭제된 현재 파일만 읽는다. 실패한 이동의 준비 메타정보는 삭제로 표시하지 않는다."""
    root = store.data_dir / "_trash" / "documents"
    items, skipped, scanned, truncated = [], [], 0, False
    with store._write_lock():
        purge = purge_expired(store)
        store._check_path(root)
        if root.exists():
            with os.scandir(root) as entries:
                for entry in entries:
                    scanned += 1
                    if scanned > 50000 or len(items) >= MAX_TRASH_ITEMS:
                        truncated = True
                        break
                    try:
                        if entry.is_symlink() or not _HEX.fullmatch(entry.name) or not entry.is_dir():
                            raise ValueError("Invalid trash entry")
                        location = root / entry.name
                        store._check_path(location / "content.md")
                        if not (location / "content.md").exists():
                            continue
                        record, _ = _record(store, location)
                        items.append({**record, "purge_at": purge_at(record["deleted_at"])})
                    except (OSError, ValueError):
                        skipped.append({"code": "unreadable_trash_entry"})
    items.sort(key=lambda item: (item["deleted_at"], item["document"]), reverse=True)
    return {"items": items, "complete": not (truncated or skipped), "truncated": truncated,
            "skipped": skipped, "scanned": scanned, "next_cursor": None,
            "purged": len(purge["purged"]), "purge_failures": purge["failed"]}
