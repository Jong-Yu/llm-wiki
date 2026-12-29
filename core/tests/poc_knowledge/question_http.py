"""격리 서버에서 질문을 접수하고 근거를 읽고 답을 저장하는 시험들이 함께 쓰는 준비 코드. 시험은 두지 않는다."""

from copy import deepcopy
from hashlib import sha256
from uuid import uuid4

from core.api.dependencies import access_value
from core.tests.poc_mcp.test_server_integration import ServerFixture


class QuestionHTTP(ServerFixture):
    """문서는 시험마다 직접 저장한다. 기본 질문 범위는 a.md 하나다."""

    def setUp(self):
        super().setUp()
        self.scope = self.policy.authorize(self.token, self.tenant, "read")
        self.store = self.scope.store
        self.actor = access_value(self.scope)
        self.base_url = f"/api/v1/tenants/{self.tenant}"
        self.context = {"documents": ["a.md"], "required_documents": ["a.md"], "mode": "on_demand"}

    def post(self, path, body, status=200, token=None):
        response = self.client.post(self.base_url + path, headers=self.headers(token), json=body)
        self.assertEqual(response.status_code, status, response.text)
        self.assertNotIn(self.token, response.text)
        return response.json()["data"] if status in {200, 201} else response.json()

    def get(self, path, status=200, token=None, **params):
        response = self.client.get(self.base_url + path, headers=self.headers(token), params=params)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()["data"] if status == 200 else response.json()

    def canonical_source_files(self):
        roots = [self.store.wiki_dir, self.store.history_dir, self.store.data_dir / "_knowledge"]
        return {str(p.relative_to(self.store.data_dir)): p.read_bytes()
                for root in roots if root.exists() for p in root.rglob("*") if p.is_file()}

    def conversation(self):
        return self.post("/conversations", {"request_id": uuid4().hex, "title": "근거 읽기 질문"}, 201)

    def append(self, conversation, text="A는 무엇을 사용하는가?", *, context=None):
        qid = uuid4().hex
        body = {"request_id": qid, "expected_revision": conversation["revision"], "role": "user",
                "content": text, "context_request": self.context if context is None else context}
        result = self.post(f"/conversations/{conversation['record']['id']}/turns", body)
        return result, qid

    def start(self, *, context=None, conversation=None, text="A는 무엇을 사용하는가?"):
        conversation, qid = self.append(conversation or self.conversation(), text, context=context)
        made = self.post("/question-runs", {"request_id": uuid4().hex,
            "conversation_id": conversation["record"]["id"], "question_turn_id": qid,
            "expected_conversation_revision": conversation["revision"]}, 201)
        run_id = made["record"]["id"]
        active = self.post(f"/question-runs/{run_id}/claim", {"request_id": uuid4().hex,
            "expected_state_revision": made["state_revision"], "reclaim": False})
        handoff = self.get(f"/question-runs/{run_id}/input", run_id=active["runtime"]["run_id"])
        return {"conversation": conversation, "question_id": qid, "run_id": run_id,
                "active": active, "handoff": handoff}

    def evidence_payload(self, execution, **query):
        return {"request_id": uuid4().hex, "run_id": execution["active"]["runtime"]["run_id"],
            "expected_state_revision": execution["active"]["state_revision"],
            "query": {"action": "read", "query": "", "material_id": "d1", "start_line": 1,
                      "line_count": 4, "offset": 0, "limit": 10, **query}}

    def evidence(self, execution, **query):
        payload = self.evidence_payload(execution, **query)
        result = self.post(f"/question-runs/{execution['run_id']}/evidence", payload)
        execution["active"] = result
        return payload, result

    def answer_payload(self, execution, evidence=None, *, ids=None, citations=None):
        if evidence is None:
            _, evidence = self.evidence(execution)
        values = evidence["evidence"]
        ids = deepcopy(values["evidence_ids"] if ids is None else ids)
        refs = deepcopy([row["citation"] for row in values["citations"]] if citations is None else citations)
        content = "A는 B를 사용한다."
        return {"request_id": uuid4().hex, "expected_state_revision": execution["active"]["state_revision"],
            "run_id": execution["active"]["runtime"]["run_id"],
            "expected_conversation_revision": execution["conversation"]["revision"],
            "content": content, "citations": refs, "evidence_ids": ids,
            "execution": {"provider": "codex", "cli_version": "isolated-grounding-contract", "requested_model": None,
                "reported_model": None, "input_sha256": execution["handoff"]["input_sha256"],
                "prompt_sha256": "0" * 64, "output_sha256": sha256(content.encode()).hexdigest()}}

    def submit(self, execution, payload):
        result = self.post(f"/question-runs/{execution['run_id']}/answers", payload)
        self.assertTrue(result["saved"], result)
        return result
