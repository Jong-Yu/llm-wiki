# 원시 기계 그래프와 현재 검토 판단을 함께 읽어 사용 가능한 지식으로 반환한다.
# 선택한 profile의 관점은 조회 정렬/선택 기준이며 tenant 자료 접근 권한을 대신하지 않는다.

from typing import Annotated
from fastapi import APIRouter, Depends, Query, Request
from pydantic import JsonValue
from core.api.dependencies import authorized, access_value, masked_envelope, credential, scope_key
from core.api.operations import json_operation, body_schema
from core.api.schemas import Envelope
from core.modules.access.policy import AccessScope
from core.modules.documents.search import search_documents
from core.modules.documents.listing import _error_code
from core.modules.ontology.store import OntologyStore
from core.modules.knowledge.concepts import ConceptStore
from core.modules.knowledge.catalogue import search_catalogue
from core.modules.knowledge.impact import ImpactStore
from core.modules.knowledge.aggregation import review_queue, history_query, prepare_question
from core.modules.knowledge.todo import todo_query
from core.modules.knowledge.news import NewsStore
from core.modules.notifications.store import NotificationStore
from core.modules.ontology.status import graph_status
from core.modules.reviews.projection import focus_claim
from core.modules.reviews.store import ReviewStore
from core.modules.sources.store import SourceStore
from .schemas import (
    DocumentKnowledge, DocumentKnowledgeQuery, KnowledgeQuery, SearchQuery, ConnectionsQuery,
    ContextRequest, FindRequest, ConceptRequest, ImpactRequest,
    ReviewQueueRequest, HistoryRequest, QuestionContextRequest, TodoRequest,
    NewsRequest, NewsSeen, NewsDismiss,
)
from .exploration_schemas import (
    OntologySearchRequest, OntologyNeighborsRequest, OntologyTypesRequest, OntologyTypesPage,
    OntologySearchPage, OntologyNeighborPage,
)
from .glossary_schemas import GlossaryRequest, GlossaryCard

router = APIRouter(tags=["knowledge"])


