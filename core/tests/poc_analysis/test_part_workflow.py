"""주제별 나눠 추출: 제목 경계 묶음, 묶음 번호 ID, 진단 대상 번호 이동을 확인한다(D-190)."""
import unittest

from core.client.ai import segmented_input as inputs
from core.client.ai.part_workflow import merge_parts, part_id, accept_reported
from core.client.ai import segmented_diagnostics
from core.client.transport import AnalysisClientError


def report(findings=()):
    return {"schema_version": 1, "reviewer_kind": "ai_self_check", "warnings": [], "omissions": [],
            "unread_ranges": [], "reviewed_ranges": [{"start_line": 1, "end_line": 2}], "findings": list(findings)}


QUALIFIERS = {"polarity": "positive", "modality": "asserted", "condition": None, "scope": None, "time": None}


class PlanPartsTests(unittest.TestCase):
    def test_parts_cover_body_without_overlap_and_cut_at_headings(self):
        slides = "".join(f"## 슬라이드 {n}\n\n" + "본문 " * 30 + "\n\n" for n in range(1, 21))
        source = "# 제목\n\n" + slides
        parts = inputs.plan_parts(source, part_characters=600)
        self.assertGreater(len(parts), 3)
        self.assertEqual(parts[0]["start"], 0)
        self.assertEqual(parts[-1]["end"], len(source))
        for before, after in zip(parts, parts[1:]):
            self.assertEqual(before["end"], after["start"])
            self.assertTrue(source[after["start"]:].startswith("## 슬라이드"))
        self.assertTrue(all(part["end"] - part["start"] <= 600 for part in parts))
        self.assertEqual(parts, inputs.plan_parts(source, part_characters=600))

    def test_long_section_without_heading_falls_back_to_line_breaks(self):
        source = "## 하나\n" + "".join(f"줄 {n}\n" for n in range(500))
        parts = inputs.plan_parts(source, part_characters=300)
        self.assertGreater(len(parts), 5)
        self.assertEqual("".join(source[p["start"]:p["end"]] for p in parts), source)
        self.assertTrue(all(source[p["end"] - 1] == "\n" for p in parts))

    def test_empty_body_is_rejected(self):
        with self.assertRaises(AnalysisClientError):
            inputs.plan_parts("", part_characters=100)


class MergePartsTests(unittest.TestCase):
    def payload(self, label):
        return {"submission": {"schema_version": 3,
            "entities": [{"id": "pump", "type": "physical_object", "label": label, "evidence": label},
                         {"id": "valve", "type": "physical_object", "label": "밸브", "evidence": "밸브"}],
            "relations": [{"subject": "pump", "predicate": "uses", "object": "valve", "evidence": label,
                           "qualifiers": QUALIFIERS, "provenance": {"attributed_to": "valve"}}],
            "relation_candidates": [],
            "attributes": [{"id": "speed", "subject": "pump", "property": "속도", "datatype": "text",
                            "value": "빠름", "unit": None, "evidence": label, "qualifiers": QUALIFIERS}]},
            "diagnostics": report([{"rule_id": "R-S10", "verdict": "schema_limit",
                "source": {"quote": label, "start_line": 1, "end_line": 1},
                "target": {"collection": "attributes", "index": 0}, "reason": "r",
                "recommendation": None, "question": None}])}

    def test_same_ids_in_different_parts_stay_separate_and_references_follow(self):
        graph, reports = merge_parts([self.payload("펌프 A"), self.payload("펌프 B")])
        self.assertEqual([item["id"] for item in graph["entities"]], ["s00-pump", "s00-valve", "s01-pump", "s01-valve"])
        self.assertEqual([(r["subject"], r["object"]) for r in graph["relations"]],
                         [("s00-pump", "s00-valve"), ("s01-pump", "s01-valve")])
        self.assertEqual(graph["relations"][1]["provenance"]["attributed_to"], "s01-valve")
        self.assertEqual([a["subject"] for a in graph["attributes"]], ["s00-pump", "s01-pump"])
        # 두 번째 묶음의 진단 대상은 합친 목록에서 두 번째 속성을 가리킨다.
        self.assertEqual(reports[1]["findings"][0]["target"], {"collection": "attributes", "index": 1})
        self.assertEqual(reports[0]["findings"][0]["target"], {"collection": "attributes", "index": 0})

    def test_omissions_unread_and_open_findings_are_kept_for_review(self):
        first, second = self.payload("펌프 A"), self.payload("펌프 B")
        second["diagnostics"]["omissions"] = ["모듈 도식의 연결 21개를 도형별 항목으로 옮기지 못했다."]
        second["diagnostics"]["findings"][0]["verdict"] = "ambiguous"
        graph, reports = merge_parts([first, second])
        merged = segmented_diagnostics.merge(reports, submission=graph, check=accept_reported)
        self.assertEqual(merged["omissions"], second["diagnostics"]["omissions"])
        self.assertIn("ambiguous", [item["verdict"] for item in merged["findings"]])
        # 누적 구간 기준은 같은 누락을 막는다. 나눠 추출만 한 번 추출과 같은 기준을 쓴다.
        with self.assertRaises(AnalysisClientError):
            segmented_diagnostics.merge(reports, submission=graph)
        second["diagnostics"]["unread_ranges"] = ["OCR 기호 일부를 판독할 수 없다."]
        graph, reports = merge_parts([first, second])
        # 미독도 막지 않고 진단으로 남긴다(D-191).
        merged = segmented_diagnostics.merge(reports, submission=graph, check=accept_reported)
        self.assertEqual(merged["unread_ranges"], ["OCR 기호 일부를 판독할 수 없다."])

    def test_long_ids_stay_within_schema_length(self):
        value = part_id(7, "a" * 64)
        self.assertLessEqual(len(value), 64)
        self.assertRegex(value, r"^[a-z][a-z0-9_-]{0,63}$")
        self.assertNotEqual(value, part_id(7, "a" * 63 + "b"))

    def test_mixed_schema_versions_are_rejected(self):
        second = self.payload("펌프 B")
        second["submission"]["schema_version"] = 4
        with self.assertRaises(AnalysisClientError):
            merge_parts([self.payload("펌프 A"), second])


if __name__ == "__main__":
    unittest.main()
