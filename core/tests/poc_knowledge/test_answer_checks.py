"""쓴 답을 점검할 목록이 관계를 따라 조건과 이어진 줄을 주는지 확인한다."""

import unittest

from core.modules.knowledge.answer_checks import answer_checks


def basis(decision="unreviewed"):
    lines = ["배포 승인은 리더가 한다.", "긴급 배포는 예외다.", "리더가 없으면 팀장이 맡는다.", "점심 메뉴는 매일 바뀐다."]
    entities = [{"id": key, "label": label, "type": "x"} for key, label in
                (("a", "배포 승인"), ("b", "리더"), ("c", "팀장"), ("e", "긴급 배포"), ("m", "점심 메뉴"))]

    def claim(number, subject, relation, target, **qualifiers):
        return {"claim_id": str(number), "decision": decision if number == 3 else "unreviewed", "value": {
            "subject": subject, "predicate": relation, "object": target, "qualifiers": qualifiers,
            "evidence": {"start_line": number, "end_line": number, "quote": lines[number - 1]}}}

    claims = [claim(1, "b", "responsible_for", "a", scope="일반 배포"), claim(2, "e", "different_from", "a"),
              claim(3, "c", "responsible_for", "b", condition="리더 부재"), claim(4, "m", "part_of", "m")]
    return {"documents": [{"document": "x.md", "source_revision": "a" * 64, "content": "\n".join(lines) + "\n",
                           "knowledge": {"machine_graph": {"entities": entities}, "claims": claims}}], "originals": []}


class AnswerChecksTests(unittest.TestCase):
    def test_conditions_of_cited_lines_and_linked_lines_are_given(self):
        result = answer_checks(basis(), "누가 배포를 승인하나?", ["s1:1:1"])
        self.assertEqual([(row["lines"], row["scope"]) for row in result["conditions"]], [("s1:1:1", "일반 배포")])
        self.assertEqual({item["evidence_id"] for item in result["items"]}, {"s1:2:2", "s1:3:3"})
        self.assertEqual(result["evidence_ids"], [row["evidence_id"] for row in result["citations"]])

    def test_a_relation_a_person_rejected_is_not_followed(self):
        for decision in ("reject", "defer"):
            result = answer_checks(basis(decision), "누가 배포를 승인하나?", ["s1:1:1"])
            self.assertEqual(result["evidence_ids"], ["s1:2:2"])

    def test_nothing_is_linked_without_a_cited_line_or_a_named_thing(self):
        self.assertEqual(answer_checks(basis(), "날씨는?", ["c1:1"])["items"], [])


if __name__ == "__main__":
    unittest.main()
