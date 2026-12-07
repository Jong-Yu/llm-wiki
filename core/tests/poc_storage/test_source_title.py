"""같은 이름 등록 확인용 원본 제목 조회(GET /sources?title=)를 격리 서버에서 검사한다."""
import unicodedata
from uuid import uuid4

from core.tests.poc_mcp.test_server_integration import ServerFixture


class SourceTitleTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.path = f"/api/v1/tenants/{self.tenant}/sources"

    def create(self, title, content="body\n"):
        response = self.client.post(self.path, headers=self.headers(), json={
            "request_id": uuid4().hex, "title": title, "format": "txt", "content": content})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["data"]

    def find(self, title, **params):
        return self.client.get(self.path, params={"title": title, **params}, headers=self.headers())

    def test_exact_title_matches_newest_first_and_skip_trash(self):
        first = self.create("회의록")
        second = self.create(unicodedata.normalize("NFD", "회의록 "))
        self.create("회의록 2")
        response = self.find("  회의록")
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()["data"]
        self.assertEqual([item["source_id"] for item in data["matches"]], [second["source_id"], first["source_id"]])
        self.assertEqual(data["matches"][0]["version_count"], 1)
        self.assertIn("updated_at", data["matches"][0])
        self.assertFalse(data["truncated"])
        self.assertEqual(data["scanned"], 3)
        self.assertEqual(data["access"]["tenant"], self.tenant)
        limited = self.find("회의록", limit="1").json()["data"]
        self.assertEqual(len(limited["matches"]), 1)
        self.assertTrue(limited["truncated"])
        trash = self.client.post(f"{self.path}/{second['source_id']}/trash", headers=self.headers(),
                                 json={"expected_registration_revision": second["registration_revision"]})
        self.assertEqual(trash.status_code, 200, trash.text)
        self.assertEqual([item["source_id"] for item in self.find("회의록").json()["data"]["matches"]],
                         [first["source_id"]])
        self.assertEqual(self.find("없는 제목").json()["data"]["matches"], [])
        # 제목이 없으면 기존 목록 응답 그대로다.
        self.assertIn("next_cursor", self.client.get(self.path, headers=self.headers()).json()["data"])

    def test_invalid_title_queries_are_rejected(self):
        for params in ({"title": ""}, {"title": "a" * 201}, {"title": "a", "cursor": "abc"}):
            with self.subTest(params=params):
                self.assertEqual(self.client.get(self.path, params=params, headers=self.headers()).status_code, 422)
        self.assertEqual(self.find("   ").status_code, 422)

    def test_title_lookup_preserves_selected_profile_and_checks_membership(self):
        original = self.create("회의록")

        def allow_review(policy):
            policy["tenants"][self.tenant]["profiles"]["review"] = {"domain": "품질", "viewpoint": None}
            policy["users"][self.user["user_id"]]["memberships"][self.tenant]["profiles"].append("review")
        self.change_policy(allow_review)

        for profile in ("default", "review"):
            with self.subTest(profile=profile):
                result = self.find("회의록", profile=profile, limit=2)
                self.assertEqual(result.status_code, 200, result.text)
                data = result.json()["data"]
                self.assertEqual([item["source_id"] for item in data["matches"]], [original["source_id"]])
                self.assertEqual(data["access"]["profile_id"], profile)
                self.assertEqual(data["access"]["domain"], "품질" if profile == "review" else None)
        self.assertEqual(self.find("회의록", profile="unassigned").status_code, 403)
