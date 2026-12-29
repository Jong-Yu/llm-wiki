"""선택한 개인 CLI만 만든다. 제공자를 고르지 않았을 때의 기본값은 각 명령줄 도구가 정한다."""

from .codex import CodexAdapter
from .contracts import AIAdapterError


def create_adapter(provider, *, cli=None, model=None, timeout_seconds=900, compact_extraction=False):
    if type(compact_extraction) is not bool or (compact_extraction and provider != "codex"):
        raise AIAdapterError("ai_invalid_configuration")
    options = {"cli": provider if cli is None else cli, "model": model, "timeout_seconds": timeout_seconds}
    if provider == "codex":
        return CodexAdapter(**options, compact_extraction=compact_extraction)
    if provider == "claude":
        from .claude import ClaudeAdapter
        return ClaudeAdapter(**options)
    raise AIAdapterError("ai_invalid_configuration")
