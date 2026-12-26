# 인증과 현재 read 권한을 확인한 저장소에서 문서 목록 또는 본문을 읽어 응답한다.
# 이 입구는 파일을 직접 열거나 고치지 않고 기존 목록 서비스와 WikiStore를 재사용한다.

from typing import Annotated
from fastapi import APIRouter, Depends, Header, Query, Request
from pydantic import JsonValue
from core.api.dependencies import authorized, access_value, envelope, masked_envelope, scope_key, credential
from core.api.operations import json_operation, body_schema, reauthorize
from core.api.schemas import Envelope
from core.modules.access.policy import AccessScope
from core.modules.knowledge.catalogue import list_catalogue
from core.modules.documents.history import list_versions, read_version, save_content, restore_version
from core.modules.documents.changes import document_fields
from core.modules.documents.listing import count_documents
from core.common.access import author_dict
from .schemas import ContentQuery, DocumentContent, DocumentPage, CatalogueQuery, VersionsQuery, SaveContent, RestoreContent, TrashDocument, TrashQuery, RestoreMany
from core.modules.documents import trash
from core.modules.documents.store import RevisionConflictError, StorageBusyError
from core.modules.access.policy import AccessDenied, PolicyError
from core.modules.sources import trash as source_trash
from core.modules.sources.contracts import SourceConflictError
from core.modules.sources.store import SourceStore

router = APIRouter(tags=["documents"])


