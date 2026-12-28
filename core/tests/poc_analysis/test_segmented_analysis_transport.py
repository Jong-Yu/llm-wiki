"""8 MiB 초과 실제 API/MCP 등록·재개 경계. AI는 명시적인 합성 어댑터다."""

from io import BytesIO
import json
from core.client.analysis import prepare
import unittest
from unittest.mock import patch
from uuid import uuid4

from core.api.dependencies import access_value
from core.client.ai import segmented_input
from core.client.transport import AnalysisClientError, client_error_code
from core.common.json_codec import canonical_json_bytes
from core.modules.analysis_jobs.store import JobStore
from core.modules.documents.metadata import parse_document
from core.modules.extraction_rules.store import RulesetRegistry
from core.modules.ontology.store import OntologyStore
from core.modules.sources.store import SourceStore
from core.modules.ontology.submission import build_submission_schema
# 클래스를 직접 가져오면 그 시험까지 이 파일에서 한 번 더 돈다.
from core.tests.poc_analysis import test_draft_workflow as draft_workflow
from core.tests.poc_analysis.test_draft_workflow import isolated_server
from core.tests.poc_analysis.test_segmented_analysis_client import RetainedLimitAdapter


class LargeAdapter(RetainedLimitAdapter):
    def __init__(self, *, stop_at_call=None):
        super().__init__()
        self.stop_at_call = stop_at_call

    async def preflight(self):
        return {"provider": "codex", "cli_version": "synthetic-large-transport"}

    async def run(self, **kwargs):
        if "FIXED_INPUT_DATA" not in kwargs["prompt"]:
            # 묶음 사이 연결 단계(D-194)는 test_part_links에서 확인한다.
            return {"value": {name: [] for name in kwargs["schema"]["properties"]}, "execution": {}}
        if self.stop_at_call is not None and self.calls + 1 == self.stop_at_call:
            self.calls += 1
            raise AnalysisClientError("synthetic_transport_interruption")
        return await super().run(**kwargs)


