# 업무 모듈에서 발생한 파이썬 예외를 HTTP 상태 코드와 일정한 JSON 오류 형태로 바꾼다.
# 권한 거부·버전 충돌·저장 실패를 구별해야 클라이언트가 잘못된 재시도나 정보 노출을 피할 수 있다.

"""실패를 빈 성공으로 바꾸지 않고 경로·자격 증명을 숨긴 HTTP 오류로 변환한다."""

from uuid import uuid4
from pathlib import PurePosixPath
from fastapi.exceptions import RequestValidationError, ResponseValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

from core.modules.access.policy import AccessDenied, PolicyError
from core.common.read_index import CanonicalIndexUnavailable
from core.modules.documents.store import DocumentTooLargeError, StorageBusyError, RevisionConflictError
from core.modules.documents.changes import AuthorshipCorruptError
from core.modules.documents.listing import CatalogChangedError, InvalidCursorError
from core.api.ingress import RequestInputError
from core.modules.correspondences.contracts import CorrespondenceCorruptError, CorrespondenceLimitError
from core.modules.personal.store import PersonalConflictError, PersonalCorruptError, PersonalLimitError
from core.modules.templates.store import TemplateError
from core.modules.ontology.errors import OntologyCorruptError
from core.modules.reviews.contracts import ReviewCorruptError, ReviewLimitError
from core.modules.sources.contracts import (
    SourceConflictError, SourceCorruptError, SourceLimitError, SourceTooLargeError,
    SourceValidationError, UnsupportedSourceError,
)
from core.api.schemas import Error, ErrorEnvelope, Meta
from core.modules.analysis_jobs.contracts import JobConflictError, JobCorruptError, JobLimitError, JobValidationError
from core.modules.extraction_rules.contracts import RulesetError
from core.modules.analysis_results.contracts import ResultError
from core.modules.analysis_inputs.contracts import InputConflictError, InputCorruptError, InputLimitError, InputValidationError


# 오류 내용을 공통 모델로 확인한 뒤 HTTP JSONResponse를 만든다. 이 함수는 예외를 발생시키지 않는다.
def error_response(status_code, code, message, headers=None, *, retry="none", details=None):
    value = ErrorEnvelope(error=Error(code=code, message=message, retry=retry,
                                     details=details or {}), meta=Meta(trace_id=uuid4().hex))
    return JSONResponse(value.model_dump(), status_code=status_code,
                        headers={**(headers or {}), "Cache-Control": "no-store"})


def cleanup_failure_details(error):
    """실패 뒤 남은 임시 파일 경고도 원래 오류와 구분하고 절대 경로는 숨긴다."""
    warnings = []
    for value in getattr(error, "cleanup_failures", ()):
        if not isinstance(value, dict):
            warnings.append({"path": None, "error_type": "CleanupError", "errno": None})
            continue
        path = value.get("path")
        safe = (isinstance(path, str) and path and not PurePosixPath(path).is_absolute()
                and ".." not in PurePosixPath(path).parts and "\\" not in path and ":" not in path)
        kind, number = value.get("error_type"), value.get("errno")
        warnings.append({"path": path if safe else None,
                         "error_type": kind if isinstance(kind, str) and kind.isidentifier() else "CleanupError",
                         "errno": number if type(number) is int else None})
    return warnings