# 전체 조회에는 focus_claim_id를 넣지 않아 기존 응답과 MCP 조회의 모양이 같다.
@router.get("/documents/knowledge", response_model=Envelope[DocumentKnowledge], response_model_exclude_unset=True)
def knowledge(query: Annotated[DocumentKnowledgeQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """전체 원장과 현재 관점의 유효 지식·보류 상태·출처를 함께 읽는다. claim_id를 주면 검증 뒤 그 주장만 보낸다."""
    value = ReviewStore(scope.store).query(query.document, domain=scope.domain, viewpoint=scope.viewpoint)
    if query.claim_id is not None:
        value = focus_claim(value, query.claim_id)
    return masked_envelope({**value, "access": access_value(scope)})


@router.get("/documents/search", response_model=Envelope[dict[str, JsonValue]])
def search(query: Annotated[SearchQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """허용 저장소에서 원문 문자열을 찾고 읽지 못한 항목·탐색 한도를 그대로 알린다."""
    if query.group_sources:
        value = search_catalogue(scope.store, query.query, query.limit, scope_key=scope_key(scope),
                                 include_status=query.include_status)
        return masked_envelope({**_with_status(scope.store, value, query.include_status), "access": access_value(scope)})
    value = search_documents(scope.store, query.query, query.limit, read_error_code=_error_code)
    # 목록에는 아직 위키로 변환되지 않은 등록 원본도 보이므로 제목 검색 결과를 따로 덧붙인다.
    sources = SourceStore(scope.store).search_titles(query.query, query.limit)
    return masked_envelope({**_with_status(scope.store, value, query.include_status), "sources": sources, "access": access_value(scope)})


def _with_status(store, value, include_status):
    """찾은 판본 기준의 추출 상태를 붙인다. 앱이 문서마다 지식을 따로 묻지 않게 한다."""
    if not include_status:
        return value
    return {**value, "matches": [{**match, "graph_status": graph_status(store, match["document"], match["revision"])}
                                 for match in value["matches"]]}


@router.get("/documents/ontology", response_model=Envelope[dict[str, JsonValue]])
def ontology(query: Annotated[KnowledgeQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """현재 원문과 대조한 기계층을 읽는다. 전문가 판단은 knowledge API에서 별도로 읽는다."""
    value = OntologyStore(scope.store).query(query.document, domain=scope.domain, viewpoint=scope.viewpoint)
    return masked_envelope({**value, "access": access_value(scope)})


@router.get("/documents/connections", response_model=Envelope[dict[str, JsonValue]])
def connections(query: Annotated[ConnectionsQuery, Query()], scope: Annotated[AccessScope, Depends(authorized)]):
    """명시 링크와 이름·유형이 같은 미확정 후보를 합치지 않고 반환한다."""
    value = OntologyStore(scope.store).connections(query.document, query.limit)
    return masked_envelope({**value, "access": access_value(scope)})


@router.post("/knowledge/context/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(ContextRequest))
async def context(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """선택 문서의 전체 원문·기계 그래프를 읽으며 다른 관점의 조건도 보존한다."""
    return await json_operation(request, tenant, token, ContextRequest, "read",
        lambda scope, body: OntologyStore(scope.store).context(body.documents, domain=scope.domain, viewpoint=scope.viewpoint))


def _concept(scope, body, method):
    """기존 개념 서비스에 서버가 확인한 관점과 엄격한 입력만 전달한다."""
    arguments = body.model_dump(exclude={"profile"})
    return getattr(ConceptStore(scope.store, actor=access_value(scope)), method)(
        **arguments, tenant=scope.tenant, policy_revision=scope.policy_revision,
        profile={"profile_id": scope.profile_id, "domain": scope.domain, "viewpoint": scope.viewpoint})


@router.post("/concepts/find", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(FindRequest))
async def find(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """문자열로 버전이 있는 개념 후보를 발견하며 동일 개체로 확정하지 않는다."""
    return await json_operation(request, tenant, token, FindRequest, "read", lambda scope, body: _concept(scope, body, "find"))


@router.post("/concepts/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(ConceptRequest))
async def concept(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """명시한 target_ref의 현재 판단·출처·범위를 기존 개념 서비스에서 함께 읽는다."""
    return await json_operation(request, tenant, token, ConceptRequest, "read", lambda scope, body: _concept(scope, body, "query"))


@router.post("/ontology/search", response_model=Envelope[OntologySearchPage], openapi_extra=body_schema(OntologySearchRequest))
async def ontology_search(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """현재 허용 공간의 검색·최근 항목을 전체 문서 지식과 구분한 페이지로 읽는다."""
    return await json_operation(request, tenant, token, OntologySearchRequest, "read", lambda scope, body:
        ConceptStore(scope.store, actor=access_value(scope)).explore_search(**body.model_dump(exclude={"profile"})))


@router.post("/ontology/types", response_model=Envelope[OntologyTypesPage], openapi_extra=body_schema(OntologyTypesRequest))
async def ontology_types(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """유형 트리용으로 허용 공간(또는 한 문서)의 개념 수를 유형 9가지별로 센다."""
    return await json_operation(request, tenant, token, OntologyTypesRequest, "read", lambda scope, body:
        ConceptStore(scope.store, actor=access_value(scope)).explore_types(document=body.document))


@router.post("/ontology/neighbors", response_model=Envelope[OntologyNeighborPage], openapi_extra=body_schema(OntologyNeighborsRequest))
async def ontology_neighbors(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """선택 판본의 직접 관계만 페이지로 읽으며 속성·상세 인용은 전체 조회에 남긴다."""
    return await json_operation(request, tenant, token, OntologyNeighborsRequest, "read", lambda scope, body:
        ConceptStore(scope.store, actor=access_value(scope)).explore_neighbors(**body.model_dump(exclude={"profile"})))


@router.post("/ontology/glossary", response_model=Envelope[GlossaryCard], openapi_extra=body_schema(GlossaryRequest))
async def ontology_glossary(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """선택한 현재 개체의 원문 문맥·속성·관계를 저장 없이 묶는다."""
    return await json_operation(request, tenant, token, GlossaryRequest, "read", lambda scope, body:
        ConceptStore(scope.store, actor=access_value(scope)).glossary(**body.model_dump(exclude={"profile"})))


@router.post("/documents/impact/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(ImpactRequest))
async def impact(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """기준 네 판본과 현재 직접 영향을 비교한다. 저장·재추출은 실행하지 않는다."""
    return await json_operation(request, tenant, token, ImpactRequest, "read", lambda scope, body:
        ImpactStore(scope.store).query(body.document, body.limit,
            baseline=body.baseline.model_dump() if body.baseline is not None else None,
            domain=scope.domain, viewpoint=scope.viewpoint))


@router.post("/review-queue/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(ReviewQueueRequest))
async def queue(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """명시 문서·대응의 근거 부족 후보/보류/옛 기준 항목만 페이지로 모은다."""
    return await json_operation(request, tenant, token, ReviewQueueRequest, "read", lambda scope, body:
        review_queue(scope.store, access_value(scope), **body.model_dump(exclude={"profile"})))


@router.post("/todo/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(TodoRequest))
async def todo(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """관계 판단·추출 상태와 본인의 내용 확인을 한 목록으로 거르고 종류별 개수를 함께 준다."""
    return await json_operation(request, tenant, token, TodoRequest, "read", lambda scope, body:
        todo_query(scope.store, access_value(scope),
            NotificationStore(scope.store, access_value(scope), rulesets=request.app.state.rulesets),
            **body.model_dump(exclude={"profile"})))


@router.post("/news/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(NewsRequest))
async def news(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """최근 7일 안에 다른 사람이 저장한 문서와 관계 추출 요약을 사람마다 모은다. 원래 기록은 읽기만 한다."""
    return await json_operation(request, tenant, token, NewsRequest, "read", lambda scope, body:
        NewsStore(scope.store, access_value(scope)).query(limit=body.limit))


@router.post("/news/seen", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(NewsSeen))
async def news_seen(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """지금까지의 소식을 이 사람만 읽음으로 둔다."""
    return await json_operation(request, tenant, token, NewsSeen, "read", lambda scope, body:
        NewsStore(scope.store, access_value(scope)).mark_seen())


@router.post("/news/dismiss", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(NewsDismiss))
async def news_dismiss(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """고른 소식을 이 사람의 목록에서만 뺀다."""
    return await json_operation(request, tenant, token, NewsDismiss, "read", lambda scope, body:
        NewsStore(scope.store, access_value(scope)).dismiss(body.keys))


@router.post("/history/query", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(HistoryRequest))
async def history(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """원문 보관·검토·정책·대응·본인 작업 이력을 출처 종류를 유지해 모은다."""
    return await json_operation(request, tenant, token, HistoryRequest, "read", lambda scope, body:
        history_query(scope.store, access_value(scope), **body.model_dump(exclude={"profile"})))


@router.post("/question-context/prepare", response_model=Envelope[dict[str, JsonValue]], openapi_extra=body_schema(QuestionContextRequest))
async def question_context(request: Request, tenant: str, token: Annotated[str, Depends(credential)]):
    """질문 근거의 현재 판본을 고정해 반환한다. AI 실행·영구 snapshot 저장은 하지 않는다."""
    def operation(scope, body):
        basis = prepare_question(scope.store, access_value(scope), **body.model_dump(exclude={"profile", "mode"}))
        if body.mode == "on_demand":
            from core.modules.personal.question_basis import describe_basis
            return {**describe_basis(basis), "kind": "question_context", "mode": "on_demand",
                    "read_only": True, "persisted": False, "ai_executed": False}
        return basis
    return await json_operation(request, tenant, token, QuestionContextRequest, "read", operation)
