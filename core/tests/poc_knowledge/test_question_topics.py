"""위키 목차 → 페이지 → 답변 순서와, 위키 문장이 고정된 원문 줄을 인용하는지 격리 서버와 합성 실행으로 확인한다."""

import asyncio
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from uuid import uuid4

from core.client.question_grounding import run_grounded_model
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.topic_sections import section_sources, split_documents
from core.modules.ontology.store import OntologyStore
from core.modules.reviews.store import ReviewStore
from core.modules.topics.store import TopicStore
from core.tests.poc_knowledge.question_http import QuestionHTTP
from core.tests.poc_knowledge.test_question_grounding_client import FakeAdapter, FakeOwner, evidence, handoff_fixture, step
from core.tests.poc_knowledge.test_storage import BODY, ENTITIES, RELATIONS

RETRY = "# 재시도\n\n## 기본\n\n- 푸시 재시도는 3회로 한다.\n- 간격은 5초다.\n\n## 예외\n\n- 통신 단절 알림은 24시간까지 재시도한다.\n"


def wiki_for(store):
    """추출 글 두 개로 만든 작은 위키. 사실마다 실제 구절을 인용한다."""
    documents = [{"id": 1, "document": "retry.md", **vars_of(store.read("retry.md"))}]
    sections = split_documents(documents)
    basic, exception = [next(key for key, item in sections.items() if item["label"] == label) for label in ("기본", "예외")]
    cite = lambda key, quote: {"section": key, "quote": quote}
    return {"documents": [{key: documents[0][key] for key in ("id", "document", "revision")}],
        "plan": {"topics": [{"key": "retry", "title": "재시도", "scope": "재시도 횟수", "aliases": [], "sections": list(sections)}], "skipped": []},
        "pages": {"retry": {"aliases": ["리트라이"], "links": [], "undecided": [],
            "facts": [{"id": "f1", "heading": "횟수", "text": f"푸시 재시도는 3회다({basic}).", "cites": [cite(basic, "푸시 재시도는 3회로 한다")]},
                      {"id": "f2", "heading": "예외", "text": "통신 단절은 24시간까지 한다.", "cites": [cite(exception, "24시간까지 재시도한다")]}],
            "conflicts": [{"question": "몇 회인가?", "sides": [{"text": "3회", **cite(basic, "푸시 재시도는 3회로 한다")},
                                                          {"text": "24시간", **cite(exception, "24시간까지 재시도한다")}]}],
            "interpretations": [{"text": "단절 알림은 3회 뒤에도 계속한다.", "based_on": ["f1", "f2"]}]}},
        "glossary": [{"name": "푸시 재시도", "others": ["리트라이"], "meaning": "다시 보내는 일", "use": "-", "question": "",
                      "maybe_same": ["푸시 재시도", "단절 알림"],
                      "cites": [cite(basic, "푸시 재시도는 3회로 한다")], "decided": False}],
        "sources": section_sources(sections)}


def vars_of(snapshot):
    return {"content": snapshot.content, "revision": snapshot.revision}


