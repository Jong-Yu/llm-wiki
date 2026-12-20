# 문서 목록/본문 API의 query와 JSON 응답 형태다. Field의 ge/le는 숫자의 최소/최대 허용값이다.
# cursor는 다음 목록 페이지를 이어 읽는 표식이고 revision은 읽은 내용의 버전 지문이다.

from typing import Literal
from pydantic import Field, JsonValue, model_serializer, model_validator
from core.api.schemas import Access, Model, PaginationQuery


class ListQuery(PaginationQuery):
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class ContentQuery(Model):
    document: str = Field(min_length=1, max_length=4096)
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class CatalogueQuery(ListQuery):
    """원본 최신 판본의 실제 Wiki 결과 묶기는 새 문서 목록에서만 선택한다."""
    group_sources: bool = Field(False, strict=False)
    # 행별 관계 추출 상태를 함께 받는다. 옛 앱의 엄격한 응답 검사를 깨지 않도록 요청할 때만 넣는다.
    include_status: bool = Field(False, strict=False)


class TrashQuery(Model):
    """휴지통 조회의 허용 관점만 선택한다."""
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class VersionsQuery(ListQuery):
    """기존 목록의 페이지/관점 규칙을 문서 버전 조회에도 재사용한다."""
    document: str = Field(min_length=1, max_length=4096)


class SaveContent(Model):
    """None 기준은 신규 생성만 뜻한다. 기존 수정에는 읽었던 revision이 필요하다."""
    document: str = Field(min_length=1, max_length=4096)
    # 문서 크기 한도는 없다(D-141). 요청 본문 한도(8 MiB)는 ingress가 따로 적용한다.
    content: str
    expected_revision: str | None = Field(pattern=r"^[a-f0-9]{64}$")
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    reason: str | None = Field(None, max_length=2000)


class RestoreContent(Model):
    """과거 본문을 현재 편집 기준에서 새 저장으로 복원한다."""
    document: str = Field(min_length=1, max_length=4096)
    history_id: str = Field(min_length=1, max_length=255)
    expected_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    reason: str | None = Field(None, max_length=2000)


class RestoreItem(Model):
    """여러 개 복원의 한 항목: Wiki는 경로·판본, 원본은 ID·등록 판본(목록에서 읽은 값)."""
    kind: Literal["wiki", "source"]
    document: str | None = Field(None, min_length=1, max_length=4096)
    expected_revision: str | None = Field(None, pattern=r"^[a-f0-9]{64}$")
    source_id: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")
    expected_registration_revision: str | None = Field(None, pattern=r"^[0-9a-f]{64}$")

    @model_validator(mode="after")
    def matching_fields(self):
        wiki = self.document is not None and self.expected_revision is not None
        source = self.source_id is not None and self.expected_registration_revision is not None
        if (self.kind == "wiki") != wiki or (self.kind == "source") != source or (wiki and source):
            raise ValueError("Give the fields of the selected kind only")
        return self


class RestoreMany(Model):
    """휴지통 여러 개를 한 요청으로 복원한다. 항목마다 따로 처리하고 따로 결과를 준다."""
    items: list[RestoreItem] = Field(min_length=1, max_length=50)
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class TrashDocument(Model):
    """삭제·휴지통 복원은 읽은 전체 본문의 동일 기준을 요구한다."""
    document: str = Field(min_length=1, max_length=4096)
    expected_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    profile: str | None = Field(None, pattern=r"^[a-z][a-z0-9_-]{0,63}$")


class DocumentContent(Model):
    document: str
    content: str
    revision: str
    metadata: dict[str, JsonValue]
    body: str
    body_start_line: int
    body_revision: str
    document_id: str | None
    authorship: dict[str, JsonValue]
    access: Access


class DocumentItem(Model):
    document: str
    revision: str
    source_status: Literal["unlinked", "linked"]
    # 관계 추출 상태(그래프 머리 값 기준). 목록이 문서마다 따로 묻지 않게 함께 준다.
    graph_status: Literal["ready", "stale", "missing", "unknown"] | None = None
    # 목록 표시용 판본 수(현재 판 포함). 요청하지 않았거나 셀 수 없으면 생략한다.
    version_count: int | None = None
    size_bytes: int | None = Field(None, ge=0)
    metadata: dict[str, JsonValue] = Field(default_factory=dict)
    document_id: str | None = None
    body_revision: str | None = None
    authorship: dict[str, JsonValue] = Field(default_factory=lambda: {"status": "unknown", "created": None, "updated": None})

    @model_serializer(mode="wrap")
    def _omit_unrequested_status(self, handler):
        # 요청하지 않은 목록에는 이 칸을 넣지 않는다(HTTP·MCP 응답을 같게 유지).
        value = handler(self)
        if value.get("graph_status") is None:
            value.pop("graph_status", None)
        if value.get("version_count") is None:
            value.pop("version_count", None)
        if value.get("size_bytes") is None:
            value.pop("size_bytes", None)
        return value


class RegisteredSourceItem(Model):
    kind: Literal["source"]
    source_id: str
    title: str
    source_version: str
    source_sha256: str
    size_bytes: int
    format: Literal["md", "txt", "pdf", "xlsx", "docx", "pptx", "ppt", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"]
    registration_revision: str
    documents: list[dict[str, JsonValue]]
    analysis_status: Literal["not_started"]


# complete/truncated/skipped를 함께 봐야 목록이 전부인지 판단할 수 있다. 빈 items만으로 자료가 없다고 단정하지 않는다.
class DocumentPage(Model):
    items: list[DocumentItem | RegisteredSourceItem]
    scope: dict[str, JsonValue]
    catalog_revision: str
    next_cursor: str | None
    complete: bool
    truncated: bool
    skipped: list[dict[str, JsonValue]]
    scanned: int
    requires_refresh: bool
    access: Access
