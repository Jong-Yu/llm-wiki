"""원본 ID·대상 문서로 본인 분석 작업을 찾는 GET /analysis-jobs/for-target을 격리 서버에서 검사한다."""
from uuid import uuid4

from core.tests.poc_mcp.test_server_integration import ServerFixture


class FindJobsTests(ServerFixture):
    def registration(self, title, document):
        response = self.client.post(f"/api/v1/tenants/{self.tenant}/sources", headers=self.headers(), json={
            "request_id": uuid4().hex, "title": title, "format": "txt", "content": f"# {title}\nA includes B.\n"})
        self.assertEqual(response.status_code, 201, response.text)
        source = response.json()["data"]
        job = self.mcp("analysis_registration_create", {"tenant": self.tenant, "request_id": uuid4().hex,
            "source_ref": {key: source[key] for key in ("source_id", "source_version", "source_sha256", "registration_revision")},
            "document": document, "title": title})
        self.assertTrue(job["ok"], job)
        return source, job

    def find(self, **params):
        return self.client.get(f"/api/v1/tenants/{self.tenant}/analysis-jobs/for-target", params=params,
                               headers=self.headers())

    def ids(self, **params):
        response = self.find(**params)
        self.assertEqual(response.status_code, 200, response.text)
        return [item["job_id"] for item in response.json()["data"]["items"]]

    def test_filters_by_source_and_document_newest_first(self):
        first_source, first = self.registration("First", "first.md")
        _, second = self.registration("Second", "second.md")
        self.assertEqual(self.ids(source_id=first_source["source_id"]), [first["job_id"]])
        self.assertEqual(self.ids(document="second.md"), [second["job_id"]])
        self.assertEqual(self.ids(source_id=first_source["source_id"], document="second.md"), [])
        self.assertEqual(self.ids(document="none.md"), [])
        data = self.find(document="first.md").json()["data"]
        item = data["items"][0]
        self.assertEqual(item["source_ref"]["source_id"], first_source["source_id"])
        self.assertEqual(item["registration"]["title"], "First")
        self.assertEqual((data["matched"], data["truncated"], data["scanned"]), (1, False, 2))
        self.assertEqual(data["access"]["tenant"], self.tenant)

    def test_limit_marks_truncation_and_invalid_queries_fail(self):
        source, older = self.registration("Same", "same.md")
        newer = self.mcp("analysis_registration_create", {"tenant": self.tenant, "request_id": uuid4().hex,
            "source_ref": {key: source[key] for key in ("source_id", "source_version", "source_sha256", "registration_revision")},
            "document": "same-2.md", "title": "Same"})
        self.assertTrue(newer["ok"], newer)
        data = self.find(source_id=source["source_id"], limit="1").json()["data"]
        self.assertEqual([item["job_id"] for item in data["items"]], [newer["job_id"]])
        self.assertEqual((data["matched"], data["truncated"]), (2, True))
        for params in ({}, {"source_id": "x"}, {"document": ""}, {"document": "a.md", "limit": "0"},
                       {"document": "a.md", "limit": "1x"}):
            with self.subTest(params=params):
                self.assertEqual(self.find(**params).status_code, 422)
