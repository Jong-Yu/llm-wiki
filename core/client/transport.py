# API는 HTTP 상태와 data 객체를, MCP는 전송 결과와 업무 결과(ok)를 함께 검사한다.
# 여러 클라이언트 흐름이 같은 함수를 써서 성공/실패 판정이 달라지지 않게 한다.

"""CLI의 API·MCP 응답을 검증하고 서버 오류 원문 대신 고정 오류 코드를 전달한다."""

import asyncio


class AnalysisClientError(Exception):
    """토큰·주소가 섞일 수 있는 전송 예외를 사용자 출력에 그대로 노출하지 않는다."""

    def __init__(self, code):
        self.code = code
        super().__init__(code)


def client_error_code(error):
    """SDK가 예외를 묶어 반환해도 알려진 오류 코드만 꺼낸다. 원문 오류는 노출하지 않는다."""
    pending, codes = [error], set()
    # 비동기 SDK의 정리 과정에서 ExceptionGroup 안에 원래 업무 오류가 들어갈 수 있다.
    # 전부 같은 알려진 오류일 때만 그 코드를 사용하며 알 수 없는 예외가 섞이면 일반 오류로 둔다.
    for _ in range(32):
        if not pending:
            return next(iter(codes)) if len(codes) == 1 else None
        current = pending.pop()
        if isinstance(current, AnalysisClientError):
            codes.add(current.code)
        else:
            children = getattr(current, "exceptions", None)
            if not isinstance(children, (tuple, list)) or not children:
                return None
            pending.extend(children)
    return None


def connection_options(base, token):
    """개인 실행이 서버에 여는 연결의 공통 설정. 환경의 프록시·인증 정보를 쓰지 않고 다른 주소로 따라가지 않는다."""
    return {"base_url": base + "/", "headers": {"Authorization": "Bearer " + token}, "timeout": 15,
            "trust_env": False, "follow_redirects": False}


BUSY_PAUSES = (1, 2, 4, 8)  # 초. 서버의 저장 잠금 대기(5초)에 더해 기다린다.


def storage_busy(response):
    """다른 작업이 저장소를 쓰는 중이라 아무것도 바뀌지 않은 응답인지 본다. 이때만 같은 요청을 다시 보내도 된다."""
    try:
        return response.status_code == 503 and response.json()["error"]["code"] == "storage_busy"
    except (ValueError, KeyError, TypeError):
        return False


def tool_storage_busy(result):
    """storage_busy와 같은 뜻의 MCP 도구 응답인지 본다."""
    value = result.structured_content
    error = value.get("error") if type(value) is dict and value.get("ok") is False else None
    return type(error) is dict and error.get("code") == "storage_busy"


async def send_when_free(send, check_cancel=None, *, busy=storage_busy):
    """저장소가 바쁘면 같은 요청을 간격을 늘려 다시 보내고 마지막 응답을 반환한다. 다른 오류는 다시 보내지 않는다."""
    for pause in BUSY_PAUSES:
        response = await send()
        if not busy(response):
            return response
        if check_cancel:
            check_cancel()
        await asyncio.sleep(pause)
    return await send()


async def request_when_free(http, method, path, body=None, *, check_cancel=None):
    """조회(GET)와 저장(POST)을 send_when_free로 보낸다. 보내기 직전마다 취소를 확인한다."""
    async def send():
        if check_cancel:
            check_cancel()
        return await (http.get(path) if method == "GET" else http.post(path, json=body))

    return await send_when_free(send, check_cancel)


async def api_call(http, method, path, body=None):
    """API 성공 응답의 data 객체를 반환한다. 저장 접수의 202도 성공으로 받는다."""
    response = await send_when_free(lambda: http.request(method, path, json=body))
    if response.status_code not in {200, 201, 202}:
        raise AnalysisClientError("api_request_failed")
    try:
        value = response.json()["data"]
        if type(value) is not dict:
            raise ValueError()
        return value
    except (ValueError, KeyError, TypeError):
        raise AnalysisClientError("invalid_api_result") from None


# HTTP/MCP 전송 성공만으로 업무 성공을 판단하지 않고 ok=True까지 확인한다.
async def tool_call(client, name, arguments):
    """MCP 전송 성공과 업무 성공을 모두 확인하고 전송용 필드를 제외한다."""
    result = await send_when_free(lambda: client.call_tool(name, arguments), busy=tool_storage_busy)
    value = result.structured_content
    if result.is_error or type(value) is not dict or value.get("ok") is not True:
        # 입력 한도는 같은 자료의 재시도로 해결되지 않는다. 알려진 코드만 보존하고
        # 서버 메시지·경로·알 수 없는 오류 코드는 기존 일반 오류로 숨긴다.
        error = value.get("error") if type(value) is dict else None
        if (type(value) is dict and value.get("ok") is False
                and type(error) is dict and error.get("code") == "input_limit"):
            raise AnalysisClientError("input_limit")
        raise AnalysisClientError("mcp_request_failed")
    return {key: item for key, item in value.items() if key not in {"ok", "access"}}
