"""업무 결과·오류를 MCP의 텍스트와 구조화 응답으로 동일하게 포장한다."""

# 여러 도구가 이 파일을 함께 써서 성공/오류 형식을 맞춘다.
# 업무 함수가 저장을 마쳤는지와 임시 파일 정리 경고는 별개이며, 이 계층은 저장을 재실행하지 않는다.
import json
import logging
from pathlib import Path
from typing import Callable

from mcp.types import CallToolResult, TextContent

from core.common.cleanup import cleanup_details
from core.common.sensitive import mask_value
from core.modules.knowledge.schema import ConceptLimitError, ConceptValidationError
from core.modules.correspondences.contracts import (
    CorrespondenceConflictError, CorrespondenceCorruptError, CorrespondenceLimitError,
    CorrespondenceValidationError,
)
from core.mcp.schemas import CONCEPT_TOOLS, CORRESPONDENCE_TOOLS
from core.modules.ontology.errors import OntologyCorruptError, OntologyValidationError
from core.modules.reviews.contracts import (
    ReviewConflictError, ReviewCorruptError, ReviewLimitError, ReviewValidationError,
)
from core.modules.documents.listing import CatalogChangedError, InvalidCursorError
from core.modules.documents.store import DocumentTooLargeError, RevisionConflictError, StorageBusyError, WikiStore
from core.modules.documents.changes import AuthorshipCorruptError
from core.modules.analysis_jobs.contracts import JobConflictError, JobCorruptError, JobLimitError, JobValidationError
from core.modules.sources.validation import cleanup_failures as validate_serialized_cleanup
from core.modules.extraction_rules.contracts import RulesetError
from core.modules.analysis_inputs.contracts import InputConflictError, InputCorruptError, InputLimitError, InputValidationError
from core.modules.analysis_results.contracts import ResultError


logger = logging.getLogger(__name__)


def _relative_path(store: WikiStore, path: Path) -> str:
    # 사용자에게 서버의 절대 경로 대신 자료 루트 안의 상대 경로만 돌려준다.
    return path.relative_to(store.data_dir).as_posix()


def _cleanup_details(store: WikiStore, failures) -> list[dict]:
    # 이미 dict로 바뀐 경고와 저장 함수가 준 경고 객체를 같은 응답 형태로 맞춘다.
    # 업무 저장과 MCP 오류 응답이 같은 경고 형식을 사용하도록 한 곳에서 변환한다.
    if failures and all(isinstance(item, dict) for item in failures):
        value = list(failures)
        validate_serialized_cleanup(value)
        return value
    return cleanup_details(store.data_dir, failures)


def _result(payload: dict) -> CallToolResult:
    # 텍스트 응답만 읽는 클라이언트와 JSON 객체를 읽는 클라이언트에 같은 내용을 제공한다.
    # Text-only and structured-output clients see the same result.
    # 가리기 전에 등록한 자료도 비밀번호·키·주민등록번호 값은 내보내지 않는다(D-211).
    payload = mask_value(payload)
    return CallToolResult(
        content=[TextContent(type="text", text=json.dumps(payload, ensure_ascii=False))],
        structured_content=payload,
        is_error=not payload["ok"],
    )


