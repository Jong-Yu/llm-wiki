"""관리자 영역: 관리자 표시 계정만 공간·소속을 바꾸고, 판본 충돌·기존 자료·토큰을 지킨다(D-176)."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from core.common.json_codec import canonical_json_bytes
from core.modules.access.admin import AdminService, set_admin
from core.modules.access.policy import MAX_POLICY_BYTES, PolicyError
from core.runtime.application import create_application
from core.tests.poc_access.fixtures import grant_test_membership
from core.tests.poc_access.test_auth import AuthFixture


class AdminTests(AuthFixture):
    def setUp(self):
        super().setUp()
        self.boss = grant_test_membership(self.policy, self.auth.signup("관리자"))
        self.waiting = self.auth.signup("새사람")
        set_admin(self.auth, "관리자", True)
        self.client = TestClient(create_application(self.policy, auth=self.auth), base_url="http://127.0.0.1:8766",
                                 raise_server_exceptions=False)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    def call(self, method, path, token, status=200, **body):
        response = self.client.request(method, "/api/v1" + path, headers={"Authorization": f"Bearer {token}"},
                                       json=body if method == "POST" else None, params=None)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()["data"] if status == 200 else response.json()["error"]

    def overview(self):
        return self.call("GET", "/admin/overview", self.boss["token"])

    def test_only_admin_accounts_can_open_admin_area(self):
        self.assertTrue(self.policy.describe(self.boss["token"])["is_admin"])
        self.assertFalse(self.policy.describe(self.waiting["token"])["is_admin"])
        error = self.call("GET", "/admin/overview", self.waiting["token"], 403)
        self.assertEqual(error["code"], "admin_required")
        self.call("GET", "/admin/overview", "x" * 48, 401)
        data = self.overview()
        names = {user["display_name"]: user for user in data["users"]}
        self.assertTrue(names["관리자"]["admin"])
        self.assertEqual(names["새사람"]["memberships"], {})
        self.assertNotIn("token_sha256", str(data))
        self.assertEqual(data["default_permissions"], ["read"])

    def test_create_workspace_assign_change_and_remove(self):
        tokens_before = {uid: user["token_sha256"] for uid, user in self.load_policy()["users"].items()}
        revision = self.overview()["revision"]
        made = self.call("POST", "/admin/workspaces", self.boss["token"], expected_revision=revision,
                         workspace_id="battery-team", display_name="배터리 팀")
        self.assertTrue((self.root / "battery-team").is_dir())
        self.assertTrue(made["history_recorded"])
        user_id = self.waiting["user_id"]
        before_access = self.policy.describe(self.waiting["token"])["access_revision"]
        # 쓰기만 골라도 읽기가 함께 붙는다.
        self.call("POST", "/admin/memberships", self.boss["token"], expected_revision=made["revision"],
                  user_id=user_id, workspace_id="battery-team", permissions=["write"])
        access = self.policy.describe(self.waiting["token"])
        self.assertEqual(access["default_tenant"], "battery-team")
        self.assertEqual(sorted(access["memberships"]["battery-team"]["permissions"]), ["read", "write"])
        self.assertNotEqual(access["access_revision"], before_access)
        self.policy.authorize(self.waiting["token"], "battery-team", "write")
        revision = self.overview()["revision"]
        renamed = self.call("POST", "/admin/workspaces/battery-team/rename", self.boss["token"],
                            expected_revision=revision, display_name="배터리 개발팀")
        self.assertEqual(self.policy.describe(self.waiting["token"])["memberships"]["battery-team"]["display_name"],
                         "배터리 개발팀")
        self.call("POST", "/admin/memberships/remove", self.boss["token"], expected_revision=renamed["revision"],
                  user_id=user_id, workspace_id="battery-team")
        access = self.policy.describe(self.waiting["token"])
        self.assertEqual((access["memberships"], access["default_tenant"]), ({}, None))
        # 토큰과 다른 자료는 그대로다.
        self.assertEqual({uid: user["token_sha256"] for uid, user in self.load_policy()["users"].items()}, tokens_before)
        self.assertTrue((self.root / "battery-team").is_dir())
        events = self.call("GET", "/admin/history", self.boss["token"])["events"]
        self.assertEqual([event["kind"] for event in events],
                         ["membership_removed", "workspace_renamed", "membership_added", "workspace_created"])
        only = self.client.get("/api/v1/admin/history", params={"user_id": user_id},
                               headers={"Authorization": f"Bearer {self.boss['token']}"}).json()["data"]["events"]
        self.assertEqual({event["user_id"] for event in only}, {user_id})

    def test_saving_permissions_preserves_implicit_default_tenant(self):
        user_id = self.waiting["user_id"]
        for tenant in ("team0", "team1"):
            grant_test_membership(self.policy, self.waiting, tenant=tenant)
        policy = self.load_policy()
        user = policy["users"][user_id]
        del user["default_tenant"]
        user["memberships"]["team1"]["permissions"] = ["read"]
        self.save_policy(policy)

        before = self.auth.login("새사람")
        overview = self.overview()
        listed = next(user for user in overview["users"] if user["id"] == user_id)
        self.call("POST", "/admin/memberships", self.boss["token"], expected_revision=overview["revision"],
                  user_id=user_id, workspace_id="team1", permissions=["read"])
        after = self.auth.login("새사람")
        self.assertEqual(before["default_tenant"], "team0")
        self.assertEqual(after["default_tenant"], before["default_tenant"])
        self.assertEqual(after["access_revision"], before["access_revision"])
        self.assertEqual(listed["default_tenant"], before["default_tenant"])

    def test_stale_revision_conflicts_and_bad_inputs_are_rejected(self):
        revision = self.overview()["revision"]
        self.call("POST", "/admin/workspaces", self.boss["token"], expected_revision=revision,
                  workspace_id="one", display_name="하나")
        error = self.call("POST", "/admin/workspaces", self.boss["token"], 409, expected_revision=revision,
                          workspace_id="two", display_name="둘")
        self.assertEqual(error["code"], "conflict")
        self.assertFalse((self.root / "two").exists())
        current = self.overview()["revision"]
        self.assertEqual(self.call("POST", "/admin/workspaces", self.boss["token"], 409, expected_revision=current,
                                   workspace_id="one", display_name="다른 이름")["code"], "workspace_exists")
        self.assertEqual(self.call("POST", "/admin/workspaces", self.boss["token"], 409, expected_revision=current,
                                   workspace_id="three", display_name="하나")["code"], "workspace_name_exists")
        # 자료가 있는 폴더는 새 공간으로 채택하지 않는다.
        (self.root / "used").mkdir()
        (self.root / "used" / "keep.md").write_text("남은 자료")
        self.assertEqual(self.call("POST", "/admin/workspaces", self.boss["token"], 409, expected_revision=current,
                                   workspace_id="used", display_name="쓰던 폴더")["code"], "workspace_folder_in_use")
        self.assertEqual((self.root / "used" / "keep.md").read_text(), "남은 자료")
        self.call("POST", "/admin/workspaces", self.boss["token"], 422, expected_revision=current,
                  workspace_id="Bad ID", display_name="x")
        self.call("POST", "/admin/memberships", self.boss["token"], 422, expected_revision=current,
                  user_id=self.waiting["user_id"], workspace_id="one", permissions=["admin"])
        self.call("POST", "/admin/memberships", self.boss["token"], 404, expected_revision=current,
                  user_id=self.waiting["user_id"], workspace_id="none", permissions=["read"])
        # 일반 사용자는 바꿀 수 없다.
        self.call("POST", "/admin/memberships", self.waiting["token"], 403, expected_revision=current,
                  user_id=self.waiting["user_id"], workspace_id="one", permissions=["read"])

    def test_parallel_changes_with_same_revision_commit_once(self):
        revision = self.overview()["revision"]
        service = AdminService(self.auth)

        def create(index):
            try:
                return service.create_workspace(self.boss["token"], expected_revision=revision,
                                                workspace_id=f"team-{index}", display_name=f"팀 {index}")
            except Exception as error:
                return error

        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(create, range(4)))
        self.assertEqual(sum(type(result) is dict for result in results), 1)
        self.assertEqual(len([name for name in self.load_policy()["tenants"] if name.startswith("team-")]), 1)

    def test_pending_signup_cleanup_blocks_policy_changes_until_retry(self):
        unlink = Path.unlink

        def fail_pending(path, *args, **kwargs):
            if path == self.auth.pending:
                raise OSError("가입 기록 정리 실패")
            return unlink(path, *args, **kwargs)

        with patch.object(Path, "unlink", fail_pending):
            user = self.auth.signup("가입자")
            before = self.config.read_bytes()
            workspace = dict(expected_revision=user["policy_revision"], workspace_id="team", display_name="팀")
            error = self.call("POST", "/admin/workspaces", self.boss["token"], 503, **workspace)
            self.assertEqual(error["code"], "access_unavailable")
            self.assertFalse((self.root / "team").exists())
            self.call("POST", "/admin/memberships", self.boss["token"], 503,
                      expected_revision=user["policy_revision"], user_id=user["user_id"],
                      workspace_id="sdv-platform", permissions=["read"])
            with self.assertRaises(PolicyError):
                set_admin(self.auth, "가입자", True)
            self.assertEqual(self.config.read_bytes(), before)
            self.assertTrue(self.auth.pending.exists())

        self.call("POST", "/admin/workspaces", self.boss["token"], **workspace)
        self.assertFalse(self.auth.pending.exists())
        set_admin(self.auth, "가입자", True)
        logged_in = self.restart().login("가입자")
        self.assertEqual(logged_in["token"], user["token"])
        self.assertTrue(logged_in["is_admin"])

    def test_history_failure_keeps_committed_change(self):
        revision = self.overview()["revision"]
        with patch.object(AdminService, "_history", side_effect=OSError()):
            result = AdminService(self.auth).create_workspace(self.boss["token"], expected_revision=revision,
                                                             workspace_id="kept", display_name="남음")
        self.assertFalse(result["history_recorded"])
        self.assertIn("kept", self.load_policy()["tenants"])

    def test_waiting_user_requests_access_and_assignment_clears_it(self):
        mine = self.call("GET", "/access-requests/me", self.waiting["token"])
        self.assertEqual((mine["request"], mine["admin_count"]), (None, 1))
        sent = self.call("POST", "/access-requests", self.waiting["token"], note="배터리 문서를 봐야 합니다")
        self.assertEqual(sent["request"]["count"], 1)
        self.assertEqual(self.call("POST", "/access-requests", self.waiting["token"], 429)["code"], "renotify_too_soon")
        later = datetime.now(timezone.utc) + timedelta(minutes=11)
        again = AdminService(self.auth, clock=lambda: later).request_access(self.waiting["token"])
        self.assertEqual((again["request"]["count"], again["request"]["note"]), (2, "배터리 문서를 봐야 합니다"))
        listed = {user["display_name"]: user for user in self.overview()["users"]}
        self.assertEqual(listed["새사람"]["request"]["count"], 2)
        self.assertEqual(self.call("POST", "/access-requests", self.boss["token"], 409)["code"], "already_assigned")
        revision = self.overview()["revision"]
        self.call("POST", "/admin/memberships", self.boss["token"], expected_revision=revision,
                  user_id=self.waiting["user_id"], workspace_id="sdv-platform", permissions=["read"])
        self.assertIsNone(self.call("GET", "/access-requests/me", self.waiting["token"])["request"])

    def test_failed_request_cleanup_is_hidden_and_retried_before_last_removal(self):
        token = self.waiting["token"]
        membership = dict(user_id=self.waiting["user_id"], workspace_id="sdv-platform")
        self.call("POST", "/access-requests", token, note="이전 요청")
        revision = self.overview()["revision"]
        with patch.object(AdminService, "_write_requests", side_effect=OSError("요청 정리 실패")):
            assigned = self.call("POST", "/admin/memberships", self.boss["token"], expected_revision=revision,
                                 permissions=["read"], **membership)
        self.assertEqual(self.call("GET", "/access-requests/me", token), {"request": None, "admin_count": 1})
        self.call("POST", "/admin/memberships/remove", self.boss["token"],
                  expected_revision=assigned["revision"], **membership)
        listed = next(user for user in self.overview()["users"] if user["id"] == membership["user_id"])
        self.assertIsNone(listed["request"])
        fresh = self.call("POST", "/access-requests", token)["request"]
        self.assertEqual((fresh["count"], fresh["note"]), (1, ""))

    def test_persistent_request_cleanup_failure_keeps_last_membership(self):
        membership = dict(user_id=self.waiting["user_id"], workspace_id="sdv-platform")
        self.call("POST", "/access-requests", self.waiting["token"])
        revision = self.overview()["revision"]
        with patch.object(AdminService, "_write_requests", side_effect=OSError("요청 정리 실패")) as write:
            assigned = self.call("POST", "/admin/memberships", self.boss["token"], expected_revision=revision,
                                 permissions=["read"], **membership)
            write.reset_mock()
            error = self.call("POST", "/admin/memberships/remove", self.boss["token"], 409,
                              expected_revision=revision, **membership)
            self.assertEqual(error["code"], "conflict")
            write.assert_not_called()
            error = self.call("POST", "/admin/memberships/remove", self.boss["token"], 503,
                              expected_revision=assigned["revision"], **membership)
            self.assertEqual(error["code"], "access_unavailable")
        self.assertEqual(self.overview()["revision"], assigned["revision"])
        self.assertIn("sdv-platform", self.policy.describe(self.waiting["token"])["memberships"])

    def test_admin_flag_survives_signup_and_server_restart(self):
        self.auth.signup("세번째")
        self.assertTrue(self.restart().policy.describe(self.boss["token"])["is_admin"])
        set_admin(self.auth, "관리자", False)
        self.assertNotIn("admin", self.load_policy()["users"][self.boss["user_id"]])
        self.call("GET", "/admin/overview", self.boss["token"], 403)


class AdminCommandTests(AuthFixture):
    def test_grant_respects_encoded_policy_size_limit(self):
        from tools.access_admin import main
        user = self.auth.signup("운영자")
        args = ["--access-config", str(self.config), "--tenant-root", str(self.root), "--name", "운영자"]
        (self.root / "team").mkdir()
        policy = self.load_policy()
        profiles = {f"p{i}": {"domain": "", "viewpoint": None} for i in range(1024)}
        policy["tenants"]["team"] = {"profiles": profiles}
        # 관리자 지정 후 정확히 한도가 되도록 각 프로필에 남은 바이트를 나눠 채운다.
        account = policy["users"][user["user_id"]]
        account["admin"] = True
        width, extra = divmod(MAX_POLICY_BYTES - len(canonical_json_bytes(policy)), len(profiles))
        for i, profile in enumerate(profiles.values()):
            profile["domain"] = "a" * (width + (i < extra))
        del account["admin"]
        exact = canonical_json_bytes(policy)
        profiles["p0"]["domain"] += "a"
        before = canonical_json_bytes(policy)
        self.config.write_bytes(before)
        self.assertEqual(main(args), 1)
        self.assertEqual(self.config.read_bytes(), before)
        self.assertFalse(self.restart().login("운영자")["is_admin"])

        self.config.write_bytes(exact)
        self.assertEqual(main(args), 0)
        self.assertEqual(self.config.stat().st_size, MAX_POLICY_BYTES)
        self.assertTrue(self.restart().login("운영자")["is_admin"])
        self.assertEqual(main(args + ["--revoke"]), 0)
        self.assertEqual(self.config.read_bytes(), exact)

    def test_command_grants_and_revokes_by_display_name(self):
        from tools.access_admin import main
        user = self.auth.signup("운영자")
        args = ["--access-config", str(self.config), "--tenant-root", str(self.root), "--name", "운영자"]
        self.assertEqual(main(args), 0)
        self.assertIs(self.load_policy()["users"][user["user_id"]]["admin"], True)
        self.assertEqual(main(args + ["--revoke"]), 0)
        self.assertNotIn("admin", self.load_policy()["users"][user["user_id"]])
        self.assertEqual(main(args[:-1] + ["없는 사람"]), 1)
