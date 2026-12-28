"""묶음 입력의 범위·좌표·진단 합치기 검증과 묶음 시험이 함께 쓰는 합성 어댑터."""

from copy import deepcopy
from hashlib import sha256
import json
import unittest
import tracemalloc
from unittest.mock import patch

from core.client.ai import segmented_input as inputs, segmented_diagnostics
from core.client.inputs import input_budget, MAX_INPUT_BYTES, MAX_REFERENCE_INPUT_BYTES
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes
from core.modules.analysis_results.diagnostics import empty_report, schema as diagnostic_schema
from core.modules.documents.metadata import parse_document
from core.modules.ontology.submission import build_submission_schema


def captured(source):
    revision = sha256(source.encode()).hexdigest()
    manifest = {"stage": "extract_ontology", "target_document": "target.md", "job_id": "a" * 32,
        "run_id": "b" * 32, "tenant": "test", "actor": {"user_id": "user", "access_revision": "c" * 64},
        "selection": [{"document": "target.md", "required": True}], "dependency_revision": "d" * 64,
        "analysis_basis_revision": "e" * 64, "ruleset_ref": {"ruleset_id": "test", "ruleset_version": "v1"},
        "dependency": {"documents": [{"document": "target.md", "source_revision": revision}]}}
    components = {"data/context.json": json.dumps({"documents": [{"document": "target.md", "source": {
        "document": "target.md", "revision": revision, "content": source,
        "body_start_line": parse_document(source).body_start_line}}]}),
        "rules/submission.schema.json": json.dumps(build_submission_schema()),
        "rules/diagnostics.schema.json": json.dumps(diagnostic_schema())}
    return {"manifest": manifest, "components": components, "ruleset": {"manifest_text": "{}", "components": {
        name.removeprefix("rules/"): {"content": content} for name, content in components.items()
        if name.startswith("rules/")}}}


class WindowTests(unittest.TestCase):
    def test_metadata_is_not_extracted_and_lines_keep_both_coordinates(self):
        source = ('---\nschema_version: 1\ndocument_id: "' + 'a' * 32
                  + '"\ntags: []\ntitle: "title"\n---\n첫째\f둘째\r\n셋째')
        part = inputs.plan_parts(source)[0]
        self.assertEqual(source[part["start"]:], parse_document(source).body)
        lines = inputs._line_view(source, part)
        self.assertEqual(lines[1]["number"], lines[0]["number"] + 1)
        self.assertEqual(lines[1]["source_anchor_line"], lines[0]["source_anchor_line"])

    def test_large_original_assembly_is_bounded_and_preserves_full_revision(self):
        source = "한글 😀 자료\n" * 600000
        full = captured(source)
        fixed = {"bundle_revision": "f" * 64}
        parts = inputs.plan_parts(source)
        before = deepcopy(full)
        assembled = inputs.assemble(full, fixed, document="target.md", segment=parts[5],
                                    input_view="full", rules_view="full")
        self.assertLess(len(assembled["prompt"].encode()), MAX_INPUT_BYTES)
        view = json.loads(assembled["prompt"].split("\nFIXED_INPUT_DATA\n")[1])
        row = json.loads(view["components"]["data/context.json"])["documents"][0]["source"]
        self.assertNotIn("content", row)
        self.assertEqual(row["revision"], sha256(source.encode()).hexdigest())
        self.assertEqual(row["window"]["content"], source[parts[5]["start"]:parts[5]["end"]])
        self.assertEqual(full, before)

    def test_untrusted_budget_or_missing_registration_rejected(self):
        self.assertEqual(input_budget({}), MAX_INPUT_BYTES)
        good = {"input_mode": "registration-reference-v1", "input_budget_bytes": MAX_REFERENCE_INPUT_BYTES,
                "components": {"data/registration.json": {}}}
        self.assertEqual(input_budget(good), MAX_REFERENCE_INPUT_BYTES)
        for invalid in ({**good, "input_budget_bytes": MAX_REFERENCE_INPUT_BYTES + 1},
                        {**good, "components": {}}, {"input_budget_bytes": MAX_REFERENCE_INPUT_BYTES}):
            with self.assertRaises(AnalysisClientError):
                input_budget(invalid)

    def test_cache_key_preserves_access_history_rules_and_execution(self):
        value = captured("Some source.")
        args = dict(source_revision="a" * 64, execution_config_sha256="b" * 64,
                    input_view="full", rules_view="full", policy=inputs.part_configuration())
        before = inputs.cache_binding(value["manifest"], **args)
        value["manifest"]["run_id"] = "x" * 32
        self.assertEqual(inputs.cache_binding(value["manifest"], **args), before)
        value["manifest"]["dependency_revision"] = "z" * 64
        self.assertNotEqual(inputs.cache_binding(value["manifest"], **args), before)

    def test_diagnostics_preserves_target_indices_findings_and_merges_ranges(self):
        report = empty_report()
        report.update(reviewer_kind="ai_self_check", reviewed_ranges=[{"start_line": 1, "end_line": 2}],
            findings=[{"rule_id": "R-S01", "verdict": "supported", "source": {
                "quote": "one", "start_line": 1, "end_line": 1}, "target": {"collection": "entities", "index": 0},
                "reason": "Fixture", "recommendation": None, "question": None}])
        second = empty_report()
        second.update(reviewer_kind="ai_self_check", reviewed_ranges=[{"start_line": 2, "end_line": 3}])
        merged = segmented_diagnostics.merge([report, second])
        self.assertEqual(merged["findings"][0]["target"]["index"], 0)
        self.assertEqual(report["findings"][0]["target"]["index"], 0)
        self.assertEqual(merged["reviewed_ranges"], [{"start_line": 1, "end_line": 3}])

    def test_newline_coordinates_use_compact_arrays_and_reject_before_materializing_lines(self):
        from array import array
        source = "\n" * 100000
        tracemalloc.start()
        try:
            coordinates = inputs.source_coordinates(source)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        self.assertIsInstance(coordinates["diagnostics"], array)
        self.assertIsInstance(coordinates["anchors"], array)
        self.assertLess(peak, 3 * 1024 * 1024)
        with patch.object(inputs, "MAX_SOURCE_LINES", 1000), patch.object(
                inputs, "parse_document", side_effect=AssertionError("must reject before line materialization")):
            with self.assertRaises(AnalysisClientError) as stopped:
                inputs.plan_parts(source)
        self.assertEqual(stopped.exception.code, "segmented_source_limit")
        parts = inputs.plan_parts(source)
        for part in parts:
            self.assertLessEqual(len(inputs._line_view(source, part, coordinates)), inputs.MAX_WINDOW_LINES)
        self.assertEqual(parts[-1]["end"], len(source))