# (예외, 오류 코드, 안내, 함께 줄 값). 위에서부터 처음 맞는 줄을 쓰므로 자식 예외를 부모인 ValueError 등보다 먼저 둔다.
# 오류 코드·안내가 None이면 예외가 가진 code·메시지를 쓴다. 함께 줄 값은 {응답 이름: 예외 속성 이름}이다.
_STATE = {"expected_state_revision": "expected_revision", "current_state_revision": "current_revision"}
_SIZE = {"limit_bytes": "limit_bytes", "observed_bytes": "observed_bytes"}
_ERRORS = (
    (InvalidCursorError, "invalid_cursor", "Cursor does not match the selected scope.", {}),
    (RulesetError, None, "The published ruleset is not usable; inspect its configuration, permission and revision.", {}),
    (InputConflictError, None, "The fixed input basis changed; reconcile it before preparing or submitting again.", "details"),
    (InputCorruptError, "input_corrupt", "The fixed input record is inconsistent; existing records are preserved.", {}),
    (InputLimitError, "input_limit", "A fixed input or extraction limit was reached; existing records are preserved.", {}),
    (InputValidationError, "invalid_input", "Check the stage, fixed input references and selected scope.", {}),
    (JobConflictError, None, "Read the current job and reconcile its source, run and lease basis.", "details"),
    (JobCorruptError, "job_corrupt", "The job record is inconsistent; existing records are preserved.", {}),
    (JobLimitError, "job_limit", "A job or metadata limit was reached; existing records are preserved.", {}),
    (JobValidationError, "invalid_job", "Check the analysis-job arguments and reported status.", {}),
    (ConceptLimitError, "concept_limit", "A concept-query budget was exceeded; narrow the requested scope. Existing records are preserved.", {}),
    (ConceptValidationError, "invalid_argument", None, {}),
    (CorrespondenceConflictError, "conflict", "Read correspondence query/prepare and reconcile all changed evidence and decisions; do not just replace the state revision.",
     {"correspondence_id": "document", **_STATE}),
    (CorrespondenceCorruptError, "correspondence_corrupt", "Correspondence history is invalid; preserve it and inspect before retrying.", {}),
    (CorrespondenceLimitError, "correspondence_limit", "A correspondence, dependency or response limit was reached; existing records are preserved.", {}),
    (CorrespondenceValidationError, "invalid_correspondence", None, {}),
    (ReviewConflictError, "conflict", "Read ontology_review_query and reconcile the source, graph and review changes; do not just replace the state revision.",
     {"document": "document", **_STATE}),
    (ReviewCorruptError, "review_corrupt", "Review history is invalid; preserve it and inspect before retrying.", {}),
    (ReviewLimitError, "review_limit", "A review or source-history limit was reached; existing records are preserved.", {}),
    (ReviewValidationError, "invalid_review", None, {}),
    (OntologyCorruptError, "ontology_corrupt", "The derived ontology is invalid. Inspect it before regenerating.", {}),
    (OntologyValidationError, "invalid_ontology", None, {}),
    (RevisionConflictError, "conflict", "Read the latest document and reconcile changes; do not just replace the revision.",
     {"document": "document", "expected_revision": "expected_revision", "current_revision": "current_revision"}),
    (DocumentTooLargeError, "document_too_large", "The document exceeds the UTF-8 byte limit; it has not been truncated.", _SIZE),
    (UnicodeError, "invalid_encoding", "Document content must be valid UTF-8 text.", {}),
    (AuthorshipCorruptError, "authorship_corrupt", "The preserved authorship journal is inconsistent; inspect it before writing.", {}),
    ((ValueError, TypeError), "invalid_argument",
     "Check the arguments: use a relative .md document path without symlinks and a nonblank search query.", {}),
)
# 도구마다 찾지 못한 대상이 다르다. 여기 없는 도구에서 파일이 없으면 저장 오류로 본다.
_NOT_FOUND = {name: message for message, names in (
    ("The selected job or input is not available.", (
        "analysis_job_input_prepare", "analysis_job_input_read", "source_extraction_submit",
        "analysis_job_wiki_write", "analysis_job_ontology_generate", "analysis_job_result_query")),
    ("The requested job is not available to this user.", (
        "source_read", "analysis_job_query", "analysis_job_claim", "analysis_job_update",
        "analysis_job_list", "analysis_job_cancel", "analysis_job_heartbeat")),
    ("The requested document does not exist.", (
        *CONCEPT_TOOLS, "read", "ontology_generate", "ontology_query", "ontology_connections", "ontology_context",
        "ontology_review_query", "ontology_review", "ontology_review_undo", "ontology_policy", "ontology_policy_undo",
        "ontology_impact")),
    ("The requested correspondence or document does not exist.", CORRESPONDENCE_TOOLS),
    ("The selected document, preserved version or request is not available in this scope.", (
        "wiki_list", "wiki_versions", "wiki_version_read", "wiki_restore", "knowledge_context_prepare",
        "ontology_review_queue", "wiki_history_query", "ontology_glossary_query", "ontology_relation_create",
        "ontology_relation_undo", "ontology_relation_request")),
) for name in names}


