"""서버 운영자가 이름으로 찾은 계정에 관리자 표시를 켜거나 끈다(D-176). 토큰은 다루지 않는다."""

import argparse
import json
from pathlib import Path

from core.modules.access.admin import set_admin
from core.modules.access.auth import initialize_auth
from core.modules.access.policy import AccessPolicy


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--access-config", type=Path, required=True)
    parser.add_argument("--tenant-root", type=Path, required=True)
    parser.add_argument("--credential-key-file", type=Path)
    parser.add_argument("--name", required=True, help="관리자 표시를 바꿀 계정의 표시 이름")
    parser.add_argument("--revoke", action="store_true", help="관리자 표시를 끈다")
    args = parser.parse_args(argv)
    try:
        policy = AccessPolicy(args.access_config, args.tenant_root)
        policy.validate()
        auth = initialize_auth(policy, key_path=args.credential_key_file)
        user_id = set_admin(auth, args.name, not args.revoke)
        result = {"ok": True, "user_id": user_id, "admin": not args.revoke}
    except Exception as error:  # 운영 명령은 비밀 없이 오류 종류만 알린다.
        result = {"ok": False, "error": {"code": type(error).__name__}}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
