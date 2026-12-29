"""요청별 권한 문맥을 보관하고, 도구가 현재 사용자 범위와 저장 직전 권한을 꺼내게 한다."""

from contextlib import contextmanager
from contextvars import ContextVar

from core.common.access import access_dict
from core.modules.access.policy import AccessDenied
from core.modules.reviews.values import actor_basis


# 서버 인스턴스를 공유하는 동시 요청의 사용자·tenant가 섞이지 않도록 호출 문맥에 둔다.
# ContextVar의 get/set은 현재 비동기 호출의 값을 사용한다. 일반 전역 변수에 사용자 하나를
# 덮어쓰는 방식과 다르며, request_access가 호출 후 reset해 다음 요청에 값을 남기지 않는다.
_authorized_scope = ContextVar("wiki_authorized_scope", default=None)
_reauthorizer = ContextVar("wiki_reauthorizer", default=None)


@contextmanager
def request_access(scope, reauthorizer):
    """이 호출 동안만 허용된 범위와 권한 재확인 함수를 연결한다. 실패·취소에도 남기지 않는다."""
    scope_token = _authorized_scope.set(scope)
    reauthorizer_token = _reauthorizer.set(reauthorizer)
    try:
        yield
    finally:
        _authorized_scope.reset(scope_token)
        _reauthorizer.reset(reauthorizer_token)


def require_scope():
    """서버가 확인한 사용자/tenant/저장소. 문맥이 없으면 권한을 추측하지 않고 거부한다."""
    scope = _authorized_scope.get()
    if scope is None:
        raise AccessDenied()
    return scope


def reauthorize(permission=None):
    """최신 정책으로 권한을 다시 확인한 actor. permission을 주면 그 단계의 권한을 검사한다."""
    callback = _reauthorizer.get()
    if callback is None:
        raise AccessDenied()
    return callback(permission)


def reconfirm(scope, permission):
    """저장 직전에 권한을 다시 읽고, 요청을 시작한 사용자·관점과 달라졌으면 거부한다."""
    if actor_basis(reauthorize(permission)) != actor_basis(access_dict(scope)):
        raise AccessDenied()
