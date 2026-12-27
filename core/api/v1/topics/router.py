"""개인 PC의 AI가 쓴 주제별 위키를 읽고 저장하는 API다."""

from datetime import datetime, timezone
from typing import Annotated
from fastapi import APIRouter, Depends, Request
from pydantic import JsonValue

from core.api.dependencies import access_value, authorized, credential, envelope, masked_envelope
from core.api.operations import body_schema, commit_guard, json_operation
from core.api.schemas import Envelope
from core.modules.topics.store import TopicStore
from .schemas import AnswerNames, PublishTopics

router = APIRouter(tags=["topics"])
Response = Envelope[dict[str, JsonValue]]


@router.get("/topic-wiki", response_model=Response)
def read_topics(scope=Depends(authorized)):
    """현재 추출 글과 맞는 주제·사실·용어만 읽는다. 뺀 사실 수와 바뀐 문서를 함께 알린다."""
    return masked_envelope({**TopicStore(scope.store).read(), "access": access_value(scope)})


@router.get("/topic-wiki/basis", response_model=Response)
def read_basis(scope=Depends(authorized)):
    """위키를 다시 쓰는 개인 PC만 쓴다. 저장된 그대로여서 답변 근거로 쓰면 안 된다."""
    return envelope({**TopicStore(scope.store).basis(), "access": access_value(scope)})


@router.put("/topic-wiki", response_model=Response, openapi_extra=body_schema(PublishTopics))
async def publish_topics(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """모든 근거를 다시 대조한 뒤 위키 전체를 새 판본으로 바꾸고 이전 판본을 보존한다."""
    return await json_operation(request, tenant, token, PublishTopics, "write",
        lambda scope, value: TopicStore(scope.store).publish(value.wiki.model_dump(), value.expected_revision,
            actor=scope.user_id, saved_at=datetime.now(timezone.utc).isoformat(),
            authorize=commit_guard(request, tenant, token, "write", scope)))


@router.get("/topic-wiki/names", response_model=Response)
def read_names(scope=Depends(authorized)):
    """같은 것인지 문서에 적혀 있지 않은 두 이름과 사람이 정한 답을 읽는다."""
    return masked_envelope({**TopicStore(scope.store).names(scope.user_id), "access": access_value(scope)})


@router.post("/topic-wiki/names", response_model=Response, openapi_extra=body_schema(AnswerNames))
async def answer_names(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """두 이름이 같은지 사람의 답을 남기거나 자기 답을 되돌린다. 위키 본문은 바꾸지 않는다."""
    return await json_operation(request, tenant, token, AnswerNames, "write",
        lambda scope, value: TopicStore(scope.store).answer_names(value.names, value.answer, value.note,
            actor=scope.user_id, saved_at=datetime.now(timezone.utc).isoformat(),
            authorize=commit_guard(request, tenant, token, "write", scope)))
