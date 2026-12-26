"""복합 개인 작업의 현재 근거 관측과 intent/실제 저장 증거를 공통 처리한다.

intent는 '시도하기 전에 고정한 요청', saved는 Store가 성공을 반환한 뒤 남긴
증거다. 현재 파일 내용이 우연히 같다는 이유로 저장 성공을 추측하지 않는다.
"""

from contextlib import nullcontext
from copy import deepcopy
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from core.common.json_codec import canonical_json_hash
from core.modules.documents.store import StorageBusyError
from core.modules.sources import files
from core.modules.sources.store import SourceStore
from core.modules.sources.contracts import identifier
from core.modules.personal.store import PersonalConflictError, PersonalCorruptError, PersonalLimitError
from core.modules.personal.freshness import TOKEN_FIELDS, document_tokens, remember


def materialize_basis(store, basis, actor):
    """새 질문의 참조도 당시 전체 근거로 복원하고 기존 삽입형 근거는 그대로 읽는다."""
    from types import SimpleNamespace
    from .question_basis import QuestionBasisStore, is_basis_reference
    return QuestionBasisStore(SimpleNamespace(store=store, **actor)).load(basis) if is_basis_reference(basis) else basis


def _observed_basis(store, basis, actor):
    """현재성 확인에 쓰는 판본 정보만 돌려준다. 보관한 근거 파일이 그대로면 전체를 다시 읽지 않는다."""
    from types import SimpleNamespace
    from .question_basis import QuestionBasisStore, is_basis_reference

    def summary(full):
        return {"documents": [{"document": item["document"],
                               "knowledge": {key: item["knowledge"][key] for key in TOKEN_FIELDS}}
                              for item in full["documents"]],
                "originals": [{"source_ref": item["source_ref"]} for item in full.get("originals", [])],
                "scope": full.get("scope", {}),
                **({"retrieval": full["retrieval"]} if "retrieval" in full else {})}
    if not is_basis_reference(basis):
        return summary(basis)
    bases = QuestionBasisStore(SimpleNamespace(store=store, **actor))
    key = (store.data_dir.resolve(), "basis", canonical_json_hash(bases.identity), canonical_json_hash(basis))
    return remember(key, lambda: bases.file_states(basis), lambda: deepcopy(summary(bases.load(basis))))


def observe_basis(store, basis, actor, *, wiki_locked=False, coordination_locked=False):
    """당시 snapshot은 보존하고 최신 판본과의 차이만 별도 반환한다."""
    basis = _observed_basis(store, basis, actor)
    expected = {item["document"]: item["knowledge"] for item in basis["documents"]}
    retrieval = basis.get("retrieval", {})
    documents, originals, discovery_changed = [], [], False
    current_catalog = None
    # 문서와 자료 목록을 한 잠금에서 확인한다. 잠금을 못 얻은 것은 근거가 바뀐 것이 아니므로 그대로 알린다.
    with nullcontext() if wiki_locked else store._write_lock():
        for document, before in expected.items():
            try:
                tokens = document_tokens(store, document, actor)
                same = all(tokens[key] == before[key] for key in tokens)
                documents.append({"document": document, "status": "current" if same else "changed", **tokens})
            except (OSError, ValueError):
                documents.append({"document": document, "status": "unavailable"})
        if retrieval.get("coverage") == "authorized_workspace":
            from core.modules.knowledge.question_index import catalog_revision
            current_catalog = catalog_revision(store)
            discovery_changed = current_catalog != retrieval["catalog_revision"]
    for original in basis.get("originals", []):
        reference = original["source_ref"]
        try:
            sources = SourceStore(store)
            current = sources._get_source_locked(reference["source_id"]) if coordination_locked else sources.get_source(reference["source_id"])
            status = "current" if current["current_version"] == reference["source_version"] else "changed"
            originals.append({"source_id": reference["source_id"], "source_version": current["current_version"], "status": status})
        except StorageBusyError:
            raise
        except (OSError, ValueError):
            originals.append({"source_id": reference["source_id"], "status": "unavailable"})
    old_profile = basis.get("scope", {}).get("profile", {})
    profile_changed = any(old_profile.get(key) != actor.get(key) for key in ("profile_id", "domain", "viewpoint"))
    old_access = basis.get("scope", {}).get("access_revision") or old_profile.get("access_revision")
    access_changed = old_access is not None and old_access != actor.get("access_revision")
    statuses = [item["status"] for item in [*documents, *originals]]
    status = "unavailable" if "unavailable" in statuses else "changed" if profile_changed or access_changed or discovery_changed or "changed" in statuses else "current"
    value = {"status": status, "documents": documents, "originals": originals, "profile_changed": profile_changed,
             "access_changed": access_changed}
    if "retrieval" in basis:
        value["discovery_changed"] = discovery_changed
    # 변경을 확인한 뒤 목록이 다시 바뀌면 이전 동의를 재사용할 수 없다.
    observed = {**value, "catalog_revision": current_catalog} if current_catalog is not None else value
    return {**value, "observation_revision": canonical_json_hash(observed)}


