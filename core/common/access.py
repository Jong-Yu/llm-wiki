"""검증된 접근 범위의 공개 필드와 현재성 비교. 인증 판단은 AccessPolicy가 맡는다."""

from hashlib import sha256
import json


def access_dict(scope):
    value = {name: getattr(scope, name) for name in (
        "user_id", "tenant", "profile_id", "domain", "viewpoint", "policy_revision")}
    revision = getattr(scope, "access_revision", None)
    if revision is not None:
        value["access_revision"] = revision
    return value


def author_dict(scope):
    """문서 작성 기록용 actor: 접근 범위에 그때의 사용자 이름을 더합니다(D-186)."""
    value = access_dict(scope)
    name = getattr(scope, "display_name", "")
    if type(name) is str and name.strip() and len(name) <= 256:
        value["display_name"] = name
    return value


def access_basis(scope):
    value = access_dict(scope)
    if value.get("access_revision"):
        # 전체 정책 감사 값은 보존하지만 다른 사용자의 변경은 본인의 접근 변경이 아니다.
        value.pop("policy_revision")
    return value


def scope_key(scope):
    """목록 페이지를 같은 사용자/관점/정책 범위에 묶을 지문. 접근 권한 자체는 아니다."""
    return sha256(json.dumps(access_basis(scope), sort_keys=True).encode()).hexdigest()
