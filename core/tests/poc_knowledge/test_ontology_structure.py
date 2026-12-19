"""유형별 개념 수·유형 거르기 개념 표·이웃 넓히기 단계를 격리 자료에서 검사한다."""
import unittest
from copy import deepcopy

from core.modules.documents.store import WikiStore
from core.modules.knowledge.concepts import ConceptStore
from core.modules.knowledge.schema import ConceptValidationError
from core.modules.reviews.store import ReviewStore
from core.modules.ontology.store import OntologyStore
from core.tests.poc_knowledge.test_storage import ACTOR, ENTITIES, RELATIONS, KnowledgeFixture
from core.tests.poc_mcp.test_server_integration import ServerFixture

BODY = "A uses B. B depends on C. C is part of D.\n"


class OntologyStructureTests(KnowledgeFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        source = self.document("chain.md", body=BODY)
        entities = [dict(id="a", label="A", type="system", evidence="A uses B."),
                    dict(id="b", label="B", type="system", evidence="A uses B."),
                    dict(id="c", label="C", type="person", evidence="B depends on C."),
                    dict(id="d", label="D", type="place", evidence="C is part of D.")]
        relations = [dict(subject="a", predicate="uses", object="b", evidence="A uses B."),
                     dict(subject="b", predicate="depends_on", object="c", evidence="B depends on C."),
                     dict(subject="c", predicate="part_of", object="d", evidence="C is part of D.")]
        self.ontology.generate("chain.md", source.revision, entities, relations)
        self.service = ConceptStore(WikiStore(self.root, tracked_reads=True), ACTOR)

    def state(self):
        ref = self.service.explore_search(kind="document", document="chain.md")["items"][0]["ref"]
        return ref["state_revision"]

    def test_type_counts_for_workspace_and_document(self):
        self.document("other.md", body="E uses F.\n")
        self.ontology.generate("other.md", self.wiki.read("other.md").revision,
            [dict(id="e", label="E", type="organization", evidence="E uses F."),
             dict(id="f", label="F", type="system", evidence="E uses F.")],
            [dict(subject="e", predicate="uses", object="f", evidence="E uses F.")])
        value = self.service.explore_types()
        counts = {item["type"]: item["count"] for item in value["types"]}
        self.assertEqual(len(value["types"]), 9)
        self.assertEqual((counts["system"], counts["person"], counts["place"], counts["organization"]), (3, 1, 1, 1))
        self.assertEqual((value["total"], value["other"], value["documents"]), (6, 0, 2))
        one = self.service.explore_types(document="chain.md")
        self.assertEqual(({item["type"]: item["count"] for item in one["types"]}["system"], one["total"],
                          one["documents"]), (2, 4, 1))
        # D-186: 관계 종류 목록은 이름별 개수를 많은 순으로 주고, AI 추출 그대로인 수를 함께 센다.
        self.assertEqual(value["relations"][0], {"label": "uses", "count": 2, "machine": 2})
        self.assertEqual({item["label"] for item in value["relations"]}, {"uses", "depends_on", "part_of"})
        self.assertTrue(value["relations_complete"])
        self.assertEqual([item["label"] for item in one["relations"]], ["depends_on", "part_of", "uses"])

    def test_concept_table_filters_by_type_with_relation_and_pending_counts(self):
        page = self.service.explore_search(kind="concept", concept_type="system")
        rows = {item["concept"]["name"]: (item["relation_count"], item["pending_count"]) for item in page["items"]}
        self.assertEqual(rows, {"A": (1, 1), "B": (2, 2)})
        self.assertEqual(page["total"], 2)
        claim = next(item for item in ReviewStore(self.wiki).query("chain.md")["claims"]
                     if item["collection"] == "relations" and item["value"]["predicate"] == "uses")
        ReviewStore(self.wiki).review("chain.md", action="accept", claim_id=claim["claim_id"], reason="확인",
            expected_state_revision=ReviewStore(self.wiki).query("chain.md")["state_revision"], actor=ACTOR)
        rows = {item["concept"]["name"]: item["pending_count"]
                for item in self.service.explore_search(kind="concept", concept_type="system")["items"]}
        self.assertEqual(rows, {"A": 0, "B": 1})
        for options in ({"concept_type": "event", "kind": "concept"}, {"concept_type": "system"},
                        {"concept_type": "system", "kind": "document"}):
            with self.subTest(options=options), self.assertRaises(ConceptValidationError):
                self.service.explore_search(**options)

    def test_neighbor_depth_expands_nearest_first_without_cursor(self):
        state = self.state()
        one = self.service.explore_neighbors("chain.md", "a", state)
        self.assertEqual((one["depth"], one["total"], [edge["label"] for edge in one["edges"]]), (1, 1, ["uses"]))
        two = self.service.explore_neighbors("chain.md", "a", state, depth=2)
        self.assertEqual([edge["label"] for edge in two["edges"]], ["uses", "depends_on"])
        self.assertEqual({item["entity_id"] for item in two["concepts"]}, {"a", "b", "c"})
        self.assertIsNone(two["next_cursor"])
        three = self.service.explore_neighbors("chain.md", "a", state, depth=3)
        self.assertEqual([edge["label"] for edge in three["edges"]], ["uses", "depends_on", "part_of"])
        capped = self.service.explore_neighbors("chain.md", "a", state, depth=3, limit=2)
        self.assertEqual((len(capped["edges"]), capped["total"]), (2, 3))
        for options in ({"depth": 4}, {"depth": 0}, {"depth": 2, "cursor": "x"}):
            with self.subTest(options=options), self.assertRaises(ConceptValidationError):
                self.service.explore_neighbors("chain.md", "a", state, **options)


class OntologyStructureHTTP(ServerFixture):
    def test_routes_return_counts_table_and_depth(self):
        self.write("A uses B.\n")
        store = self.policy.authorize(self.token, self.tenant, "read").store
        OntologyStore(store).generate("example.md", store.read("example.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        prefix = f"/api/v1/tenants/{self.tenant}/ontology/"
        types = self.client.post(prefix + "types", json={}, headers=self.headers())
        self.assertEqual(types.status_code, 200, types.text)
        self.assertEqual({item["type"]: item["count"] for item in types.json()["data"]["types"]}["system"], 2)
        table = self.client.post(prefix + "search", json={"kind": "concept", "concept_type": "system"}, headers=self.headers())
        self.assertEqual(table.status_code, 200, table.text)
        self.assertEqual({item["pending_count"] for item in table.json()["data"]["items"]}, {1})
        self.assertEqual(self.client.post(prefix + "search", json={"kind": "concept", "concept_type": "event"},
                                          headers=self.headers()).status_code, 422)
        state = table.json()["data"]["items"][0]["concept"]["ref"]["state_revision"]
        deep = self.client.post(prefix + "neighbors", json={"document": "example.md", "entity_id": "a",
            "expected_state_revision": state, "depth": 2}, headers=self.headers())
        self.assertEqual(deep.status_code, 200, deep.text)
        self.assertEqual(deep.json()["data"]["depth"], 2)
        self.assertEqual(self.client.post(prefix + "neighbors", json={"document": "example.md", "entity_id": "a",
            "expected_state_revision": state, "depth": 4}, headers=self.headers()).status_code, 422)


if __name__ == "__main__":
    unittest.main()
