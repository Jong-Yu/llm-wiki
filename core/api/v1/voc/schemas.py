"""오류 보고의 본문·선택 첨부 정보·화면 사진과 저장 확인 응답이다."""

from pydantic import Field, field_validator

from core.api.schemas import Model
from core.modules.voc.store import MAX_SCREENSHOT_BYTES


class ReportAttachments(Model):
    """사용자가 끄지 않은 함께 보낼 정보. 각 칸은 사람이 읽는 짧은 글이다."""
    app: str | None = Field(None, min_length=1, max_length=200)
    screen: str | None = Field(None, min_length=1, max_length=2400)
    errors: list[str] | None = Field(None, min_length=1, max_length=3)
    diagnostics: str | None = Field(None, min_length=1, max_length=20000)

    @field_validator("errors")
    @classmethod
    def short_errors(cls, value):
        if value is not None and any(not item.strip() or len(item) > 2000 for item in value):
            raise ValueError("Each recent error must be 1-2000 characters.")
        return value


class ReportRequest(Model):
    content: str = Field(min_length=1)
    attachments: ReportAttachments | None = None
    # 사용자가 켠 경우에만 오는 화면 사진(PNG, base64). 서버는 보관만 한다.
    screenshot_png: str | None = Field(None, min_length=12, max_length=(MAX_SCREENSHOT_BYTES + 2) // 3 * 4)

    @field_validator("content")
    @classmethod
    def nonempty_content(cls, value: str) -> str:
        """공백만 있는 보고를 거부하고 실제 입력 내용은 그대로 보존한다."""
        if not value.strip():
            raise ValueError("A report requires text.")
        return value


class ReportReceipt(Model):
    report_id: str
    created_at: str
