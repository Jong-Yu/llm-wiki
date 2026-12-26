# 소속 조회 응답의 구조다. tenant별 Membership 안에 권한 목록과 선택 가능한 Profile이 들어간다.
# str | None은 문자열 또는 값 없음, dict[str, Profile]은 이름을 키로 하는 Profile 대응표를 뜻한다.

from pydantic import Field
from core.api.schemas import Model


class Profile(Model):
    domain: str | None
    viewpoint: str | None


# permissions는 허용 행동, profiles는 관점 정의, default_profile은 생략했을 때 선택할 관점이다.
class Membership(Model):
    display_name: str
    permissions: list[str]
    profiles: dict[str, Profile]
    default_profile: str


class AccessContext(Model):
    user_id: str
    display_name: str
    # 관리자 영역을 열 수 있는 계정인지(D-176). 옛 서버 응답에는 없을 수 있다.
    is_admin: bool = False
    default_tenant: str | None
    memberships: dict[str, Membership]
    policy_revision: str
    access_revision: str


class AuthRequest(Model):
    name: str = Field(min_length=1, max_length=160)
    # 서버가 접속 코드를 켰을 때만 필요하다. 옛 앱은 보내지 않는다.
    access_code: str | None = Field(default=None, max_length=64)


class AuthResult(AccessContext):
    token: str


# 필드가 없는 모델도 의미가 있다. 허용하지 않은 query 항목이 들어오는 것을 거부한다.
class AccessQuery(Model):
    pass
