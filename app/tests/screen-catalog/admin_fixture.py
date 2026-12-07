"""화면 목록 캡처 전용: 격리 서버에 관리자 표시를 주거나, 배정 대기 계정의 배정 요청을 만든다(D-176)."""

import sys
from pathlib import Path

from core.modules.access.admin import AdminService, set_admin
from core.modules.access.auth import AuthService
from core.modules.access.policy import AccessPolicy

root = Path(sys.argv[1]).resolve()
if root.name != "server" or not root.parent.name.startswith("wiki-screen-catalog-") \
        or root.parent.parent != Path("/private/tmp"):
    raise RuntimeError("Only a new isolated screen catalog server directory is permitted")
action, name = sys.argv[2], sys.argv[3]
policy = AccessPolicy(root / ".local/tenancy/access.json", root / "data")
auth = AuthService(policy)
if action == "admin":
    # 이미 가입한 이름이면 표시만 켜고, 없으면 새로 가입시킨 뒤 켠다.
    try:
        auth.signup(name)
    except Exception:
        pass
    print(set_admin(auth, name, True))
elif action == "request":
    user = auth.signup(name)
    AdminService(auth).request_access(user["token"], sys.argv[4] if len(sys.argv) > 4 else "")
    print(user["user_id"])
else:
    raise SystemExit("unknown action")
