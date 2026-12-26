"""관리자 영역: 관리자 표시가 있는 계정만 공간·사용자 소속을 관리한다(D-176).

일반 계정의 정책 항목 `admin: true`가 관리자 주체다. 첫 관리자는 서버 명령으로만 지정한다.
모든 쓰기는 가입과 같은 `.auth.lock` 안에서 미완료 가입을 먼저 복구한 뒤, 요청이 본 정책 판본
(`expected_revision`)과 현재 판본이 같을 때만 정책 파일 하나를 원자 교체한다. 토큰·암호문·
사용자 자료는 바꾸지 않으며 공간·사용자 삭제는 하지 않는다. 변경 기록과 배정 요청은
정책 밖의 비공개 파일에 둔다(기록 실패는 확정된 변경을 되돌리지 않는다).
"""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
import logging

from core.common.json_codec import canonical_json_bytes
from core.modules.access.auth import AuthError, _publish, _read_private, _sync_directory
from core.modules.access.policy import (
    MAX_POLICY_BYTES, _PERMISSIONS, AccessDenied, PolicyError, _default_tenant, _id, _object, normalize_name,
)

_LOGGER = logging.getLogger(__name__)
MAX_HISTORY = 500
MAX_REQUEST_NOTE = 500
RENOTIFY_AFTER = timedelta(minutes=10)
DEFAULT_PERMISSIONS = ("read",)
PERMISSION_ORDER = ("read", "source_write", "write", "ontology_write", "ontology_review", "ontology_policy",
                    "conversation_write", "result_write", "comparison_write")


def _now(clock):
    return clock().astimezone(timezone.utc).isoformat()


@contextmanager
def _locked_policy_write(auth):
    with auth._guard():
        auth._recover()
        # 가입 기록이 남은 채 정책 판본을 바꾸면 다음 가입 복구가 실패한다.
        if auth.pending.exists():
            raise PolicyError()
        yield


