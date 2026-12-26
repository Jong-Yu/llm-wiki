"""소식: 다른 사람이 저장한 문서·관계 추출 요약을 7일 안에서 사람마다 모으고, 읽음·지움은 본인에게만 남는다."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from core.api.dependencies import access_value
from core.modules.documents import changes
from core.modules.knowledge.news import NewsStore
from core.modules.knowledge.tenant_aggregation import tenant_collect
from core.modules.ontology.store import OntologyStore
from core.tests.poc_knowledge.test_storage import CANDIDATES, ENTITIES, RELATIONS
from core.tests.poc_mcp.test_server_integration import ServerFixture


class NewsTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.write("A uses B.\n")
        scope = self.policy.authorize(self.token, self.tenant, "read")
        self.store = scope.store
        self.actor = access_value(scope)
        self.prefix = f"/api/v1/tenants/{self.tenant}"
        self.other = {"user_id": "colleague", "tenant": self.tenant, "profile_id": self.actor["profile_id"],
                      "domain": None, "viewpoint": None, "policy_revision": "0" * 64, "display_name": "김동료"}

    def post(self, path, status=200, **fields):
        response = self.client.post(self.prefix + path, headers=self.headers(), json=fields)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_other_saves_and_relation_summary_with_seen_and_dismiss(self):
        self.store.save("team.md", "A uses B.\n", expected_revision=None, actor=self.other, origin="human")
        current = self.store.read("team.md")
        self.store.save("team.md", "A uses B.\nB needs C.\n", expected_revision=current.revision,
                        actor=self.other, origin="human", reason="내용 보강")
        self.store.save("mine.md", "내 문서\n", expected_revision=None, actor=self.actor, origin="human")
        ontology = OntologyStore(self.store)
        ontology.generate("example.md", self.store.read("example.md").revision, deepcopy(ENTITIES), deepcopy(RELATIONS),
                          deepcopy(CANDIDATES))
        news = self.post("/news/query")["data"]
        kinds = {(item["kind"], item["document"]) for item in news["items"]}
        # 내가 저장한 문서는 소식이 아니다.
        self.assertIn(("document_saved", "team.md"), kinds)
        self.assertNotIn(("document_saved", "mine.md"), kinds)
        saved = next(item for item in news["items"] if item["kind"] == "document_saved")
        self.assertEqual((saved["actor_name"], saved["origin"], saved["count"]), ("김동료", "human", 2))
        relations = next(item for item in news["items"] if item["kind"] == "relations_ready")
        self.assertEqual(relations["count"], len(CANDIDATES))
        self.assertEqual(news["unread_count"], len(news["items"]))
        self.assertTrue(all(item["unread"] for item in news["items"]))

        self.post("/news/seen")
        seen = self.post("/news/query")["data"]
        self.assertEqual(seen["unread_count"], 0)
        self.assertEqual(self.post("/news/dismiss", keys=[saved["key"]])["data"]["updated"], 1)
        self.assertEqual(self.post("/news/dismiss", keys=[saved["key"]])["data"]["updated"], 0)
        after = self.post("/news/query")["data"]
        self.assertNotIn(saved["key"], [item["key"] for item in after["items"]])
        # 원래 작성 이력은 그대로다.
        self.assertEqual(self.store.read("team.md").content, "A uses B.\nB needs C.\n")
        # 다른 사람의 읽음·지움은 따로다.
        colleague = NewsStore(self.store, {key: value for key, value in self.other.items() if key != "display_name"}).query()
        self.assertTrue(colleague["unread_count"] > 0)
        self.assertNotIn(("document_saved", "team.md"),
                         {(item["kind"], item["document"]) for item in colleague["items"]})
        self.assertIn(("document_saved", "mine.md"),
                      {(item["kind"], item["document"]) for item in colleague["items"]})

    def test_published_pending_save_is_counted_without_repairing_the_journal(self):
        current = self.store.read("example.md")
        with patch.object(changes, "finish", side_effect=OSError):
            saved = self.store.save("example.md", current.content + "추가\n", expected_revision=current.revision,
                                    actor=self.other, origin="human")
        self.assertEqual(saved.audit_status, "pending_reconcile")
        ledger = changes.load(self.store, "example.md")
        news = NewsStore(self.store, self.actor)
        result = news.query()
        self.assertEqual(result["unread_count"], 1)
        self.assertEqual([(item["actor_name"], item["count"]) for item in result["items"]], [("김동료", 1)])
        self.assertTrue(result["complete"])
        with patch("core.modules.documents.history._read", side_effect=OSError):
            unverifiable = news.query()
        self.assertEqual(unverifiable["items"], [])
        self.assertFalse(unverifiable["complete"])
        self.assertIn({"kind": "document_saved", "reference": "example.md", "code": "unreadable"},
                      unverifiable["skipped"])
        self.assertEqual(changes.load(self.store, "example.md"), ledger)

    def test_pending_save_aborted_before_publish_is_not_news(self):
        begin = changes.begin

        def interrupt(*args):
            begin(*args)
            raise OSError

        current = self.store.read("example.md")
        with patch.object(changes, "begin", interrupt), self.assertRaises(OSError):
            self.store.save("example.md", current.content + "추가\n", expected_revision=current.revision,
                            actor=self.other, origin="human")
        result = NewsStore(self.store, self.actor).query()
        self.assertEqual(result["items"], [])
        self.assertTrue(result["complete"])
        self.assertEqual(changes.load(self.store, "example.md")["entries"][-1]["status"], "pending")

    def test_regenerated_graph_does_not_inherit_previous_relation_count(self):
        ontology = OntologyStore(self.store)
        revision = self.store.read("example.md").revision
        ontology.generate("example.md", revision, deepcopy(ENTITIES), deepcopy(RELATIONS), deepcopy(CANDIDATES))
        captured = tenant_collect(self.store, self.actor, kind="review_queue", states=["unreviewed"])
        ontology.generate("example.md", revision, deepcopy(ENTITIES), deepcopy(RELATIONS), [])
        news = NewsStore(self.store, self.actor)
        with patch("core.modules.knowledge.news.tenant_collect", return_value=captured):
            result = news.query()
        self.assertEqual(result["items"], [])
        self.assertFalse(result["complete"])
        self.assertIn({"kind": "relations_ready", "reference": "example.md", "code": "snapshot_changed"},
                      result["skipped"])
        fresh = news.query()
        self.assertTrue(fresh["complete"])
        self.assertEqual(fresh["items"], [])

    def test_unreadable_graph_after_queue_capture_marks_news_incomplete(self):
        OntologyStore(self.store).generate("example.md", self.store.read("example.md").revision,
                                           deepcopy(ENTITIES), deepcopy(RELATIONS), deepcopy(CANDIDATES))
        captured = tenant_collect(self.store, self.actor, kind="review_queue", states=["unreviewed"])
        news = NewsStore(self.store, self.actor)
        with patch("core.modules.knowledge.news.tenant_collect", return_value=captured), \
                patch.object(OntologyStore, "_path", side_effect=OSError):
            result = news.query()
        self.assertEqual(result["items"], [])
        self.assertFalse(result["complete"])
        self.assertIn({"kind": "relations_ready", "reference": "example.md", "code": "unreadable"},
                      result["skipped"])
        self.assertEqual(news.query()["items"][0]["count"], len(CANDIDATES))

    def test_older_seen_request_finishing_last_does_not_restore_unread(self):
        earlier = datetime.now(timezone.utc) - timedelta(minutes=1)
        self.store.save("team.md", "새 문서\n", expected_revision=None, actor=self.other, origin="human")
        news = NewsStore(self.store, self.actor)
        seen = news.mark_seen()
        self.assertEqual(news.query()["unread_count"], 0)
        delayed = NewsStore(self.store, self.actor, clock=lambda: earlier)
        self.assertEqual(delayed.mark_seen(), seen)
        result = news.query()
        self.assertEqual(result["seen_until"], seen["seen_until"])
        self.assertEqual(result["unread_count"], 0)

    def test_items_older_than_seven_days_drop_out(self):
        self.store.save("team.md", "A uses C.\n", expected_revision=None, actor=self.other, origin="ai")
        later = datetime.now(timezone.utc) + timedelta(days=8)
        result = NewsStore(self.store, self.actor, clock=lambda: later).query()
        self.assertEqual([item for item in result["items"] if item["kind"] == "document_saved"], [])
        soon = NewsStore(self.store, self.actor, clock=lambda: datetime.now(timezone.utc) + timedelta(days=6)).query()
        self.assertEqual([item["origin"] for item in soon["items"] if item["kind"] == "document_saved"], ["ai"])

    def test_invalid_requests_are_rejected(self):
        self.post("/news/dismiss", status=422, keys=[])
        self.post("/news/query", status=422, limit=0)
        self.post("/news/query", status=422, unknown=True)
