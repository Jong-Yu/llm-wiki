"""AI가 쓴 주제별 위키의 저장·재대조·이력을 실제 인증 API와 격리 자료로 확인한다."""
import asyncio
from copy import deepcopy
import json
from pathlib import Path
import tempfile
from typing import get_args
import unittest
from unittest.mock import patch

import httpx2
from fastapi.testclient import TestClient
from pydantic import BaseModel
from core.api.v1.topics.schemas import Wiki
from core.client.topic_wiki import Builder
from core.client.topic_wiki_sync import sync_topic_wiki
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.topic_sections import section_sources, split_documents
from core.modules.access.policy import AccessPolicy
from core.modules.analysis_inputs.contracts import InputConflictError
from core.modules.documents.store import WikiStore
from core.modules.topics.store import TopicStore, _ADDED_TERM_FIELDS
from core.runtime.application import create_application
from core.tests.poc_access.fixtures import grant_test_membership
from tools.initialize_server import initialize_new_server

BODY = "# 재시도\n\n## 기본\n\n푸시 재시도는 3회로 한다.\n\n## 예외\n\n선박 통신 단절 알림은 24시간까지 재시도한다.\n"


def cite(section, quote):
    return {"section": section, "quote": quote}


class TopicWikiHTTP(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        paths = initialize_new_server(Path(folder.name).resolve() / "server")
        self.policy = AccessPolicy(Path(paths["access_config"]), Path(paths["tenant_root"]))
        self.client = self.enterContext(TestClient(create_application(self.policy), base_url="http://127.0.0.1:8766"))
        user = self.client.post("/api/v1/auth/signup", json={"name": "위키 사용자"}).json()["data"]
        self.user = grant_test_membership(self.policy, user)
        self.headers = {"Authorization": "Bearer " + self.user["token"]}
        self.prefix = "/api/v1/tenants/" + self.user["default_tenant"]
        self.root = Path(paths["tenant_root"]) / self.user["default_tenant"]
        self.document = self.save(BODY)
        sections = split_documents([{"id": 1, "document": "재시도.md", "content": self.document["content"]}])
        self.basic, self.exception = list(sections)
        self.wiki = {
            "documents": [{"id": 1, "document": "재시도.md", "revision": self.document["revision"]}],
            "plan": {"topics": [{"key": "retry", "title": "재시도", "scope": "재시도 횟수", "aliases": [], "sections": list(sections)}],
                     "skipped": []},
            "pages": {"retry": {
                "aliases": ["리트라이"], "conflicts": [], "undecided": [], "links": [],
                "facts": [{"id": "f1", "heading": "횟수", "text": "푸시 재시도는 3회다.",
                           "cites": [cite(self.basic, "푸시 재시도는 3회로 한다")]},
                          {"id": "f2", "heading": "예외", "text": "통신 단절 알림은 24시간까지 재시도한다.",
                           "cites": [cite(self.exception, "24시간까지 재시도한다")]}],
                "interpretations": [{"text": "통신 단절은 3회 뒤에도 계속한다.", "based_on": ["f1", "f2"]}]}},
            "glossary": [{"name": "푸시 재시도", "others": ["재시도"], "meaning": "다시 보내는 일", "use": "-", "question": "",
                          "maybe_same": ["푸시 재시도", "단절 알림"],
                          "cites": [cite(self.basic, "푸시 재시도는 3회로 한다")], "decided": False}],
            "sources": section_sources(sections)}

    def save(self, content, revision=None):
        response = self.client.put(self.prefix + "/documents/content", headers=self.headers,
                                   json={"document": "재시도.md", "content": content, "expected_revision": revision})
        self.assertEqual(response.status_code, 200, response.text)
        return self.client.get(self.prefix + "/documents/content", headers=self.headers, params={"document": "재시도.md"}).json()["data"]

    def publish(self, wiki=None, revision=None):
        return self.client.put(self.prefix + "/topic-wiki", headers=self.headers,
                               json={"wiki": wiki or self.wiki, "expected_revision": revision})

    def read(self):
        response = self.client.get(self.prefix + "/topic-wiki", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]

    def test_publish_read_and_keep_the_previous_version(self):
        self.assertIsNone(self.read()["wiki"])
        first = self.publish()
        self.assertEqual(first.status_code, 200, first.text)
        value = self.read()
        self.assertEqual(value["revision"], first.json()["data"]["revision"])
        self.assertEqual(value["wiki"], self.wiki)
        self.assertEqual((value["changed_documents"], value["withheld_facts"], value["saved_by"]), ([], 0, self.user["user_id"]))
        changed = deepcopy(self.wiki)
        changed["pages"]["retry"]["aliases"] = ["다시 보내기"]
        self.assertEqual(self.publish(changed).status_code, 409)
        before = (self.root / "_topics/current.json").read_bytes()
        self.assertEqual(self.publish(changed, value["revision"]).status_code, 200)
        self.assertEqual((self.root / "_topics/history" / (value["revision"] + ".json")).read_bytes(), before)
        listed = self.client.get(self.prefix + "/documents", headers=self.headers).json()["data"]["items"]
        self.assertEqual([item["document"] for item in listed], ["재시도.md"])

    def test_conflict_side_may_repeat_a_fact_with_several_quotes(self):
        both = [cite(self.basic, "푸시 재시도는 3회로 한다"), cite(self.exception, "24시간까지 재시도한다")]
        page = self.wiki["pages"]["retry"]
        page["facts"].append({"id": "f3", "heading": "횟수", "text": "3회이며 단절은 24시간까지다.", "cites": both})
        page["conflicts"].append({"question": "몇 회?", "sides": [{"text": "3회이며 단절은 24시간까지다.", **both[0]}, {"text": "24시간", **both[1]}]})
        self.assertEqual(self.publish().status_code, 200)

    def test_facts_of_a_changed_section_are_withheld(self):
        self.publish()
        self.save(self.document["content"].replace("24시간", "12시간"), self.document["revision"])
        value = self.read()
        page = value["wiki"]["pages"]["retry"]
        self.assertEqual([fact["id"] for fact in page["facts"]], ["f1"])
        self.assertEqual(page["interpretations"], [])
        self.assertEqual((value["withheld_facts"], value["changed_documents"]), (1, ["재시도.md"]))
        self.assertEqual(self.publish(revision=value["revision"]).json()["error"]["code"], "topic_document_changed")

    def test_unverified_content_is_rejected_without_writing(self):
        def broken(change):
            wiki = deepcopy(self.wiki)
            change(wiki)
            return wiki
        page = lambda wiki: wiki["pages"]["retry"]
        cases = [
            broken(lambda wiki: page(wiki)["facts"][0].update(text="푸시 재시도는 5회다.")),
            broken(lambda wiki: page(wiki)["facts"][0]["cites"][0].update(quote="원문에 없는 구절입니다")),
            broken(lambda wiki: page(wiki)["interpretations"][0].update(based_on=["f9"])),
            broken(lambda wiki: page(wiki)["conflicts"].append({"question": "몇 회?", "sides": [
                {"text": "5회", **cite(self.basic, "푸시 재시도는 3회로 한다")}, {"text": "24시간", **cite(self.exception, "24시간까지 재시도한다")}]})),
            broken(lambda wiki: wiki["sources"][self.basic].update(sha256="0" * 64)),
            broken(lambda wiki: wiki["glossary"][0].update(decided=True)),
            broken(lambda wiki: wiki["glossary"][0].update(maybe_same=["푸시 재시도", "문서에 없는 말"])),
            broken(lambda wiki: wiki["glossary"][0].update(maybe_same=["푸시 재시도"])),
            broken(lambda wiki: wiki["pages"].update(other=deepcopy(page(wiki)))),
            broken(lambda wiki: wiki.update(note="모르는 항목")),
        ]
        for wiki in cases:
            self.assertEqual(self.publish(wiki).status_code, 422)
        self.assertFalse((self.root / "_topics").exists())

    def test_wiki_saved_before_newer_fields_is_still_read_and_replaced(self):
        self.publish()
        path = self.root / "_topics/current.json"
        record = json.loads(path.read_text("utf-8"))
        del record["wiki"]["glossary"][0]["maybe_same"]
        record["wiki"]["glossary"][0]["decided"] = True
        old = canonical_json_bytes(record)
        path.write_bytes(old)
        value = self.read()
        self.assertEqual(value["wiki"]["glossary"][0]["maybe_same"], [])
        self.assertEqual(value["revision"], canonical_json_hash(record))
        self.assertEqual(self.names(), [])
        self.assertEqual(self.answer("same").status_code, 422)
        self.assertEqual(path.read_bytes(), old)
        self.assertEqual(self.publish(value["wiki"], value["revision"]).status_code, 200)
        self.assertEqual((self.root / "_topics/history" / (value["revision"] + ".json")).read_bytes(), old)

    def test_every_optional_saved_field_is_filled_when_reading(self):
        """저장 형식에 항목을 더하면 예전 위키를 읽을 때도 채워야 한다. 빠뜨리면 질문이 실패한다."""
        def optional(model, seen):
            if model in seen:
                return set()
            seen.add(model)
            found = {(model.__name__, name) for name, field in model.model_fields.items() if not field.is_required()}
            nested, waiting = set(), [field.annotation for field in model.model_fields.values()]
            while waiting:
                kind = waiting.pop()
                if isinstance(kind, type) and issubclass(kind, BaseModel):
                    nested |= optional(kind, seen)
                waiting += get_args(kind)
            return found | nested
        self.assertEqual(optional(Wiki, set()), {("Term", name) for name in _ADDED_TERM_FIELDS})

    def test_decided_terms_and_document_numbers_stay(self):
        revision = self.publish().json()["data"]["revision"]
        path = self.root / "_topics/current.json"
        record = json.loads(path.read_text("utf-8"))
        record["wiki"]["glossary"][0].update(decided=True, meaning="사람이 정한 뜻")
        path.write_bytes(canonical_json_bytes(record))
        current = self.read()["revision"]
        self.assertNotEqual(current, revision)
        self.assertEqual(self.publish(revision=current).json()["error"]["code"], "topic_decided_terms_changed")
        self.assertEqual(self.publish(record["wiki"], current).status_code, 200)

    def answer(self, answer, names=("단절 알림", "푸시 재시도"), headers=None, **note):
        return self.client.post(self.prefix + "/topic-wiki/names", headers=headers or self.headers,
                                json={"names": list(names), "answer": answer, **note})

    def names(self, headers=None):
        items = self.client.get(self.prefix + "/topic-wiki/names", headers=headers or self.headers).json()["data"]["items"]
        return [(item["names"], item["answer"], item["mine"]) for item in items]

    def test_people_settle_names_apart_from_the_wiki(self):
        asked = ["푸시 재시도", "단절 알림"]
        self.assertEqual((self.names(), self.answer("same").status_code), ([], 422))
        revision = self.publish().json()["data"]["revision"]
        self.assertEqual(self.names(), [(asked, None, False)])
        self.assertEqual(self.answer("same", ["푸시 재시도", "다른 말"]).status_code, 422)
        self.assertEqual(self.answer("same").status_code, 200)
        self.assertEqual(self.names(), [(asked, "same", True)])
        self.assertEqual((self.answer("same").status_code, self.answer("different").status_code), (200, 409))

        other = self.client.post("/api/v1/auth/signup", json={"name": "다른 구성원"}).json()["data"]
        self.assertEqual(self.answer("same", headers={"Authorization": "Bearer " + other["token"]}).status_code, 403)

        # AI가 위키를 다시 써도 사람이 정한 답은 그대로이고, 답을 남겨도 위키 판본은 바뀌지 않는다.
        changed = deepcopy(self.wiki)
        changed["glossary"] = []
        self.assertEqual(self.publish(changed, revision).status_code, 200)
        self.assertEqual(self.names(), [(asked, "same", True)])
        basis = self.client.get(self.prefix + "/topic-wiki/basis", headers=self.headers).json()["data"]
        self.assertEqual(basis["decided_names"], [{"names": asked, "answer": "same", "note": None}])

        self.assertEqual(self.publish(self.wiki, basis["revision"]).status_code, 200)
        self.assertEqual(self.answer(None).status_code, 200)
        self.assertEqual(self.names(), [(asked, None, False)])
        self.assertEqual(self.answer("unknown").status_code, 200)
        self.assertEqual(self.names(), [(asked, "unknown", True)])
        kept = json.loads((self.root / "_topics/name-answers.json").read_text("utf-8"))["answers"]
        self.assertEqual([item["answer"] for item in kept], ["same", None, "unknown"])

    def test_an_explanation_is_kept_without_secrets(self):
        self.publish()
        for answer, note in (("explained", {}), ("explained", {"note": "  "}), ("same", {"note": "설명"})):
            self.assertEqual(self.answer(answer, **note).status_code, 422)
        self.assertEqual(self.answer("explained", note='단절 알림은 재시도의 한 종류. password = "Qx7!mZ92kLp0"').status_code, 200)
        note = self.client.get(self.prefix + "/topic-wiki/names", headers=self.headers).json()["data"]["items"][0]["note"]
        self.assertIn("한 종류", note)
        self.assertNotIn("Qx7!mZ92kLp0", (self.root / "_topics/name-answers.json").read_text("utf-8"))

    def test_only_the_person_who_settled_names_can_undo(self):
        self.publish()
        store = TopicStore(WikiStore(self.root))
        act = lambda answer, actor: store.answer_names(["푸시 재시도", "단절 알림"], answer, actor=actor, saved_at="2026-12-27T00:00:00+00:00", authorize=lambda: None)
        act("unknown", "a")
        self.assertIsNone(store.names("b")["items"][0]["answer"])
        act("different", "b")
        for answer in (None, "same"):
            with self.assertRaises(InputConflictError):
                act(answer, "a")
        self.assertEqual(store.decided_names(), [{"names": ["푸시 재시도", "단절 알림"], "answer": "different", "note": None}])
        act(None, "b")
        self.assertEqual(store.names("a")["items"][0]["answer"], "unknown")

    def test_reading_and_writing_need_membership(self):
        other = self.client.post("/api/v1/auth/signup", json={"name": "다른 사용자"}).json()["data"]
        headers = {"Authorization": "Bearer " + other["token"]}
        self.assertEqual(self.client.get(self.prefix + "/topic-wiki", headers=headers).status_code, 403)
        self.assertEqual(self.client.put(self.prefix + "/topic-wiki", headers=headers,
                                         json={"wiki": self.wiki, "expected_revision": None}).status_code, 403)

    def test_client_builds_then_updates_only_what_changed(self):
        secret = 'password = "Qx7!mZ92kLp0"'
        self.save(self.document["content"] + "\n## 접속\n\n" + secret + "\n", self.document["revision"])
        asked = []

        async def ask(builder, name, prompt, schema):
            asked.append(name)
            self.assertNotIn("Qx7!mZ92kLp0", prompt)
            page = {**self.wiki["pages"]["retry"], "facts": [item for item in self.wiki["pages"]["retry"]["facts"] if "24시간" in prompt or item["id"] == "f1"]}
            topics = [{**self.wiki["plan"]["topics"][0], "sections": ["D1-1", "D1-2", "D1-3"]}]
            return {"plan": {"topics": topics, "skipped": []}, "glossary": {"terms": self.wiki["glossary"]},
                    "write-retry": page, "place": {"place": [{"section": "D2-1", "topics": ["retry"]}], "topics": [], "skipped": []},
                    "review-retry": {"replace": [], "remove": [], "add": [], "remove_interpretations": []},
                    "glossary-update": {"terms": []}}.get(name, {"conflicts": []})

        def sync():
            async def run():
                async with httpx2.AsyncClient(transport=Transport(self.client), base_url="http://127.0.0.1:8766/", headers=self.headers) as http:
                    return await sync_topic_wiki(http, tenant=self.user["default_tenant"], profile=None, adapter=None,
                                                 cache=self.root.parent.parent / "cache")
            with patch.object(Builder, "ask", ask):
                return asyncio.run(run())

        self.assertEqual(sync()["status"], "saved")
        value = self.read()
        self.assertEqual((value["withheld_facts"], len(value["wiki"]["pages"]["retry"]["facts"])), (0, 2))
        asked.clear()
        self.assertEqual(sync()["status"], "current")
        self.assertEqual(asked, [])
        self.client.put(self.prefix + "/documents/content", headers=self.headers,
                        json={"document": "추가.md", "content": "# 추가\n\n기본 횟수를 다시 확인한다.\n", "expected_revision": None})
        self.assertEqual(sync()["status"], "saved")
        self.assertIn("place", asked)
        self.assertNotIn("plan", asked)
        self.assertEqual([item["id"] for item in self.read()["wiki"]["documents"]], [1, 2])


class Transport(httpx2.AsyncBaseTransport):
    """비동기 클라이언트의 요청을 이미 떠 있는 시험 서버로 넘긴다."""

    def __init__(self, client):
        self.client = client

    async def handle_async_request(self, request):
        body = await request.aread()
        response = await asyncio.to_thread(self.client.request, request.method, str(request.url),
                                           headers=dict(request.headers), content=body)
        return httpx2.Response(response.status_code, content=response.content)


if __name__ == "__main__":
    unittest.main()
