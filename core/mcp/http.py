"""MCP 전용 인증·Host/Origin·POST 제한과 stateless JSON ASGI 앱 조립."""

# 서버 도구를 HTTP 요청으로 사용할 수 있게 감싼다. 사용자의 자료를 저장하는 계층은 아니다.
# ASGI 앱은 웹 서버가 실행할 요청 처리 객체이며, 인증/Host 보호는 공통 runtime 모듈을 사용한다.
from starlette.applications import Starlette

from core.modules.access.policy import AccessPolicy
from core.runtime.http_security import HTTP_HOST, HttpAccessMiddleware, transport_security_settings
from core.mcp.tenant import create_tenant_server


MAX_HTTP_REQUEST_BYTES = 8 * 1024 * 1024


def create_tenant_http_app(policy: AccessPolicy, *, rulesets=None, guidance_mode: str = "full",
                           toolset: str = "all") -> Starlette:
    """개인 토큰 인증과 SDK Host/Origin 검사를 적용한 POST/JSON MCP 앱을 만든다.

    실행 시 loopback에만 바인딩하고 HTTPS 프록시는 loopback Host를 전달해야 한다.
    인증을 이유로 DNS rebinding 검사를 끄지 않는다.
    """
    server = create_tenant_server(policy, rulesets=rulesets, guidance_mode=guidance_mode, toolset=toolset)
    # stateless_http는 통신 세션 방식이며 파일 저장소의 상태를 없앤다는 뜻은 아니다.
    # 정상 POST와 조기 405 응답이 같은 loopback Host/Origin 정책을 사용한다.
    transport_security = transport_security_settings()
    app = server.streamable_http_app(
        json_response=True,
        stateless_http=True,
        host=HTTP_HOST,
        max_request_body_size=MAX_HTTP_REQUEST_BYTES,
        transport_security=transport_security,
    )
    app.add_middleware(HttpAccessMiddleware, policy=policy, transport_security=transport_security)
    return app
