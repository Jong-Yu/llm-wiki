"""여러 미발견 관계 판단을 한 번에 보내는 missing-decisions/batch를 격리 서버에서 검사한다."""
from copy import deepcopy
from uuid import uuid4

from core.api.dependencies import access_value
from core.modules.analysis_proposals.store import ProposalStore
from core.modules.ontology.store import OntologyStore
from core.tests.poc_mcp.test_server_integration import ServerFixture

BODY = "A uses B. A depends on C.\n"
ENTITIES = [{"id": char.lower(), "label": char, "type": "system", "evidence": BODY.strip()} for char in "ABC"]
RELATIONS = [{"subject": "a", "predicate": "uses", "object": "b", "evidence": "A uses B."},
             {"subject": "a", "predicate": "depends_on", "object": "c", "evidence": "A depends on C."}]


class MissingDecisionBatchTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.write(BODY)
        scope = self.policy.authorize(self.token, self.tenant, "read")
        store = scope.store
        OntologyStore(store).generate("example.md", store.read("example.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        target = ProposalStore(store, access_value(scope))._capture("example.md", [])
        target = next(item for item in target["documents"] if item["document"] == "example.md")
        response = self.client.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals", headers=self.headers(), json={
            "request_id": uuid4().hex, "document": "example.md",
            "expected_source_revision": target["source"]["revision"],
            "expected_state_revision": target["review"]["state_revision"],
            "submission": {"schema_version": 3, "entities": deepcopy(ENTITIES), "relations": [],
                           "relation_candidates": [], "attributes": []}})
        self.assertIn(response.status_code, (200, 201), response.text)
        self.proposal = response.json()["data"]
        self.path = f"/api/v1/tenants/{self.tenant}/analysis-proposals/{self.proposal['proposal_id']}"

    def missing(self):
        previous = self.proposal["basis"]["previous"]["claims"]
        return [claim["claim_id"] for claim in previous if claim["collection"] == "relations"]

    def body(self, items, **changes):
        return {"request_id": uuid4().hex, "expected_state_revision": self.proposal["state_revision"],
                "candidate_revision": self.proposal["candidate_ref"]["candidate_revision"], "action": "reextract",
                "reason": "다시 추출해 확인", "items": items, **changes}

    def test_batch_records_all_decisions_and_replays(self):
        ids = self.missing()
        self.assertEqual(len(ids), 2)
        items = [{"decision_id": uuid4().hex, "old_claim_id": ids[0], "evidence": "A uses B."},
                 {"decision_id": uuid4().hex, "old_claim_id": ids[1]}]
        body = self.body(items)
        response = self.client.post(self.path + "/missing-decisions/batch", json=body, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()["data"]
        self.assertEqual([(item["decision_id"], item["old_claim_id"], item["action"]) for item in data["decisions"]],
                         [(item["decision_id"], item["old_claim_id"], "reextract") for item in items])
        self.assertEqual(data["decisions"][0]["evidence"], "A uses B.")
        replay = self.client.post(self.path + "/missing-decisions/batch", json=body, headers=self.headers())
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(len(replay.json()["data"]["decisions"]), 2)
        changed = self.client.post(self.path + "/missing-decisions/batch", json={**body, "reason": "다른 이유"},
                                   headers=self.headers())
        self.assertEqual(changed.status_code, 409, changed.text)

    def test_invalid_batch_records_nothing(self):
        ids = self.missing()
        good = {"decision_id": uuid4().hex, "old_claim_id": ids[0]}
        cases = [
            ([good, {"decision_id": uuid4().hex, "old_claim_id": "0" * 64}], {}),  # 사라지지 않은 관계
            ([good, {"decision_id": uuid4().hex, "old_claim_id": ids[1], "evidence": "없는 문장"}], {}),
            ([good, {"decision_id": good["decision_id"], "old_claim_id": ids[1]}], {}),  # 같은 판단 ID
            ([good, {"decision_id": uuid4().hex, "old_claim_id": ids[0]}], {}),  # 같은 관계 두 번
            ([good], {"action": "exclude"}),  # 전체 원문 확인 없음
        ]
        for items, changes in cases:
            with self.subTest(changes=changes, count=len(items)):
                response = self.client.post(self.path + "/missing-decisions/batch", json=self.body(items, **changes),
                                            headers=self.headers())
                self.assertIn(response.status_code, (400, 409, 422), response.text)
        for body in (self.body([], ), self.body([good], action="keep"), self.body([good], reason="")):
            self.assertEqual(self.client.post(self.path + "/missing-decisions/batch", json=body,
                                              headers=self.headers()).status_code, 422)
        current = self.client.get(self.path, headers=self.headers()).json()["data"]
        self.assertEqual(current["decisions"], [])
        self.assertEqual(current["state_revision"], self.proposal["state_revision"])
        stale = self.client.post(self.path + "/missing-decisions/batch",
            json=self.body([good], expected_state_revision="0" * 64), headers=self.headers())
        self.assertEqual(stale.status_code, 409, stale.text)
