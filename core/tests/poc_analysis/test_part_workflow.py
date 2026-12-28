"""주제별 나눠 추출: 제목 경계 묶음, 묶음 번호 ID, 진단 대상 번호 이동을 확인한다(D-190)."""
import asyncio
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, patch

from core.client.ai import segmented_input as inputs
from core.client.ai.observations import ObservedAdapter
from core.client.ai.part_reuse import PartStore, scope
from core.client.ai.part_merge import merge_parts, part_id
from core.client.ai.part_workflow import run
from core.client.ai import segmented_diagnostics
from core.client.ai.timings import StageTimings
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes
from core.modules.analysis_results.diagnostics import MAX_DIAGNOSTIC_BYTES, empty_report
from core.modules.documents.metadata import render_document
from core.runtime.client_platform import private_directory, write_new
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
        _, reports = merge_parts([first, second])
        merged = segmented_diagnostics.merge(reports)
        self.assertEqual(merged["omissions"], second["diagnostics"]["omissions"])
        self.assertIn("ambiguous", [item["verdict"] for item in merged["findings"]])
        second["diagnostics"]["unread_ranges"] = ["OCR 기호 일부를 판독할 수 없다."]
        _, reports = merge_parts([first, second])
        # 미독도 막지 않고 진단으로 남긴다(D-191).
        merged = segmented_diagnostics.merge(reports)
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


class PartRunTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.bundle = captured("소개\nPump. Valve.\n## 부록\nMotor.\n")
        self.enterContext(patch("core.client.ai.part_workflow.load_input", return_value=self.bundle))
        self.enterContext(patch("core.client.ai.draft_validation.load_input", return_value=self.bundle))
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()

    async def extract(self, name, adapter, *, reuse=None):
        return await run(fixed={"bundle_revision": "f" * 64}, directory=private_directory(self.root / name), reuse=reuse,
            job_directory=self.root, document="target.md", adapter=ObservedAdapter(adapter), lease=Lease(),
            current=AsyncMock(), executions=[], execution_config_sha256=None, input_view="full", rules_view="full",
            semantic_check=False, timings=StageTimings(), part_characters=16)

    async def test_compact_profile_applies_to_parts_and_repairs_and_separates_reuse(self):
        calls = []

        class Adapter(SyntheticAdapter):
            compact_extraction = False

            async def run(self, *, extraction_profile=False, **kwargs):
                calls.append(extraction_profile)
                self.bad_evidence = self.calls == 0
                return await super().run(**kwargs)

        def key(adapter):
            return scope(self.bundle["manifest"], document="target.md", adapter=adapter,
                         part_characters=16, input_view="full", rules_view="full")

        adapter = Adapter()
        ordinary = key(adapter)
        await self.extract("ordinary", adapter)
        self.assertEqual(calls, [False] * 3)
        calls.clear()
        adapter = Adapter()
        adapter.compact_extraction = True
        await self.extract("compact", adapter)
        self.assertEqual(calls, [True] * 3)
        compact = key(adapter)
        self.assertNotEqual(compact, ordinary)
        with patch("core.client.ai.extraction_profile.INSTRUCTIONS", "변경된 지침"):
            self.assertNotEqual(key(adapter), compact)
        self.assertEqual((await self.extract("retry", adapter))["reused_count"], 2)

    def saved_parts(self):
        return sorted((self.root / "segmented").rglob("part-*.json"))

    async def test_failure_or_cancellation_keeps_finished_parts_and_resumes_only_the_rest(self):
        class Stop(SyntheticAdapter):
            async def run(self, **kwargs):
                if self.calls == 1:
                    raise asyncio.CancelledError()
                return await super().run(**kwargs)

        with patch.object(inputs, "MAX_PARALLEL_PARTS", 1):
            for name, adapter, error in (("failed", SyntheticAdapter(fail_call=2), AnalysisClientError),
                                         ("cancelled", Stop(), asyncio.CancelledError)):
                with self.subTest(name=name):
                    self.bundle["manifest"]["job_id"] = name
                    with self.assertRaises(error):
                        await self.extract(name, adapter)
                    resumed = SyntheticAdapter()
                    result = await self.extract(name + "-resumed", resumed)
                    self.assertEqual((resumed.calls, result["reused_count"]), (1, 1))

    async def test_new_access_does_not_reuse_finished_parts_but_a_new_run_does(self):
        await self.extract("first", SyntheticAdapter())
        self.bundle["manifest"]["run_id"] = "c" * 32
        same = SyntheticAdapter()
        await self.extract("same", same)
        self.assertEqual(same.calls, 0)
        self.bundle["manifest"]["actor"]["access_revision"] = "d" * 64
        changed = SyntheticAdapter()
        await self.extract("changed", changed)
        self.assertEqual(changed.calls, 2)

    async def test_evidence_outside_the_part_fails_after_bounded_repair_and_restarts_cleanly(self):
        with self.assertRaises(AnalysisClientError) as stopped:
            await self.extract("bad", SyntheticAdapter(bad_evidence=True))
        self.assertEqual(stopped.exception.code, "analysis_draft_repair_exhausted")
        self.assertEqual(len(list((self.root / "bad" / "part-000").glob("attempt-*"))), 3)
        self.assertFalse(list(self.root.rglob("segmented-complete.json")))
        await self.extract("again", SyntheticAdapter())
        self.assertEqual(len(list((self.root / "segmented").rglob("generation-*"))), 2)

    async def test_tampered_part_is_rejected_and_never_reused(self):
        await self.extract("first", SyntheticAdapter())
        path = self.saved_parts()[0]
        record = json.loads(path.read_text())
        record["payload"]["submission"]["entities"] = []
        path.write_text(json.dumps(record))
        with self.assertRaises(AnalysisClientError) as stopped:
            await self.extract("second", SyntheticAdapter())
        self.assertEqual(stopped.exception.code, "segmented_cache_mismatch")
        third = SyntheticAdapter()
        await self.extract("third", third)
        self.assertEqual(third.calls, 2)

    async def test_graph_over_the_document_limit_is_not_cut(self):
        limits = Mock(MAX_ENTITIES=0, MAX_RELATIONS=1, MAX_RELATION_CANDIDATES=1, MAX_ATTRIBUTES=1)
        with patch("core.client.ai.part_workflow.constants", limits), \
                self.assertRaises(AnalysisClientError) as stopped:
            await self.extract("large", SyntheticAdapter())
        self.assertEqual(stopped.exception.code, "segmented_graph_limit")
        self.assertFalse(list(self.root.rglob("segmented-complete.json")))
        self.assertEqual(len(self.saved_parts()), 2)

    async def test_part_without_a_self_check_is_not_reused_by_a_later_revision(self):
        class Unchecked(SyntheticAdapter):
            async def run(self, **kwargs):
                result = await super().run(**kwargs)
                result["value"]["diagnostics"] = empty_report()
                return result

        reuse = Mock(key={}, plan=inputs.plan_parts, find=Mock(return_value=None))
        reuse.open.return_value = reuse
        with self.assertRaises(AnalysisClientError) as stopped:
            await self.extract("unchecked", Unchecked(), reuse=reuse)
        self.assertEqual(stopped.exception.code, "segmented_review_incomplete")
        reuse.save.assert_not_called()

    async def test_fully_unread_part_keeps_other_parts_and_marks_every_missing_line(self):
        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                result = await super().run(**kwargs)
                if result["value"]["segment"]["index"] == 1:
                    result["value"]["diagnostics"].update(reviewed_ranges=[], unread_ranges=["부록 판독 불가"])
                return result

        payload = (await self.extract("unread", Adapter()))["payload"]
        self.assertEqual(payload["submission"]["entities"][0]["label"], "Pump")
        report = payload["diagnostics"]
        self.assertEqual(report["reviewed_ranges"], [{"start_line": 1, "end_line": 2}])
        self.assertIn("부록 판독 불가", report["unread_ranges"])
        self.assertTrue(any("3~4행" in item for item in report["unread_ranges"]))
        retry = await self.extract("retry", Adapter(fail_call=1))
        self.assertEqual(retry["reused_count"], 2)
        self.assertEqual(retry["payload"], payload)

    async def test_partial_rule_assessments_keep_findings_and_consistent_status(self):
        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                result = await super().run(**kwargs)
                report = result["value"]["diagnostics"]
                first = result["value"]["segment"]["index"] == 0
                if not first or not mixed:
                    report.update(schema_version=2, semantic_check=None, rule_results=[
                        {"rule_id": rule, "status": "not_run", "reason": "검사하지 않음", "finding_indices": []}
                        for rule in segmented_diagnostics.SEMANTIC_RULES])
                if first:
                    report["findings"].append({"rule_id": "R-S01", "verdict": "ambiguous", "source": None,
                        "target": None, "reason": "추가 확인 필요", "recommendation": None, "question": None})
                else:
                    report["findings"].append({"rule_id": "R-S02", "verdict": verdict,
                        "source": {"start_line": 4, "end_line": 4, "quote": "Motor."},
                        "target": None, "reason": "모터 검토", "recommendation": None, "question": None})
                    report["rule_results"][1].update(status="fail" if mixed else "pass",
                                                     reason="모터 검토", finding_indices=[0])
                return result

        for mixed, verdict, status in ((True, "unsupported", "fail"), (False, "supported", "error")):
            with self.subTest(mixed=mixed):
                self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
                report = (await self.extract("partial", Adapter()))["payload"]["diagnostics"]
                rule = report["rule_results"][1]
                self.assertEqual((rule["status"], rule["finding_indices"]), (status, [1]))
                self.assertIn("모터 검토", rule["reason"])
                self.assertEqual(report["findings"][1]["verdict"], verdict)
                self.assertEqual(report["rule_results"][0]["status"], "not_run")

    async def test_automatic_unread_range_prevents_pass_and_preserves_findings(self):
        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                result = await super().run(**kwargs)
                report = result["value"]["diagnostics"]
                first = result["value"]["segment"]["index"] == 0
                report.update(schema_version=2, semantic_check=None, rule_results=[
                    {"rule_id": rule, "status": "pass" if first else "not_applicable",
                     "reason": "검토한 줄은 일치한다." if first else "해당 없음", "finding_indices": []}
                    for rule in segmented_diagnostics.SEMANTIC_RULES])
                if first:
                    report["reviewed_ranges"][0]["start_line"] = 2
                    report["findings"].append({"rule_id": "R-S10", "verdict": "supported",
                        "source": {"start_line": 2, "end_line": 2, "quote": "Pump."},
                        "target": {"collection": "entities", "index": 0}, "reason": "펌프 확인",
                        "recommendation": None, "question": None})
                    report["rule_results"][-1]["finding_indices"] = [0]
                return result

        result = await self.extract("gap", Adapter())
        report = result["payload"]["diagnostics"]
        self.assertIn("1~1행", report["unread_ranges"][0])
        rule = report["rule_results"][-1]
        self.assertEqual((rule["rule_id"], rule["status"], rule["finding_indices"]), ("R-S10", "error", [0]))
        self.assertIn("검토한 줄은 일치한다.", rule["reason"])
        self.assertIn("미독", rule["reason"])
        self.assertEqual(report["findings"][0]["reason"], "펌프 확인")
        self.assertEqual(report["rule_results"][0]["status"], "pass")

    def test_unread_explanation_keeps_full_length_assessment(self):
        original = "가" * 2000
        item = report()
        item.update(schema_version=2, semantic_check=None, unread_ranges=["3~3행 미독"], rule_results=[
            {"rule_id": rule, "status": "pass", "reason": original, "finding_indices": []}
            for rule in segmented_diagnostics.SEMANTIC_RULES])
        merged = segmented_diagnostics.merge([item])
        self.assertEqual(merged["rule_results"][-1]["status"], "error")
        self.assertEqual(merged["rule_results"][-1]["reason"], original)
        self.assertTrue(any("미독" in warning for warning in merged["warnings"]))

    async def test_reused_links_follow_completed_rounds_only_while_the_quote_remains(self):
        calls = []

        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                stage = kwargs["directory"].parent.name
                if stage.startswith("attempt-"):
                    result = await super().run(**kwargs)
                    entities = result["value"]["submission"]["entities"]
                    if not entities:
                        entities.append({"id": "motor", "type": "physical_object", "label": "Motor", "evidence": "Motor."})
                    return result
                calls.append(stage)
                answers = {
                    "links": {"links": [{"subject": "s00-pump", "predicate": "uses", "object": "s01-motor",
                                         "reason": "연결 확인"}]},
                    "same": {"same": [], "different": []},
                    "check-00": {"checks": [{"number": 0, "verdict": "direct", "quotes": ["## 부록\nMotor."],
                                             "qualifiers": QUALIFIERS, "why": "확인"}]}}
                return {"value": answers[stage], "execution": {}}

        for number, (intro, title) in enumerate((("소개", "부록"), ("개요", "부록"), ("서문", "부록"), ("서문", "별첨"))):
            self.bundle.update(captured(f"{intro}\nPump. Valve.\n## {title}\nMotor.\n"))
            store = PartStore(self.root, {"document": "target.md"})
            result = await self.extract(str(number), Adapter(), reuse=store)
            store.complete()
            expected = 1 if title == "부록" else 0
            self.assertEqual(len(result["payload"]["submission"]["relations"]), expected)
            summary = json.loads((self.root / str(number) / "segmented-complete.json").read_bytes())
            self.assertEqual(summary["cross_part_relations"]["direct"], expected)
            self.assertCountEqual(calls, ["links", "same", "check-00"])
            self.assertEqual(len(json.loads((store.round / "links.json").read_bytes())["items"]), expected)

    async def test_recheck_warning_respects_existing_diagnostic_limits_on_replay(self):
        calls = []

        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                stage = kwargs["directory"].parent.name
                calls.append(stage)
                if stage.startswith("attempt-"):
                    result = await super().run(**kwargs)
                    graph = result["value"]["submission"]
                    if graph["entities"]:
                        result["value"]["diagnostics"]["warnings"] = warnings.copy()
                    else:
                        graph["entities"].append({"id": "motor", "type": "physical_object",
                                                  "label": "Motor", "evidence": "Motor."})
                    return result
                # 재대조 인용에 조건이 없어 관계로 옮길 수 없는 후보다.
                answers = {
                    "links": {"links": [{"subject": "s00-pump", "predicate": "uses", "object": "s01-motor",
                                         "reason": "연결 확인"}]},
                    "same": {"same": [], "different": []},
                    "check-00": {"checks": [{"number": 0, "verdict": "combined", "quotes": ["Pump.", "Motor."],
                                             "qualifiers": {**QUALIFIERS, "condition": "Motor."}, "why": "조건 확인"}]},
                    "recheck-00": {"checks": [{"id": "link-000", "verdict": "confirmed", "against": [],
                                               "quotes": ["Pump."], "why": "확인"}]}}
                return {"value": answers[stage], "execution": {}}

        full = [f"경고 {i}" for i in range(100)]
        large = [str(i) + "가" * 1998 for i in range(43)] + ["끝"]
        room = MAX_DIAGNOSTIC_BYTES - len(canonical_json_bytes({**report(), "warnings": large}))
        large[-1] += "나" * (room // 3)
        for index, warnings in enumerate((full[:-1], full, large)):
            with self.subTest(index=index):
                self.bundle.update(captured(f"절{index}\nPump. Valve.\n## 부록\nMotor.\n"))
                original = await self.extract(f"first-{index}", Adapter())
                calls.clear()
                replay = await self.extract(f"again-{index}", Adapter())
                self.assertEqual(calls, [])
                self.assertEqual(replay["payload"], original["payload"])
                summary = json.loads((self.root / f"again-{index}" / "segmented-complete.json").read_bytes())
                self.assertFalse(summary["rechecked_candidates"]["complete"])
                actual = replay["payload"]["diagnostics"]["warnings"]
                self.assertEqual(actual[:len(warnings)], warnings)
                self.assertEqual(len(actual), len(warnings) + (index == 0))

    async def test_interrupted_and_damaged_auxiliary_caches_retry_only_that_stage(self):
        calls = []

        class Adapter(SyntheticAdapter):
            async def run(self, **kwargs):
                stage = kwargs["directory"].parent.name
                if stage.startswith("attempt-"):
                    result = await super().run(**kwargs)
                    graph = result["value"]["submission"]
                    if graph["entities"]:
                        graph["entities"].append({"id": "valve", "type": "physical_object",
                                                  "label": "Valve", "evidence": "Valve."})
                        graph["relations"].append({"subject": "pump", "predicate": "uses", "object": "valve",
                                                   "evidence": "Pump. Valve.", "qualifiers": QUALIFIERS})
                    else:
                        graph["entities"].append({"id": "motor", "type": "physical_object",
                                                  "label": "Motor", "evidence": "Motor."})
                    return result
                calls.append(stage)
                answers = {
                    "links": {"links": [{"subject": "s00-pump", "predicate": "uses", "object": "s01-motor",
                                         "reason": "연결 확인"}]},
                    "check-00": {"checks": [{"number": 0, "verdict": "direct", "quotes": ["Motor."],
                                             "qualifiers": QUALIFIERS, "why": "확인"}]},
                    "same": {"same": [{"ids": ["s00-valve", "s01-motor"], "reason": "이름 확인"}], "different": []},
                    "recheck-00": {"checks": [{"id": "link-000", "verdict": "unresolved", "against": [],
                                               "quotes": [], "why": "확인 필요"}]},
                    "conflicts": {"conflicts": [{"relations": [0, 1], "quotes": ["Pump. Valve.", "Motor."],
                                                 "why": "서로 다른 설명"}]}}
                return {"value": answers[stage], "execution": {}}

        def interrupted(path, raw):
            if path.name.startswith("links-") and path.parent.name.startswith("generation-"):
                write_new(path, b"")
                raise OSError("저장 공간 부족")
            write_new(path, raw)

        with patch("core.client.ai.part_artifacts.write_new", interrupted), self.assertRaises(OSError):
            await self.extract("interrupted", Adapter())
        cache, = (self.root / "segmented").glob("*/generation-*")
        self.assertFalse(list(cache.glob("links-*")))
        original = await self.extract("resumed", Adapter())
        self.assertEqual(original["reused_count"], 2)
        for stage, field, broken, expected in (
                ("links", "items", [{}], ["links", "same", "check-00"]),
                ("recheck", "checks", {"link-000": {}}, ["recheck-00"]),
                ("conflicts", "found", {"bad": {}}, ["conflicts"])):
            path, = cache.glob(f"{stage}-*.json")
            record = json.loads(path.read_bytes())
            damaged = [b"", json.dumps({**record, field: broken}).encode(),
                       json.dumps({**record, "basis_sha256": "0" * 64}).encode()]
            if stage == "links":
                damaged.append(path.read_bytes().replace(b"Motor.", b"Missing."))
            for number, raw in enumerate(damaged):
                with self.subTest(stage=stage, number=number):
                    path.write_bytes(raw)
                    calls.clear()
                    resumed = await self.extract(f"{stage}-{number}", Adapter())
                    self.assertEqual(resumed["reused_count"], 2)
                    self.assertEqual(resumed["payload"], original["payload"])
                    self.assertCountEqual(calls, expected)
                    self.assertEqual(json.loads(path.read_bytes()), record)
                    self.assertIn(raw, [item.read_bytes() for item in cache.glob(path.name + ".*")])
        calls.clear()
        self.assertEqual((await self.extract("intact", Adapter()))["payload"], original["payload"])
        self.assertEqual(calls, [])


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
