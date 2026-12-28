"""화면 변경 없이 원본 변환 보고·분석 범위와 실행 인계 API를 제공한다."""

from typing import Annotated
from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import JsonValue
from core.api.dependencies import authorized, credential, access_value, envelope
from core.api.operations import json_operation, body_schema, reauthorize
from core.api.schemas import Envelope
from core.modules.analysis_plans.store import PlanStore
from .schemas import Profile, CreateConversion, CreateConversionPart, CompleteConversionParts

router = APIRouter(tags=["analysis-plans"])
Identifier = Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")]
Response = Envelope[dict[str, JsonValue]]


def service(scope, request):
    """인증된 저장소와 관점으로만 계획 서비스 객체를 만든다."""
    return PlanStore(scope.store, access_value(scope), rulesets=request.app.state.rulesets)


def guard(scope, request, token, permission="source_write"):
    """최종 불변 공개/원본 접수 직전에 현재 권한을 다시 확인할 함수를 만든다."""
    def current():
        return access_value(reauthorize(request, scope.tenant, token, permission, scope.profile_id, expected=scope))
    return current


@router.post("/analysis-conversions", status_code=201, response_model=Response,
             responses={200: {"model": Response}}, openapi_extra=body_schema(CreateConversion))
async def conversion(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """개인 PC가 보고한 PDF/OCR/셀 단위 문자를 원본 hash와 연결해 보관한다."""
    return await json_operation(request, tenant, token, CreateConversion, "source_write",
        lambda scope, value: service(scope, request).conversion(
            value.model_dump(exclude={"profile"}), guard(scope, request, token)), created=True)


@router.get("/analysis-conversions/{conversion_id}", response_model=Response)
def read_conversion(conversion_id: Identifier, request: Request, query: Annotated[Profile, Query()], scope=Depends(authorized)):
    """원래 단위 위치·실제 문자/hash를 읽으며 OCR 의미 승인을 추측하지 않는다."""
    return envelope({**service(scope, request).read("conversions", conversion_id, transport=True), "access": access_value(scope)})


@router.post('/analysis-conversion-parts', status_code=201, response_model=Response,
             responses={200: {'model': Response}}, openapi_extra=body_schema(CreateConversionPart))
async def conversion_part(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """부분 보고는 불변 보관만 하며 전체 완료나 새 알림을 게시하지 않는다."""
    return await json_operation(request, tenant, token, CreateConversionPart, 'source_write',
        lambda scope, value: service(scope, request).conversion(
            value.model_dump(exclude={"profile"}), guard(scope, request, token), part=True), created=True)


@router.get('/analysis-conversion-parts/{part_id}', response_model=Response)
def read_conversion_part(part_id: Identifier, request: Request, query: Annotated[Profile, Query()], scope=Depends(authorized)):
    """응답 유실 후 같은 부분 보고를 읽으며 다른 소유자의 부분을 섞지 않는다."""
    return envelope({**service(scope, request).read('conversion_parts', part_id), 'access': access_value(scope)})


@router.post('/analysis-conversions/complete-parts', status_code=201, response_model=Response,
             responses={200: {'model': Response}}, openapi_extra=body_schema(CompleteConversionParts))
async def complete_conversion_parts(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """모든 부분을 대조한 전체 manifest만 한 변환 보고로 확정한다."""
    from core.modules.analysis_plans.conversion_parts import complete
    return await json_operation(request, tenant, token, CompleteConversionParts, 'source_write',
        lambda scope, value: complete(service(scope, request),
            value.model_dump(exclude={"profile"}), guard(scope, request, token)), created=True)