class Lease:
    def check(self):
        pass

    async def guard(self, coroutine):
        return await coroutine


class SyntheticAdapter:
    def __init__(self, *, fail_call=None, bad_evidence=False):
        self.calls, self.fail_call, self.bad_evidence = 0, fail_call, bad_evidence

    async def run(self, *, prompt, schema, output_schema, directory):
        self.calls += 1
        if self.calls == self.fail_call:
            raise AnalysisClientError("synthetic_failure")
        view = json.loads(prompt.split("\nFIXED_INPUT_DATA\n", 1)[1].split("\nDRAFT_REPAIR\n", 1)[0])
        segment = view["manifest"]["segmented_input"]
        source = json.loads(view["components"]["data/context.json"])["documents"][0]["source"]
        graph = {"schema_version": 3, "entities": [], "relations": [], "relation_candidates": [], "attributes": []}
        if "Pump." in source["window"]["content"]:
            graph["entities"] = [{"id": "pump", "type": "physical_object", "label": "Pump", "evidence": "Pump."}]
        if self.bad_evidence:
            graph["entities"] = [{"id": "bad", "type": "physical_object", "label": "Missing", "evidence": "Missing."}]
        diagnostics = empty_report()
        lines = source["window"]["lines"]
        diagnostics.update(reviewer_kind="ai_self_check",
                           reviewed_ranges=[{"start_line": lines[0]["number"], "end_line": lines[-1]["number"]}])
        value = {"segment": {"index": segment["segment"]["index"], "sha256": segment["segment"]["sha256"],
                             "source_revision": segment["source_revision"]},
                 "submission": graph, "diagnostics": diagnostics, "resolutions": [], "unresolved_concerns": []}
        return {"value": value, "execution": {"provider": "codex", "cli_version": "synthetic-test",
            "prompt_sha256": sha256(prompt.encode()).hexdigest(), "schema_sha256": sha256(canonical_json_bytes(schema)).hexdigest(),
            "output_sha256": sha256(canonical_json_bytes(value)).hexdigest()}}


class RetainedLimitAdapter(SyntheticAdapter):
    """전용 술어가 없는 방향을 실제 텍스트 속성으로 보존하는 구조 시험이다."""
    reason = "Direction is retained as a text attribute; no dedicated spatial predicate is available."

    async def run(self, **kwargs):
        result = await super().run(**kwargs)
        data = json.loads(kwargs["prompt"].split("\nFIXED_INPUT_DATA\n", 1)[1].split("\nDRAFT_REPAIR\n", 1)[0])
        info = data["manifest"]["segmented_input"]
        value = result["value"]
        if info["segment"]["index"] == 0:
            graph = value["submission"]
            quote = "Pump direction is toward."
            if not graph["attributes"]:
                graph["attributes"].append({"id": "direction", "subject": "pump", "property": "direction",
                    "datatype": "text", "value": "toward", "unit": None, "evidence": quote,
                    "qualifiers": {"polarity": "positive", "modality": "asserted", "condition": None,
                                   "scope": None, "time": None}})
            source = json.loads(data["components"]["data/context.json"])["documents"][0]["source"]
            line = next(item["number"] for item in source["window"]["lines"] if quote in item["text"])
            report = value["diagnostics"]
            report.update(omissions=[self.reason], unread_ranges=[], findings=[{
                "rule_id": "R-S10", "verdict": "schema_limit", "source": {
                    "quote": quote, "start_line": line, "end_line": line},
                "target": {"collection": "attributes", "index": 0}, "reason": self.reason,
                "recommendation": None, "question": None}])
        result["execution"]["output_sha256"] = sha256(canonical_json_bytes(value)).hexdigest()
        return result


if __name__ == "__main__":
    unittest.main()
