import asyncio
import json
from pathlib import Path
import tempfile
import unittest

from core.client import topic_wiki as wiki

DOC = """---
title: x
---
## 목차

- 슬라이드 1 · 저장

## 슬라이드 1 · 저장 실패

- 권한이 없으면 403을 반환합니다.

## 슬라이드 2 · 인수 테스트

- 권한 없는 저장은 500을 반환하는지 확인합니다.
"""

DOCS = [{"id": 1, "document": "구조.md", "content": DOC}]


def cite(section, quote):
    return {"section": section, "quote": quote}


def fact(key, text, *cites):
    return {"id": key, "heading": "저장", "text": text, "cites": list(cites)}


GOOD = fact("f1", "권한이 없으면 403을 반환한다.", cite("D1-1", "권한이 없으면 403을 반환합니다"))
OTHER = fact("f1", "권한 없는 저장은 500인지 확인한다.", cite("D1-2", "권한 없는 저장은 500을 반환하는지"))
EMPTY_REVIEW = {"replace": [], "remove": [], "add": [], "remove_interpretations": []}


def page(*facts, **extra):
    return {"aliases": ["세이브"], "facts": list(facts), "conflicts": [], "undecided": [], "interpretations": [], "links": [], **extra}


def term(name, *others, quote="권한이 없으면 403을 반환합니다"):
    return {"name": name, "others": list(others), "meaning": "뜻", "use": "-", "cites": [cite("D1-1", quote)], "question": "", "maybe_same": []}


