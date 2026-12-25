"""할 일 묶음 조회: 종류·문서·글자 거르기, 개수, 시간순 페이지, 본인 내용 확인 합치기."""
from copy import deepcopy
from unittest.mock import patch

from core.api.dependencies import access_value
from core.modules.documents.store import WikiStore
from core.modules.knowledge.todo import todo_query
from core.modules.ontology.store import OntologyStore
from core.modules.reviews.store import ReviewStore
from core.tests.poc_knowledge.test_storage import CANDIDATES, ENTITIES, RELATIONS
from core.tests.poc_mcp.test_server_integration import ServerFixture


class FakeNotifications:
    """알림 저장소 대신 내용 확인 알림 두 쪽을 돌려준다(같은 작업은 최근 것 하나만 남아야 함)."""

    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def list(self, *, filter, limit, cursor):
        self.calls.append((filter, cursor))
        index = int(cursor or 0)
        return {"items": self.pages[index], "next_cursor": str(index + 1) if index + 1 < len(self.pages) else None}


def approval(workflow, sequence, created, title):
    return {"kind": "approval_required", "workflow_id": workflow, "sequence": sequence,
            "created_at": created, "title": title, "notification_id": f"n{sequence}"}


class TodoQueryTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.write("A uses B.\n")
        scope = self.policy.authorize(self.token, self.tenant, "read")
        self.store = scope.store
        ontology = OntologyStore(self.store)
        ontology.generate("example.md", self.store.read("example.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS),
                          deepcopy(CANDIDATES))
        self.store.save("battery.md", "A uses B.\n", expected_revision=None)
        ontology.generate("battery.md", self.store.read("battery.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS),
                          deepcopy(CANDIDATES))
        self.prefix = f"/api/v1/tenants/{self.tenant}"
        self.actor = access_value(scope)

    def query(self, **fields):
        response = self.client.post(self.prefix + "/todo/query", headers=self.headers(), json=fields)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]

    def test_counts_filters_and_pages_without_writes(self):
        with patch.object(WikiStore, "save", side_effect=AssertionError("read must not save")), \
                patch.object(ReviewStore, "_commit_locked", side_effect=AssertionError("read must not judge")):
            everything = self.query()
            self.assertGreater(everything["kind_counts"]["relation"], 0)
            self.assertEqual(everything["kind_counts"]["all"], everything["total_items"])
            self.assertEqual({chip["document"] for chip in everything["documents"]}, {"example.md", "battery.md"})
            for item in everything["items"]:
                self.assertIn(item["todo_kind"], {"relation", "extract", "content"})
            only = self.query(document="battery.md")
            self.assertTrue(all(item["document"] == "battery.md" for item in only["items"]))
            # 문서를 골라도 다른 문서 칩은 남고, 종류 개수는 고른 문서 안에서 센다.
            self.assertEqual({chip["document"] for chip in only["documents"]}, {"example.md", "battery.md"})
            self.assertLess(only["kind_counts"]["all"], everything["kind_counts"]["all"])
            searched = self.query(text="BATTERY")
            self.assertEqual({item["document"] for item in searched["items"]}, {"battery.md"})
            none = self.query(text="없는 글자")
            self.assertEqual(none["kind_counts"]["all"], 0)
            self.assertEqual(none["items"], [])
            content = self.query(kind="content")
            self.assertEqual(content["items"], [])
            self.assertEqual(content["kind_counts"]["relation"], everything["kind_counts"]["relation"])
            first = self.query(limit=1)
            self.assertIsNotNone(first["next_cursor"])
            second = self.query(limit=1, cursor=first["next_cursor"])
            self.assertNotEqual(first["items"][0]["key"], second["items"][0]["key"])
            # 다른 거르기로 이어 읽으면 이전 기준의 cursor를 거부한다.
            response = self.client.post(self.prefix + "/todo/query", headers=self.headers(),
                                        json={"limit": 1, "kind": "extract", "cursor": first["next_cursor"]})
            self.assertEqual(response.status_code, 422, response.text)
            self.assertEqual(response.json()["error"]["code"], "invalid_cursor")

    def test_display_labels_and_numbers_follow_scope_before_paging_and_filtering(self):
        items = self.query()["items"]
        self.assertEqual(len({item["display_number"] for item in items}), len(items))
        first = self.query(limit=1)["items"][0]
        self.assertEqual(first["display_number"], items[0]["display_number"])
        for item in items:
            if item["kind"] != "document_claim":
                continue
            self.assertEqual((item["subject_label"], item["object_label"]), ("B", "A"))
            self.assertEqual(item["claim"]["reviewed_value"]["subject"], "b")
            self.assertEqual(self.query(text=item["display_number"])["items"], [item])
            self.assertIn(item, self.query(document=item["document"])["items"])

    def test_only_claims_the_evidence_cannot_settle_wait_for_a_person(self):
        waiting = [item["claim"] for item in self.query(document="example.md")["items"]]
        self.assertEqual([claim["collection"] for claim in waiting], ["relation_candidates"])
        reviews = ReviewStore(self.store)
        value = reviews.query("example.md")
        relation = next(claim for claim in value["claims"] if claim["collection"] == "relations")
        # 근거가 있는 관계는 판단 기록 없이 쓰되 사람 승인으로 바꾸지 않는다.
        self.assertEqual((relation["decision"], relation["review_event_id"], relation["needs_review"]), ("unreviewed", None, False))
        self.assertEqual(len(value["effective_graph"]["relations"]), 1)
        self.assertTrue(value["needs_review"])
        # 사용자가 근거 있는 관계를 직접 보류하면 할 일에 남는다.
        value = reviews.review("example.md", action="defer", claim_id=relation["claim_id"], reason="확인 필요",
                               expected_state_revision=value["state_revision"], actor=self.actor)
        self.assertEqual({item["status"] for item in self.query(document="example.md")["items"]}, {"defer", "unreviewed"})
        reviews.review("example.md", action="reject", claim_id=waiting[0]["claim_id"], reason="관계 없음",
                       expected_state_revision=value["state_revision"], actor=self.actor)
        self.assertEqual([item["status"] for item in self.query(document="example.md")["items"]], ["defer"])

    def test_rejects_unknown_kind_and_long_text(self):
        for body in ({"kind": "other"}, {"text": "가" * 201}, {"limit": 0}):
            with self.subTest(body=body):
                response = self.client.post(self.prefix + "/todo/query", headers=self.headers(), json=body)
                self.assertEqual(response.status_code, 422, response.text)

    def test_content_checks_merge_newest_first_and_keep_latest_per_workflow(self):
        fake = FakeNotifications([
            [approval("w1", 5, "2026-12-07T09:00:00+09:00", "센서 규격"),
             approval("w2", 4, "2026-12-01T00:00:00+00:00", "옛 문서")],
            [approval("w1", 2, "2026-11-01T00:00:00+00:00", "센서 규격")],
        ])
        result = todo_query(self.store, self.actor, fake, limit=100)
        content = [item for item in result["items"] if item["todo_kind"] == "content"]
        self.assertEqual([item["workflow_id"] for item in content], ["w1", "w2"])
        self.assertEqual([item["display_number"] for item in content], ["T-002", "T-001"])
        self.assertEqual(content[0]["time"], "2026-12-07T09:00:00+09:00")
        self.assertEqual(result["kind_counts"]["content"], 2)
        self.assertEqual(fake.calls, [("approval", None), ("approval", "1")])
        # 시간이 있는 내용 확인이 시간 없는 항목보다 앞선다(최근 먼저).
        self.assertEqual(result["items"][0]["workflow_id"], "w1")
        searched = todo_query(self.store, self.actor, FakeNotifications(fake.pages), text="센서")
        self.assertEqual([item["key"] for item in searched["items"]], ["content:w1"])
        deferred = todo_query(self.store, self.actor, FakeNotifications(fake.pages), states=["defer"])
        self.assertEqual(deferred["kind_counts"]["content"], 0)