# (예외, 상태 코드, 오류 코드, 안내, 재시도 방법, 함께 줄 값). 위에서부터 처음 맞는 줄을 쓰므로 자식 예외를 부모보다 먼저 둔다.
# 오류 코드가 None이면 예외가 가진 code를, 함께 줄 값이 "details"면 예외가 가진 details를 그대로 쓴다.
_ERRORS = (
    ((RevisionConflictError, PersonalConflictError), 409, "conflict", "The editing basis changed; read and reconcile the current record.", "reconcile", ()),
    ((CorrespondenceCorruptError, PersonalCorruptError), 500, "record_corrupt", "Preserved records are inconsistent; existing data is unchanged.", "none", ()),
    (CorrespondenceLimitError, 413, "correspondence_limit", "The complete correspondence exceeds its bound.", "none", ()),
    (PersonalLimitError, 413, "personal_limit", "The complete personal record exceeds its bound; existing data is preserved.", "none", ()),
    (ResultError, {"result_corrupt": 500, "result_limit": 413}, None, "Inspect the retained analysis result and its storage receipt.", "none", "details"),
    (RulesetError, 503, None, "The published ruleset is unavailable or incompatible.", "none", ()),
    (InputConflictError, 409, None, "The fixed input basis changed; reconcile it before proceeding.", "reconcile", "details"),
    (InputCorruptError, 500, "input_corrupt", "The fixed input record is inconsistent; existing records are preserved.", "none", ()),
    (InputLimitError, 413, "input_limit", "A fixed input or extraction limit was reached; existing records are preserved.", "none", ()),
    (InputValidationError, 422, "invalid_input", "Check the fixed input references, stage and scope.", "none", ()),
    (JobConflictError, 409, None, "Reconcile the current source, job, run or lease basis.", "reconcile", "details"),
    (JobCorruptError, 500, "job_corrupt", "Job records are inconsistent; existing records are preserved.", "none", ()),
    (JobLimitError, 413, "job_limit", "A job or metadata limit was reached; existing records are preserved.", "none", ()),
    (JobValidationError, 422, "invalid_job", "Job inputs or client-reported state do not match the contract.", "none", ()),
    (SourceConflictError, 409, None, "Reconcile the registration basis or request payload before proceeding.", "reconcile", "details"),
    (UnsupportedSourceError, 415, "unsupported_source", "Use a supported source format with valid encoding or binary signature.", "none", ()),
    (SourceTooLargeError, 413, "source_too_large", "The original exceeds its byte limit; existing originals are preserved.", "none", ("limit_bytes", "observed_bytes")),
    (SourceLimitError, 413, "source_limit", "A source storage or scan limit was reached; existing records are preserved.", "none", ()),
    (SourceCorruptError, 500, "source_corrupt", "Source records are inconsistent; preserve them and inspect before retrying.", "none", ()),
    (SourceValidationError, 422, "invalid_source", "Source metadata, identifiers or UTF-8 content do not match the contract.", "none", ()),
    (AccessDenied, 403, "access_denied", "Access denied.", "none", ()),
    (PolicyError, 503, "access_unavailable", "Access policy is unavailable.", "none", ()),
    (CanonicalIndexUnavailable, 503, "index_unavailable", "The exploration index is unavailable; existing records are preserved.", "read_again", ()),
    (CatalogChangedError, 409, "catalog_changed", "The listing basis changed; restart from the first page.", "read_again", {"requires_refresh": True}),
    (InvalidCursorError, 422, "invalid_cursor", "The cursor does not match this listing scope.", "none", ()),
    (StorageBusyError, 503, "storage_busy", "Storage is busy; retry later with the same basis.", "same_basis", ("timeout_seconds",)),
    (DocumentTooLargeError, 413, "document_too_large", "The document exceeds the UTF-8 byte limit.", "none", ("limit_bytes", "observed_bytes")),
    (ReviewCorruptError, 500, "review_corrupt", "Review history is invalid; existing records are preserved.", "none", ()),
    (ReviewLimitError, 500, "review_limit", "The complete review exceeds a read limit.", "none", ()),
    (OntologyCorruptError, 500, "ontology_corrupt", "The stored ontology is invalid.", "none", ()),
    (UnicodeError, 500, "invalid_encoding", "The document is not valid UTF-8.", "none", ()),
    (FileNotFoundError, 404, "not_found", "The requested document does not exist.", "none", ()),
    (AuthorshipCorruptError, 500, "authorship_corrupt", "The preserved authorship journal is inconsistent; inspect it before writing.", "none", ()),
    ((ValueError, TypeError), 422, "invalid_argument", "Check the relative .md document path and query arguments.", "none", ()),
    (OSError, 500, "storage_error", "Storage could not be read.", "none", ()),
)


# 예외 종류에 맞춰 상태 코드와 재시도 방법을 결정한다. 원래 예외의 민감한 메시지는 그대로 내보내지 않는다.
async def domain_error(request, error):
    status, code, message, retry, fields = 500, "internal_error", "The request could not be completed.", "none", ()
    if isinstance(error, TemplateError):
        status, code, message, retry = error.status, error.code, error.message, error.retry
    elif isinstance(error, RequestInputError):
        status, code, message = error.status, error.code, error.message
    elif row := next((row for row in _ERRORS if isinstance(error, row[0])), None):
        _kind, status, code, message, retry, fields = row
        code = code or error.code
        if isinstance(status, dict):
            status = status.get(code, 422)
    details = (error.details if fields == "details" else fields if isinstance(fields, dict)
               else {name: getattr(error, name) for name in fields})
    warnings = cleanup_failure_details(error)
    if warnings:
        details = {**details, "cleanup_failures": warnings}
    return error_response(status, code, message, retry=retry, details=details)


# Pydantic 입력 오류에는 본문이나 토큰이 포함될 수 있어 고정 안내만 반환한다.
async def validation_error(request, error):
    # Pydantic의 input/ctx에는 원문·토큰·경로가 있을 수 있어 응답에 반사하지 않는다.
    return error_response(422, "invalid_argument", "Query fields or types do not match the API contract.")


# 프레임워크의 404/405 오류도 같은 응답 모양으로 맞춘다.
async def http_error(request, error):
    return error_response(error.status_code, "method_not_allowed" if error.status_code == 405 else "not_found",
                          "Method not allowed." if error.status_code == 405 else "Endpoint not found.", error.headers)


# 앱에 오류 처리 함수를 등록한다. 실제 요청 중 예외가 나면 그때 해당 함수가 호출된다.
def register_errors(app):
    app.add_exception_handler(RequestValidationError, validation_error)
    app.add_exception_handler(ResponseValidationError, lambda request, error: error_response(
        500, "response_invalid", "The service result does not match the response contract."))
    app.add_exception_handler(HTTPException, http_error)
    for kind in (CanonicalIndexUnavailable, AccessDenied, PolicyError, CatalogChangedError, SourceConflictError, JobConflictError, InputConflictError, RevisionConflictError, PersonalConflictError, RequestInputError, ValueError, TypeError, OSError, StorageBusyError):
        app.add_exception_handler(kind, domain_error)
    app.add_exception_handler(Exception, domain_error)
