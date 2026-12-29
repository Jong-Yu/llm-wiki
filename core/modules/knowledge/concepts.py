"""개념 발견·선택 조회의 공용 서비스. 상태와 공개 계약을 소유하고 책임별 함수에 위임한다."""

# ConceptStore는 문자열 찾기(find)와 명시 대상을 고른 상세 조회(query)의 입구다.
# 발견 목록의 target_ref를 골라 다시 조회하며, 같은 단어만으로 문서 사이 개체/판단을 하나로 합치지 않는다.

from core.modules.knowledge.schema import ConceptValidationError
from core.modules.correspondences.store import CorrespondenceStore
from core.modules.correspondences.contracts import CorrespondenceValidationError
from core.modules.reviews.store import ReviewStore
from core.modules.reviews.contracts import ReviewValidationError
from copy import deepcopy
from . import discovery
from . import projections
from . import queries
from . import references
from . import schema


class ConceptStore:
    """여러 원장과 원문을 명시 범위에서 조합하는 조회 서비스이며 별도 개념 저장소가 아니다."""

    def __init__(self, wiki_store, actor=None):
        self.store = wiki_store
        self.actor = deepcopy(actor or {"user_id": "reader", "tenant": "isolated", "profile_id": "all", "domain": None, "viewpoint": None, "policy_revision": "0" * 64})
        self.reviews = ReviewStore(wiki_store)
        self.correspondences = CorrespondenceStore(wiki_store, self.actor)

    def _capture(self, mode, application_context, as_of, profile):
        # 한 요청이 공유할 캡처 객체를 만든다. 다른 요청의 캐시나 관점 상태를 이 서비스에 남기지 않는다.
        from core.modules.knowledge.capture import ConceptCapture
        actor = deepcopy(self.actor)
        if profile is not None:
            if not isinstance(profile, dict) or not set(profile) <= {"profile_id", "domain", "viewpoint"}:
                raise ConceptValidationError("profile must be a selected profile definition")
            actor.update(profile)
        try:
            owner = self.correspondences if actor == self.actor else CorrespondenceStore(self.store, actor)
            return ConceptCapture(self.store, reviews=self.reviews, correspondences=owner, actor=actor, mode=mode,
                                  application_context=application_context, as_of=as_of)
        except (CorrespondenceValidationError, ReviewValidationError) as error:
            raise ConceptValidationError(str(error)) from error

    def _arguments(self, documents, limit, include_history=None):
        paths = schema.documents(documents, self.store)
        if type(limit) is not int or not 1 <= limit <= 100:
            raise ConceptValidationError("limit must be an integer from 1 to 100")
        if include_history is not None and type(include_history) is not bool:
            raise ConceptValidationError("include_history must be boolean")
        return paths

    # 실제 구현은 책임별 모듈의 함수다. 첫 인자로 이 서비스를 받지 않는 함수만 staticmethod로 연결한다.
    _tokens = staticmethod(references._tokens)
    _base_ref = references._base_ref
    _claim_ref = references._claim_ref
    _origin = staticmethod(references._origin)
    _policy_status = staticmethod(references._policy_status)
    _claim_provenance = staticmethod(references._claim_provenance)
    _match = staticmethod(references._match)
    _anchor_status = staticmethod(references._anchor_status)
    _resolve = references._resolve
    _graph_ref_status = references._graph_ref_status
    _endpoint_matches = references._endpoint_matches
    _document_matches = discovery._document_matches
    _correspondence_matches = discovery._correspondence_matches
    _document_projection = projections._document_projection
    _correspondence_projection = staticmethod(projections._correspondence_projection)
    _contexts = projections._contexts
    _finish = projections._finish

    # 문자열과 명시 범위에서 발견 목록을 만들고(find), 고른 target을 현재 자료에 대조한다(query).
    find = discovery.find
    query = queries.query

    def explore_search(self, text="", *, kind="all", document=None, concept_type=None, cursor=None, limit=20):
        from .ontology_exploration import explore_search
        return explore_search(self, text, kind=kind, document=document, concept_type=concept_type,
                              cursor=cursor, limit=limit)

    def explore_types(self, *, document=None):
        from .ontology_exploration import explore_types
        return explore_types(self, document=document)

    def explore_neighbors(self, document, entity_id, expected_state_revision, *, cursor=None, limit=20, depth=1):
        from .ontology_exploration import explore_neighbors
        return explore_neighbors(self, document, entity_id, expected_state_revision, cursor=cursor, limit=limit,
                                 depth=depth)

    def glossary(self, document, entity_id, expected_state_revision, *, limit=10):
        from .glossary import glossary
        return glossary(self, document, entity_id, expected_state_revision, limit=limit)
