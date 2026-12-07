"""관리자 영역(관리자 표시가 있는 계정만)과 배정 대기 본인의 배정 요청(D-176)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import JsonValue
from starlette.responses import JSONResponse

from core.api.concurrency import run_owned_thread
from core.api.dependencies import credential, envelope
from core.api.errors import error_response
from core.api.ingress import RequestInputError, read_json_model
from core.api.operations import body_schema
from core.api.schemas import Envelope
from core.modules.access.admin import AdminService
from core.modules.access.auth import AuthError
from core.modules.access.policy import PolicyError
from .schemas import AccessRequest, CreateWorkspace, HistoryQuery, RemoveMembership, RenameWorkspace, SetMembership

router = APIRouter(tags=["admin"])
Response = Envelope[dict[str, JsonValue]]
WorkspacePath = Annotated[str, Path(pattern=r"^[a-z][a-z0-9_-]{0,63}$")]


def _service(request):
    auth = getattr(request.app.state, "auth", None)
    if auth is None:
        raise PolicyError()
    return AdminService(auth)


async def _run(request, operation):
    try:
        value = await run_owned_thread(lambda: operation(_service(request)))
    except AuthError as error:
        return error_response(error.status, error.code, error.message)
    return JSONResponse(envelope(value), headers={"Cache-Control": "no-store"})


async def _body(request, model):
    if request.query_params:
        raise RequestInputError(422, "invalid_argument", "Admin changes do not accept query fields.")
    return await read_json_model(request, model, maximum=16384)


@router.get("/admin/overview", response_model=Response)
async def overview(request: Request, token: Annotated[str, Depends(credential)]):
    """공간·사용자·소속·배정 요청 전체와 정책 판본."""
    return await _run(request, lambda service: service.overview(token))


@router.get("/admin/history", response_model=Response)
async def history(request: Request, query: Annotated[HistoryQuery, Query()], token: Annotated[str, Depends(credential)]):
    """관리 변경 기록(최근 먼저). 공간이나 사용자로 거른다."""
    return await _run(request, lambda service: service.history(
        token, tenant=query.workspace_id, user_id=query.user_id, limit=query.limit))


@router.post("/admin/workspaces", response_model=Response, openapi_extra=body_schema(CreateWorkspace))
async def create_workspace(request: Request, token: Annotated[str, Depends(credential)]):
    body = await _body(request, CreateWorkspace)
    return await _run(request, lambda service: service.create_workspace(
        token, expected_revision=body.expected_revision, workspace_id=body.workspace_id, display_name=body.display_name))


@router.post("/admin/workspaces/{workspace_id}/rename", response_model=Response, openapi_extra=body_schema(RenameWorkspace))
async def rename_workspace(workspace_id: WorkspacePath, request: Request, token: Annotated[str, Depends(credential)]):
    body = await _body(request, RenameWorkspace)
    return await _run(request, lambda service: service.rename_workspace(
        token, expected_revision=body.expected_revision, workspace_id=workspace_id, display_name=body.display_name))


@router.post("/admin/memberships", response_model=Response, openapi_extra=body_schema(SetMembership))
async def set_membership(request: Request, token: Annotated[str, Depends(credential)]):
    """사람을 공간에 넣거나 권한을 바꾼다. 쓰기 권한에는 읽기가 함께 붙는다."""
    body = await _body(request, SetMembership)
    return await _run(request, lambda service: service.set_membership(
        token, expected_revision=body.expected_revision, user_id=body.user_id,
        workspace_id=body.workspace_id, permissions=list(body.permissions)))


@router.post("/admin/memberships/remove", response_model=Response, openapi_extra=body_schema(RemoveMembership))
async def remove_membership(request: Request, token: Annotated[str, Depends(credential)]):
    """공간에서 사람을 뺀다. 그 사람의 자료와 계정은 지우지 않는다."""
    body = await _body(request, RemoveMembership)
    return await _run(request, lambda service: service.remove_membership(
        token, expected_revision=body.expected_revision, user_id=body.user_id, workspace_id=body.workspace_id))


@router.post("/access-requests", response_model=Response, openapi_extra=body_schema(AccessRequest))
async def request_access(request: Request, token: Annotated[str, Depends(credential)]):
    """배정 대기 본인이 관리자에게 배정을 요청하거나 다시 알린다(10분에 한 번)."""
    body = await _body(request, AccessRequest)
    return await _run(request, lambda service: service.request_access(token, body.note))


@router.get("/access-requests/me", response_model=Response)
async def my_request(request: Request, token: Annotated[str, Depends(credential)]):
    """본인 배정 요청 상태와 관리자 수."""
    if request.query_params:
        raise RequestInputError(422, "invalid_argument", "This endpoint does not accept query fields.")
    return await _run(request, lambda service: service.my_request(token))