@router.get("/documents/count", response_model=Envelope[dict[str, JsonValue]])
def document_count(query: Annotated[TrashQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """작업 공간 고르기에 보일 현재 권한 범위의 위키 문서 수를 읽는다(D-186)."""
    return envelope({**count_documents(scope.store), "access": access_value(scope)})


@router.get("/documents/trash", response_model=Envelope[dict[str, JsonValue]])
def document_trash(query: Annotated[TrashQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """현재 권한 범위의 복원 가능한 문서 목록을 읽는다."""
    return envelope({**trash.list_trash(scope.store), "access": access_value(scope)})


@router.post("/documents/trash", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(TrashDocument))
async def trash_document(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """현재 문서를 전체 이력과 함께 보존하고 일반 읽기에서 제거한다."""
    def operation(scope, body):
        return trash.move_to_trash(scope.store, body.document, body.expected_revision, actor=access_value(scope),
            before_commit=lambda: reauthorize(request, tenant, token, "write", body.profile, expected=scope))
    return await json_operation(request, tenant, token, TrashDocument, "write", operation)


@router.post("/documents/trash/restore", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(TrashDocument))
async def restore_trashed_document(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """명시한 휴지통 판본을 원래 경로로 복원한다."""
    def operation(scope, body):
        return trash.restore(scope.store, body.document, body.expected_revision,
            before_commit=lambda: reauthorize(request, tenant, token, "write", body.profile, expected=scope))
    return await json_operation(request, tenant, token, TrashDocument, "write", operation)


def _restore_code(error):
    """항목 하나의 실패를 공통 오류 코드로 줄인다. 원래 메시지·경로는 내보내지 않는다."""
    if isinstance(error, (RevisionConflictError, SourceConflictError)):
        return "conflict"
    if isinstance(error, StorageBusyError):
        return "storage_busy"
    if isinstance(error, PolicyError):
        return "access_unavailable"
    if isinstance(error, AccessDenied):
        return "forbidden"
    if isinstance(error, FileNotFoundError):
        return "not_found"
    return "restore_failed"


@router.post("/trash/restore-many", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(RestoreMany))
async def restore_many(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """휴지통의 Wiki·원본 여러 개를 차례로 복원한다.

    항목마다 기존 한 개 복원과 같은 기준 판본 확인·저장 직전 권한 확인을 거친다. 하나가 실패해도
    나머지는 계속하되, 권한이 없거나 확인할 수 없으면 남은 항목은 시도하지 않는다. 자동 재시도는 없다.
    """
    def operation(scope, body):
        results, stopped = [], False
        for item in body.items:
            target = {"kind": item.kind, **({"document": item.document} if item.kind == "wiki" else {"source_id": item.source_id})}
            if stopped:
                results.append({**target, "ok": False, "code": "not_attempted"})
                continue
            try:
                if item.kind == "wiki":
                    value = trash.restore(scope.store, item.document, item.expected_revision,
                        before_commit=lambda: reauthorize(request, tenant, token, "write", body.profile, expected=scope))
                else:
                    value = source_trash.set_state(SourceStore(scope.store), item.source_id,
                        item.expected_registration_revision, restore=True,
                        authorize=lambda: access_value(reauthorize(request, tenant, token, "source_write", body.profile, expected=scope)))
                results.append({**target, "ok": True, "state": value.get("state", "restored"),
                                "cleanup_failures": value.get("cleanup_failures", [])})
            except Exception as error:  # 항목별로 결과를 남기고 다음 항목으로 간다.
                code = _restore_code(error)
                stopped = code in {"forbidden", "access_unavailable"}
                results.append({**target, "ok": False, "code": code})
        restored = sum(1 for value in results if value["ok"])
        return {"items": results, "restored": restored, "failed": len(results) - restored}
    return await json_operation(request, tenant, token, RestoreMany, "read", operation)


@router.get("/documents", response_model=Envelope[DocumentPage])
def documents(query: Annotated[CatalogueQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)],
              prefer: Annotated[str | None, Header()] = None):
    """허용된 위키 문서를 목록 기준에 묶인 페이지로 읽는다."""
    # 옛 서버는 모르는 쿼리를 거부하고 옛 앱은 모르는 응답 필드를 거부한다. 지원하는 앱만 헤더로 요청한다.
    include_size = query.include_status and any(
        token.strip().lower() == "include-document-size" for token in (prefer or "").split(","))
    value = list_catalogue(scope.store, tenant=scope.tenant, scope_key=scope_key(scope),
                           limit=query.limit, cursor=query.cursor, group_sources=query.group_sources,
                           include_status=query.include_status, include_size=include_size)
    return envelope({**value, "access": access_value(scope)})


@router.get("/documents/content", response_model=Envelope[DocumentContent])
def content(query: Annotated[ContentQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """상대 .md 경로의 최신 전체 본문과 같은 바이트의 revision을 읽는다."""
    with scope.store._write_lock():
        snapshot = scope.store.read(query.document)
        return masked_envelope({"document": query.document, "content": snapshot.content,
                         "revision": snapshot.revision, "access": access_value(scope),
                         **document_fields(scope.store, query.document, snapshot, include_body=True)})


@router.put("/documents/content", response_model=Envelope[dict[str, JsonValue]],
            openapi_extra=body_schema(SaveContent))
async def save(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """본문 편집을 공통 저장기에 넘겨 수정 전 전체 이력과 기준 판본을 지킨다."""
    def operation(scope, body):
        return save_content(scope.store, body.document, body.content, body.expected_revision,
            actor=author_dict(scope), origin="human", reason=body.reason, prepare_metadata=True,
            before_commit=lambda: reauthorize(request, tenant, token, "write", body.profile, expected=scope))
    return await json_operation(request, tenant, token, SaveContent, "write", operation)


@router.get("/documents/versions", response_model=Envelope[dict[str, JsonValue]])
def versions(query: Annotated[VersionsQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """현재 본문 참조와 과거 전체 파일 목록을 별도로 반환한다."""
    value = list_versions(scope.store, query.document, tenant=scope.tenant,
                          scope_key=scope_key(scope), limit=query.limit, cursor=query.cursor)
    return envelope({**value, "access": access_value(scope)})


@router.get("/documents/versions/{history_id}", response_model=Envelope[dict[str, JsonValue]])
def version(history_id: str, query: Annotated[ContentQuery, Query()],
            scope: Annotated[AccessScope, Depends(authorized)]):
    """보관 파일 한 개의 전체 본문을 읽으며 과거 작성자·이유를 추정하지 않는다."""
    return masked_envelope({**read_version(scope.store, query.document, history_id), "access": access_value(scope)})


@router.post("/documents/restorations", response_model=Envelope[dict[str, JsonValue]],
             openapi_extra=body_schema(RestoreContent))
async def restore(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """과거 본문을 새 저장으로 적용하되 그래프나 승인 상태를 자동 복원하지 않는다."""
    def operation(scope, body):
        return restore_version(scope.store, body.document, body.history_id, body.expected_revision,
            actor=author_dict(scope), reason=body.reason,
            before_commit=lambda: reauthorize(request, tenant, token, "write", body.profile, expected=scope))
    return await json_operation(request, tenant, token, RestoreContent, "write", operation)
