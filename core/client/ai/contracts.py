"""개인 AI 실행에서 함께 사용하는 크기 한도와 안전한 오류 코드."""

import asyncio

from core.client.transport import AnalysisClientError
from core.runtime.client_platform import platform_error_code

# 글자 수가 아니라 UTF-8 바이트 수다. 큰 입력을 자르지 않고 실행 전에 거부한다.
MAX_PROMPT_BYTES = 32 * 1024 * 1024
MAX_SCHEMA_BYTES = 1024 * 1024
MAX_RESULT_BYTES = 8 * 1024 * 1024
MAX_TRACE_BYTES = 8 * 1024 * 1024
MAX_EVENTS = 10000
# Codex가 보내는 사건 이름. 실행은 그 밖의 이름을 거부하고, 실패 진단은 잘못된 줄로 센다.
CODEX_EVENTS = frozenset(("thread.started", "turn.started", "turn.completed", "turn.failed", "error",
                          "item.started", "item.updated", "item.completed"))
# 서버의 현재 불변 문자 추출물 한도와 맞춘다. 원본이 더 커도 자동으로 자르지 않는다.
MAX_LITERAL_SOURCE_BYTES = 4 * 1024 * 1024


class AIAdapterError(AnalysisClientError):
    """CLI의 원문 오류 대신 고정 코드만 호출자에게 전달한다."""

    # 부모의 code 필드를 재사용한다. SDK/CLI 오류 원문에는 인증정보가 섞일 수 있다.
    def __init__(self, code, *, event=None):
        super().__init__(code)
        # 거부한 CLI 메시지의 이름표(예: system:hook_started)만 담는다. 메시지 본문은 담지 않는다.
        self.event = event


def can_skip(error):
    """합친 뒤의 보조 확인에서 경고로 남기고 넘어가도 되는 실패인지. 필수 추출 단계에는 쓰지 않는다."""
    return error.code.startswith("ai_") and error.code not in {"ai_cancelled", "ai_rate_limited"}


def raise_recorded(metadata, error):
    """실행 기록에 실패 코드를 남기고 고정 코드 오류로 바꿔 던진다. except 안에서만 부른다."""
    if isinstance(error, TimeoutError):
        metadata["error_code"] = "ai_timeout"
        raise AIAdapterError("ai_timeout") from error
    if isinstance(error, asyncio.CancelledError):
        metadata.update(status="cancelled", error_code="ai_cancelled")
    elif isinstance(error, AIAdapterError):
        metadata["error_code"] = error.code
        if error.event is not None:
            metadata["rejected_event"] = error.event
    elif isinstance(error, (OSError, ValueError, TypeError)):
        # 실행 준비(Job·비공개 파일) 실패를 결과 형식 오류로 바꿔 보고하지 않는다.
        code = platform_error_code(error) or "ai_invalid_result"
        metadata["error_code"] = code
        raise AIAdapterError(code) from error
    raise error
