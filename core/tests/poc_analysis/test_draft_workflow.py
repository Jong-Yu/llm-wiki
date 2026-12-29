"""실제 격리 HTTP/MCP 저장에 합성 어댑터를 연결해 수정 한도와 중단 경계를 검사한다."""

import asyncio
from contextlib import AsyncExitStack
from functools import wraps
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx2
from core.client.analysis import prepare
from core.client.ai import assembly, draft_validation, workflow
from core.client.ai.lease import LeaseKeeper
from core.client.ai.observations import reported_usage
from core.client.inputs import receive_input
from core.client.transport import AnalysisClientError, client_error_code, tool_call
from core.common.json_codec import canonical_json_bytes
from core.modules.access.auth import initialize_auth
from core.modules.access.policy import AccessPolicy
from core.modules.analysis_results.contracts import ResultError
from core.modules.analysis_results.diagnostics import empty_report
from core.modules.extraction_rules.publish import publish
from core.modules.extraction_rules.store import RulesetRegistry
from core.modules.ontology.store import OntologyStore
from core.runtime.application import create_application
from core.runtime.client_platform import private_directory, write_new
from core.modules.ontology.submission import build_submission_schema
from core.tests.poc_access.fixtures import grant_test_membership
from core.tests.poc_analysis.test_source_line_reference import prompt_data


class ErrorLimitTests(unittest.TestCase):
    """오류 목록이 찼을 때 원인인 진단 오류가 딸린 오류에 밀려 수정 기회를 잃지 않게 한다."""
    def inspect(self, kinds):
        report = {"passed": False, "repairable": True, "truncated": False, "full_validation": {"status": "failed"},
                  "errors": [{"path": f"/{at}", "code": kind, "kind": kind} for at, kind in enumerate(kinds)],
                  "limits": {"max_errors": 20}}
        basis = dict.fromkeys(("source", "document", "expected_revision", "schema", "manifest", "components"))
        with patch.object(draft_validation, "validate_draft", return_value=report), \
             patch.object(draft_validation, "validate_diagnostics", side_effect=ResultError("invalid_diagnostics")):
            return draft_validation.inspect({"submission": {}, "diagnostics": {}}, basis)

    def test_dependent_error_gives_way_to_a_diagnostic_error(self):
        report = self.inspect(["first_failure"] * 6 + ["dependent"] * 14)
        self.assertTrue(report["repairable"])
        self.assertFalse(report["truncated"])
        self.assertEqual([error["kind"] for error in report["errors"]],
                         ["first_failure"] * 6 + ["dependent"] * 13 + ["diagnostics"])

    def test_full_list_of_causes_still_refuses_repair(self):
        report = self.inspect(["first_failure"] * 20)
        self.assertFalse(report["repairable"])
        self.assertTrue(report["truncated"])
        self.assertEqual(len(report["errors"]), 20)


