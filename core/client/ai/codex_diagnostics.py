"""Keep bounded Codex failure facts without retaining provider error text or secrets."""
from hashlib import sha256
import json
import re

from .contracts import MAX_EVENTS
from .observations import reported_usage

_KINDS = frozenset(("thread.started", "turn.started", "turn.completed", "turn.failed", "error",
                    "item.started", "item.updated", "item.completed"))
_CODES = frozenset(("context_length_exceeded", "max_output_tokens", "rate_limit_exceeded",
                    "insufficient_quota", "usage_limit_reached", "invalid_api_key", "invalid_json_schema",
                    "invalid_request_error", "authentication_error", "permission_denied", "server_error",
                    "service_unavailable", "overloaded_error", "request_timeout", "connection_error"))
_SIGNALS = (
    ("stream_disconnected", r"stream (?:disconnected|closed)|connection (?:reset|closed)|incomplete stream"),
    ("context_limit", r"context (?:length|window)|maximum context|too many tokens"),
    ("output_limit", r"max(?:imum)?[_ ]output[_ ]tokens|output token (?:limit|budget)|response too (?:large|long)"),
    ("rate_limit", r"rate[_ ]limit|too many requests"),
    ("quota_limit", r"insufficient[_ ]quota|usage[_ ]limit|exceeded (?:your )?quota|usage cap"),
    ("authentication", r"invalid[_ ]api[_ ]key|authentication[_ ]error|not (?:logged|signed) in|unauthorized|token (?:has )?expired"),
    ("permission", r"permission[_ ]denied|forbidden"),
    ("invalid_schema", r"invalid[_ ]json[_ ]schema|invalid schema|schema (?:validation|is invalid)|schema.*not supported"),
    ("invalid_request", r"invalid[_ ]request|bad request"),
    ("provider_unavailable", r"server[_ ]error|service[_ ]unavailable|overloaded|internal server error"),
    ("timeout", r"timed? out|timeout"),
    ("network", r"connection[_ ]error|error sending request|network (?:error|unreachable)|dns|certificate|tls handshake"),
)
_MAX_ERRORS = 16


def _error_fact(value, *, origin):
    """Only fixed classification labels, bounded HTTP statuses and hashes may escape."""
    if isinstance(value, dict):
        message = value.get("message", "")
        code = value.get("code", value.get("type"))
        status = value.get("status_code", value.get("status"))
    else:
        message, code, status = value if isinstance(value, str) else "", None, None
    message = message if isinstance(message, str) else ""
    text = message.casefold()
    safe_code = code if isinstance(code, str) and code in _CODES else None
    labels = [label for label, pattern in _SIGNALS if re.search(pattern, text)]
    if safe_code is not None:
        labels.extend(label for label, pattern in _SIGNALS
                      if label not in labels and re.search(pattern, safe_code))
    statuses = {status} if type(status) is int and 400 <= status <= 599 else set()
    statuses.update(int(m) for m in re.findall(r"(?:http(?: status)?|status(?: code)?|unexpected status)[: =]+([45]\d\d)\b", text))
    raw = message.encode("utf-8", errors="backslashreplace")
    return {"origin": origin, "signals": labels or ["unclassified"], "provider_code": safe_code,
            "http_statuses": sorted(statuses), "message_bytes": len(raw),
            "message_sha256": sha256(raw).hexdigest()}


# 사용량이 찼거나 요청이 막힌 상태를 뜻하는 구조화 코드. exec 이벤트와 app-server의 codexErrorInfo 이름을 함께 둔다.
_LIMIT_CODES = frozenset(("rate_limit_exceeded", "insufficient_quota", "usage_limit_reached", "usageLimitExceeded",
                          "rateLimitExceeded", "sessionBudgetExceeded", "apiKeySpendLimitExceeded",
                          "projectSpendLimitExceeded", "organizationSpendLimitExceeded", "gatewaySpendLimitExceeded"))


def failure_code(error):
    """끝난 실패가 사용 한도 때문이면 ai_rate_limited, 아니면 ai_execution_failed를 돌려준다.

    한도 실패는 다시 불러도 계속 실패하므로, 호출자가 빠진 결과를 완료로 저장하지 않고 멈추게 구분한다.
    """
    codes = [error.get(key) for key in ("code", "type", "codexErrorInfo")] if isinstance(error, dict) else []
    if any(isinstance(code, str) and code in _LIMIT_CODES for code in codes):
        return "ai_rate_limited"
    signals = _error_fact(error, origin="error")["signals"]
    return "ai_rate_limited" if {"rate_limit", "quota_limit"} & set(signals) else "ai_execution_failed"


def exit_failure_code(stdout):
    """0이 아닌 종료 코드에서 마지막으로 보고된 오류로 한도 실패를 구분한다. 재시도 안내는 실패가 아니다."""
    found = None
    for line in stdout.splitlines()[:MAX_EVENTS]:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError, RecursionError):
            continue
        if not isinstance(event, dict) or event.get("type") not in {"error", "turn.failed"}:
            continue
        error = event.get("error", event)
        message = error.get("message") if isinstance(error, dict) else None
        if not (isinstance(message, str) and message.startswith("Reconnecting...")):
            found = failure_code(error)
    return found if found == "ai_rate_limited" else "ai_login_or_execution_failed"


def failure_observation(stdout, stderr):
    """Best-effort observation never changes acceptance or the original adapter error.

    Raw messages/IDs/paths/URLs are deliberately excluded. Matching text is an
    observed signal, not a verified root cause. Usage is absent unless reported.
    """
    result = {"version": 1, "raw_error_text_stored": False, "event_counts": {}, "invalid_lines": 0,
              "error_count": 0, "errors": [], "usage_reports": [], "truncated": False}
    lines = stdout.splitlines()
    result["truncated"] = len(lines) > MAX_EVENTS
    for line in lines[:MAX_EVENTS]:
        if not line.strip():
            continue
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError, RecursionError):
            result["invalid_lines"] += 1
            continue
        if not isinstance(event, dict):
            result["invalid_lines"] += 1
            continue
        kind = event.get("type")
        if not isinstance(kind, str) or kind not in _KINDS:
            result["invalid_lines"] += 1
            continue
        result["event_counts"][kind] = result["event_counts"].get(kind, 0) + 1
        if kind in {"turn.completed", "turn.failed"}:
            usage = reported_usage(event.get("usage"))
            if usage is not None:
                result["usage_reports"].append({"event": kind, **usage})
        item = event.get("item")
        if kind in {"error", "turn.failed"}:
            error = event.get("error", event)
        elif isinstance(item, dict) and item.get("type") == "error":
            error = item
        else:
            continue
        result["error_count"] += 1
        if len(result["errors"]) < _MAX_ERRORS:
            result["errors"].append(_error_fact(error, origin=kind))
        else:
            result["truncated"] = True
    if stderr:
        # stderr is not a structured event. Record only matching fixed signals,
        # its size/hash; never copy arbitrary text into the execution receipt.
        result["stderr"] = _error_fact(stderr.decode("utf-8", errors="replace"), origin="stderr")
    return result