class AdminService:
    def __init__(self, auth, *, clock=None):
        self.auth, self.policy = auth, auth.policy
        self.history_path = auth.directory / "admin-history.json"
        self.requests_path = auth.directory / "access-requests.json"
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    # ---- 공통 ----
    def _admin(self, policy, token):
        user_id = self.policy._authenticate(policy, token)
        if policy["users"][user_id].get("admin") is not True:
            raise AuthError(403, "admin_required", "관리자만 열 수 있습니다.")
        return user_id

    def _read_json(self, path, default):
        if not path.exists() and not path.is_symlink():
            return default
        return json.loads(_read_private(path, 4 * MAX_POLICY_BYTES), object_pairs_hook=_object)

    def _history(self):
        value = self._read_json(self.history_path, {"schema_version": 1, "events": []})
        if type(value) is not dict or value.get("schema_version") != 1 or type(value.get("events")) is not list:
            raise ValueError("Invalid admin history")
        return value

    def _requests(self):
        value = self._read_json(self.requests_path, {"schema_version": 1, "requests": {}})
        if type(value) is not dict or value.get("schema_version") != 1 or type(value.get("requests")) is not dict:
            raise ValueError("Invalid access requests")
        return value

    def _write_requests(self, value):
        _publish(self.requests_path, canonical_json_bytes(value), replace=True)

    def _commit(self, policy, revision, expected_revision, actor, event):
        """요청이 본 판본일 때만 정책을 교체하고 기록을 남긴다."""
        if expected_revision != revision:
            raise AuthError(409, "conflict", "다른 관리자가 먼저 바꿨습니다. 새로 읽은 뒤 다시 해 주세요.")
        self.policy._validate_policy(policy)
        encoded = canonical_json_bytes(policy)
        if len(encoded) > MAX_POLICY_BYTES:
            raise AuthError(413, "policy_limit", "관리 정보가 너무 큽니다.")
        self.auth._commit_policy(encoded)
        recorded = True
        try:
            history = self._history()
            history["events"] = [*history["events"], {**event, "actor": actor, "at": _now(self.clock),
                                                       "revision": sha256(encoded).hexdigest()}][-MAX_HISTORY:]
            _publish(self.history_path, canonical_json_bytes(history), replace=True)
        except (OSError, ValueError, TypeError):
            recorded = False
            _LOGGER.warning("Admin change committed; history record is pending.")
        return {"revision": sha256(encoded).hexdigest(), "history_recorded": recorded}

    # ---- 조회 ----
    def overview(self, token):
        """공간·사용자·배정 요청 전체. 토큰·지문은 돌려주지 않는다."""
        policy, revision = self.policy._load()
        self._admin(policy, token)
        requests = self._requests()["requests"]
        tenants = [{"id": tenant_id, "display_name": tenant.get("display_name", tenant_id),
                    "profiles": sorted(tenant["profiles"]),
                    "member_count": sum(tenant_id in user["memberships"] for user in policy["users"].values())}
                   for tenant_id, tenant in sorted(policy["tenants"].items())]
        users = [{"id": user_id, "display_name": user.get("display_name", user_id),
                  "admin": user.get("admin") is True, "default_tenant": _default_tenant(user),
                  "memberships": {tenant: {"permissions": [name for name in PERMISSION_ORDER
                                                          if name in membership["permissions"]],
                                           "profiles": list(membership["profiles"]),
                                           "default_profile": membership["default_profile"]}
                                  for tenant, membership in sorted(user["memberships"].items())},
                  "request": requests.get(user_id) if not user["memberships"] else None}
                 for user_id, user in sorted(policy["users"].items(),
                                             key=lambda pair: pair[1].get("display_name", pair[0]))]
        return {"revision": revision, "tenants": tenants, "users": users,
                "permissions": list(PERMISSION_ORDER), "default_permissions": list(DEFAULT_PERMISSIONS)}

    def history(self, token, *, tenant=None, user_id=None, limit=50):
        policy, _ = self.policy._load()
        self._admin(policy, token)
        events = [event for event in self._history()["events"]
                  if (tenant is None or event.get("tenant") == tenant)
                  and (user_id is None or event.get("user_id") == user_id)]
        return {"events": list(reversed(events))[:limit]}

    # ---- 공간 ----
    def create_workspace(self, token, *, expected_revision, workspace_id, display_name):
        try:
            _id(workspace_id)
            name = normalize_name(display_name)
        except ValueError:
            raise AuthError(422, "invalid_workspace", "공간 ID(영문 소문자로 시작)와 이름을 확인해 주세요.") from None
        with _locked_policy_write(self.auth):
            policy, revision = self.policy._load()
            actor = self._admin(policy, token)
            if workspace_id in policy["tenants"]:
                raise AuthError(409, "workspace_exists", "같은 ID의 공간이 이미 있습니다.")
            if any(tenant.get("display_name", tid) == name for tid, tenant in policy["tenants"].items()):
                raise AuthError(409, "workspace_name_exists", "같은 이름의 공간이 이미 있습니다.")
            if expected_revision != revision:
                raise AuthError(409, "conflict", "다른 관리자가 먼저 바꿨습니다. 새로 읽은 뒤 다시 해 주세요.")
            directory = self.policy._root / workspace_id
            # 이전 자료가 있는 폴더를 새 공간으로 채택하지 않는다(빈 폴더만 이어 쓴다).
            if directory.is_symlink() or (directory.exists() and (not directory.is_dir() or any(directory.iterdir()))):
                raise AuthError(409, "workspace_folder_in_use", "같은 이름의 자료 폴더가 이미 있어 만들 수 없습니다.")
            if not directory.exists():
                directory.mkdir(mode=0o700)
                _sync_directory(self.policy._root)
            policy["tenants"][workspace_id] = {"display_name": name,
                                               "profiles": {"default": {"domain": None, "viewpoint": None}}}
            return {**self._commit(policy, revision, expected_revision, actor,
                                   {"kind": "workspace_created", "tenant": workspace_id, "display_name": name}),
                    "workspace_id": workspace_id}

    def rename_workspace(self, token, *, expected_revision, workspace_id, display_name):
        try:
            name = normalize_name(display_name)
        except ValueError:
            raise AuthError(422, "invalid_workspace", "공간 이름을 확인해 주세요.") from None
        with _locked_policy_write(self.auth):
            policy, revision = self.policy._load()
            actor = self._admin(policy, token)
            tenant = policy["tenants"].get(workspace_id)
            if tenant is None:
                raise AuthError(404, "workspace_not_found", "공간을 찾을 수 없습니다.")
            if any(other.get("display_name", tid) == name for tid, other in policy["tenants"].items() if tid != workspace_id):
                raise AuthError(409, "workspace_name_exists", "같은 이름의 공간이 이미 있습니다.")
            before = tenant.get("display_name", workspace_id)
            tenant["display_name"] = name
            return self._commit(policy, revision, expected_revision, actor,
                                {"kind": "workspace_renamed", "tenant": workspace_id, "before": before, "display_name": name})

    # ---- 소속 ----
    def set_membership(self, token, *, expected_revision, user_id, workspace_id, permissions):
        """사람을 공간에 넣거나 권한을 바꾼다. 쓰기 권한에는 읽기가 함께 붙는다."""
        if (type(permissions) is not list or not permissions or len(set(permissions)) != len(permissions)
                or not set(permissions) <= _PERMISSIONS):
            raise AuthError(422, "invalid_permissions", "권한을 확인해 주세요.")
        selected = [name for name in PERMISSION_ORDER if name in {*permissions, "read"}]
        with _locked_policy_write(self.auth):
            policy, revision = self.policy._load()
            actor = self._admin(policy, token)
            user = policy["users"].get(user_id)
            tenant = policy["tenants"].get(workspace_id)
            if user is None or tenant is None:
                raise AuthError(404, "not_found", "사용자나 공간을 찾을 수 없습니다.")
            user["default_tenant"] = _default_tenant(user) or workspace_id
            current = user["memberships"].get(workspace_id)
            before = None if current is None else sorted(current["permissions"])
            if current is None:
                default = "default" if "default" in tenant["profiles"] else sorted(tenant["profiles"])[0]
                user["memberships"][workspace_id] = {"permissions": selected, "profiles": sorted(tenant["profiles"]),
                                                     "default_profile": default}
            else:
                current["permissions"] = selected
            result = self._commit(policy, revision, expected_revision, actor,
                                  {"kind": "membership_added" if current is None else "membership_changed",
                                   "tenant": workspace_id, "user_id": user_id, "before": before, "permissions": selected})
            self._clear_request(user_id)
            return result

    def remove_membership(self, token, *, expected_revision, user_id, workspace_id):
        with _locked_policy_write(self.auth):
            policy, revision = self.policy._load()
            actor = self._admin(policy, token)
            user = policy["users"].get(user_id)
            if user is None or workspace_id not in user["memberships"]:
                raise AuthError(404, "not_found", "이 사람은 이 공간에 없습니다.")
            # 마지막 소속을 빼기 전에 배정 때 남은 요청을 지운다. 판본 충돌 시에는 건드리지 않는다.
            if len(user["memberships"]) == 1 and expected_revision == revision:
                self._clear_request(user_id, required=True)
            before = sorted(user["memberships"].pop(workspace_id)["permissions"])
            if user.get("default_tenant") == workspace_id or (not user["memberships"] and "default_tenant" in user):
                user["default_tenant"] = next(iter(sorted(user["memberships"])), None)
            return self._commit(policy, revision, expected_revision, actor,
                                {"kind": "membership_removed", "tenant": workspace_id, "user_id": user_id, "before": before})

    # ---- 배정 요청(배정 대기 화면) ----
    def _clear_request(self, user_id, *, required=False):
        try:
            value = self._requests()
            if value["requests"].pop(user_id, None) is not None:
                self._write_requests(value)
        except (OSError, ValueError, TypeError, RecursionError):
            if required:
                raise AuthError(503, "access_unavailable", "배정 요청을 정리하지 못해 소속을 유지했습니다. 다시 시도해 주세요.") from None
            _LOGGER.warning("Access request cleanup is pending.")

    def request_access(self, token, note=""):
        """배정 대기 중인 본인이 관리자에게 배정을 요청하거나 다시 알린다(10분에 한 번)."""
        if type(note) is not str or len(note) > MAX_REQUEST_NOTE:
            raise AuthError(422, "invalid_note", "남길 말은 500자까지 쓸 수 있습니다.")
        with self.auth._guard():
            self.auth._recover()
            policy, _ = self.policy._load()
            user_id = self.policy._authenticate(policy, token)
            if policy["users"][user_id]["memberships"]:
                raise AuthError(409, "already_assigned", "이미 공간에 배정되었습니다. 다시 확인해 주세요.")
            value = self._requests()
            now = self.clock().astimezone(timezone.utc)
            previous = value["requests"].get(user_id)
            if previous is not None:
                last = datetime.fromisoformat(previous["notified_at"])
                if now - last < RENOTIFY_AFTER:
                    raise AuthError(429, "renotify_too_soon", "다시 알리기는 10분 뒤에 할 수 있습니다.")
            value["requests"][user_id] = {
                "requested_at": previous["requested_at"] if previous else now.isoformat(),
                "notified_at": now.isoformat(), "count": (previous["count"] + 1) if previous else 1,
                "note": note.strip() or (previous or {}).get("note", "")}
            self._write_requests(value)
            return self._my_request(policy, value["requests"][user_id])

    def my_request(self, token):
        policy, _ = self.policy._load()
        user_id = self.policy._authenticate(policy, token)
        request = None if policy["users"][user_id]["memberships"] else self._requests()["requests"].get(user_id)
        return self._my_request(policy, request)

    def _my_request(self, policy, request):
        admins = sum(user.get("admin") is True for user in policy["users"].values())
        if request is None:
            return {"request": None, "admin_count": admins}
        next_at = datetime.fromisoformat(request["notified_at"]) + RENOTIFY_AFTER
        return {"request": request, "admin_count": admins, "renotify_after": next_at.isoformat()}


def set_admin(auth, display_name, admin):
    """서버 명령 전용: 이름으로 찾은 계정의 관리자 표시를 켜거나 끈다."""
    name = normalize_name(display_name)
    with _locked_policy_write(auth):
        policy, _ = auth.policy._load()
        matches = [uid for uid, user in policy["users"].items() if user.get("display_name", uid) == name]
        if len(matches) != 1:
            raise AccessDenied()
        user = policy["users"][matches[0]]
        if admin:
            user["admin"] = True
        else:
            user.pop("admin", None)
        auth.policy._validate_policy(policy)
        encoded = canonical_json_bytes(policy)
        if len(encoded) > MAX_POLICY_BYTES:
            raise PolicyError()
        auth._commit_policy(encoded)
        return matches[0]

