"""서버 운영자가 관리자 표시, 팀 접속 코드, 계정 토큰 교체를 다룬다(D-176). 토큰은 출력하지 않는다."""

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
    parser.add_argument("--name", help="관리자 표시를 바꾸거나 토큰을 교체할 계정의 표시 이름")
    parser.add_argument("--revoke", action="store_true", help="관리자 표시를 끈다")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--rotate-token", action="store_true", help="이미 발급된 토큰을 끊는다. 그 사람은 다시 로그인해야 한다")
    action.add_argument("--new-access-code", action="store_true", help="로그인·가입에 필요한 새 접속 코드를 만들고 한 번만 보여 준다")
    action.add_argument("--remove-access-code", action="store_true", help="접속 코드 없이 로그인하도록 되돌린다")
    args = parser.parse_args(argv)
    code_action = args.new_access_code or args.remove_access_code
    if bool(args.name) == code_action or (args.revoke and (code_action or args.rotate_token)):
        parser.error("--name은 관리자 표시와 토큰 교체에만 함께 쓰고, --revoke는 단독으로 쓰세요.")
    try:
        policy = AccessPolicy(args.access_config, args.tenant_root)
        policy.validate()
        auth = initialize_auth(policy, key_path=args.credential_key_file)
        if args.new_access_code:
            result = {"ok": True, "access_code": auth.set_access_code()}
        elif args.remove_access_code:
            auth.clear_access_code()
            result = {"ok": True, "access_code": None}
        elif args.rotate_token:
            result = {"ok": True, "user_id": auth.rotate_token(args.name), "token_rotated": True}
        else:
            user_id = set_admin(auth, args.name, not args.revoke)
            result = {"ok": True, "user_id": user_id, "admin": not args.revoke}
    except Exception as error:  # 운영 명령은 비밀 없이 오류 종류만 알린다.
        result = {"ok": False, "error": {"code": type(error).__name__}}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