def _error_details(error: Exception, operation: str) -> dict:
    """예외의 종류를 고정 오류 코드와 안내로 바꾼다."""
    if isinstance(error, CatalogChangedError):
        return {"retryable": False, "code": "catalog_changed", "requires_refresh": True,
                "message": "Listing basis changed; restart from the first page."}
    if isinstance(error, ResultError):
        return {"retryable": error.code == "storage_busy", **error.details, "code": error.code,
                "message": "The analysis result could not be accepted or confirmed; inspect its retained report and receipt before retrying."}
    if isinstance(error, StorageBusyError):
        return {"retryable": True, "code": "storage_busy", "timeout_seconds": error.timeout_seconds,
                "message": "The writer lock is busy. Retry later with the same submitted revision tokens."}
    if isinstance(error, FileNotFoundError):
        message = _NOT_FOUND.get(operation, _NOT_FOUND["read"] if operation.startswith("ontology_cleanup_") else None)
        if message is not None:
            return {"retryable": False, "code": "not_found", "message": message}
    row = next((row for row in _ERRORS if isinstance(error, row[0])), None)
    if row is None:
        return {"retryable": False, "code": "storage_error", "message": "Storage operation failed. Inspect the cause before retrying.",
                "error_type": type(error).__name__, "errno": getattr(error, "errno", None)}
    kind, code, message, fields = row
    if kind is ReviewValidationError and operation.startswith(("ontology_cleanup_", "ontology_relation_")):
        code = "invalid_argument"
    details = {"retryable": False, "code": code or error.code, "message": message or str(error),
               **(error.details if fields == "details" else {name: getattr(error, source) for name, source in fields.items()})}
    if kind is CorrespondenceConflictError and getattr(error, "components", None):
        details["components"] = error.components
    return details


def _invoke(store: WikiStore, operation: str, action: Callable[[], dict], *, response_mode="full") -> CallToolResult:
    # action은 아직 실행하지 않은 업무 함수다. 여기서 한 번 호출하고 공통 응답으로 감싼다.
    # except에서 오류를 응답으로 바꿀 뿐, 실패한 작업을 자동으로 다시 호출하지 않는다.
    try:
        from core.mcp.response_views import project
        if response_mode not in {"full", "compact"}:
            raise ValueError("Unknown response mode")
        return _result({"ok": True, **project(operation, action(), response_mode)})
    except (OSError, ValueError, TypeError, RevisionConflictError, JobConflictError, InputConflictError, CatalogChangedError) as error:
        details = _error_details(error, operation)
        failures = getattr(error, "cleanup_failures", ())
        if failures:
            details["cleanup_failures"] = _cleanup_details(store, failures)
        if details["code"] == "storage_error":
            logger.exception("Wiki %s failed", operation)
        return _result({"ok": False, "error": details})


def _access_error(code: str) -> CallToolResult:
    # 없는 tenant와 접근할 수 없는 tenant에 같은 안내를 줘서 다른 소속의 존재를 노출하지 않는다.
    # Identical errors for nonexistent and forbidden tenants; no principal/path echo.
    messages = {
        "access_denied": "Access denied.",
        "access_unavailable": "Access policy is unavailable.",
        "invalid_argument": "Invalid tool arguments.",
    }
    return _result({"ok": False, "error": {
        "code": code, "message": messages[code], "retryable": False,
    }})
