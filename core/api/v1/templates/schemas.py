"""템플릿의 메타 입력과 명시 판본 조회 조건을 제한한다."""

from typing import Annotated
from pydantic import Field
from core.api.schemas import Model

Identifier = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
Revision = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class TemplateProfile(Model):
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class TemplateList(TemplateProfile):
    search: str = Field("", max_length=200)


class TemplateCreate(TemplateProfile):
    request_id: Identifier
    name: str = Field(min_length=1, max_length=200)
    instructions: str = Field(max_length=12000)
    # 갤러리용: 분류(한 줄), 예시 질문(JSON 문자열 배열). 수정 때 빼면 이전 값을 둔다.
    category: str | None = Field(None, max_length=40)
    example_questions: str | None = Field(None, max_length=4000)


class TemplateUpdate(TemplateCreate):
    expected_revision: Revision


class TemplateArchive(TemplateProfile):
    request_id: Identifier
    expected_revision: Revision


class TemplateStar(TemplateProfile):
    starred: bool


class TemplateRender(TemplateProfile):
    content: str = Field(min_length=1, max_length=65536)
    # 이 결과를 만든 대화 이름(시안 TP-06 ‘최근 쓴 대화’). 없으면 남기지 않는다.
    conversation: str | None = Field(None, max_length=200)
