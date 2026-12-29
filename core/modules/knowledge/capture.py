"""한 요청의 공유 캡처 상태를 소유한다. 호출자가 보유한 tenant 잠금을 재획득하지 않는다."""

# ConceptCapture는 한 요청에서 읽은 바이트·실패·근거 목록·남은 예산을 공유하는 객체다.
# 여러 경로가 같은 파일을 참조해도 같은 요청 안에서는 같은 관측을 사용한다. 다음 요청에는 이 가변 상태를 넘기지 않는다.

from core.modules.correspondences.store import CorrespondenceStore
from core.modules.reviews.store import ReviewStore
from core.modules.reviews.values import _actor
from . import capture_correspondences
from . import capture_documents
from . import capture_io
from . import capture_scan
from . import contracts
from datetime import datetime
from copy import deepcopy
from core.modules.correspondences.schema import instant
from datetime import timezone


class ConceptCapture:
    """All methods require the caller's WikiStore lock to remain held.

    This class does not acquire/release locks. ``full=False`` reads only source
    and history, so unrelated graph/review errors cannot poison source anchors.
    """

    def __init__(self, wiki, reviews=None, correspondences=None, *, actor=None,
                 mode="query", application_context=None, as_of=None):
        # self는 이번 요청의 캡처 객체다. 캐시·오류·남은 용량을 새로 만들고 같은 tenant의 협력 Store인지 확인한다.
        if actor is None and correspondences is not None:
            actor = correspondences.actor
        if actor is None:
            actor = {"user_id": "reader", "tenant": "local", "profile_id": "default",
                     "domain": None, "viewpoint": None, "policy_revision": "0" * 64}
        _actor(actor)
        if mode not in {"query", "find"}:
            raise ValueError("capture mode must be query or find")
        self.store = wiki
        self.actor = deepcopy(actor)
        self.reviews = reviews or ReviewStore(wiki)
        self.ontology = self.reviews.ontology
        self.correspondences = correspondences or CorrespondenceStore(wiki, actor)
        if self.reviews.store.data_dir != wiki.data_dir or self.correspondences.store.data_dir != wiki.data_dir:
            raise ValueError("capture components must belong to the selected tenant store")
        if self.correspondences.actor != self.actor:
            raise ValueError("capture correspondence actor must match the authorized actor")
        self.mode = mode
        self.application_context = self.correspondences._application_context(application_context)
        self.at = datetime.now(timezone.utc) if as_of is None else instant(as_of, "as_of")
        self.evaluated_at = self.at.isoformat()
        self.limits = {"capture_bytes": contracts.MAX_CAPTURE_BYTES,
                       "documents": contracts.MAX_QUERY_DOCUMENTS if mode == "query" else contracts.MAX_FIND_DOCUMENTS,
                       "correspondences": contracts.MAX_QUERY_CORRESPONDENCES if mode == "query" else contracts.MAX_FIND_CORRESPONDENCES,
                       "entries": contracts.MAX_SCAN_ENTRIES, "history_entries": contracts.MAX_HISTORY_ENTRIES}
        self.remaining = [self.limits["capture_bytes"]]
        self.raw = {}
        self.errors = {}
        self._rows = {}
        self._documents = set()
        self._unresolved_review_files = set()
        self._correspondence_ids = set()
        self._history = {}
        self._parsed_reviews = {}
        self._parsed_correspondences = {}
        self.skipped = []
        self.truncated = False
        self.scanned_entries = 0
        self.history_entries = 0

    @property
    def captured_bytes(self):
        return self.limits["capture_bytes"] - self.remaining[0]

    @property
    def manifest(self):
        return [deepcopy(self._rows[key]) for key in sorted(self._rows)]

    @property
    def complete(self):
        return not self.skipped and not self.truncated

    @property
    def coverage(self):
        # 얼마나 읽었고 어디까지 완전한지 집계한다. 문서 수가 있다는 사실만으로 내용/판단을 모두 확보한 것은 아니다.
        return {"mode": self.mode, "documents": len(self._documents) + len(self._unresolved_review_files),
                "correspondences": len(self._correspondence_ids),
                "captured_bytes": self.captured_bytes, "scanned_entries": self.scanned_entries,
                "history_entries": self.history_entries, "limits": deepcopy(self.limits),
                "complete": self.complete}

    # 실제 구현은 책임별 모듈의 함수다. 같은 캡처 객체를 첫 인자로 받아 바이트·오류 캐시와 예산을 공유한다.
    _touch = capture_io._touch
    _skip = capture_io._skip
    _reserve = capture_io._reserve
    _path = capture_io._path
    _read = capture_io._read
    _validated_error = capture_io._validated_error
    _history_capture = capture_io._history_capture
    _component = capture_io._component
    document = capture_documents.document
    _dependency_document = capture_documents._dependency_document
    _ledger = capture_correspondences._ledger
    correspondence = capture_correspondences.correspondence
    _entries = capture_scan._entries
    scan_documents = capture_scan.scan_documents
    scan_correspondences = capture_scan.scan_correspondences
