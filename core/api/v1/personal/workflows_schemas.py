"""결과물 초안과 개인 질문 실행의 엄격한 입력 모델이다.

revision은 '읽었던 내용이 아직 같은가'를 확인하는 지문이다. 사용자/tenant,
실제 저장 성공·사람 승인 여부는 입력으로 받지 않고 서버가 판단한다.
"""

from typing import Annotated, Literal
from pydantic import Field, field_validator, model_validator, model_serializer
from core.api.schemas import Model
from core.modules.personal.web_evidence import public_web_url, web_retrieved_at
from core.modules.personal.question_interaction import validate_clarification
from .schemas import PersonalProfile


class DraftCreate(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    saved_result_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class DraftEdit(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    title: str = Field(min_length=1, max_length=200)
    # 문서 크기 한도는 없다(D-141). 요청 본문 한도는 ingress가 따로 적용한다.
    content: str


class DraftApply(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    document: str = Field(min_length=1, max_length=4096)
    expected_document_revision: str | None = Field(pattern=r"^[0-9a-f]{64}$")
    expected_basis_observation: str = Field(pattern=r"^[0-9a-f]{64}$")
    acknowledge_changed_basis: bool = False


class RunCreate(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    conversation_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    question_turn_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_conversation_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    interaction_contract: Literal["user-input-v1"] | None = None

    @model_serializer(mode="wrap")
    def compatible_payload(self, handler):
        value = handler(self)
        if self.interaction_contract is None:
            value.pop("interaction_contract", None)
        return value


class RunCommand(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_state_revision: str = Field(pattern=r"^[0-9a-f]{64}$")


class RunClaim(RunCommand):
    reclaim: bool = False


class RunHeartbeat(PersonalProfile):
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    run_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_lease_revision: str = Field(pattern=r"^[0-9a-f]{64}$")


class RunProgress(RunCommand):
    run_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    progress: Literal["input_ready", "answering", "blocked", "failed"]
    message: str = Field("", max_length=1000)


class InputRead(PersonalProfile):
    run_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class EvidenceQuery(Model):
    """고정한 근거 안의 제한된 조회만 허용한다. 파일 경로나 도구 이름은 받지 않는다."""
    action: Literal["search", "read", "claims", "history", "judgments", "dialogue", "initial",
                    "topics", "topic_pages", "topic_map", "linked_facts", "pinned_scan"]
    query: str = Field("", max_length=200)
    material_id: str | None = Field(None, pattern=r"^[dow][1-9][0-9]{0,2}$")
    start_line: int = Field(1, ge=1)
    line_count: int = Field(60, ge=1, le=100)
    offset: int = Field(0, ge=0)
    limit: int = Field(10, ge=1, le=20)
    start_character: int = Field(0, ge=0)
    character_count: int = Field(4000, ge=1, le=4000)
    topics: list[Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]{0,79}$")]] | None = Field(None, min_length=1, max_length=8)
    entities: list[Annotated[str, Field(min_length=1, max_length=120)]] | None = Field(None, max_length=40)
    words: list[Annotated[str, Field(min_length=1, max_length=60)]] | None = Field(None, max_length=12)

    @model_serializer(mode="wrap")
    def _omit_unused_lists(self, handler):
        # 요청 지문은 클라이언트가 보낸 본문과 같아야 한다. 모르는 칸을 더하면 이전 앱의 조회가 거절된다.
        value = handler(self)
        for name in ("topics", "entities", "words"):
            if value.get(name) is None:
                value.pop(name, None)
        return value


class RunEvidence(RunCommand):
    run_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    query: EvidenceQuery


class AnswerCitation(Model):
    kind: Literal["document", "source", "claim", "policy", "review", "web"] | None = None
    document: str | None = Field(None, min_length=1, max_length=4096)
    source_revision: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    source_id: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    source_version: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    source_sha256: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    quote: str | None = Field(None, min_length=1, max_length=10000)
    claim_id: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    graph_revision: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    state_revision: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    event_id: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    ledger: Literal["review", "relation"] | None = None
    url: str | None = Field(None, min_length=1, max_length=2048)
    title: str | None = Field(None, min_length=1, max_length=300)
    content_sha256: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")
    retrieved_at: str | None = Field(None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def exact_source(self):
        """원문 인용·기계 주장·전문가 Action log 근거를 다른 종류로 검사한다."""
        web_values = (self.url, self.title, self.content_sha256, self.retrieved_at)
        if self.kind == "review" and self.ledger is None or self.kind != "review" and self.ledger is not None:
            raise ValueError("Only review citations identify their exact review or relation ledger")
        if self.kind == "web":
            if (any(value is None for value in (*web_values, self.quote))
                    or any(value is not None for value in (self.document, self.source_revision,
                        self.source_id, self.source_version, self.source_sha256, self.claim_id,
                        self.graph_revision, self.state_revision, self.event_id))):
                raise ValueError("A web citation needs its exact retained web source and quote")
            public_web_url(self.url)
            web_retrieved_at(self.retrieved_at)
            return self
        if any(value is not None for value in web_values):
            raise ValueError("Only web citations can carry external web metadata")
        if self.kind in {"policy", "review"}:
            if (self.document is None or self.state_revision is None or self.event_id is None
                    or any(value is not None for value in (self.quote, self.claim_id, self.source_id, self.source_version, self.source_sha256))):
                raise ValueError("A policy cites its actual Action log without a fabricated source quote")
        elif self.kind == "claim":
            if (any(value is None for value in (self.document, self.source_revision, self.graph_revision, self.state_revision, self.claim_id, self.quote))
                    or any(value is not None for value in (self.event_id, self.source_id, self.source_version, self.source_sha256))):
                raise ValueError("A machine claim needs its full frozen document/graph/state reference and quote")
        elif self.document is not None:
            if (self.kind not in {None, "document"} or self.source_revision is None or self.quote is None
                    or any(value is not None for value in (self.source_id, self.source_version, self.source_sha256, self.claim_id, self.graph_revision, self.state_revision, self.event_id))):
                raise ValueError("Select one exact document citation")
        elif (self.kind not in {None, "source"} or self.quote is None or self.source_revision is not None
                or any(value is not None for value in (self.claim_id, self.graph_revision, self.state_revision, self.event_id))
                or any(value is None for value in (self.source_id, self.source_version, self.source_sha256))):
            raise ValueError("Select one exact original citation")
        return self

    @model_serializer(mode="wrap")
    def serialize(self, handler):
        """구 인용에 새 null 필드를 더해 같은 요청의 지문을 바꾸지 않는다."""
        value = handler(self)
        for key in ("url", "title", "content_sha256", "retrieved_at"):
            if value[key] is None:
                value.pop(key)
        if self.ledger is None:
            value.pop("ledger", None)
        return value


class AnswerExecution(Model):
    provider: str = Field(min_length=1, max_length=100)
    cli_version: str = Field(min_length=1, max_length=256)
    requested_model: str | None = Field(None, max_length=256)
    reported_model: str | None = Field(None, max_length=256)
    input_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    prompt_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    output_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class ClarificationOptionDetail(Model):
    option: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=400)
    recommended: bool = Field(strict=True)


class Clarification(Model):
    options: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(max_length=3)
    option_details: list[ClarificationOptionDetail] | None = Field(None, max_length=3)

    @model_serializer(mode="wrap")
    def compatible_payload(self, handler):
        """선택지 설명이 없으면 기존 질문 제출과 같은 요청 지문을 유지한다."""
        value = handler(self)
        if self.option_details is None:
            value.pop("option_details", None)
        return value


class CitationUse(Model):
    """본문 인용 번호 한 곳과 AI가 옮겨 적은 구절. 대조 결과는 서버가 다시 계산한다."""
    citation: int = Field(ge=1, le=100, strict=True)
    at: int = Field(ge=0, le=65536, strict=True)
    excerpt: str | None = Field(None, min_length=1, max_length=1000)
    match: Literal["verified", "not_found", "no_excerpt", "unparsed", "no_quote"]


class AnswerSupport(Model):
    """AI가 스스로 밝힌 근거 충분 정도(D-180). 의미 검증이 아니다."""
    level: Literal["full", "partial", "none"]
    gaps: list[str] = Field(default_factory=list, max_length=5)

    @field_validator("gaps")
    @classmethod
    def gap_text(cls, value):
        if any(not item.strip() or len(item) > 300 for item in value):
            raise ValueError("Support gaps must be 1-300 characters")
        return value


class RunAnswer(RunCommand):
    run_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    expected_conversation_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    content: str = Field(min_length=1, max_length=65536)
    citations: list[AnswerCitation] = Field(default_factory=list, max_length=100)
    execution: AnswerExecution
    evidence_ids: list[str] | None = Field(None, max_length=100)
    clarification: Clarification | None = None
    citation_uses: list[CitationUse] | None = Field(None, max_length=1024)
    support: AnswerSupport | None = None

    @model_validator(mode="after")
    def clarification_content(self):
        if self.clarification is not None:
            validate_clarification(self.content, self.clarification.model_dump())
        return self

    @model_serializer(mode="wrap")
    def serialize(self, handler):
        """새 근거 읽기 계약을 쓰지 않은 옛 제출의 요청 지문을 유지한다."""
        value = handler(self)
        if self.evidence_ids is None:
            value.pop("evidence_ids", None)
        if self.clarification is None:
            value.pop("clarification", None)
        if self.citation_uses is None:
            value.pop("citation_uses", None)
        if self.support is None:
            value.pop("support", None)
        return value
