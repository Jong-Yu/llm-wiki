"""대화 목록 상태(답 기다림·답함·실패)와 사람마다 남기는 읽음 표시."""
from uuid import uuid4

from core.tests.poc_knowledge import test_question_grounding as base
from core.tests.poc_mcp.test_server_integration import ServerFixture


class ConversationStatusTests(ServerFixture):
    def setUp(self):
        ServerFixture.setUp(self)
        self.scope = self.policy.authorize(self.token, self.tenant, "read")
        self.store = self.scope.store
        self.base_url = f"/api/v1/tenants/{self.tenant}"
        self.context = {"documents": ["a.md"], "required_documents": ["a.md"], "mode": "on_demand"}
        self.store.save("a.md", base.BODY, expected_revision=None)

    post = base.QuestionGroundingHTTPTests.post
    get = base.QuestionGroundingHTTPTests.get
    conversation = base.QuestionGroundingHTTPTests.conversation
    append = base.QuestionGroundingHTTPTests.append

    def answer(self, conversation, question_id, status="complete"):
        answer_id = uuid4().hex
        result = self.post(f"/conversations/{conversation['record']['id']}/turns", {
            "request_id": answer_id, "expected_revision": conversation["revision"], "role": "assistant",
            "content": "답", "reply_to": question_id, "status": status})
        return result, answer_id

    def listed(self):
        return {item["id"]: item for item in self.get("/conversations", limit=50)["items"]}

    def test_status_and_read_marks(self):
        empty = self.conversation()
        failed, question = self.append(self.conversation())
        failed, _ = self.answer(failed, question, "failed")
        waiting, _ = self.append(self.conversation())
        answered, question = self.append(self.conversation())
        answered, answer_id = self.answer(answered, question)
        items = self.listed()
        self.assertEqual(items[empty["record"]["id"]]["status"], "empty")
        self.assertEqual(items[waiting["record"]["id"]]["status"], "waiting")
        self.assertEqual(items[failed["record"]["id"]]["status"], "failed")
        current = items[answered["record"]["id"]]
        self.assertEqual((current["status"], current["turn_count"], current["last_answer_id"], current["unread"]),
                         ("answered", 2, answer_id, True))
        self.assertFalse(items[waiting["record"]["id"]]["unread"])
        before = answered["revision"]
        record_id = answered["record"]["id"]
        self.assertTrue(self.post(f"/conversations/{record_id}/read", {"answer_id": answer_id})["changed"])
        self.assertFalse(self.post(f"/conversations/{record_id}/read", {"answer_id": answer_id})["changed"])
        items = self.listed()
        self.assertFalse(items[record_id]["unread"])
        self.assertEqual(items[record_id]["read_answer_id"], answer_id)
        # 읽음 표시는 대화 기록을 바꾸지 않는다.
        self.assertEqual(self.get(f"/conversations/{record_id}")["revision"], before)
        # 새 답이 오면 다시 읽지 않음이 된다.
        latest, question = self.append(self.get(f"/conversations/{record_id}"), "다음 질문")
        self.answer(latest, question)
        self.assertTrue(self.listed()[record_id]["unread"])

    def test_read_mark_rejects_unknown_answers(self):
        conversation, question = self.append(self.conversation())
        record_id = conversation["record"]["id"]
        self.post(f"/conversations/{record_id}/read", {"answer_id": question}, 422)
        self.post(f"/conversations/{record_id}/read", {"answer_id": uuid4().hex}, 422)
        self.post(f"/conversations/{record_id}/read", {"answer_id": "x"}, 422)
        self.post(f"/conversations/{uuid4().hex}/read", {"answer_id": uuid4().hex}, 404)