class TopicEvidenceHTTP(QuestionHTTP):
    def setUp(self):
        super().setUp()
        source = self.store.save("a.md", BODY, expected_revision=None)
        OntologyStore(self.store).generate("a.md", source.revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        self.store.save("retry.md", RETRY, expected_revision=None)
        self.context = {"documents": ["retry.md"], "required_documents": ["retry.md"], "mode": "on_demand"}

    def publish(self):
        TopicStore(self.store).publish(wiki_for(self.store), None, actor="tester", saved_at="2026-12-27T00:00:00+00:00", authorize=lambda: None)

    def topics(self, run, action, **query):
        payload = {"request_id": uuid4().hex, "run_id": run["active"]["runtime"]["run_id"], "expected_state_revision": run["active"]["state_revision"],
                   "query": {"action": action, "query": "", "material_id": None, "start_line": 1, "line_count": 60, "offset": 0, "limit": 10,
                             "start_character": 0, "character_count": 4000, **query}}
        run["active"] = self.post(f"/question-runs/{run['run_id']}/evidence", payload)
        self.assertEqual(run["active"]["record"]["requests"][payload["request_id"]], canonical_json_hash(payload))
        return run["active"]["evidence"]

    def test_pages_cite_the_frozen_original_lines(self):
        self.assertNotIn("topic_wiki", self.start(text="리트라이 몇 번?")["handoff"])
        self.publish()
        run = self.start(text="리트라이 몇 번 하나?")
        self.assertIs(run["handoff"]["topic_wiki"], True)
        index = self.topics(run, "topics")
        self.assertTrue(index["index"][0].startswith("retry: 재시도 | "))
        self.assertEqual((index["documents_not_in_wiki"], index["documents_outside_question"]), ([], []))
        result = self.topics(run, "topic_pages", topics=["retry", "unknown"])
        text = result["pages"][0]["text"]
        for item in result["citations"]:
            self.assertIn(f"[[{item['evidence_id']}]]", text)
            self.assertEqual(item["citation"]["document"], "retry.md")
        quotes = [item["citation"]["quote"] for item in result["citations"]]
        self.assertEqual(quotes, ["- 푸시 재시도는 3회로 한다.", "- 통신 단절 알림은 24시간까지 재시도한다."])
        self.assertIn("3회다(retry 기본).", text)
        self.assertIn("## 문서 안에서 어긋나는 것", text)
        self.assertIn("## AI의 해석", text)
        self.assertEqual(result["terms"], ["푸시 재시도 (= 리트라이): 다시 보내는 일"])

    def test_wiki_saved_before_name_questions_still_answers(self):
        self.publish()
        path = TopicStore(self.store).path
        record = json.loads(path.read_bytes())
        for term in record["wiki"]["glossary"]:
            del term["maybe_same"]
        path.write_bytes(canonical_json_bytes(record))
        run = self.start(text="푸시 재시도는 몇 번?")
        self.assertEqual(len(self.topics(run, "topics")["index"]), 1)
        result = self.topics(run, "topic_pages", topics=["retry"])
        self.assertIn("3회다", result["pages"][0]["text"])
        self.assertEqual(result["unsure_names"], [])

    def test_names_people_settled_come_with_the_pages(self):
        self.publish()
        served = []
        for answer in (None, "different"):
            if answer:
                TopicStore(self.store).answer_names(["푸시 재시도", "단절 알림"], answer, actor="tester", saved_at="2026-12-27T00:00:00+00:00",
                                                    authorize=lambda: None)
            for text in ("푸시 재시도는 몇 번?", "간격은?"):
                run = self.start(text=text)
                result = self.topics(run, "topic_pages", topics=["retry"])
                served.append((result["decided_names"], result["unsure_names"]))
        asked, settled = ([], [["푸시 재시도", "단절 알림"]]), (["'푸시 재시도' and '단절 알림' are different things"], [])
        # 둘째 질문에는 이름이 없어도 페이지에 두 이름이 나오므로 같은 안내를 받는다.
        self.assertEqual(served, [asked, asked, settled, settled])

    def test_human_judgments_come_with_the_pages(self):
        self.publish()
        reviews = ReviewStore(self.store)
        state = reviews.query("a.md")
        reviews.review("a.md", action="reject", claim_id=state["claims"][0]["claim_id"], expected_state_revision=state["state_revision"],
                       reason="사실과 다름", actor=self.actor)
        run = self.start(text="재시도는?", context={"documents": ["retry.md", "a.md"], "required_documents": [], "mode": "on_demand"})
        self.topics(run, "topics")
        result = self.topics(run, "topic_pages", topics=["retry"])
        self.assertEqual([item["kind"] for item in result["judgments"]], ["claim", "review"])
        self.assertEqual(result["judgments"][0]["decision"], "reject")
        self.assertIn(result["judgments"][1]["evidence_id"], result["evidence_ids"])
        self.assertEqual(result["omitted_judgments"], 0)

    def test_documents_left_out_of_the_question_are_reported(self):
        self.publish()
        run = self.start(text="A?", context={"documents": ["a.md"], "required_documents": [], "mode": "on_demand"})
        index = self.topics(run, "topics")
        self.assertEqual((index["index"], index["documents_outside_question"]), ([], ["retry.md"]))
        self.assertEqual(index["documents_not_in_wiki"], ["a.md"])

    def test_changed_original_is_left_out_and_reported(self):
        self.publish()
        snapshot = self.store.read("retry.md")
        self.store.save("retry.md", snapshot.content.replace("24시간", "12시간"), expected_revision=snapshot.revision)
        run = self.start(text="재시도는?")
        self.assertEqual(self.topics(run, "topics")["documents_not_in_wiki"], ["retry.md"])
        text = self.topics(run, "topic_pages", topics=["retry"])["pages"][0]["text"]
        self.assertIn("3회다", text)
        self.assertNotIn("24시간", text)
        self.assertNotIn("AI의 해석", text)


PAGE = {"kind": "topic_wiki", "action": "topic_pages", "pages": [{"topic": "retry", "title": "재시도", "text": "- 3회다. [[s1:2:2]]"}],
        "facts_on_other_pages": [], "terms": [], "omitted_pages": [], "documents_not_in_wiki": [],
        "evidence_ids": ["s1:2:2"], "citations": evidence()["citations"]}
INDEX = {"kind": "topic_wiki", "action": "topics", "index": ["retry: 재시도 | 횟수 | - | 횟수"], "found_by_words": [],
         "omitted_topics": 0, "documents_not_in_wiki": [], "evidence_ids": [], "citations": []}
ANSWER = step("answer", content="3회입니다. [[s1:2:2]]", evidence_ids=["s1:2:2"])


class TopicFlow(unittest.TestCase):
    def run_question(self, answers, responses, **options):
        handoff = {**handoff_fixture(), "topic_wiki": True}
        with TemporaryDirectory() as folder:
            owner, adapter = FakeOwner(Path(folder).resolve() / "run", responses), FakeAdapter(answers)
            result, _ = asyncio.run(run_grounded_model(owner, adapter, handoff, **options))
        return owner, adapter, result

    def test_answers_from_whole_pages_without_searching(self):
        owner, adapter, result = self.run_question([{"topics": ["retry", "ghost"]}, ANSWER], [INDEX, PAGE], select_tools=True)
        self.assertEqual([query["action"] for query in owner.queries], ["topics", "topic_pages"])
        self.assertEqual(owner.queries[1]["topics"], ["retry"])
        self.assertEqual(result["value"]["content"], "3회입니다. [1]")
        prompt = adapter.calls[1]["prompt"]
        self.assertIn("- 3회다. [[s1:2:2]]", prompt)
        self.assertNotIn("citations\":[{", prompt)
        self.assertIn("There are 4 further evidence queries available.", prompt)

    def test_uses_the_existing_flow_when_the_wiki_has_no_topic(self):
        read = step("read", material_id="d1", start_line=2, line_count=1)
        owner, _, result = self.run_question([{"topics": []}, read, ANSWER], [INDEX, evidence()], select_tools=True)
        self.assertEqual([query["action"] for query in owner.queries], ["topics", "read"])
        self.assertEqual(result["value"]["content"], "3회입니다. [1]")

    def test_opens_the_original_when_the_page_lacks_detail(self):
        read = step("read", material_id="d1", start_line=2, line_count=1)
        owner, _, result = self.run_question([{"topics": ["retry"]}, read, ANSWER], [INDEX, PAGE, evidence()], report_support=False, cache_layout=True)
        self.assertEqual([query["action"] for query in owner.queries], ["topics", "topic_pages", "read"])


if __name__ == "__main__":
    unittest.main()