class LargeSegmentedTransportTests(unittest.IsolatedAsyncioTestCase):
    setup_server = draft_workflow.DraftWorkflowTests.setup_server
    execute = draft_workflow.DraftWorkflowTests.execute
    graph_writes = draft_workflow.DraftWorkflowTests.graph_writes

    def large_registration(self, filler=9 * 1024 * 1024):
        # 원본 업로드의 큰 파일 수신은 별도 검증되어 있다. 여기서는 격리 저장소에
        # 원본만 준비하고 실제 개인 CLI → HTTP/MCP 경로의 분석 입력/결과를 검증한다.
        scope = self.policy.authorize(self.user["token"], self.tenant, "source_write")
        def authorize(permission=None):
            return access_value(self.policy.authorize(self.user["token"], self.tenant, permission or "read"))
        store = scope.store
        sources = SourceStore(store)
        # 묶음마다 글이 달라야 한다. 똑같은 글의 묶음은 한 결과를 함께 쓴다(D-193).
        filling = "".join(f"{number:015d}x" for number in range(filler // 16 + 1))[:filler]
        text = "Pump.\nPump direction is toward.\n" + filling + "\n"
        staged = sources.stage(BytesIO(text.encode()), kind="text", title="Large", format="txt")
        receipt = sources.commit(staged, tenant=self.tenant, user_id=self.user["user_id"],
            request_id=uuid4().hex, authorize=authorize)
        catalog = sources.get_source(receipt["receipt"]["source_id"])
        source_ref = {key: catalog["versions"][-1][key] for key in ("source_id", "source_version", "source_sha256")}
        source_ref["registration_revision"] = catalog["registration_revision"]
        registry = RulesetRegistry(self.root / "rules", self.rule_policy, self.root / "data",
                                   expected_schema=build_submission_schema())
        jobs = JobStore(store, rulesets=registry)
        created = jobs.create_registration(tenant=self.tenant, user_id=self.user["user_id"],
            request_id=uuid4().hex, source_ref=source_ref, document="large.md", title="Large", authorize=authorize)
        self.job_id = created["job_id"]
        original_conversion = (jobs.job_root(self.job_id) / "conversion.json").read_bytes()
        return store, jobs, text, original_conversion

    @isolated_server
    async def test_disabled_split_keeps_large_wiki_and_does_not_complete_registration(self):
        store, jobs, text, _ = self.large_registration()
        adapter = LargeAdapter()
        # 분할을 끈 경우의 보존 경로. 제품 기본값은 2026-12-20부터 분할을 켠다.
        disabled = patch.object(segmented_input, "ENABLED", False)
        disabled.start()
        self.addCleanup(disabled.stop)
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter)
        self.assertEqual(client_error_code(stopped.exception), "analysis_prompt_limit")
        saved = store.read("large.md")
        self.assertEqual(parse_document(saved.content).body, text)
        self.assertEqual(adapter.calls, 0)
        self.assertFalse(OntologyStore(store)._path("large.md").exists())
        self.assertEqual(self.graph_writes(), [])
        wiki_writes = [arguments for tool, arguments in self.writes if tool == "analysis_job_wiki_write"]
        self.assertEqual(len(wiki_writes), 1)
        self.assertNotIn("content", wiki_writes[0])
        self.assertEqual(wiki_writes[0]["content_ref"]["component"], "data/registration.md")
        status = jobs.query(self.job_id, tenant=self.tenant, user_id=self.user["user_id"])["result_summary"]
        self.assertEqual(status["status"], "partial")
        self.assertEqual((status["saved_count"], status["required_count"]), (1, 2))
        with self.assertRaises(Exception) as stopped:
            await self.execute(adapter, reclaim=True)
        self.assertEqual(client_error_code(stopped.exception), "analysis_prompt_limit")
        self.assertEqual(adapter.calls, 0)
        self.assertEqual(store.read("large.md").revision, saved.revision)
        self.assertEqual(len([tool for tool, _ in self.writes if tool == "analysis_job_wiki_write"]), 1)
        self.assertFalse((self.root / "work" / self.job_id / "segmented").exists())

    @isolated_server
    async def test_input_over_ai_character_limit_uses_split_analysis_by_default(self):
        # 8 MiB보다 작아도 선택한 AI가 한 번에 받는 문자 수를 넘으면 구간 분할로 분석한다.
        store, jobs, text, _ = self.large_registration(filler=600 * 1024)
        adapter = LargeAdapter()
        adapter.max_input_chars = 200_000
        adapter.part_characters = 64 * 1024 // 4
        result = await self.execute(adapter)
        plan = json.loads(next((self.root / "work" / self.job_id).rglob("segmented-plan.json")).read_text())
        # AI가 정한 작은 묶음 크기를 쓴다.
        self.assertGreaterEqual(len(plan["segments"]), 30)
        self.assertEqual(result["ai_execution"]["status"], "stored")
        self.assertGreater(adapter.calls, 2)
        self.assertTrue((self.root / "work" / self.job_id / "segmented").exists())
        self.assertEqual(len(self.graph_writes()), 1)
        self.assertEqual(OntologyStore(store).query("large.md")["status"], "ready")

    @isolated_server
    async def test_saved_graph_recovered_in_new_work_directory_seals_its_round(self):
        from core.client.ai import workflow
        self.large_registration(filler=8000)
        cache = self.root / "part-cache"
        original = workflow.tool_call

        async def lose_confirmation(client, tool, arguments):
            value = await original(client, tool, arguments)
            if tool in {"analysis_job_ontology_generate", "analysis_job_result_query"}:
                raise OSError()
            return value

        adapter = LargeAdapter()
        adapter.part_characters = 4096
        with patch.object(workflow, "tool_call", lose_confirmation), self.assertRaises(Exception) as stopped:
            await self.execute(adapter, part_cache=cache)
        self.assertEqual(client_error_code(stopped.exception), "analysis_result_unconfirmed")
        [state] = cache.glob("documents/*/round-*/round.json")
        marker = state.parent / "complete.json"
        self.assertFalse(marker.exists())
        self.assertEqual(adapter.calls, 2)
        resumed = await prepare(base_url=self.base, tenant=self.tenant, job_id=self.job_id, token=self.user["token"],
            work_dir=self.root / "work-second", adapter=adapter, reclaim=True, part_cache=cache)
        self.assertTrue(resumed["ai_execution"]["resumed"])
        self.assertEqual((adapter.calls, len(self.graph_writes())), (2, 1))
        self.assertTrue(marker.exists())

    @isolated_server
    async def test_large_reference_failure_resume_and_one_final_graph_over_real_mcp(self):
        store, jobs, text, original_conversion = self.large_registration()
        with patch.object(segmented_input, "ENABLED", True):
            first = LargeAdapter(stop_at_call=8)
            cache = self.root / "part-cache"
            with self.assertRaises(Exception) as stopped:
                await self.execute(first, part_cache=cache)
            self.assertEqual(client_error_code(stopped.exception), "synthetic_transport_interruption")
            saved = store.read("large.md")
            self.assertEqual(parse_document(saved.content).body, text)
            self.assertFalse(OntologyStore(store)._path("large.md").exists())
            wiki_writes = [arguments for tool, arguments in self.writes if tool == "analysis_job_wiki_write"]
            self.assertEqual(len(wiki_writes), 1)
            self.assertNotIn("content", wiki_writes[0])
            self.assertEqual(wiki_writes[0]["content_ref"]["component"], "data/registration.md")
            self.assertLess(len(canonical_json_bytes(wiki_writes[0])), 4096)
            self.assertEqual(self.graph_writes(), [])
            finished_segments = len(list((cache / self.job_id / "segmented").rglob("part-*.json")))
            self.assertGreaterEqual(finished_segments, 5)
            total_parts = len(json.loads(next((self.root / "work" / self.job_id).rglob("segmented-plan.json")).read_text())["segments"])
            # 최종 저장 응답을 잃어도 같은 request_id 조회로 확인한다.
            from core.client.ai import workflow
            existing_tool = workflow.tool_call
            async def lose_graph_reply(client, tool, arguments):
                value = await existing_tool(client, tool, arguments)
                if tool == "analysis_job_ontology_generate":
                    raise OSError("isolated lost final graph response")
                return value
            second = LargeAdapter()
            with patch.object(workflow, "tool_call", side_effect=lose_graph_reply):
                # 앱처럼 새 작업 폴더로 다시 시작해도 고정 보관 위치의 끝난 묶음을 재사용한다.
                resumed = await prepare(base_url=self.base, tenant=self.tenant, job_id=self.job_id,
                    token=self.user["token"], work_dir=self.root / "work-second", adapter=second,
                    reclaim=True, part_cache=cache)
            self.assertEqual(resumed["ai_execution"]["status"], "stored")
            # 끝난 묶음은 다시 부르지 않고 남은 묶음만 부른다.
            self.assertEqual(second.calls, total_parts - finished_segments)
            self.assertEqual(store.read("large.md").revision, saved.revision)
            self.assertEqual(len([tool for tool, _ in self.writes if tool == "analysis_job_wiki_write"]), 1)
            self.assertEqual(len(self.graph_writes()), 1)
            self.assertIn("analysis_job_result_query", self.tool_calls)
            graph = OntologyStore(store).query("large.md")
            self.assertEqual(graph["status"], "ready")
            self.assertEqual(len(graph["entities"]), 1)
            self.assertEqual(graph["attributes"][0]["value"], "toward")
            submitted = self.graph_writes()[0]["diagnostics"]
            self.assertEqual(submitted["omissions"], [RetainedLimitAdapter.reason])
            self.assertEqual(submitted["findings"][0]["verdict"], "schema_limit")
            self.assertEqual(submitted["findings"][0]["target"], {"collection": "attributes", "index": 0})
            before, after = json.loads(original_conversion), json.loads((jobs.job_root(self.job_id) / "conversion.json").read_bytes())
            self.assertEqual({key: value for key, value in after.items() if key != "first_markdown"},
                             {key: value for key, value in before.items() if key != "first_markdown"})
