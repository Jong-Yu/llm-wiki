"""오류 보고 접수만 제공하며 목록·조회·피드백 경로는 제공하지 않는다."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.responses import JSONResponse

from core.api.concurrency import run_owned_thread
from core.api.dependencies import credential, envelope
from core.api.ingress import RequestInputError, read_json_model
from core.api.operations import body_schema
from core.api.schemas import Envelope
from core.modules.access.policy import AccessDenied
from core.modules.voc.store import ScreenshotError, decode_screenshot, save_report
from .schemas import ReportReceipt, ReportRequest


router = APIRouter(tags=["voc"])


@router.post("/voc", status_code=201, response_model=Envelope[ReportReceipt],
             openapi_extra=body_schema(ReportRequest))
async def submit_report(request: Request, token: Annotated[str, Depends(credential)]):
    """현재 로그인으로만 작성자를 정하며 소속 배정 전에도 오류를 보고할 수 있다."""
    if request.query_params:
        raise RequestInputError(422, "invalid_argument", "Error reports do not accept query fields.")
    value = await read_json_model(request, ReportRequest)
    try:
        screenshot = decode_screenshot(value.screenshot_png) if value.screenshot_png is not None else None
    except ScreenshotError as error:
        raise RequestInputError(422, "invalid_screenshot", str(error)) from None
    attachments = value.attachments.model_dump(exclude_none=True) if value.attachments else None

    limiter = request.app.state.auth.reports

    def execute():
        policy = request.app.state.policy
        user_id = policy.authenticate(token)
        wait = limiter.retry_after(user_id)
        if wait:
            raise RequestInputError(429, "too_many_reports", "Too many error reports; try again later.")
        limiter.failed(user_id)

        def before_commit():
            # 수신 이후 토큰이 회수되거나 다른 사용자에 연결되면 저장하지 않는다.
            if policy.authenticate(token) != user_id:
                raise AccessDenied()

        return save_report(policy.tenant_root, user_id=user_id, content=value.content,
            before_commit=before_commit, attachments=attachments, screenshot=screenshot)

    result = await run_owned_thread(execute)
    return JSONResponse(envelope(result), status_code=201, headers={"Cache-Control": "no-store"})
