"""주제별 나눠 추출: 제목 경계 묶음, 묶음 번호 ID, 진단 대상 번호 이동을 확인한다(D-190)."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, patch

from core.client.ai import segmented_input as inputs
from core.client.ai.part_workflow import merge_parts, part_id, accept_reported, run
from core.client.ai import segmented_diagnostics
from core.client.ai.timings import StageTimings
from core.client.transport import AnalysisClientError
from core.modules.documents.metadata import render_document
from core.runtime.client_platform import private_directory
from core.tests.poc_analysis.test_segmented_analysis_client import Lease, SyntheticAdapter, captured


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

    def test_claude_splits_earlier_and_smaller(self):
        from core.client.ai.claude import ClaudeAdapter
        self.assertEqual(inputs.part_characters_for(ClaudeAdapter()), 20_000)
        for size, claude, other in ((29_000, False, False), (31_000, True, False), (61_000, True, True)):
            with self.subTest(size=size):
                self.assertEqual((inputs.needs_parts("", "가" * size, ClaudeAdapter()),
                                  inputs.needs_parts("", "가" * size, object())), (claude, other))

    def test_empty_body_is_rejected(self):
        with self.assertRaises(AnalysisClientError):
            inputs.plan_parts("", part_characters=100)


class PartReviewInputTests(unittest.TestCase):
    def test_only_claims_a_person_reviewed_are_sent(self):
        claims = [{"claim_id": "a", "decision": "unreviewed", "review_event_id": None},
                  {"claim_id": "b", "decision": "rejected", "review_event_id": "e1"},
                  {"claim_id": "c", "decision": "unreviewed", "review_event_id": "e2"}]
        review = {"claims": claims, "current_claims": claims, "machine_graph": {}, "effective_graph": {},
                  "policies": [{"p": 1}], "history": [{"id": "e1"}]}
        value = inputs._reviewed_only(review)
        self.assertEqual([item["claim_id"] for item in value["claims"]], ["b", "c"])
        self.assertEqual((value["policies"], value["history"]), (review["policies"], review["history"]))
        self.assertEqual(value["part_input_view"]["omitted_unreviewed_claims"], 1)
        self.assertEqual(len(review["claims"]), 3)


class MergePartsTests(unittest.TestCase):
    def payload(self, label, valve="밸브"):
        return {"submission": {"schema_version": 3,
            "entities": [{"id": "pump", "type": "physical_object", "label": label, "evidence": label},
                         {"id": "valve", "type": "physical_object", "label": valve, "evidence": valve}],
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
        graph, reports = merge_parts([self.payload("펌프 A", "밸브 A"), self.payload("펌프 B", "밸브 B")])
        self.assertEqual([item["id"] for item in graph["entities"]], ["s00-pump", "s00-valve", "s01-pump", "s01-valve"])
        self.assertEqual([(r["subject"], r["object"]) for r in graph["relations"]],
                         [("s00-pump", "s00-valve"), ("s01-pump", "s01-valve")])
        self.assertEqual(graph["relations"][1]["provenance"]["attributed_to"], "s01-valve")
        self.assertEqual([a["subject"] for a in graph["attributes"]], ["s00-pump", "s01-pump"])
        # 두 번째 묶음의 진단 대상은 합친 목록에서 두 번째 속성을 가리킨다.
        self.assertEqual(reports[1]["findings"][0]["target"], {"collection": "attributes", "index": 1})
        self.assertEqual(reports[0]["findings"][0]["target"], {"collection": "attributes", "index": 0})

    def test_same_entity_and_claim_in_two_parts_are_kept_once(self):
        # 서버 검증기는 종류·이름·맥락·식별자가 같은 개체를 한 문서에 두 번 두지 못하게 한다.
        first, second = self.payload("펌프 A"), self.payload("펌프 A")
        second["submission"]["relation_candidates"] = [{"id": "c", "subject": "valve", "predicate": "uses",
            "object": "pump", "evidence": "펌프 A", "qualifiers": QUALIFIERS, "reason": "r", "question": "q"}]
        second["diagnostics"]["findings"].append({**second["diagnostics"]["findings"][0],
                                                  "target": {"collection": "relations", "index": 0}})
        graph, reports = merge_parts([first, second])
        self.assertEqual([item["id"] for item in graph["entities"]], ["s00-pump", "s00-valve"])
        self.assertEqual(len(graph["relations"]), 1)
        self.assertEqual(len(graph["attributes"]), 1)
        self.assertEqual([(c["id"], c["subject"], c["object"]) for c in graph["relation_candidates"]],
                         [("s01-c", "s00-valve", "s00-pump")])
        # 진단 대상도 하나로 합친 항목을 가리킨다.
        self.assertEqual([f["target"] for f in reports[1]["findings"]],
                         [{"collection": "attributes", "index": 0}, {"collection": "relations", "index": 0}])

    def test_duplicate_claim_diagnostics_follow_the_first_collection_and_index(self):
        def as_candidate(payload):
            submission = payload["submission"]
            submission["relation_candidates"].append({**submission["relations"].pop(), "id": "c",
                                                       "reason": "근거 부족", "question": "사용하나요?"})

        for kept, duplicate in (("relation_candidates", "relations"), ("relations", "relation_candidates"),
                                ("relation_candidates", "relation_candidates")):
            with self.subTest(kept=kept, duplicate=duplicate):
                other, first, second = self.payload("펌프 B"), self.payload("펌프 A"), self.payload("펌프 A")
                if kept == "relation_candidates":
                    as_candidate(other)
                    as_candidate(first)
                if duplicate == "relation_candidates":
                    as_candidate(second)
                second["diagnostics"]["findings"][0]["target"] = {"collection": duplicate, "index": 0}
                graph, reports = merge_parts([other, first, second])
                self.assertEqual(reports[2]["findings"][0]["target"], {"collection": kept, "index": 1})
                self.assertEqual(graph[kept][1]["subject"], "s01-pump")

    def test_omissions_unread_and_open_findings_are_kept_for_review(self):
        first, second = self.payload("펌프 A", "밸브 A"), self.payload("펌프 B", "밸브 B")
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

    def test_mixed_schema_versions_merge_at_the_highest_version(self):
        second = self.payload("펌프 B")
        second["submission"]["schema_version"] = 6
        graph, _ = merge_parts([self.payload("펌프 A"), second])
        self.assertEqual(graph["schema_version"], 6)
        second["submission"]["schema_version"] = 7
        with self.assertRaises(AnalysisClientError):
            merge_parts([self.payload("펌프 A"), second])


class PartRecheckTests(unittest.IsolatedAsyncioTestCase):
    async def test_title_alone_cannot_reject_a_candidate(self):
        title = "펌프는 밸브를 사용하지 않는다."
        body = "Pump. Valve.\n## 부록\n설명.\n"
        bundle = captured(render_document(body, title=title))
        prompts = []

        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                if "checks" in kwargs["schema"]["properties"]:
                    prompts.append(kwargs["prompt"])
                    return {"value": {"checks": [{"id": "s00-c", "against": [], "verdict": "rejected",
                        "quotes": [quote], "why": "사용하지 않는다고 적혀 있다."}]}, "execution": {}}
                result = await super().run(**kwargs)
                graph = result["value"]["submission"]
                if graph["entities"]:
                    graph["entities"].append({"id": "valve", "type": "physical_object",
                                              "label": "Valve", "evidence": "Valve."})
                    graph["relation_candidates"].append({"id": "c", "subject": "pump", "predicate": "uses",
                        "object": "valve", "qualifiers": QUALIFIERS, "reason": "근거 부족", "question": "사용하나요?"})
                return result

        self.enterContext(patch("core.client.ai.part_workflow.load_input", return_value=bundle))
        self.enterContext(patch("core.client.ai.draft_validation.load_input", return_value=bundle))
        root = Path(self.enterContext(TemporaryDirectory())).resolve()

        async def extract(name):
            return await run(fixed={"bundle_revision": "f" * 64}, directory=private_directory(root / name),
                job_directory=root, document="target.md", adapter=Adapter(), lease=Lease(), current=AsyncMock(),
                executions=[], execution_config_sha256=None, input_view="full", rules_view="full",
                semantic_check=False, timings=StageTimings(), part_characters=16)

        # 이전 기준으로 끝낸 거절 판정은 재사용하지 않고, 검사를 통과한 묶음만 이어 쓴다.
        with patch("core.client.ai.candidate_recheck.POLICY", "whole_document_recheck_v2"):
            quote = "Valve."
            previous = await extract("previous")
            self.assertEqual(previous["payload"]["submission"]["relation_candidates"], [])
        prompts.clear()
        quote = title
        result = await extract("current")
        self.assertEqual(result["reused_count"], 2)
        self.assertEqual([item["id"] for item in result["payload"]["submission"]["relation_candidates"]], ["s00-c"])
        self.assertEqual(len(prompts), 1)
        self.assertIn(body, prompts[0])
        self.assertNotIn(title, prompts[0])


if __name__ == "__main__":
    unittest.main()
