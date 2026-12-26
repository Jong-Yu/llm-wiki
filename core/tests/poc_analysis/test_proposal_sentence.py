"""RC-01의 문장 선택부터 개인 실행, 전체 후보 대조와 명시 반영까지 격리해 검사한다."""

import asyncio
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx2

from core.client.ai.assembly import assemble_input
from core.client.ai.lease import LeaseKeeper
from core.client.inputs import receive_input
from core.client.proposal import _call, run_proposal, tool_call
from core.client.proposal_records import read_record, record
from core.client.semantic_check import run_semantic_check
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes
from core.modules.access.auth import initialize_auth
from core.modules.access.policy import AccessPolicy
from core.modules.analysis_proposals.sentences import (check_fragment, check_target, merge_fragment,
                                                        sentence_ranges, sentence_window)
from core.modules.analysis_results.diagnostics import empty_report
from core.modules.extraction_rules.publish import publish
from core.modules.extraction_rules.store import RulesetRegistry
from core.modules.ontology.store import OntologyStore
from core.modules.ontology.submission import build_submission_schema
from core.modules.ontology.validation import _graph
from core.modules.reviews.store import ReviewStore
from core.runtime.application import create_application
from core.runtime.client_platform import private_directory
from core.tests.poc_access.fixtures import grant_test_membership
from core.tests.poc_analysis.test_segmented_analysis_client import SyntheticAdapter


TEXT = "센서는 조건 A에서 경고를 보낸다."
OTHER = "제어기는 별개표시기를 사용한다."
BODY = "🎛 앞문장314. " + TEXT + " 뒷문장728.\r\n" + OTHER + "\n"
Q = dict(polarity="positive", modality="asserted", condition=None, scope=None, time=None)


def pair(subject, obj, text, predicate="uses"):
    """서로 다른 그래프에서 같은 로컬 ID를 일부러 사용한다."""
    return {"schema_version": 3,
        "entities": [{"id": key, "type": "system", "label": label, "evidence": text}
                     for key, label in (("a", subject), ("b", obj))],
        "relations": [dict(subject="a", object="b", evidence=text, predicate=predicate, qualifiers=Q)],
        "relation_candidates": [], "attributes": []}


class SentenceAdapter:
    """외부 AI만 대체한다. 실제 어댑터에 전달되는 입력 범위와 응답 지문을 관찰한다."""
    def __init__(self, submission):
        self.submission = submission
        self.prompts = []
        self.report = empty_report()

    async def preflight(self):
        pass

    async def run(self, *, prompt, schema, output_schema, directory, on_event):
        self.prompts.append(prompt)
        value = {"submission": self.submission, "diagnostics": self.report}
        return {"value": value, "execution": dict(status="completed", provider="codex", cli_version="isolated",
            prompt_sha256=sha256(prompt.encode()).hexdigest(), schema_sha256=sha256(canonical_json_bytes(schema)).hexdigest(),
            output_sha256=sha256(canonical_json_bytes(value)).hexdigest())}


class SentenceChoiceTest(unittest.TestCase):
    def test_body_coordinates_and_multiple_sentences(self):
        front = "---\r\nschema_version: 1\r\ndocument_id: '" + "e" * 32 + "'\r\ntitle: '메타.'\r\ntags: []\r\n---\r\n"
        text = front + "1. 장비 v3.5는 동작한다. “중단할까요?” 계속한다.\r\nA uses B. A depends on C.\n"
        ranges = list(sentence_ranges(text))
        self.assertEqual([(text[a:b], n) for a, b, n in ranges],
            [("1. 장비 v3.5는 동작한다.", 7), ("“중단할까요?”", 7), ("계속한다.", 7), ("A uses B.", 8), ("A depends on C.", 8)])
        old = [{"claim_id": "x", "value": {"evidence": {"quote": "장비 v3.5"}}}]
        target = {"old_claim_id": "x", "start": ranges[0][0], "end": ranges[0][1]}
        self.assertEqual(check_target(text, target, old, set())["number"], 7)
        for start, end in [(0, len(front)), (ranges[0][0], ranges[1][1]), ranges[2][:2], (0, len(text))]:
            with self.assertRaises(ValueError):
                check_target(text, {**target, "start": start, "end": end}, old, set())
        with self.assertRaises(ValueError):
            check_target(text, target, old, {"x"})
        old[0]["value"]["evidence"] = "바뀐 문장"
        self.assertEqual(check_target(text, target, old, set())["source_anchor_line"], 7)

    def test_same_text_is_still_a_specific_location_and_diagnostics_must_match(self):
        source = "문장입니다.\r\n다른 문장.\r\n문장입니다."
        start = source.rindex("문장입니다.")
        window = sentence_window(source, {"start": start, "end": len(source)})
        self.assertEqual(window["number"], 3)
        self.assertEqual(window["source_anchor_line"], 3)
        fragment = dict(schema_version=3, entities=[], relations=[], attributes=[], relation_candidates=[])
        check_fragment(window, fragment, {"reviewed_ranges": [{"start_line": 3, "end_line": 3}]})
        with self.assertRaises(ValueError):
            check_fragment(window, fragment, {"reviewed_ranges": [{"start_line": 1, "end_line": 3}]})
        with self.assertRaises(ValueError):
            check_fragment(window, fragment, {"findings": [{"source":
                {"start_line": 3, "end_line": 3, "quote": "다른 문장."}}]})

    def test_remap_preserves_aliases_mappings_attributes_candidates_and_existing_ids(self):
        text = "Sensor maps Alarm within Box. Sensor level 2."
        base = pair("Sensor", "Alarm", text)
        base["attributes"].append(dict(id="level", subject="a", property="level", value="2",
            unit=None, datatype="number", qualifiers=Q, evidence=text))
        fragment = deepcopy(base)
        fragment["schema_version"] = 5
        fragment["entities"][0].update(id="sensor", evidence="Sensor")
        fragment["entities"].append(dict(id="a", type="system", label="Box", evidence=text))
        fragment["attributes"][0].update(subject="a", provenance={"attributed_to": "a"})
        fragment["relations"][0].update(subject="sensor")
        fragment["relations"].append(dict(subject="sensor", predicate="maps_to", object="b", evidence=text,
            qualifiers=Q, mapping=dict(within="a", subject_cardinality="many", object_cardinality="many")))
        fragment["relation_candidates"].append(dict(id="cand", subject="a", predicate="depends_on",
            object="sensor", evidence=text, qualifiers=Q, reason="추가 확인", question="방향은?"))
        def normalized(value):
            return _graph("source.md", sha256(text.encode()).hexdigest(), source=text, **value)
        before = deepcopy(base)
        result = merge_fragment(base, normalized(base), fragment, normalized(fragment))
        normalized(result)
        self.assertEqual(before, base)
        self.assertEqual(result["schema_version"], 5)
        self.assertEqual(len(result["relations"]), 2)
        self.assertEqual(result["entities"][:2], base["entities"])
        self.assertEqual(result["relations"][0], base["relations"][0])
        self.assertEqual(result["relations"][1]["subject"], "a")
        self.assertEqual(result["relations"][1]["mapping"]["within"], "a-1")
        self.assertEqual(result["relation_candidates"][0]["subject"], "a-1")
        self.assertEqual(result["relation_candidates"][0]["object"], "a")
        self.assertEqual(result["attributes"][1]["id"], "level-1")
        self.assertEqual(result["attributes"][1]["provenance"]["attributed_to"], "a-1")
        self.assertEqual(merge_fragment(result, normalized(result), fragment, normalized(fragment)), result)


