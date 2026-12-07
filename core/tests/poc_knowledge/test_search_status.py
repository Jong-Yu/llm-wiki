"""검색 결과에 목록과 같은 추출 상태를 붙이는 include_status를 격리 서버에서 검사한다."""
from copy import deepcopy

from core.modules.ontology.store import OntologyStore
from core.tests.poc_knowledge.test_storage import ENTITIES, RELATIONS
from core.tests.poc_mcp.test_server_integration import ServerFixture


class SearchStatusTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.write("A uses B.\n")
        store = self.policy.authorize(self.token, self.tenant, "read").store
        store.save("plain.md", "A plain note.\n", expected_revision=None)
        OntologyStore(store).generate("example.md", store.read("example.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        self.path = f"/api/v1/tenants/{self.tenant}/documents/search"

    def statuses(self, **params):
        response = self.client.get(self.path, params={"query": "A", **params}, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        return {match["document"]: match.get("graph_status") for match in response.json()["data"]["matches"]}

    def test_status_only_when_requested_for_both_search_kinds(self):
        self.assertEqual(self.statuses(), {"example.md": None, "plain.md": None})
        for group in ("false", "true"):
            with self.subTest(group_sources=group):
                self.assertEqual(self.statuses(include_status="true", group_sources=group),
                                 {"example.md": "ready", "plain.md": "missing"})
