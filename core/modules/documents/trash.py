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


def directory(store, document):
    """검증된 논리 문서 이름을 충돌 없는 휴지통 위치에 연결한다."""
    store._document_path(store.wiki_dir, document)
    path = store.data_dir / "_trash" / "documents" / sha256(document.encode("utf-8")).hexdigest()
    store._check_path(path / "content.md")
    store._check_path(path / "record.json")
    return path


def is_trashed(store, document):
    return (directory(store, document) / "content.md").exists()


def is_deleted(store, document):
    """휴지통에 있거나, 영구 삭제된 뒤 같은 이름의 문서가 새로 생기지 않았다.

    남아 있는 판단·관계는 보존하되 일반 발견에서 빼는 기준이다. 새 저장을 막는 기준은 is_trashed다.
    """
    location = directory(store, document)
    if (location / "content.md").exists():
        return True
    return (location / "purged.json").exists() and not store._document_path(store.wiki_dir, document).exists()


def write_record(store, path, value, failures):
    """메타정보 공개 뒤 임시 정리 실패를 성공 결과와 구분한다."""
    store._mkdir(path.parent)
    store._check_path(path)
    with store._staged_file(path.parent, canonical_json_bytes(value), failures) as staged:
        os.replace(staged.path, path)
        staged.consumed = True


def _record(store, location):
    from core.modules.sources.files import read_json, open_regular
    from core.modules.sources.contracts import SourceCorruptError
    from .history import validate_history_id
    record = read_json(store, location / "record.json")
    try:
        if (set(record) != {"kind", "document", "title", "revision", "deleted_at", "actor", "history_id"}
                or record["kind"] != "wiki"
                or any(type(record[key]) is not str for key in ("document", "title", "revision", "deleted_at", "history_id"))
                or not _HEX.fullmatch(record["revision"])
                or directory(store, record["document"]) != location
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
    location = directory(store, document)
    failures = []
    actor, _, _ = changes.provenance(actor, "human", None)
    try:
        with store._write_lock():
            snapshot = store.read(document)
            if expected_revision != snapshot.revision:
                raise RevisionConflictError(document, expected_revision, snapshot.revision)
            if is_trashed(store, document):
                raise RevisionConflictError(document, expected_revision, None)
            if before_commit is not None:
                before_commit()
            changes.reconcile(store, document, snapshot.revision, failures)
            before_change(store, "wiki", "wiki/" + document)
            history = store._archive(document, snapshot.content.encode("utf-8"), failures)
            parsed = parse_document(snapshot.content)
            record = {"kind": "wiki", "document": document,
                "title": parsed.metadata.get("title") or document,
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
    location = directory(store, document)
    with store._write_lock():
        record, raw = _record(store, location)
        target = store._document_path(store.wiki_dir, document)
        if expected_revision != record["revision"]:
            raise RevisionConflictError(document, expected_revision, record["revision"])
        if target.exists():
            raise RevisionConflictError(document, None, store.read(document).revision)
        if before_commit is not None:
            before_commit()
        store._validate_metadata(document, raw.decode("utf-8"), None)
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
                shutil.rmtree(pending / entry.name)


def log_purge(store, value, name="purge-log.jsonl"):
    """영구 삭제한 대상의 이름·시각만 한 줄씩 남긴다(본문은 남기지 않는다)."""
    path = store.data_dir / "_trash" / name
    store._check_path(path)
    store._mkdir(path.parent)
    with open(path, "a", encoding="utf-8") as stream:
        stream.write(json.dumps(value, ensure_ascii=False, sort_keys=True) + "\n")


def purge_expired(store, now=None):
    """30일이 지난 휴지통 문서를 지운다. 호출자는 쓰기 잠금을 가지고 있어야 한다."""
    now = now or datetime.now(timezone.utc)
    root = store.data_dir / "_trash" / "documents"
    purged, failed = [], []
    store._check_path(root)
    finish_pending(store)
    if not root.exists():
        return {"purged": purged, "failed": failed}
    with os.scandir(root) as entries:
        names = [entry.name for entry in entries if _HEX.fullmatch(entry.name) and not entry.is_symlink()]
    for name in names:
        location = root / name
        try:
            if not (location / "content.md").exists():
                continue
            record, _ = _record(store, location)
            if datetime.fromisoformat(record["deleted_at"]) + PURGE_AFTER > now:
                continue
            document = record["document"]
            live = store._document_path(store.wiki_dir, document).exists()
            before_change(store, "wiki", "wiki/" + document)
            remove_tree(store, location)
            # 같은 이름으로 다시 만든 문서가 있으면 그 문서의 지난 버전이므로 남긴다.
            history = store._document_path(store.history_dir, document)
            history_removed = not live and history.exists()
            if history_removed:
                remove_tree(store, history)
            # 남은 판단·관계가 '원문 유실'로 다시 보이지 않도록 이름만 남긴 표식을 둔다.
            write_record(store, location / "purged.json", {"document": document,
                "purged_at": now.isoformat()}, [])
            log_purge(store, {"kind": "wiki", "document": document, "title": record["title"],
                "deleted_at": record["deleted_at"], "purged_at": now.isoformat(),
                "history_removed": history_removed})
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