class ProposalRecordTest(unittest.TestCase):
    def test_large_basis_can_be_reopened_and_compared_without_raising_other_limits(self):
        directory = private_directory(Path(self.enterContext(TemporaryDirectory())).resolve() / "private")
        basis = {"content": "a" * (8 * 1024 * 1024)}
        record(directory, "proposal-basis.json", basis)
        self.assertEqual(read_record(directory, "proposal-basis.json"), basis)
        record(directory, "proposal-basis.json", basis)
        with self.assertRaisesRegex(AnalysisClientError, "proposal_local_record_conflict"):
            record(directory, "proposal-basis.json", {"content": "수정"})
        record(directory, "draft.json", basis)
        with self.assertRaises(AnalysisClientError):
            read_record(directory, "draft.json")
        with self.assertRaises(AnalysisClientError):
            record(directory, "draft.json", basis)


class SentenceExecutionTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name).resolve()
        (root / "data").mkdir()
        (root / "tenancy").mkdir()
        config = root / "tenancy/policy.json"
        config.write_text(json.dumps(dict(version=1, tenants={}, users={})))
        policy = AccessPolicy(config, root / "data")
        auth = initialize_auth(policy)
        user = grant_test_membership(policy, auth.signup("문장 시험"))
        self.tenant, self.token = user["default_tenant"], user["token"]
        self.store = policy.authorize(self.token, self.tenant, "read").store
        schema = build_submission_schema()
        publish(root / "rules", tenant_root=root / "data", ruleset_id="common", ruleset_version="v1",
                reason="isolated sentence contract", schema=schema, expected_schema=schema)
        ref = dict(ruleset_id="common", ruleset_version="v1")
        (root / "rules-policy.json").write_text(json.dumps(dict(version=1, tenants={
            self.tenant: dict(default=ref, allowed=[ref], revoked=[])})))
        rules = RulesetRegistry(root / "rules", root / "rules-policy.json", root / "data", expected_schema=schema)
        app = create_application(policy, auth=auth, rulesets=rules)
        self.app = app
        transport = httpx2.ASGITransport(app=app)
        client = httpx2.AsyncClient
        self.base = "http://127.0.0.1:8766"
        self.http = await self.enterAsyncContext(client(transport=transport, base_url=self.base,
            headers={"Authorization": "Bearer " + self.token}))
        self.enterContext(patch("core.client.proposal.httpx2.AsyncClient",
            side_effect=lambda *args, **kwargs: client(*args, transport=transport, **kwargs)))
        self.store.save("context.md", "맥락비공개591", expected_revision=None)
        self.store.save("sensor.md", BODY, expected_revision=None)
        self.source = self.store.read("sensor.md")
        self.previous = pair("센서", "경고", TEXT, "causes")
        OntologyStore(self.store).generate("sensor.md", self.source.revision, **self.previous)
        self.initial = ReviewStore(self.store).query("sensor.md")
        self.candidate = pair("제어기", "별개표시기", OTHER)
        self.path = f"/api/v1/tenants/{self.tenant}/analysis-proposals"
        response = await self.http.post(self.path, json=dict(request_id=uuid4().hex, document="sensor.md",
            expected_source_revision=self.source.revision, expected_state_revision=self.initial["state_revision"],
            context_documents=[dict(document="context.md", reason="맥락요청346")], submission=self.candidate))
        self.assertEqual(response.status_code, 201, response.text[:300])
        self.p = response.json()["data"]
        self.path += "/" + self.p["proposal_id"]
        self.old = self.p["missing_claims"][0]["claim_id"]
        start, end, self.line = next(row for row in self.p["sentence_ranges"] if self.source.content[row[0]:row[1]] == TEXT)
        self.target = dict(old_claim_id=self.old, start=start, end=end)
        self.body = dict(request_id=uuid4().hex, expected_state_revision=self.p["state_revision"],
            candidate_revision=self.p["candidate_ref"]["candidate_revision"], reason="판단사유862", sentence_target=self.target)

    async def start(self):
        response = await self.http.post(self.path + "/executions", json=self.body)
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()["data"]

    async def run_personal(self, execution, adapter, **options):
        return await run_proposal(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
            work_dir=self.root / "private", proposal_id=self.p["proposal_id"], execution_id=execution["execution_id"],
            adapter=adapter, sentence_sha256=execution["sentence_sha256"], **options)

    async def current(self):
        return (await self.http.get(self.path)).json()["data"]

    async def cancel_at_submission(self, phase):
        cancel = asyncio.Event()
        events, posts = [], []

        def observe(event):
            events.append(event.get("phase", event["type"]))
            if phase == "on_" + events[-1]:
                cancel.set()

        async def intercept(http, method, path, body=None):
            value = await _call(http, method, path, body)
            if method == "GET" and "/executions/" in path and events and phase == "read_after_" + events[-1]:
                cancel.set()
            if method == "POST" and path.endswith("/result-links"):
                posts.append(body["request_id"])
                if phase == "after_post":
                    cancel.set()
                    raise OSError("저장 후 응답 유실")
            return value

        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            with patch("core.client.proposal._call", intercept):
                result = await self.run_personal(execution, SentenceAdapter(self.previous),
                                                 cancel_event=cancel, on_event=observe)
            self.assertTrue(cancel.is_set())
            current = await self.current()
            self.assertEqual(ReviewStore(self.store).query("sensor.md")["state_revision"], self.initial["state_revision"])
            if phase == "after_post":
                self.assertEqual(result["status"], "candidate_ready")
                self.assertTrue(result["candidate_saved"])
                self.assertEqual(posts, [result["receipt"]["request_id"]])
                self.assertEqual(current["candidate_ref"], result["receipt"]["candidate_ref"])
            else:
                self.assertEqual(result["status"], "cancelled")
                self.assertFalse(result["candidate_saved"])
                self.assertEqual(posts, [])
                self.assertEqual(current["candidate_ref"], self.p["candidate_ref"])
                directory = Path(result["work_dir"])
                self.assertFalse((directory / "candidate-link-request.json").exists())
                submitted = phase in {"read_after_submitting_candidate", "on_linking_candidate"}
                self.assertEqual((directory / "candidate-result-request.json").exists(), submitted)
                self.assertEqual((directory / "candidate-result-receipt.json").exists(), submitted)

    async def test_cancel_during_execution_read_before_result(self):
        await self.cancel_at_submission("read_after_candidate_preview")

    async def test_cancel_during_execution_read_before_link(self):
        await self.cancel_at_submission("read_after_submitting_candidate")

    async def test_cancel_on_result_progress_leaves_no_unsent_request(self):
        await self.cancel_at_submission("on_submitting_candidate")

    async def test_cancel_on_link_progress_leaves_no_unsent_request(self):
        await self.cancel_at_submission("on_linking_candidate")

    async def test_cancel_after_link_post_still_reconciles_receipt(self):
        await self.cancel_at_submission("after_post")

    async def test_one_sentence_preserves_other_claims_and_requires_explicit_apply(self):
        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            self.assertEqual(execution["sentence_target"], self.target)
            self.assertEqual(execution["sentence_sha256"], sha256(TEXT.encode()).hexdigest())
            self.assertTrue((await self.start())["replayed"])
            adapter = SentenceAdapter(deepcopy(self.previous))
            result = await self.run_personal(execution, adapter)
            self.assertEqual(result["status"], "candidate_ready", result.get("error"))
            self.assertEqual(len(adapter.prompts), 1)
            prompt = adapter.prompts[0]
            data = json.loads(prompt.split("\nFIXED_INPUT_DATA\n")[-1])
            self.assertEqual(data["sentence"]["text"], TEXT)
            self.assertEqual(data["sentence"]["number"], self.line)
            for secret in ("앞문장314", "뒷문장728", "별개표시기", "맥락비공개591", "맥락요청346", "판단사유862"):
                self.assertNotIn(secret, prompt)
            # 이 job을 일반 경로로 재개하더라도 전체 원문 추출과 추가 AI 검사를 시작할 수 없다.
            directory = Path(result["work_dir"])
            fixed = json.loads((directory / "fixed.json").read_text())
            with self.assertRaisesRegex(AnalysisClientError, "proposal_sentence_scope_invalid"):
                assemble_input(fixed, directory, stage="extract_ontology", target_document="sensor.md")
            with self.assertRaisesRegex(AnalysisClientError, "proposal_sentence_scope_invalid"):
                await run_semantic_check(fixed_input=fixed, directory=directory, target_document="sensor.md",
                    submission=self.previous, adapter=adapter, output_directory=directory / "never")
            self.assertEqual(len(adapter.prompts), 1)
            self.assertFalse(result["canonical_saved"])
            self.assertEqual(ReviewStore(self.store).query("sensor.md")["state_revision"], self.initial["state_revision"])
            updated = await self.current()
            self.assertEqual(updated["missing_claims"], [])
            self.assertEqual(updated["submission"]["relations"][0], self.candidate["relations"][0])
            self.assertEqual(updated["submission"]["entities"][:2], self.candidate["entities"])
            added = updated["submission"]["relations"][1]
            self.assertNotEqual(added["subject"], "a")
            self.assertEqual(added["evidence"], TEXT)
            self.assertEqual(updated["resolution_bindings"][0]["new_claim_id"], self.old)
            self.assertEqual(updated["current_reports"], [])
            [report] = updated["current_sentence_reports"]
            self.assertEqual(report["sentence_submission"], self.previous)
            self.assertEqual(report["result_ref"]["sentence_target"], self.target)
            self.assertEqual(report["result_ref"]["sentence_line"], self.line)
            self.assertEqual(updated["decisions"][-1]["sentence_line"], self.line)
            self.assertNotEqual(report["sentence_submission"], updated["submission"])
            self.assertEqual(updated["result_links"][0]["result_ref"]["added_claim_ids"], [self.old])
            self.assertEqual(self.store.read("sensor.md"), self.source)
            response = await self.http.post(self.path + "/apply", json=dict(request_id=uuid4().hex,
                expected_state_revision=updated["state_revision"], candidate_revision=updated["candidate_ref"]["candidate_revision"]))
            self.assertEqual(response.status_code, 200, response.text[:300])
            self.assertTrue(response.json()["data"]["saved"])
            review = ReviewStore(self.store).query("sensor.md")
            self.assertEqual(len(review["claims"]), 2)
            self.assertTrue(all(item["decision"] == "unreviewed" for item in review["claims"]))

    async def test_input_transfer_renews_same_lease_used_for_candidate(self):
        keepers = []
        enter = LeaseKeeper.__aenter__

        async def track(lease):
            keepers.append(lease)
            return await enter(lease)

        async def transfer(client, **kwargs):
            lease = keepers[0]
            self.assertEqual(lease.run_id, kwargs["run_id"])
            self.assertFalse(lease.task.done())
            await lease._renew()
            return await receive_input(client, **kwargs)

        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            with patch.object(LeaseKeeper, "__aenter__", track), patch("core.client.proposal.receive_input", transfer):
                result = await self.run_personal(execution, SentenceAdapter(self.previous))
            self.assertEqual(result["status"], "candidate_ready", result["error"])
            self.assertEqual(len(keepers), 1)
            self.assertTrue(keepers[0].task.done())
            current = (await self.http.get(self.path + "/executions/" + execution["execution_id"])).json()["data"]
            self.assertEqual(current["job"]["lease_revision"], keepers[0].revision)

    async def test_cancel_interrupts_transfer_before_candidate_generation(self):
        cancel = asyncio.Event()
        adapter = SentenceAdapter(self.previous)

        async def transfer(*args, **kwargs):
            cancel.set()
            await asyncio.sleep(2)
            self.fail("취소 뒤에도 입력 수신이 계속됐습니다.")

        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            with patch("core.client.proposal.receive_input", transfer):
                result = await self.run_personal(execution, adapter, cancel_event=cancel)
            self.assertEqual((result["status"], result["cancellation"]), ("cancelled", "confirmed"))
            self.assertEqual(adapter.prompts, [])

    async def test_rejected_result_is_final_only_for_a_matching_receipt(self):
        self.body.pop("sentence_target")
        adapter = SentenceAdapter(self.previous)
        # 첫 줄의 문장을 둘째 줄에서 인용했다고 보고해 서버 검증에서 거절되게 한다.
        adapter.report.update(reviewer_kind="ai_self_check", reviewed_ranges=[dict(start_line=1, end_line=2)],
            findings=[dict(rule_id="R-S01", verdict="supported", source=dict(start_line=2, end_line=2, quote=TEXT),
                           target=None, reason="센서 확인", recommendation=None, question=None)])
        submissions = []
        mismatch = False

        async def observe(client, name, arguments):
            if name == "analysis_job_ontology_generate":
                submissions.append(arguments["request_id"])
            value = await tool_call(client, name, arguments)
            if name == "analysis_job_result_query" and mismatch:
                return {**value, "request_id": uuid4().hex}
            return value

        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            options = dict(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                work_dir=self.root / "private", proposal_id=self.p["proposal_id"], execution_id=execution["execution_id"])
            with patch("core.client.proposal.tool_call", side_effect=observe):
                result = await run_proposal(**options, adapter=adapter)
                resumed = await run_proposal(**options, resume_dir=result["work_dir"])
                mismatch = True
                uncertain = await run_proposal(**options, resume_dir=result["work_dir"])
            for outcome in (result, resumed):
                self.assertEqual((outcome["status"], outcome["error"]), ("failed", {"code": "proposal_result_rejected"}))
                self.assertFalse(outcome["candidate_saved"])
            self.assertEqual((uncertain["status"], uncertain["error"]), ("unconfirmed", {"code": "proposal_result_mismatch"}))
            self.assertEqual(submissions, [result["request_id"]])
            self.assertEqual((await self.current())["result_links"], [])

    async def test_whole_document_quota_before_submission_reports_stopped(self):
        class Limited(SentenceAdapter):
            async def run(self, **kwargs):
                raise AnalysisClientError("ai_rate_limited")

        async with self.app.router.lifespan_context(self.app):
            del self.body["sentence_target"]
            execution = await self.start()
            result = await run_proposal(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                work_dir=self.root / "private", proposal_id=self.p["proposal_id"], execution_id=execution["execution_id"],
                adapter=Limited(None))
            self.assertEqual((result["status"], result["error"]["code"]), ("failed", "ai_rate_limited"))
            self.assertIs(result["candidate_saved"], False)
            stopped = (await self.http.get(self.path + "/executions/" + execution["execution_id"])).json()["data"]
            self.assertEqual((stopped["state"], stopped["job"]["reported_status"]), ("ready", "stopped"))
            self.assertEqual((await self.current())["candidate_ref"], self.p["candidate_ref"])
            self.body.update(request_id=uuid4().hex, expected_state_revision=stopped["state_revision"])
            self.assertEqual((await self.start())["state"], "ready")

    async def test_whole_prompt_overflows_after_json_escaping(self):
        """고정 입력은 한도 안이지만 따옴표를 다시 이스케이프한 전체 프롬프트가 넘으면 나눠 추출한다."""
        class Adapter(SyntheticAdapter):
            async def preflight(self):
                pass

        body = (json.dumps([""] * 10, separators=(",", ":")) + "\n") * 6400
        self.store.save("arrays.md", body, expected_revision=None)
        source = self.store.read("arrays.md")
        review = ReviewStore(self.store).query("arrays.md")
        limit = 640 * 1024
        self.enterContext(patch("core.client.inputs.MAX_INPUT_BYTES", limit))
        self.enterContext(patch("core.client.ai.assembly.MAX_INPUT_BYTES", limit))
        self.enterContext(patch("core.client.ai.segmented_input.MAX_INPUT_BYTES", limit))
        async with self.app.router.lifespan_context(self.app):
            response = await self.http.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals", json=dict(
                request_id=uuid4().hex, document="arrays.md", expected_source_revision=source.revision,
                expected_state_revision=review["state_revision"], context_documents=[]))
            self.assertEqual(response.status_code, 201, response.text[:300])
            proposal = response.json()["data"]
            adapter = Adapter()
            result = await run_proposal(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                work_dir=self.root / "private", proposal_id=proposal["proposal_id"], adapter=adapter,
                expected_proposal_revision=proposal["state_revision"])
            self.assertEqual(result["status"], "candidate_ready", result["error"])
            self.assertGreater(adapter.calls, 1)
            directory = Path(result["work_dir"])
            fixed = json.loads((directory / "fixed.json").read_text())
            with self.assertRaisesRegex(AnalysisClientError, "analysis_prompt_limit"):
                assemble_input(fixed, directory, stage="extract_ontology", target_document="arrays.md")
            request = json.loads((directory / "candidate-result-request.json").read_text())
            self.assertEqual(request["diagnostics"]["reviewed_ranges"], [{"start_line": 1, "end_line": 6400}])
            self.assertEqual(request["expected_revision"], source.revision)
            schema = (directory / fixed["components"]["rules/submission.schema.json"]).read_bytes()
            self.assertEqual(request["execution"]["published_schema_sha256"], sha256(schema).hexdigest())

    async def recover_parts(self, interrupt):
        class Adapter(SyntheticAdapter):
            async def preflight(self):
                return {"provider": "codex", "cli_version": "synthetic-test"}

        self.enterContext(patch("core.client.ai.segmented_input.PART_TRIGGER_CHARACTERS", 10))
        self.enterContext(patch("core.client.proposal.part_characters_for", return_value=16))
        self.store.save("parts.md", "## 첫 절\nPump.\n## 둘째 절\nFilter.\n", expected_revision=None)
        cache = self.root / "parts"
        options = dict(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                       work_dir=self.root / "private", part_cache=cache)

        async def extract():
            response = await self.http.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals", json=dict(
                request_id=uuid4().hex, document="parts.md", expected_source_revision=self.store.read("parts.md").revision,
                expected_state_revision=ReviewStore(self.store).query("parts.md")["state_revision"], context_documents=[]))
            self.assertEqual(response.status_code, 201, response.text[:300])
            proposal, adapter = response.json()["data"], Adapter()
            result = await run_proposal(**options, adapter=adapter, proposal_id=proposal["proposal_id"],
                                        expected_proposal_revision=proposal["state_revision"])
            return result, adapter.calls

        async def lose_result(client, name, arguments):
            if interrupt == "result" and name == "analysis_job_result_query":
                raise OSError()
            return await tool_call(client, name, arguments)

        confirmed = False

        async def lose_confirmation(http, method, path, body=None):
            nonlocal confirmed
            if confirmed and interrupt == "proposal":
                raise AnalysisClientError("connection_failed")
            if method == "GET" and "/requests/" in path:
                if interrupt in {"link", "receipt"}:
                    raise AnalysisClientError("connection_failed")
                confirmed = True
            return await _call(http, method, path, body)

        async with self.app.router.lifespan_context(self.app):
            with patch("core.client.proposal.tool_call", lose_result), patch("core.client.proposal._call", lose_confirmation):
                first, calls = await extract()
            self.assertEqual(calls, 2, first["error"])
            [original] = cache.glob("documents/*/round-*/round.json")
            marker = original.parent / "complete.json"
            self.assertEqual(first["status"], "partial" if interrupt == "proposal" else "unconfirmed")
            self.assertEqual(marker.exists(), interrupt == "proposal")
            resume = dict(options, proposal_id=first["proposal_id"], resume_dir=first["work_dir"])
            if interrupt == "receipt":
                receipt = await run_proposal(**resume, receipt_request_id=first["link_request_id"])
                self.assertEqual(receipt["status"], "receipt")
                self.assertTrue(marker.exists())
            adapter = Adapter()
            recovered = await run_proposal(**resume, adapter=adapter if interrupt == "result" else None)
            self.assertEqual(recovered["status"], "candidate_ready", recovered["error"])
            self.assertTrue(recovered["candidate_saved"])
            self.assertEqual(adapter.calls, 0)
            self.assertTrue(marker.exists())
            fresh, calls = await extract()
            self.assertEqual((fresh["status"], calls), ("candidate_ready", 2))

    async def test_recovered_result_then_link_seals_parts_without_rerunning_adapter(self):
        await self.recover_parts("result")

    async def test_recovered_link_without_adapter_seals_parts(self):
        await self.recover_parts("link")

    async def test_explicit_receipt_recovery_seals_parts(self):
        await self.recover_parts("receipt")

    async def test_confirmed_link_seals_parts_before_proposal_refresh(self):
        await self.recover_parts("proposal")

    async def test_large_document_reruns_only_the_edited_part(self):
        """큰 문서의 전체 다시 추출은 나눠 추출을 쓰고, 고치지 않은 묶음은 AI를 다시 부르지 않는다(D-193)."""
        body = "".join(f"## 절 {n}\n장비{n}는 부품{n}를 사용한다.\n" for n in range(1, 4))

        class PartAdapter(SentenceAdapter):
            fail_on = None
            links = rechecks = ()
            conflicts = []

            def connect(self, prompt, schema):
                """묶음 사이 연결 단계(D-194)의 합성 답. 뒤의 두 절을 잇고, 첫 절과는 같은 것으로 본다."""
                if "conflicts" in schema["properties"]:
                    # 서로 다르게 적힌 관계 살피기(D-210).
                    return {"value": {"conflicts": self.conflicts}, "execution": {"provider": "codex"}}
                if "against" in json.dumps(schema):
                    # 후보 다시 대조(D-205): 문서 전체를 받고, 정하지 못한 채 사람에게 남긴다.
                    self.rechecks += (prompt,)
                    return {"value": {"checks": []}, "execution": {"provider": "codex"}}
                self.links += (prompt,)
                if "checks" in schema["properties"]:
                    value = {"checks": [{"number": 0, "verdict": "direct", "quotes": ["장비2는 부품2를 사용한다."],
                        "qualifiers": Q, "why": "원문 확인"}]}
                elif "same" in schema["properties"]:
                    value = {"same": [{"ids": ["s00-a", "s01-a"], "reason": "같은 장비"}], "different": []}
                else:
                    value = {"links": [{"subject": "s01-a", "predicate": "depends_on", "object": "s02-a", "reason": "이어짐"}]}
                return {"value": value, "execution": {"provider": "codex"}}

            async def run(self, *, prompt, schema, output_schema, directory, on_event=None):
                if "FIXED_INPUT_DATA" not in prompt:
                    return self.connect(prompt, schema)
                window = json.loads(json.loads(prompt.split("\nFIXED_INPUT_DATA\n")[-1])["components"]["data/context.json"])
                window = next(row for row in window["documents"] if row["document"] == "large.md")["source"]["window"]
                if self.fail_on and self.fail_on in window["content"]:
                    raise AnalysisClientError("ai_timeout")
                line = next(row for row in window["lines"] if "사용한다" in row["text"])
                text = line["text"].strip()
                subject, obj = text.split("는 ")[0], text.split("는 ")[1].split("를")[0]
                identity = {key: value["const"] for key, value in schema["properties"]["segment"]["properties"].items()}
                self.submission = pair(subject, obj, text)
                self.report = {**empty_report(), "reviewer_kind": "ai_self_check", "reviewed_ranges": [
                    {"start_line": window["lines"][0]["number"], "end_line": window["lines"][-1]["number"]}]}
                result = await super().run(prompt=prompt, schema=schema, output_schema=output_schema,
                                           directory=directory, on_event=on_event)
                result["value"].update(segment=identity, resolutions=[], unresolved_concerns=[])
                return result

        async def extract(adapter, **options):
            source, review = self.store.read("large.md"), ReviewStore(self.store).query("large.md")
            path = f"/api/v1/tenants/{self.tenant}/analysis-proposals"
            response = await self.http.post(path, json=dict(request_id=uuid4().hex, document="large.md",
                expected_source_revision=source.revision, expected_state_revision=review["state_revision"], context_documents=[]))
            self.assertEqual(response.status_code, 201, response.text[:300])
            path += "/" + response.json()["data"]["proposal_id"]
            response = await self.http.post(path + "/executions", json=dict(request_id=uuid4().hex,
                expected_state_revision=response.json()["data"]["state_revision"], candidate_revision=None, reason="다시 추출"))
            self.assertEqual(response.status_code, 200, response.text[:300])
            result = await run_proposal(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                work_dir=self.root / "private", proposal_id=path.rsplit("/", 1)[1],
                execution_id=response.json()["data"]["execution_id"], adapter=adapter,
                part_cache=self.root / "parts", **options)
            return result, (await self.http.get(path)).json()["data"]

        self.enterContext(patch("core.client.ai.segmented_input.PART_TRIGGER_CHARACTERS", 10))
        self.enterContext(patch("core.client.proposal.part_characters_for", return_value=40))
        async with self.app.router.lifespan_context(self.app):
            self.store.save("large.md", body, expected_revision=None)
            adapter = PartAdapter(None)
            result, _ = await extract(adapter, semantic_check=True)
            self.assertEqual((result["error"]["code"], adapter.prompts), ("segmented_semantic_check_unavailable", []))
            result, current = await extract(adapter)
            self.assertEqual(result["status"], "candidate_ready", result["error"])
            self.assertEqual(len(adapter.prompts), 3)
            self.assertEqual(len(adapter.links), 3)
            self.assertEqual([body in prompt for prompt in adapter.rechecks], [True])
            self.assertEqual([(item["subject"], item["object"]) for item in current["submission"]["relations"]],
                             [("s00-a", "s00-b"), ("s01-a", "s01-b"), ("s02-a", "s02-b"), ("s01-a", "s02-a")])
            [same] = current["submission"]["relation_candidates"]
            self.assertEqual((same["subject"], same["predicate"], same["object"]), ("s00-a", "same_as", "s01-a"))

            # 첫 절을 고치면 뒤 절의 줄 번호가 밀려도 첫 묶음만 다시 추출한다.
            edited = body.replace("## 절 1\n", "## 절 1\n\n").replace("부품1", "부품9")
            self.store.save("large.md", edited, expected_revision=self.store.read("large.md").revision)
            failing = PartAdapter(None)
            failing.fail_on = "부품9"
            result, _ = await extract(failing)
            self.assertEqual((result["error"]["code"], failing.prompts), ("ai_timeout", []))
            adapter = PartAdapter(None)
            result, current = await extract(adapter)
            self.assertEqual(result["status"], "candidate_ready", result["error"])
            self.assertEqual(len(adapter.prompts), 1)
            self.assertEqual([item["label"] for item in current["submission"]["entities"]],
                             ["장비1", "부품9", "장비2", "부품2", "장비3", "부품3"])
            report = current["current_reports"][0]["report"]["diagnostics"]["report"]
            self.assertEqual(report["reviewed_ranges"], [{"start_line": 1, "end_line": 7}])

            # 이미 끝난 판본을 다시 추출하면 새 결과를 원한 것이므로 모두 다시 부른다.
            adapter = PartAdapter(None)
            result, current = await extract(adapter)
            self.assertEqual((result["status"], len(adapter.prompts)), ("candidate_ready", 3))

            # 관계를 이미 반영한 문서도 묶음 입력에 이전 그래프 전체를 되풀이해 싣지 않는다(D-195).
            response = await self.http.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals/{current['proposal_id']}/apply",
                json=dict(request_id=uuid4().hex, expected_state_revision=current["state_revision"],
                          candidate_revision=current["candidate_ref"]["candidate_revision"]))
            self.assertEqual(response.status_code, 200, response.text[:300])
            self.assertTrue(ReviewStore(self.store).query("large.md")["claims"])
            adapter = PartAdapter(None)
            # 두 절이 서로 다르게 적혔다고 나오면 양쪽 관계를 모두 확정하지 않고 사람의 승인으로 넘긴다(D-210).
            quotes = ["장비2는 부품2를 사용한다.", "장비3는 부품3를 사용한다."]
            adapter.conflicts = [{"relations": [1, 2], "quotes": quotes, "why": "서로 다르게 적혔다."}]
            result, current = await extract(adapter)
            self.assertEqual((result["status"], len(adapter.prompts)), ("candidate_ready", 3))
            waiting = [item for item in current["submission"]["relation_candidates"] if item["id"].startswith("conflict-")]
            self.assertEqual([(item["evidence"], all(quote in item["reason"] for quote in quotes)) for item in waiting],
                             [(quote, True) for quote in quotes])
            self.assertFalse({item["evidence"] for item in current["submission"]["relations"]
                              if item["predicate"] == "uses"} & set(quotes))
            response = await self.http.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals/{current['proposal_id']}/apply",
                json=dict(request_id=uuid4().hex, expected_state_revision=current["state_revision"],
                          candidate_revision=current["candidate_ref"]["candidate_revision"]))
            self.assertEqual(response.status_code, 200, response.text[:300])
            claims = ReviewStore(self.store).query("large.md")["claims"]
            self.assertEqual(sum(item["needs_review"] for item in claims), 3)
            for prompt in adapter.prompts:
                context = json.loads(json.loads(prompt.split("\nFIXED_INPUT_DATA\n")[-1])["components"]["data/context.json"])
                review = next(row for row in context["documents"] if row["document"] == "large.md")["review"]
                self.assertEqual((review["claims"], review["part_input_view"]["omitted_unreviewed_claims"] > 0), ([], True))
                self.assertFalse({"machine_graph", "effective_graph", "current_claims"} & review.keys())

    async def test_wrong_scope_or_changed_source_does_not_replace_candidate(self):
        async with self.app.router.lifespan_context(self.app):
            for changed in (dict(end=len(self.source.content)), dict(old_claim_id="0" * 64), dict(start=0)):
                response = await self.http.post(self.path + "/executions", json={**self.body,
                    "sentence_target": {**self.target, **changed}})
                self.assertIn(response.status_code, (400, 422), response.text[:200])
            execution = await self.start()
            adapter = SentenceAdapter(self.candidate)
            result = await self.run_personal(execution, adapter)
            self.assertEqual(result["error"]["code"], "proposal_sentence_evidence_invalid")
            stopped = (await self.http.get(self.path + "/executions/" + execution["execution_id"])).json()["data"]
            self.assertEqual(stopped["job"]["reported_status"], "stopped")
            self.assertEqual(stopped["job"]["state"], "claimed")
            self.assertEqual((await self.current())["candidate_ref"], self.p["candidate_ref"])
            self.store.save("sensor.md", BODY + "변경", expected_revision=self.source.revision)
            result = await self.run_personal(execution, adapter)
            self.assertFalse(result["ok"])
            self.assertEqual(len(adapter.prompts), 1)
            self.assertEqual((await self.current())["submission"], self.candidate)

    async def test_empty_keeps_revision_and_replay_cannot_change_sentence(self):
        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            changed = {**self.body, "sentence_target": {**self.target, "start": 0}}
            conflict = await self.http.post(self.path + "/executions", json=changed)
            self.assertEqual(conflict.status_code, 409)
            adapter = SentenceAdapter({**self.previous, "relations": []})
            adapter.report.update(reviewer_kind="ai_self_check", warnings=["확인 필요"],
                omissions=["경고 조건을 관계로 표현하지 못했습니다."], unread_ranges=["조건의 단위가 불명확합니다."])
            result = await self.run_personal(execution, adapter)
            self.assertTrue(result["ok"], result["error"])
            current = await self.current()
            self.assertEqual(current["candidate_ref"], self.p["candidate_ref"])
            self.assertEqual(current["submission"], self.candidate)
            self.assertEqual(current["current_reports"], [])
            [report] = current["current_sentence_reports"]
            self.assertEqual(report["report"]["diagnostics"]["report"], adapter.report)
            self.assertEqual(len(current["missing_claims"]), 1)
            self.assertFalse(current["resolution_bindings"])
            self.assertEqual(current["result_links"][0]["result_ref"]["added_claim_ids"], [])
            refused = await self.http.post(self.path + "/apply", json=dict(request_id=uuid4().hex,
                expected_state_revision=current["state_revision"], candidate_revision=current["candidate_ref"]["candidate_revision"]))
            self.assertEqual(refused.status_code, 409, refused.text[:220])
            self.assertEqual((await self.current())["state_revision"], current["state_revision"])
            replay = await self.run_personal(execution, adapter, resume_dir=result["work_dir"])
            self.assertTrue(replay["ok"], replay.get("error"))
            self.assertEqual(len(adapter.prompts), 1)
            self.assertEqual(len((await self.current())["result_links"]), 1)

    async def test_changed_claim_must_be_explicitly_bound_to_a_result_from_this_sentence(self):
        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            adapter = SentenceAdapter(pair("센서", "경고", TEXT, "enables"))
            result = await self.run_personal(execution, adapter)
            self.assertTrue(result["ok"], result["error"])
            current = await self.current()
            self.assertEqual([claim["claim_id"] for claim in current["missing_claims"]], [self.old])
            self.assertFalse(current["resolution_bindings"])
            added = current["result_links"][0]["result_ref"]["added_claim_ids"]
            self.assertEqual(len(added), 1)
            async def bind(identifier):
                return await self.http.post(self.path + "/submissions", json=dict(request_id=uuid4().hex,
                    expected_state_revision=current["state_revision"], submission=current["submission"],
                    resolution_bindings=[dict(decision_id=execution["execution_id"], new_claim_id=identifier,
                                              reason="이전에 빠진 관계와 연결")]))
            refused = await bind(self.p["preview_claims"][0]["claim_id"])
            self.assertIn(refused.status_code, (400, 422))
            self.assertEqual((await self.current())["state_revision"], current["state_revision"])
            response = await bind(added[0])
            self.assertEqual(response.status_code, 200, response.text[:240])
            bound = response.json()["data"]
            self.assertEqual(bound["resolution_bindings"][0]["new_claim_id"], added[0])
            self.assertEqual(bound["submission"], current["submission"])
            self.assertEqual(self.store.read("sensor.md"), self.source)

    async def test_another_decision_while_ai_runs_supersedes_the_sentence(self):
        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            adapter = SentenceAdapter(self.previous)
            generate = adapter.run

            async def change_before_return(**kwargs):
                current = await self.current()
                response = await self.http.post(self.path + "/missing-decisions", json=dict(
                    request_id=uuid4().hex, expected_state_revision=current["state_revision"], old_claim_id=self.old,
                    candidate_revision=current["candidate_ref"]["candidate_revision"], reason="전체 본문 대조 후 제외",
                    checked_whole=True, action="exclude"))
                self.assertEqual(response.status_code, 200, response.text[:200])
                return await generate(**kwargs)

            adapter.run = change_before_return
            result = await self.run_personal(execution, adapter)
            self.assertFalse(result["ok"])
            self.assertEqual(len(adapter.prompts), 1)
            self.assertEqual(result["error"]["code"], "proposal_execution_superseded")
            current = await self.current()
            self.assertEqual(current["decisions"][-1]["action"], "exclude")
            self.assertEqual(current["candidate_ref"], self.p["candidate_ref"])
            self.assertEqual(current["result_links"], [])

    async def test_server_rechecks_the_sentence_even_when_client_validation_is_bypassed(self):
        async with self.app.router.lifespan_context(self.app):
            execution = await self.start()
            calls = []

            async def submit_different_sentence(client, name, arguments):
                if name == "analysis_job_ontology_generate":
                    calls.append(name)
                    # 현재 문서에 실제로 있지만 선택 범위 밖인 관계를 서버에 직접 제출한다.
                    arguments = {**arguments, "submission": self.candidate}
                return await tool_call(client, name, arguments)

            with patch("core.client.proposal.tool_call", side_effect=submit_different_sentence):
                result = await self.run_personal(execution, SentenceAdapter(self.previous))
            self.assertFalse(result["ok"])
            self.assertEqual(calls, ["analysis_job_ontology_generate"])
            self.assertFalse(result["canonical_saved"])
            current = await self.current()
            self.assertEqual(current["candidate_ref"], self.p["candidate_ref"])
            self.assertEqual(current["result_links"], [])
            self.assertEqual(ReviewStore(self.store).query("sensor.md")["state_revision"], self.initial["state_revision"])

    async def test_ordinary_execution_keeps_full_input_and_semantic_check_is_never_appended_to_sentence(self):
        async with self.app.router.lifespan_context(self.app):
            focused = await self.start()
            adapter = SentenceAdapter(self.previous)
            with self.assertRaisesRegex(AnalysisClientError, "proposal_sentence_scope_invalid"):
                await self.run_personal(focused, adapter, semantic_check=True)
            self.assertEqual(adapter.prompts, [])
            current = await self.current()
            self.body.pop("sentence_target")
            self.body.update(request_id=uuid4().hex, expected_state_revision=current["state_revision"])
            execution = await self.start()
            self.assertNotIn("sentence_target", execution)
            result = await run_proposal(base_url=self.base, tenant=self.tenant, token=self.token, profile="default",
                work_dir=self.root / "private", proposal_id=self.p["proposal_id"], execution_id=execution["execution_id"],
                adapter=adapter)
            self.assertTrue(result["ok"], result["error"])
            self.assertEqual(len(adapter.prompts), 1)
            self.assertIn("맥락비공개591", adapter.prompts[0])
            self.assertIn("앞문장314", adapter.prompts[0])
            self.assertEqual((await self.current())["submission"], self.previous)