class DraftAdapter:
    """의미 정확도 평가용 모델이 아닌 저장 경계/원시 산출물 보존용 합성 어댑터."""
    def __init__(self, outcomes=("valid",)):
        self.outcomes, self.calls, self.values, self.prompts, self.after_call = outcomes, 0, [], [], None

    async def preflight(self):
        return {"provider": "codex", "cli_version": "synthetic-draft-test"}

    async def run(self, *, prompt, schema, output_schema, directory):
        self.calls += 1
        self.prompts.append(prompt)
        private_directory(directory, exist_ok=False)
        write_new(directory / "prompt.txt", prompt.encode())
        write_new(directory / "schema.json", canonical_json_bytes(output_schema))
        write_new(directory / "source-schema.json", canonical_json_bytes(schema))
        outcome = self.outcomes[min(self.calls - 1, len(self.outcomes) - 1)]
        if isinstance(outcome, BaseException):
            write_new(directory / "failure.json", canonical_json_bytes({"error_type": type(outcome).__name__}))
            raise outcome
        manifest, context = prompt_data(prompt)
        source = context["documents"][0]["source"]
        assert sha256(source["content"].encode()).hexdigest() == source["revision"]
        report = empty_report()
        if outcome == "unread":
            report["unread_ranges"] = ["대상 원문 확인 미완료"]
        if outcome.startswith("diagnostic_"):
            line = next(index for index, text in enumerate(source["content"].splitlines(), 1)
                        if text == "A pump moves water.")
            report.update(reviewer_kind="ai_self_check", findings=[{
                "rule_id": "R-S01", "verdict": "supported", "source": {
                    "start_line": line, "end_line": line, "quote": "A pump moves water."},
                "target": {"collection": "entities", "index": 0},
                "reason": "The fixed source explicitly identifies the pump.",
                "recommendation": None, "question": None}])
            if outcome == "diagnostic_missing_evidence":
                report["findings"][0]["source"] = None
            elif outcome == "diagnostic_wrong_line":
                report["findings"][0]["source"].update(start_line=line - 1, end_line=line - 1)
            elif outcome == "diagnostic_limit":
                report["warnings"] = ["x" * 2000] * 150
            elif outcome == "diagnostic_input_mismatch":
                report.update(schema_version=2, rule_results=[{
                    "rule_id": f"R-S{number:02d}", "status": "not_run", "reason": "Not checked.",
                    "finding_indices": []} for number in range(1, 11)], findings=[], semantic_check={
                    "check_id": "1" * 32, "input": {
                        "job_id": manifest["job_id"], "run_id": manifest["run_id"],
                        "bundle_id": manifest["bundle_id"], "bundle_revision": "0" * 64,
                        "document": "pump.md", "source_revision": source["revision"],
                        "submission_sha256": "0" * 64, "schema_version": 3,
                        "ruleset_ref": manifest["ruleset_ref"]},
                    "source_audit_execution": None, "assessment_execution": None,
                    "source_audit_sha256": None, "source_audit": None})
        evidence = "A pump moves oil." if outcome == "invalid" else "A pump moves water."
        value = {"submission": {"schema_version": 3,
            "entities": [{"id": "pump", "type": "physical_object", "label": "pump", "evidence": evidence}],
            "relations": [], "relation_candidates": [], "attributes": []}, "diagnostics": report}
        execution = {"provider": "codex", "cli_version": "synthetic-draft-test",
            "prompt_sha256": sha256(prompt.encode()).hexdigest(),
            "schema_sha256": sha256(canonical_json_bytes(schema)).hexdigest(),
            "output_sha256": sha256(canonical_json_bytes(value)).hexdigest(),
            "token_usage": {"origin": "provider_reported", "reports": [
                reported_usage({"input_tokens": 10 * self.calls, "output_tokens": self.calls})]}}
        write_new(directory / "result.json", canonical_json_bytes(value))
        write_new(directory / "execution.json", canonical_json_bytes(execution))
        self.values.append(value)
        if self.after_call:
            self.after_call(self.calls)
        return {"value": value, "execution": execution}


def isolated_server(method):
    @wraps(method)
    async def run(self):
        # AnyIO의 lifespan cancel scope를 같은 asyncio task에서 열고 닫는다.
        async with AsyncExitStack() as self.stack:
            await self.setup_server()
            return await method(self)
    return run


class DraftWorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def setup_server(self):
        self.root = Path(self.stack.enter_context(TemporaryDirectory())).resolve()
        (self.root / "data").mkdir()
        (self.root / "tenancy").mkdir()
        config = self.root / "tenancy/policy.json"
        config.write_text(json.dumps({"version": 1, "tenants": {}, "users": {}}))
        self.policy = AccessPolicy(config, self.root / "data")
        auth = initialize_auth(self.policy)
        self.user = auth.signup("수정 검증 사용자")
        self.user = grant_test_membership(self.policy, self.user)
        self.tenant = self.user["default_tenant"]
        schema = build_submission_schema()
        publish(self.root / "rules", tenant_root=self.root / "data", ruleset_id="common", ruleset_version="v1",
                reason="isolated draft workflow contract", schema=schema, expected_schema=schema)
        ref = {"ruleset_id": "common", "ruleset_version": "v1"}
        rule_policy = self.root / "rules-policy.json"
        self.rule_policy = rule_policy
        rule_policy.write_text(json.dumps({"version": 1, "tenants": {self.tenant:
            {"default": ref, "allowed": [ref], "revoked": []}}}))
        rules = RulesetRegistry(self.root / "rules", rule_policy, self.root / "data", expected_schema=schema)
        app = create_application(self.policy, auth=auth, rulesets=rules)
        await self.stack.enter_async_context(app.router.lifespan_context(app))
        original_client = httpx2.AsyncClient
        transport = httpx2.ASGITransport(app=app)
        self.base = "http://127.0.0.1:8766"
        http = await self.stack.enter_async_context(original_client(transport=transport, base_url=self.base,
            headers={"Authorization": "Bearer " + self.user["token"]}))
        response = await http.post(f"/api/v1/tenants/{self.tenant}/sources", json={
            "request_id": uuid4().hex, "title": "Pump", "format": "txt", "content": "A pump moves water.\n"})
        self.assertEqual(response.status_code, 201, response.text)
        source = response.json()["data"]
        response = await http.post(f"/api/v1/tenants/{self.tenant}/analysis-jobs/registrations", json={
            "request_id": uuid4().hex, "title": "Pump", "document": "pump.md",
            "source_ref": {key: source[key] for key in ("source_id", "source_version", "source_sha256", "registration_revision")}})
        self.assertEqual(response.status_code, 201, response.text)
        self.job_id = response.json()["data"]["job_id"]
        self.stack.enter_context(patch("core.client.analysis.httpx2.AsyncClient",
            side_effect=lambda *args, **kwargs: original_client(*args, transport=transport, **kwargs)))
        self.writes, self.tool_calls, self.lose_graph_response = [], [], False
        actual_tool = workflow.tool_call

        async def observe(client, tool, arguments):
            self.tool_calls.append(tool)
            if tool in {"analysis_job_wiki_write", "analysis_job_ontology_generate"}:
                self.writes.append((tool, arguments))
            result = await actual_tool(client, tool, arguments)
            if tool == "analysis_job_ontology_generate" and arguments.get("save") and self.lose_graph_response:
                raise OSError("simulated response loss after commit")
            return result
        self.stack.enter_context(patch.object(workflow, "tool_call", side_effect=observe))

    async def execute(self, adapter, **kwargs):
        return await prepare(base_url=self.base, tenant=self.tenant, job_id=self.job_id, token=self.user["token"],
                             work_dir=self.root / "work", adapter=adapter, **kwargs)

    def graph_writes(self):
        return [args for tool, args in self.writes if tool == "analysis_job_ontology_generate"]

    def failures(self):
        return [json.loads(path.read_text()) for path in (self.root / "work").rglob("ai-failure.json")]

    def assert_no_graph(self):
        scope = self.policy.authorize(self.user["token"], self.tenant, "read")
        self.assertFalse(OntologyStore(scope.store)._path("pump.md").exists())

    @isolated_server
    async def test_initial_transfer_and_model_share_one_renewed_lease_per_claim(self):
        keepers = []
        enter = LeaseKeeper.__aenter__

        async def track(lease):
            keepers.append(lease)
            return await enter(lease)

        async def transfer(client, **kwargs):
            lease = keepers[-1]
            self.assertEqual(lease.run_id, kwargs["run_id"])
            self.assertFalse(lease.task.done())
            await lease._renew()
            return await receive_input(client, **kwargs)

        with patch.object(LeaseKeeper, "__aenter__", track), patch("core.client.analysis.receive_input", transfer):
            with self.assertRaises(Exception) as stopped:
                await self.execute(DraftAdapter((AnalysisClientError("synthetic_failure"),)))
            self.assertEqual(client_error_code(stopped.exception), "synthetic_failure")
            result = await self.execute(DraftAdapter(), reclaim=True)
        self.assertEqual(len(keepers), 2)
        self.assertTrue(all(lease.task.done() for lease in keepers))
        self.assertEqual(result["lease_revision"], keepers[-1].revision)
        self.assertEqual(result["ai_execution"]["status"], "stored")

    @isolated_server
    async def test_renewal_failure_interrupts_initial_transfer_before_model(self):
        adapter = DraftAdapter()
        receiving, interrupted = asyncio.Event(), asyncio.Event()

        async def fail(lease):
            await receiving.wait()
            lease.failed.set()

        async def transfer(*args, **kwargs):
            receiving.set()
            try:
                await asyncio.sleep(2)
                self.fail("사용권 갱신 실패 뒤에도 입력 수신이 계속됐습니다.")
            finally:
                interrupted.set()

        with patch.object(LeaseKeeper, "_keep", fail), patch("core.client.analysis.receive_input", transfer):
            with self.assertRaises(Exception) as stopped:
                await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_lease_lost")
        self.assertTrue(interrupted.is_set())
        self.assertEqual(adapter.calls, 0)

    @isolated_server
    async def test_duplicate_claim_stops_when_source_read_has_advanced(self):
        await self.duplicate_claim("source_read")

    @isolated_server
    async def test_duplicate_claim_after_storage_stops_before_source_read(self):
        await self.duplicate_claim("analysis_job_update")

    async def duplicate_claim(self, pause_at):
        first, second = DraftAdapter(), DraftAdapter()
        reads = []
        observed = workflow.tool_call

        async def delayed(client, tool, arguments):
            if tool == "source_read":
                reads.append(tool)
            if tool != "analysis_job_claim":
                return await tool_call(client, tool, arguments)
            # 두 번째 기기도 처음 조회한 판본으로 인계받고, 첫 기기의 저장이 끝난 뒤 진행한다.
            claim = None

            async def claim_during_run(other, name, fields):
                nonlocal claim
                if name == pause_at and (name == "source_read" or fields["reported_status"] == "stopped"):
                    claim = await tool_call(client, tool, arguments)
                return await observed(other, name, fields)

            with patch("core.client.analysis.tool_call", claim_during_run), patch.object(workflow, "tool_call", claim_during_run):
                result = await self.execute(first)
            self.assertEqual(result["run_id"], claim["run_id"])
            return claim

        with patch("core.client.analysis.tool_call", delayed), self.assertRaises(Exception) as stopped:
            await prepare(base_url=self.base, tenant=self.tenant, job_id=self.job_id, token=self.user["token"],
                          work_dir=self.root / "second", adapter=second)
        self.assertEqual(client_error_code(stopped.exception), "analysis_job_changed")
        self.assertEqual(reads, ["source_read"] if pause_at == "source_read" else [])
        self.assertEqual((first.calls, second.calls), (1, 0))
        self.assertEqual(len(self.graph_writes()), 1)

    @isolated_server
    async def test_compact_extraction_propagates_to_repair_and_scopes_reuse(self):
        from core.client.ai.extraction_profile import configuration

        class CompactAdapter(DraftAdapter):
            compact_extraction = True

            async def preflight(self):
                info = await super().preflight()
                if self.compact_extraction:
                    info["extraction_profile"] = configuration()
                return info

            async def run(inner, *, extraction_profile=False, **kwargs):
                self.assertTrue(extraction_profile)
                return await super().run(**kwargs)

        adapter = CompactAdapter(("invalid", "valid"))
        result = await self.execute(adapter)
        self.assertEqual(result["ai_execution"]["execution_configuration"]["extraction_profile"], configuration())
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(len(self.graph_writes()), 1)
        repeated = await self.execute(adapter)
        self.assertEqual(repeated["ai_execution"]["usage_observations"]["adapter_call_count"], 0)
        adapter.compact_extraction = False
        with self.assertRaises(Exception) as changed:
            await self.execute(adapter)
        self.assertEqual(client_error_code(changed.exception), "analysis_execution_settings_changed")
        self.assertEqual(adapter.calls, 2)

    @isolated_server
    async def test_valid_once_then_reuse_and_policy_change_refusal(self):
        adapter = DraftAdapter()
        result = await self.execute(adapter)
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(len(self.graph_writes()), 1)
        self.assertEqual(result["ai_execution"]["execution_configuration"]["draft_validation"]["max_repairs"], 2)
        self.assertIn(assembly.DIAGNOSTIC_GUIDANCE, adapter.prompts[0])
        config = result["ai_execution"]["execution_configuration"]["draft_validation"]
        self.assertEqual(config["diagnostic_guidance"], assembly.diagnostic_guidance_configuration())
        assembled = json.loads(next((self.root / "work").rglob("assembly.json")).read_text())
        self.assertEqual(assembled["diagnostic_guidance"], config["diagnostic_guidance"])
        repeated = await self.execute(adapter)
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(repeated["ai_execution"]["usage_observations"]["adapter_call_count"], 0)
        with patch.object(draft_validation, "DRAFT_REPAIR_POLICY", "changed-policy"):
            with self.assertRaises(Exception) as stopped:
                await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_execution_settings_changed")
        self.assertEqual(adapter.calls, 1)
        from core.modules.ontology import draft
        self.assertEqual(config["validation_version"], draft.DRAFT_VALIDATION_VERSION)
        self.assertEqual(config["diagnostic_work_policy"], draft.DIAGNOSTIC_WORK_POLICY)
        with patch.object(draft, "DIAGNOSTIC_WORK_POLICY", "changed-work-policy"):
            with self.assertRaises(Exception) as work_changed:
                await self.execute(adapter)
        self.assertEqual(client_error_code(work_changed.exception), "analysis_execution_settings_changed")
        self.assertEqual(adapter.calls, 1)
        with patch.object(draft, "MAX_SOURCE_SCAN_WORK", draft.MAX_SOURCE_SCAN_WORK + 1):
            with self.assertRaises(Exception) as limit_changed:
                await self.execute(adapter)
        self.assertEqual(client_error_code(limit_changed.exception), "analysis_execution_settings_changed")
        self.assertEqual(adapter.calls, 1)
        with patch.object(assembly, "DIAGNOSTIC_GUIDANCE", assembly.DIAGNOSTIC_GUIDANCE + " changed"):
            with self.assertRaises(Exception) as guidance_changed:
                await self.execute(adapter)
        self.assertEqual(client_error_code(guidance_changed.exception), "analysis_execution_settings_changed")
        self.assertEqual(adapter.calls, 1)

    @isolated_server
    async def test_repair_preserves_raw_attempts_counts_tokens_and_stores_final_hash(self):
        adapter = DraftAdapter(("invalid", "valid"))
        result = (await self.execute(adapter))["ai_execution"]
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(len(self.graph_writes()), 1)
        self.assertEqual(self.graph_writes()[0]["submission"], adapter.values[-1]["submission"])
        self.assertEqual(self.graph_writes()[0]["execution"]["output_sha256"],
                         sha256(canonical_json_bytes(adapter.values[-1])).hexdigest())
        self.assertEqual(result["usage_observations"]["token_usage_totals"]["tokens"],
                         {"input_tokens": 30, "output_tokens": 3})
        reports = list((self.root / "work").rglob("draft-validation.json"))
        self.assertEqual(len(reports), 2)
        self.assertEqual(sorted(json.loads(path.read_text())["passed"] for path in reports), [False, True])
        for path in reports:
            for name in ("prompt.txt", "schema.json", "source-schema.json", "result.json", "execution.json"):
                self.assertTrue((path.parent / name).is_file(), name)
        repair = adapter.prompts[1]
        self.assertTrue(repair.startswith(adapter.prompts[0]))
        self.assertIn('"previous_output"', repair)
        self.assertIn("삭제하거나 빈 그래프로 만들지 마라", repair)

    @isolated_server
    async def test_two_repairs_exhausted_preserves_wiki_receipt_and_writes_no_graph(self):
        adapter = DraftAdapter(("invalid",))
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_draft_repair_exhausted")
        self.assertEqual(adapter.calls, 3)
        self.assertEqual(self.graph_writes(), [])
        self.assert_no_graph()
        failure = self.failures()[0]
        self.assertEqual(len(failure["receipts"]), 1)
        self.assertTrue(failure["receipts"][0]["saved"])
        self.assertEqual(failure["usage_observations"]["adapter_call_count"], 3)
        self.assertEqual(len(list((self.root / "work").rglob("draft-validation.json"))), 3)

    async def assert_diagnostic_repair(self, outcome, error_code):
        adapter = DraftAdapter((outcome, "diagnostic_valid"))
        result = (await self.execute(adapter))["ai_execution"]
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(len(self.graph_writes()), 1)
        saved = self.graph_writes()[0]
        self.assertEqual(saved["submission"], adapter.values[-1]["submission"])
        self.assertEqual(saved["diagnostics"], adapter.values[-1]["diagnostics"])
        self.assertEqual(saved["execution"]["output_sha256"],
                         sha256(canonical_json_bytes(adapter.values[-1])).hexdigest())
        self.assertTrue(result["receipts"][-1]["saved"])
        reports = [json.loads(path.read_text()) for path in (self.root / "work").rglob("draft-validation.json")]
        failed = next(report for report in reports if not report["passed"])
        self.assertEqual(failed["full_validation"]["core_graph"]["status"], "passed")
        self.assertEqual(failed["full_validation"]["diagnostics"]["code"], error_code)
        diagnostic_error = next(item for item in failed["errors"] if item["kind"] == "diagnostics")
        self.assertEqual(diagnostic_error["path"], "/diagnostics/findings/0/source")
        self.assertTrue(diagnostic_error["message"])
        repair_data = json.loads(adapter.prompts[1].split("\nDRAFT_REPAIR\n", 1)[1].split("\n", 1)[1])
        self.assertEqual(repair_data["previous_output"], adapter.values[0])
        scope = self.policy.authorize(self.user["token"], self.tenant, "read")
        self.assertEqual(OntologyStore(scope.store).query("pump.md")["status"], "ready")

    @isolated_server
    async def test_diagnostic_missing_evidence_repairs_whole_output_before_real_store(self):
        await self.assert_diagnostic_repair("diagnostic_missing_evidence", "diagnostic_evidence_required")

    @isolated_server
    async def test_diagnostic_wrong_coordinates_repairs_whole_output_before_real_store(self):
        await self.assert_diagnostic_repair("diagnostic_wrong_line", "invalid_diagnostics")

    @isolated_server
    async def test_repeated_diagnostic_failure_stops_at_three_calls_without_graph(self):
        adapter = DraftAdapter(("diagnostic_missing_evidence",))
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_draft_repair_exhausted")
        self.assertEqual(adapter.calls, 3)
        self.assertEqual(self.graph_writes(), [])
        self.assert_no_graph()
        paths = list((self.root / "work").rglob("draft-validation.json"))
        self.assertEqual(len(paths), 3)
        self.assertTrue(all((path.parent / "result.json").exists() for path in paths))

    async def assert_nonrepairable_diagnostic(self, outcome, code):
        adapter = DraftAdapter((outcome, "valid"))
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_draft_invalid")
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(self.graph_writes(), [])
        report = json.loads(next((self.root / "work").rglob("draft-validation.json")).read_text())
        self.assertFalse(report["repairable"])
        self.assertEqual(report["full_validation"]["diagnostics"]["code"], code)

    @isolated_server
    async def test_diagnostic_resource_limit_is_not_repaired(self):
        await self.assert_nonrepairable_diagnostic("diagnostic_limit", "diagnostic_limit")

    @isolated_server
    async def test_diagnostic_input_binding_mismatch_is_not_repaired(self):
        await self.assert_nonrepairable_diagnostic("diagnostic_input_mismatch", "diagnostic_check_input_mismatch")

    @isolated_server
    async def test_adapter_failure_is_not_a_repair(self):
        adapter = DraftAdapter(("invalid", AnalysisClientError("ai_invalid_result")))
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "ai_invalid_result")
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(self.graph_writes(), [])
        self.assertEqual(self.failures()[0]["usage_observations"]["calls"][-1]["status"], "interrupted")

    @isolated_server
    async def test_network_failure_has_one_call_and_no_graph_write(self):
        adapter = DraftAdapter((OSError("synthetic provider connection failed"),))
        with self.assertRaises(Exception):
            await self.execute(adapter)
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(self.graph_writes(), [])
        self.assertEqual(self.failures()[0]["usage_observations"]["calls"][0]["status"], "interrupted")

    @isolated_server
    async def test_cancellation_stops_without_another_call_or_graph_write(self):
        adapter = DraftAdapter(("invalid", asyncio.CancelledError()))
        with self.assertRaises(asyncio.CancelledError):
            await self.execute(adapter)
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(self.graph_writes(), [])
        self.assertEqual(self.failures()[0]["error_code"], "ai_cancelled")

    @isolated_server
    async def test_unread_is_saved_with_its_diagnostics_without_repair(self):
        # 관계 추출의 미독은 저장을 막지 않고 진단으로 남긴다(D-191).
        adapter = DraftAdapter(("unread",))
        await self.execute(adapter)
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(len(self.graph_writes()), 1)
        self.assertTrue(self.graph_writes()[0]["save"])
        self.assertTrue(self.graph_writes()[0]["diagnostics"]["unread_ranges"])

    @isolated_server
    async def test_changed_source_after_generation_stops_before_repair(self):
        adapter = DraftAdapter(("invalid", "valid"))
        def change_source(_):
            store = self.policy.authorize(self.user["token"], self.tenant, "write").store
            current = store.read("pump.md")
            store.save("pump.md", current.content + "New revision.\n", expected_revision=current.revision)
        adapter.after_call = change_source
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "mcp_request_failed")
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(self.graph_writes(), [])

    @isolated_server
    async def test_revoked_rules_after_generation_stops_before_repair(self):
        adapter = DraftAdapter(("invalid", "valid"))
        def revoke(_):
            policy = json.loads(self.rule_policy.read_text())
            policy["tenants"][self.tenant]["revoked"] = [{"ruleset_id": "common", "ruleset_version": "v1"}]
            self.rule_policy.write_text(json.dumps(policy))
        adapter.after_call = revoke
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "mcp_request_failed")
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(self.graph_writes(), [])

    @isolated_server
    async def test_lease_loss_after_corrective_call_stops_before_validation_or_save(self):
        adapter = DraftAdapter(("invalid", "valid"))
        original_check = LeaseKeeper.check
        def lose_lease(lease):
            if adapter.calls == 2:
                raise AnalysisClientError("analysis_lease_lost")
            original_check(lease)
        with patch.object(LeaseKeeper, "check", lose_lease):
            with self.assertRaises(Exception) as stopped:
                await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_lease_lost")
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(self.graph_writes(), [])
        self.assertEqual(len(list((self.root / "work").rglob("draft-validation.json"))), 1)

    @isolated_server
    async def test_nonrepairable_validation_failure_stops_after_one_call(self):
        adapter = DraftAdapter()
        blocked = {"passed": False, "repairable": False, "errors": [{"code": "input_limit"}],
                   "semantic_validation": "not_performed", "save_authorized": False}
        with patch.object(draft_validation, "inspect", return_value=blocked):
            with self.assertRaises(Exception) as stopped:
                await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_draft_invalid")
        self.assertEqual(adapter.calls, 1)
        self.assertEqual(self.graph_writes(), [])

    @isolated_server
    async def test_semantic_check_receives_only_final_valid_submission(self):
        adapter = DraftAdapter(("invalid", "valid"))
        with patch("core.client.semantic_check.run_semantic_check", return_value=empty_report()) as checker:
            await self.execute(adapter, semantic_check=True)
        checker.assert_awaited_once()
        self.assertEqual(checker.call_args.kwargs["submission"], adapter.values[-1]["submission"])
        self.assertEqual([args["save"] for args in self.graph_writes()], [False, True])

    @isolated_server
    async def test_lost_final_save_response_only_queries_receipt(self):
        self.lose_graph_response = True
        adapter = DraftAdapter(("invalid", "valid"))
        result = await self.execute(adapter)
        self.assertEqual(result["ai_execution"]["status"], "stored")
        self.assertEqual(adapter.calls, 2)
        self.assertEqual(len(self.graph_writes()), 1)
        index = self.tool_calls.index("analysis_job_ontology_generate")
        self.assertEqual(self.tool_calls[index + 1], "analysis_job_result_query")