def request_path(personal, kind, record_id, request_id):
    """파일 경로는 서버가 정한 자원 종류와 검증된 ID만 사용한다."""
    if kind not in {"draft-applications", "question-answers"}:
        raise ValueError("Unknown workflow request kind")
    identifier(record_id); identifier(request_id)
    return personal._select_path(personal.root / "_requests" / kind / record_id / request_id,
                                 personal.root / ("_" + kind) / record_id / request_id,
                                 personal.legacy_root / ("_" + kind) / record_id / request_id)


def request_ids(personal, kind, record_id):
    if kind not in {"draft-applications", "question-answers"}:
        raise ValueError("Unknown workflow request kind")
    identifier(record_id)
    names = []
    for parent in (personal.root / "_requests" / kind / record_id,
                   personal.root / ("_" + kind) / record_id,
                   personal.legacy_root / ("_" + kind) / record_id):
        for name in files.entries(personal.store, parent, maximum=100):
            identifier(name)
            path = parent / name
            if not files.checked(personal.store, path / "intent.json").exists():
                # 이전 방식에서 첫 기록에 실패한 빈 폴더만 건너뛴다. 저장 증거는 버리지 않는다.
                if path.is_dir() and next(path.iterdir(), None) is None:
                    continue
                raise PersonalCorruptError("Workflow request is missing its intent")
            names.append(name)
    if len(names) != len(set(names)):
        raise PersonalCorruptError("Duplicate workflow requests in both layouts")
    if len(names) > 100:
        raise PersonalLimitError("The workflow request count limit was reached")
    return sorted(names)


def receipt(personal, kind, record_id, request_id, *, payload=None):
    """독립 저장 증거를 우선하며 알 수 없는 결과를 반복 쓰기로 해결하지 않는다."""
    path = request_path(personal, kind, record_id, request_id)
    record = files.read_json(personal.store, path / "intent.json")
    if record.get("record_id") != record_id or record.get("request_id") != request_id:
        raise PersonalCorruptError("Workflow request identity is inconsistent")
    if payload is not None and record["payload_hash"] != canonical_json_hash(payload):
        raise PersonalConflictError()
    try:
        saved = files.read_json(personal.store, path / "saved.json")
    except FileNotFoundError:
        saved = None
    if saved is not None:
        if saved.get("payload_hash") != record["payload_hash"] or saved.get("saved") is not True:
            raise PersonalCorruptError("Workflow storage evidence is inconsistent")
        record = {**record, **saved}
    elif record.get("saved") is True or record.get("state") == "complete":
        raise PersonalCorruptError("A completed workflow is missing independent storage evidence")
    return record


def start_request(personal, kind, record_id, request_id, payload, extra=None):
    """부작용 전에 요청을 기록하고 결과 미확인을 새 요청으로 우회하지 않는다."""
    path = request_path(personal, kind, record_id, request_id)
    names = request_ids(personal, kind, record_id)
    if len(names) >= 100:
        raise PersonalLimitError("The workflow request count limit was reached")
    for previous in names:
        old = receipt(personal, kind, record_id, previous)
        if kind == "question-answers" and old["saved"] is True:
            raise PersonalConflictError()
        if old["state"] == "pending_reconcile" and old["saved"] is None:
            raise PersonalConflictError()
    value = {"record_id": record_id, "request_id": request_id, "payload_hash": canonical_json_hash(payload),
        "state": "pending_reconcile", "saved": None, "receipt": None, "cleanup_failures": [], **(extra or {})}
    # 요청 목록 밖에서 준비한 뒤 완성된 폴더만 공개한다. 기존 빈 폴더도 원자 교체한다.
    files.mkdir(personal.store, path.parent)
    with TemporaryDirectory(prefix=".request-", dir=path.parent.parent) as staging:
        files.write_json(personal.store, Path(staging) / "intent.json", value)
        os.replace(staging, files.checked(personal.store, path))
    return path, value


def saved_result(personal, path, record, value, *, cleanup_failures=None):
    """성공을 반환한 Store의 증거를 먼저 기록하고 정리/연결 실패는 따로 알린다."""
    evidence = {"payload_hash": record["payload_hash"], "saved": True, "receipt": value,
                "cleanup_failures": cleanup_failures or []}
    try:
        files.write_json(personal.store, path / "saved.json", evidence)
    except OSError:
        return {**record, **evidence, "state": "pending_reconcile", "assurance": "in_process_save_result"}
    complete = {**record, **evidence, "state": "complete"}
    try:
        files.write_json(personal.store, path / "intent.json", complete)
    except OSError:
        return {**complete, "state": "pending_reconcile"}
    return complete
