"""앱 질문의 검색은 문서 순서가 아니라 질문과의 가까움으로 주고, 못 준 단락의 위치를 알린다."""

import unittest

from core.common.json_codec import canonical_json_bytes
from core.modules.knowledge.question_evidence import (MAX_RESPONSE_BYTES, read_evidence, resolve_evidence_ids)
from core.modules.personal.question_runs import QuestionRunStore
from core.tests.poc_knowledge.test_question_ranked_search import source_basis

TITLES = [f"Page {n} rules" for n in range(1, 41)] + ["Refund approval"]
CONTENT = ("## Contents\n\n" + "\n".join(f"- {title}" for title in TITLES) + "\n\n"
           + "\n\n".join(f"## {title}\n\nThe permission of screen {n} is fixed. " + "Filler text. " * 90
                         for n, title in enumerate(TITLES[:-1], 1))
           + "\n\n## Refund approval\n\nOnly the finance lead has permission for refunds.\n")
QUESTION = "Who has the permission to approve refunds?"


class QuestionSearchOrderTests(unittest.TestCase):
    def search(self, basis, text="permission", served=(), **kwargs):
        return read_evidence(basis, {"action": "search", "query": text, "limit": 20, **kwargs},
                             question=QUESTION, served=served)

    def test_common_term_serves_the_passage_near_the_question_first(self):
        basis = source_basis(CONTENT)
        old = read_evidence(basis, {"action": "search", "query": "permission", "limit": 20})
        self.assertNotIn("finance lead", str(old["items"]))
        self.assertIn("finance lead", self.search(basis)["items"][0]["text"])

    def test_contents_list_and_bare_headings_come_last(self):
        result = self.search(source_basis(CONTENT), "refund approval")
        self.assertIn("finance lead", result["items"][0]["text"])
        self.assertTrue(result["items"][-1]["text"].startswith(("- Page 1", "## Refund")))

    def test_every_match_is_still_served_once_across_pages_with_exact_citations(self):
        basis = source_basis(CONTENT)
        total = read_evidence(basis, {"action": "search", "query": "permission", "limit": 20})["total_matches"]
        found, offset = [], 0
        while offset is not None:
            page = self.search(basis, offset=offset)
            self.assertLessEqual(len(canonical_json_bytes(page)), MAX_RESPONSE_BYTES)
            self.assertEqual(resolve_evidence_ids(basis, page["evidence_ids"]),
                             [value["citation"] for value in page["citations"]])
            found.extend(page["evidence_ids"])
            offset = page["next_offset"]
        self.assertEqual(len(found), total)
        self.assertEqual(len(set(found)), total)
        self.assertNotIn("unserved_matches", page)

    def test_unserved_matches_name_the_section_and_lines_of_the_rest(self):
        basis = source_basis(CONTENT)
        result = self.search(basis)
        rest = result["unserved_matches"]
        self.assertEqual(len(rest["line_ranges"]["d1"]) + rest["omitted_sections"],
                         result["total_matches"] - len(result["items"]))
        lines, name = rest["line_ranges"]["d1"][0].split(" ", 1)
        self.assertRegex(name, r"^Page \d+ rules$")
        read = read_evidence(basis, {"action": "read", "material_id": "d1",
                                     "start_line": int(lines.split("-")[0]), "line_count": 1})
        self.assertIn("permission", read["items"][0]["text"])

    def test_repeated_subheadings_keep_their_parent_section(self):
        page = "## {0}\n\n### Exceptions\n\nThe permission rule. " + "Filler text. " * 200
        basis = source_basis("\n\n".join(page.format(name) for name in "ABCDEFGHIJKLMNOPQRST"))
        entries = self.search(basis)["unserved_matches"]["line_ranges"]["d1"]
        self.assertEqual(len({entry.split(" ", 1)[1] for entry in entries}), len(entries))
        self.assertTrue(all(entry.endswith(" > Exceptions") for entry in entries))

    def test_already_served_passages_move_to_the_end_and_out_of_the_outline(self):
        basis = source_basis(CONTENT)
        first = self.search(basis)
        again = self.search(basis, "permission screen", served=first["evidence_ids"])
        self.assertFalse(set(first["evidence_ids"]) & set(again["evidence_ids"]))
        starts = {int(identifier.split(":")[1]) for identifier in first["evidence_ids"]}
        listed = {int(entry.split("-")[0]) for entry in
                  again.get("unserved_matches", {}).get("line_ranges", {}).get("d1", [])}
        self.assertFalse(starts & listed)

    def test_question_must_be_text_and_excludes_the_development_ranking(self):
        for kwargs in ({"question": 1}, {"question": "a", "ranked_search": True}):
            with self.assertRaisesRegex(ValueError, "question"):
                read_evidence(source_basis(CONTENT), {"action": "search", "query": "a"}, **kwargs)
        with self.assertRaisesRegex(ValueError, "question_search"):
            QuestionRunStore(None, question_search=1)


if __name__ == "__main__":
    unittest.main()