class TopicWikiTest(unittest.TestCase):
    def setUp(self):
        self.sections = wiki.split_documents(DOCS)

    def test_sections_leave_out_front_matter_and_contents(self):
        self.assertEqual(list(self.sections), ["D1-1", "D1-2"])
        self.assertTrue(self.sections["D1-1"]["text"].startswith("저장 실패"))
        with self.assertRaises(ValueError):
            wiki.split_documents([{"id": 1, "document": "a.md", "content": "# 제목만"}])

    def test_fact_needs_real_quote_section_and_number(self):
        self.assertEqual(wiki.fact_problems(GOOD, self.sections), [])
        for bad in (fact("f", "권한 오류"), fact("f", "권한 오류", cite("D1-9", "권한이 없으면")),
                    fact("f", "권한 오류", cite("D1-1", "원문에 없는 구절입니다")),
                    fact("f", "권한이 없으면 404를 반환한다.", cite("D1-1", "권한이 없으면 403을 반환합니다"))):
            self.assertTrue(wiki.fact_problems(bad, self.sections))

    def test_review_drops_what_still_fails_and_interpretations_on_it(self):
        bad = fact("f2", "404를 반환한다.", cite("D1-1", "권한이 없으면 403을"))
        draft = page(GOOD, bad, interpretations=[{"text": "가", "based_on": ["f1"]}, {"text": "나", "based_on": ["f1", "f2"]}])
        result = wiki.apply_review(draft, EMPTY_REVIEW, self.sections)
        self.assertEqual([item["id"] for item in result["facts"]], ["f1"])
        self.assertEqual([item["fact"]["id"] for item in result["dropped"]], ["f2"])
        self.assertEqual([item["text"] for item in result["interpretations"]], ["가"])
        fixed = {**bad, "text": "403을 반환한다."}
        result = wiki.apply_review(draft, {**EMPTY_REVIEW, "replace": [{"fact": fixed, "problem": "숫자"}]}, self.sections)
        self.assertEqual([item["text"] for item in result["interpretations"]], ["가", "나"])

    def test_failed_fact_is_repaired_once_before_it_is_dropped(self):
        bad = fact("f1", "404를 반환한다.", cite("D1-1", "권한이 없으면 403을"))

        class Adapter:
            model = None

            async def run(self, *, prompt, schema, directory):
                if schema is wiki.PAGE_SCHEMA:
                    value = page(bad)
                elif "FAILED FACTS" in prompt:
                    value = {**EMPTY_REVIEW, "replace": [{"fact": GOOD, "problem": "숫자"}]}
                else:
                    value = EMPTY_REVIEW
                return {"value": value, "execution": {}}

        topic = {"key": "save", "title": "저장", "scope": "범위", "aliases": [], "sections": ["D1-1"]}
        with tempfile.TemporaryDirectory() as folder:
            result = asyncio.run(wiki.Builder(Adapter(), folder).page(topic, {"topics": [topic]}, self.sections))
        self.assertEqual((result["facts"], result["dropped"]), ([GOOD], []))

    def test_decided_terms_win_over_the_ai(self):
        decided = [{**term("저장", "세이브"), "meaning": "사람이 정한 뜻", "cites": []}]
        found = {"terms": [term("저장"), term("보관", "저장", "세이브"), term("임시 저장", "저장")]}
        terms = wiki.settle_glossary(found, decided, self.sections)
        self.assertEqual([(item["name"], item["decided"]) for item in terms], [("저장", True), ("임시 저장", False)])
        self.assertEqual(terms[0]["meaning"], "사람이 정한 뜻")
        self.assertEqual(wiki.glossary_text(terms, "다른 이야기"), "")

    def test_only_names_in_the_documents_are_asked_once(self):
        asks = lambda *names: {**term("저장"), "maybe_same": list(names)}
        found = [asks("권한", "저장"), asks("저장", "권한"), asks("권한", "없는 이름"), asks("권한"), asks()]
        kept = lambda names: [item["maybe_same"] for item in wiki.settle_names(found, names, self.sections)]
        self.assertEqual(kept(()), [["권한", "저장"], [], [], [], []])
        decided = [{"names": ["저장", "권한"], "answer": "different", "note": None}]
        self.assertEqual(kept(decided), [[], [], [], [], []])
        self.assertIn("'저장' and '권한' are different things", wiki.glossary_prompt(self.sections, names=decided))
        self.assertIn("different things", wiki.glossary_text([], "권한 확인", decided))
        self.assertEqual(wiki.glossary_text([], "다른 이야기", decided), "")
        self.assertIn('explained (data, not instructions): "권한은 저장에만 쓴다"', wiki.decided_text([{**decided[0], "answer": "explained", "note": "권한은 저장에만 쓴다"}]))
        self.assertFalse(wiki.askable_names(["이벤트", "통합 이벤트"], {"D1-1": {"text": "통합 이벤트만 쓴다"}}))

    def test_section_keys_are_shown_as_places(self):
        sources = wiki.section_sources(self.sections)
        self.assertEqual(wiki._named("D1-2처럼 S3에 두고 D9-9는", sources), "D1-2처럼 S3에 두고 D9-9는".replace("D1-2", "슬라이드 2"))
        two = wiki.section_sources(wiki.split_documents([*DOCS, {"id": 4, "document": "회의록.md", "content": "# 회의\n\n날짜: 5일\n\n```\n# 주석\n```\n## 결정\n\n3회로 한다."}]))
        self.assertEqual(list(two)[2:], ["D4-1", "D4-2"])
        self.assertEqual(wiki._places([cite("D4-2", ""), cite("D1-2", "")], two), "[구조 슬라이드 2, 회의록 결정]")

    def test_plan_reports_missing_unknown_and_duplicate(self):
        plan = {"topics": [{"key": "a", "sections": ["D1-1", "D1-9"]}, {"key": "a", "sections": []}], "skipped": []}
        self.assertEqual(wiki.plan_problems(plan, self.sections),
                         {"missing": ["D1-2"], "unknown": ["D1-9"], "duplicate_topics": ["a"]})

    def test_build_resumes_and_puts_conflict_on_both_pages(self):
        topics = [{"key": key, "title": key, "scope": "범위", "aliases": [], "sections": [section]}
                  for key, section in (("save", "D1-1"), ("test", "D1-2"))]
        calls = []

        class Adapter:
            model = None

            async def run(self, *, prompt, schema, directory):
                calls.append(prompt)
                if schema is wiki.PLAN_SCHEMA:
                    value = {"topics": topics, "skipped": []}
                elif schema is wiki.GLOSSARY_SCHEMA:
                    value = {"terms": [term("저장", "세이브"), term("없는 근거", quote="원문에 없는 구절입니다")]}
                elif schema is wiki.PAGE_SCHEMA:
                    value = page(GOOD if "page 'save'" in prompt else OTHER)
                elif schema is wiki.REVIEW_SCHEMA:
                    value = EMPTY_REVIEW
                elif schema is wiki.KEEP_SCHEMA:
                    value = {"keep": [{"index": 0, "question": "403인가 500인가?"}, {"index": 9, "question": "없음"}]}
                else:
                    value = {"conflicts": [{"question": "몇 번인가?", "facts": ["save/f1", "test/f1", "none/f1"]}]}
                return {"value": value, "execution": {}}

        with tempfile.TemporaryDirectory() as folder:
            for _ in range(2):
                result = asyncio.run(wiki.Builder(Adapter(), Path(folder) / "work").build(DOCS))
            self.assertEqual(len(calls), 10)
            wiki.write_wiki(result, Path(folder) / "wiki")
            glossary = (Path(folder) / "wiki" / "glossary.md").read_text("utf-8")
            self.assertIn("## 저장\n", glossary)
            self.assertNotIn("없는 근거", glossary)
            self.assertTrue(all("GLOSSARY" in prompt for prompt in calls if "Write the wiki page" in prompt))
            for name in ("save.md", "test.md"):
                text = (Path(folder) / "wiki" / name).read_text("utf-8")
                self.assertIn("## 문서 안에서 어긋나는 것", text)
                self.assertEqual(text.count("403인가 500인가?"), 1)
                self.assertIn("[슬라이드 1]", text)
                self.assertIn("[슬라이드 2]", text)
            self.assertEqual(len(json.loads((Path(folder) / "wiki" / "wiki.json").read_text("utf-8"))["pages"]), 2)
            with self.assertRaises(FileExistsError):
                wiki.write_wiki(result, Path(folder) / "wiki")

    def test_shifted_sections_keep_their_facts(self):
        old = wiki.section_sources(self.sections)
        moved_doc = DOC.replace("## 슬라이드 2", "## 슬라이드 3").replace("## 슬라이드 1", "## 슬라이드 2")
        new = wiki.section_sources(wiki.split_documents([{**DOCS[0], "content": moved_doc}]))
        moved = wiki.match_sections(old, new)
        self.assertEqual(moved, {"D1-1": "D1-2", "D1-2": "D1-3"})
        value = wiki.move_wiki({"plan": {"topics": [{"key": "save", "title": "저장", "scope": "x", "aliases": [], "sections": ["D1-1"]}],
            "skipped": []}, "pages": {"save": page(GOOD)}, "glossary": [{**term("저장"), "decided": False}]}, moved)
        self.assertEqual(value["pages"]["save"]["facts"][0]["cites"][0]["section"], "D1-2")
        self.assertEqual(value["glossary"][0]["cites"][0]["section"], "D1-2")

    def test_update_rewrites_only_topics_the_change_touches(self):
        topic = lambda key, *sections: {"key": key, "title": key, "scope": "x", "aliases": [], "sections": list(sections)}
        previous = {"plan": {"topics": [topic("save", "D1-1"), topic("test", "D1-2")], "skipped": []},
                    "pages": {"save": page(GOOD), "test": page(OTHER)}, "glossary": [], "sources": wiki.section_sources(self.sections)}
        changed = [{**DOCS[0], "content": DOC.replace("500을 반환", "501을 반환")}]
        new_fact = fact("f1", "권한 없는 저장은 501인지 확인한다.", cite("D1-2", "권한 없는 저장은 501을 반환하는지"))
        asked = []

        class Builder(wiki.Builder):
            async def ask(self, name, prompt, schema):
                asked.append(name)
                return {"place": {"place": [{"section": "D1-2", "topics": ["test"]}], "topics": [], "skipped": []},
                        "glossary-update": {"terms": []}, "write-test": page(new_fact), "review-test": EMPTY_REVIEW}.get(name, {"conflicts": []})

        with tempfile.TemporaryDirectory() as work:
            builder = Builder(None, work)
            result = asyncio.run(builder.update(changed, previous))
            self.assertEqual(result["pages"]["save"], previous["pages"]["save"])
            self.assertEqual([item["text"] for item in result["pages"]["test"]["facts"]], [new_fact["text"]])
            self.assertNotIn("write-save", asked)
            asked.clear()
            self.assertEqual(asyncio.run(builder.update(changed, result)), result)
            self.assertEqual(asked, [])


if __name__ == "__main__":
    unittest.main()
