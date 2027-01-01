"""근거 추가 조회 클라이언트의 범위·인용·사용량·실패 수명을 합성 실행으로 확인한다."""

import asyncio
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from jsonschema import Draft202012Validator

from core.client.ai.contracts import AIAdapterError
from core.client.question import _QuestionExecution, QuestionClientError
from core.client.question_ai import assemble_question, answer_payload, question_answer_schema
from core.client.question_grounding import (_GroundedRun, _without_fingerprints, grounding_prompt, run_grounded_model,
                                            MAX_CONTEXT_BYTES, MAX_READS, STEP_SCHEMA)
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.modules.personal.question_grounding import INSTRUCTIONS
from core.runtime.client_platform import write_new


def handoff_fixture():
    """실제 입력처럼 자료 안내만 주며 정답·원문·그래프를 미리 주지 않는다."""
    value = {"question_run_id": "1" * 32, "contract_version": "personal-question-v5",
        "question": "이 장치의 서명 검증 조건은 무엇인가?", "instructions": INSTRUCTIONS,
        "basis": {"kind": "question_basis_ref_v1", "basis_id": "b" * 64,
            "documents": [{"id": "d1", "document": "signing.md", "title": "Signing", "line_count": 10}],
            "originals": []}, "output": {"citations": "Only actually served evidence IDs"},
        "conversation_context": {"purpose": "dialogue_context_only", "turn_count": 0}}
    value["input_sha256"] = canonical_json_hash(value)
    return value


def record_for(handoff):
    return {"id": handoff["question_run_id"], "data": {"question": handoff["question"], "basis": handoff["basis"],
        "input_contract_version": handoff["contract_version"], "input_instructions": handoff["instructions"],
        "output_contract": handoff["output"], "conversation_context": handoff["conversation_context"]}}


def step(action, **values):
    result = {"action": action, "query": None, "material_id": None, "start_line": None,
              "line_count": None, "start_character": None, "character_count": None,
              "offset": None, "limit": None, "content": None, "evidence_ids": []}
    return {**result, **values}


def evidence(identifier="s1:2:2", quote="Verification is enabled only when a key is configured."):
    citation = {"kind": "document", "document": "signing.md", "source_revision": "a" * 64, "quote": quote}
    return {"kind": "question_evidence", "action": "read",
        "items": [{"kind": "source", "material_id": "d1", "evidence_id": identifier, "text": quote}],
        "evidence_ids": [identifier], "citations": [{"evidence_id": identifier, "citation": citation}],
        "scope": {"coverage": "query_result_only", "absence_proven": False}, "total_matches": 1,
        "complete": True, "truncated": False, "skipped": [], "next_offset": None}


class FakeAdapter:
    """모델 없이 지문과 원시 step 산출물을 남기는 작은 어댑터다."""
    def __init__(self, values, *, fail_at=None, usage_missing_at=()):
        self.values, self.calls, self.fail_at = list(values), [], fail_at
        self.usage_missing_at = set(usage_missing_at)
        self.persist_session = True

    async def run(self, *, prompt, schema, directory, **kwargs):
        number = len(self.calls) + 1
        directory = Path(directory)
        directory.mkdir(mode=0o700, parents=True, exist_ok=False)
        self.calls.append({"prompt": prompt, "schema": deepcopy(schema), "directory": directory,
                           "options": kwargs, "persist_session": self.persist_session})
        write_new(directory / "prompt.txt", prompt.encode())
        write_new(directory / "source-schema.json", canonical_json_bytes(schema))
        if self.fail_at == number:
            write_new(directory / "execution.json", canonical_json_bytes({"status": "failed", "error_code": "ai_timeout"}))
            raise AIAdapterError("ai_timeout")
        value = self.values[number - 1]
        if isinstance(value, Exception):
            raise value
        value = deepcopy(value)
        raw = canonical_json_bytes(value)
        write_new(directory / "result.json", raw)
        metadata = {"provider": "codex", "cli_version": "test-cli", "requested_model": None, "reported_model": "test-model",
            "status": "completed", "prompt_sha256": sha256(prompt.encode()).hexdigest(),
            "output_sha256": sha256(raw).hexdigest(),
            "token_usage": None if number in self.usage_missing_at else {"origin": "provider_reported", "reports": [
                {"origin": "provider_reported", "tokens": {"input_tokens": number * 10, "output_tokens": number,
                                                           "cached_input_tokens": number - 1}}]}}
        write_new(directory / "execution.json", canonical_json_bytes(metadata))
        return {"value": value, "execution": metadata}


class FakeOwner:
    """서버 쓰기 없이 질의 순서·취소·로컬 기록을 관측한다."""
    def __init__(self, directory, responses=(), *, fail_query=None, cancel_after_query=False):
        self.directory, self.responses = Path(directory), list(responses)
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.queries, self.events = [], []
        self.cancelled = False
        self.fail_query, self.cancel_after_query = fail_query, cancel_after_query

    def check_cancel(self):
        if self.cancelled:
            raise QuestionClientError("question_cancelled")

    def record(self, name, value):
        write_new(self.directory / name, canonical_json_bytes(value))

    def emit(self, kind, **values):
        self.events.append((kind, values))

    async def guarded_model(self, adapter, prompt, schema, *, allow_preview=True, **options):
        self.events.append(("model_preview_setting", {"allow_preview": allow_preview}))
        return await adapter.run(prompt=prompt, schema=schema, **options)

    async def query_evidence(self, query):
        self.queries.append(deepcopy(query))
        if self.fail_query is not None:
            raise self.fail_query
        result = deepcopy(self.responses[len(self.queries) - 1])
        if self.cancel_after_query:
            self.cancelled = True
        return result


class GroundedQuestionClientTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.handoff = handoff_fixture()

    async def test_initial_prompt_has_catalog_only_not_full_graph_history_or_answer_key(self):
        self.handoff["not_model_input"] = {"machine_graph": "FULL_GRAPH_SENTINEL", "history": "FULL_HISTORY_SENTINEL"}
        prompt = grounding_prompt(self.handoff, [])
        self.assertIn("Signing", prompt)
        self.assertIn("d1", prompt)
        self.assertNotIn("FULL_GRAPH_SENTINEL", prompt)
        self.assertNotIn("FULL_HISTORY_SENTINEL", prompt)
        self.assertIn("catalog is not source text", prompt)
        self.assertIn("read the neighboring passages/definitions/exceptions", prompt)
        self.assertIn("not human approval", prompt)
        self.assertIn("Earlier dialogue helps interpret the question but is not current factual evidence", prompt)
        self.assertLess(len(prompt.encode()), 8192)

    async def test_search_read_answer_accumulates_all_actual_usage_and_exact_citations(self):
        first, second = evidence("s1:2:2"), evidence("s1:3:3", "Unsigned artifacts abort under that configuration.")
        owner = FakeOwner(self.root / "run", [first, second])
        adapter = FakeAdapter([step("search", query="ArtifactVerifyKey"),
            step("read", material_id="d1", start_line=3, line_count=1),
            step("answer", content="검증키 설정이 필요합니다. [[s1:2:2]] 미서명 파일은 중단합니다. [[s1:3:3]]",
                 evidence_ids=["s1:3:3", "s1:2:2"])])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(len(adapter.calls), 3)
        self.assertEqual([q["action"] for q in owner.queries], ["search", "read"])
        self.assertEqual(result["value"]["citations"], [first["citations"][0]["citation"], second["citations"][0]["citation"]])
        self.assertEqual(result["execution"]["question_evidence_reads"], 2)
        reports = result["execution"]["token_usage"]["reports"]
        self.assertEqual(sum(r["tokens"]["input_tokens"] for r in reports), 60)
        self.assertEqual(sum(r["tokens"]["output_tokens"] for r in reports), 6)
        self.assertEqual(sum(r["tokens"]["cached_input_tokens"] for r in reports), 3)
        self.assertEqual(len(result["execution"]["question_invocations"]), 3)
        self.assertNotIn("a" * 64, adapter.calls[1]["prompt"])
        self.assertIn(first["items"][0]["text"], adapter.calls[1]["prompt"])
        self.assertIn(second["items"][0]["text"], prompt)
        payload = answer_payload(result, handoff=self.handoff, prompt=prompt)
        self.assertEqual(payload["execution"]["prompt_sha256"], sha256(prompt.encode()).hexdigest())
        self.assertEqual(payload["execution"]["output_sha256"], sha256(payload["content"].encode()).hexdigest())
        self.assertEqual(payload["evidence_ids"], ["s1:2:2", "s1:3:3"])
        self.assertEqual(payload["content"], "검증키 설정이 필요합니다. [1] 미서명 파일은 중단합니다. [2]")
        self.assertTrue(all(not value["allow_preview"] for kind, value in owner.events if kind == "model_preview_setting"))
        previews = [value["content"] for kind, value in owner.events if kind == "answer_preview"]
        self.assertEqual(previews, [payload["content"]])

    def pinned(self, *parts):
        """훑은 결과 묶음을 만든다. 문서마다 구절이 하나씩 있다."""
        self.handoff["output"] = {**self.handoff.get("output", {}), "max_pinned_scans": len(parts)}
        first = self.handoff["basis"]["documents"][0]
        self.handoff["basis"]["documents"] = [{**first, "id": f"d{n}"} for n in range(1, 5)]
        responses, number = [], 0
        for size in parts:
            rows = [evidence(f"s{n}:2:2", f"PASSAGE {n}") for n in range(number + 1, number + size + 1)]
            for n, row in enumerate(rows, number + 1):
                row["items"][0].update(material_id=f"d{n}", start_line=2, end_line=2)
            number += size
            responses.append({"kind": "question_evidence", "action": "pinned_scan", "items": [row["items"][0] for row in rows],
                "evidence_ids": [f"s{n}:2:2" for n in range(number - size + 1, number + 1)],
                "citations": [row["citations"][0] for row in rows], "documents_partly_read": [],
                "next_offset": number if number < 4 else None})
        return responses

    async def test_only_chosen_passages_of_pinned_documents_reach_the_answer(self):
        owner = FakeOwner(self.root / "run", self.pinned(4))
        adapter = FakeAdapter([{"evidence_ids": ["s2:2:2", "s9:9:9"]},
                               step("answer", content="확인했습니다. [[s2:2:2]]", evidence_ids=["s2:2:2"])])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual([query["action"] for query in owner.queries], ["pinned_scan"])
        self.assertIn("PASSAGE 3", adapter.calls[0]["prompt"])
        self.assertIn("PASSAGE 2", prompt)
        self.assertNotIn("PASSAGE 3", prompt)
        self.assertEqual(result["execution"]["question_automatic_reads"][0]["kept"], 1)
        self.assertEqual(len(result["execution"]["question_invocations"]), 2)

    async def test_an_unchosen_passage_cannot_be_cited(self):
        owner = FakeOwner(self.root / "run", self.pinned(4))
        adapter = FakeAdapter([{"evidence_ids": ["s2:2:2"]},
                               step("answer", content="확인했습니다. [[s3:2:2]]", evidence_ids=["s3:2:2"])])
        with self.assertRaises(AIAdapterError):
            await run_grounded_model(owner, adapter, self.handoff)

    async def test_pinned_documents_over_the_limit_are_named_and_leave_the_read_budget(self):
        owner = FakeOwner(self.root / "run", self.pinned(1, 2) + [evidence()] * 6)
        adapter = FakeAdapter([{"evidence_ids": []}, {"evidence_ids": ["s2:2:2"]}, *[step("search", query="key")] * 6,
                               step("answer", content="확인했습니다. [[s2:2:2]]", evidence_ids=["s2:2:2"])])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        report = result["execution"]["question_automatic_reads"][0]
        self.assertEqual((report["parts"], report["documents_not_read"]), (2, ["d4"]))
        self.assertIn('"documents_not_read":["d4"]', prompt)

    async def test_chosen_passages_never_push_the_answer_over_the_input_limit(self):
        responses = self.pinned(4)
        for item in responses[0]["items"]:
            item["text"] = "가" * 7000
        self.handoff["question"] = "가" * 35000
        owner = FakeOwner(self.root / "run", responses)
        adapter = FakeAdapter([{"evidence_ids": [f"s{n}:2:2" for n in range(1, 5)]},
                               step("answer", content="확인했습니다. [[s1:2:2]]", evidence_ids=["s1:2:2"])])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        report = result["execution"]["question_automatic_reads"][0]
        self.assertEqual((report["kept"], report["omitted"]), (1, 3))
        self.assertIn('"needed_but_not_included":[{"end_line":2,"material_id":"d2","start_line":2}', prompt)

    async def test_a_failed_scan_falls_back_to_the_usual_reads(self):
        self.pinned(4)
        owner = FakeOwner(self.root / "run", fail_query=QuestionClientError("invalid_request", 422))
        adapter = FakeAdapter([step("answer", content="자료에서 찾지 못했습니다.")])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(result["execution"]["question_automatic_reads"][0]["parts"], 0)
        self.assertIn('"documents_not_read":["d1","d2","d3","d4"]', prompt)

    def checked(self, *values):
        """초안 한 번과 점검 한 번을 실행한다."""
        self.handoff["output"] = {**self.handoff["output"], "answer_check": True}
        owner = FakeOwner(self.root / "run", [evidence(), evidence("s1:5:5", "Except during maintenance.")])
        adapter = FakeAdapter([step("read", material_id="d1"), step("read", material_id="d1", start_line=5),
                               step("answer", content="검증합니다. [[s1:2:2]]", evidence_ids=["s1:2:2"]), *values])
        return owner, adapter

    async def test_a_checked_answer_adds_a_missing_exception(self):
        content = "검증합니다. [[s1:2:2]] 점검 중에는 예외입니다. [[s1:5:5]]"
        owner, adapter = self.checked({"gaps": ["예외 누락"], "edits": [], "content": content})
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertIn("Except during maintenance.", prompt)
        self.assertEqual(result["evidence_ids"], ["s1:2:2", "s1:5:5"])
        self.assertEqual(result["value"]["content"], "검증합니다. [1] 점검 중에는 예외입니다. [2]")
        self.assertEqual(result["execution"]["prompt_sha256"], sha256(prompt.encode()).hexdigest())
        self.assertEqual(result["execution"]["question_answer_review"], {"result": "revised", "gaps": 1})
        self.assertEqual(len(result["execution"]["question_invocations"]), 4)

    async def test_the_draft_is_kept_when_nothing_is_missing_or_the_check_fails(self):
        for number, (value, expected) in enumerate((
                ({"gaps": [], "edits": [], "content": None}, "kept"), (AIAdapterError("ai_timeout"), "failed"),
                ({"gaps": ["x"], "edits": [], "content": "없는 근거 [[s9:9:9]]"}, "rejected"))):
            with self.subTest(expected):
                self.root = Path(self.temp.name).resolve() / str(number)
                owner, adapter = self.checked(value)
                result, prompt = await run_grounded_model(owner, adapter, self.handoff)
                self.assertEqual(result["value"]["content"], "검증합니다. [1]")
                self.assertEqual(result["execution"]["question_answer_review"]["result"], expected)
                self.assertEqual(result["execution"]["prompt_sha256"], sha256(prompt.encode()).hexdigest())
                self.assertEqual([values["content"] for kind, values in owner.events if kind == "answer_preview"][-1], "검증합니다. [1]")

    async def test_a_revision_that_loses_its_citations_or_gives_no_reason_keeps_the_draft(self):
        for number, (value, expected) in enumerate((
                ({"gaps": ["x"], "edits": [], "content": "인용이 사라진 답"}, "rejected"),
                ({"gaps": ["  "], "edits": [], "content": "검증합니다. [[s1:5:5]]"}, "kept"),
                ({"gaps": ["x"], "edits": [], "content": "닫히지 않은 표식 [[s1:2:2|구절\n입니다"}, "rejected"))):
            with self.subTest(number):
                self.root = Path(self.temp.name).resolve() / f"keep{number}"
                owner, adapter = self.checked(value)
                result, _ = await run_grounded_model(owner, adapter, self.handoff)
                self.assertEqual(result["value"]["content"], "검증합니다. [1]")
                self.assertEqual(result["execution"]["question_answer_review"]["result"], expected)

    async def test_edits_change_only_the_named_passages(self):
        edits = [{"find": "[[s1:2:2]]", "replace": "[[s1:2:2]] 점검 중에는 예외입니다. [[s1:5:5]]"},
                 {"find": "검증합니다.", "replace": "기본으로 검증합니다."}]
        owner, adapter = self.checked({"gaps": ["예외 누락"], "edits": edits, "content": None})
        result, _ = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(result["value"]["content"], "기본으로 검증합니다. [1] 점검 중에는 예외입니다. [2]")
        self.assertEqual(result["execution"]["question_answer_review"], {"result": "revised", "gaps": 1})

    async def test_edits_that_do_not_fit_the_draft_keep_it(self):
        for number, edits in enumerate((
                [{"find": "없는 구절", "replace": "x"}], [{"find": "검", "replace": "x"}, {"find": "검증", "replace": "y"}],
                [{"find": "[", "replace": "x"}])):
            with self.subTest(number):
                self.root = Path(self.temp.name).resolve() / f"edit{number}"
                owner, adapter = self.checked({"gaps": ["x"], "edits": edits, "content": None})
                result, _ = await run_grounded_model(owner, adapter, self.handoff)
                self.assertEqual(result["value"]["content"], "검증합니다. [1]")
                self.assertEqual(result["execution"]["question_answer_review"]["result"], "rejected")

    async def test_a_failed_topic_pick_stops_the_scan_running_beside_it(self):
        self.pinned(4)
        self.handoff["topic_wiki"] = True
        started, stopped = asyncio.Event(), []

        class Owner(FakeOwner):
            async def query_evidence(self, query):
                if query["action"] == "pinned_scan":
                    started.set()
                    try:
                        await asyncio.Event().wait()
                    except asyncio.CancelledError:
                        stopped.append(True)
                        raise
                if query["action"] == "topics":
                    return {"index": ["a: 서명"], "found_by_words": []}
                await started.wait()
                raise QuestionClientError("question_run_conflict", 409)

        with self.assertRaises(QuestionClientError):
            await asyncio.wait_for(run_grounded_model(Owner(self.root / "run"), FakeAdapter([{"topics": ["a"]}]), self.handoff), 5)
        self.assertEqual(stopped, [True])

    async def test_a_kept_thread_gets_only_new_evidence_and_is_closed(self):
        class ThreadAdapter(FakeAdapter):
            keep_thread, closed, sent = False, 0, ()

            async def run(self, *, continuation=None, **options):
                assert self.keep_thread
                self.sent = (*self.sent, continuation)
                return await super().run(**{**options, "prompt": continuation or options["prompt"]})

            async def close_thread(self):
                self.closed += 1

        owner, adapter = self.checked({"gaps": ["예외 누락"], "edits": [], "content": "검증합니다. [[s1:2:2]] 예외. [[s1:5:5]]"})
        adapter = ThreadAdapter(adapter.values)
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertIsNone(adapter.sent[0])
        self.assertIn("Except during maintenance.", adapter.sent[2])
        self.assertNotIn(evidence()["items"][0]["text"], adapter.sent[2])
        self.assertEqual(prompt, adapter.sent[3])
        self.assertEqual(result["execution"]["prompt_sha256"], sha256(prompt.encode()).hexdigest())
        self.assertEqual((adapter.closed, adapter.keep_thread), (1, False))

    async def test_cancelling_during_the_check_still_stops_the_question(self):
        owner, adapter = self.checked(AIAdapterError("ai_cancelled"))
        with self.assertRaises(AIAdapterError):
            await run_grounded_model(owner, adapter, self.handoff)

    async def test_a_denied_scan_stops_before_any_model_call(self):
        self.pinned(4)
        adapter = FakeAdapter([])
        with self.assertRaises(QuestionClientError):
            await run_grounded_model(FakeOwner(self.root / "run", fail_query=QuestionClientError("access_denied", 403)),
                                     adapter, self.handoff)
        self.assertEqual(adapter.calls, [])

    async def test_reads_after_a_scan_stop_before_the_input_limit(self):
        scan = self.pinned(4)
        pages = [evidence(f"s1:{n}:{n}", "가" * 7000) for n in range(3, 9)]
        self.handoff["question"] = "가" * 38000
        owner = FakeOwner(self.root / "run", scan + pages)
        adapter = FakeAdapter([{"evidence_ids": ["s1:2:2"]}, *[step("search", query=f"key{n}") for n in range(3)],
                               step("answer", content="확인했습니다. [[s1:2:2]]", evidence_ids=["s1:2:2"])])
        result, prompt = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(adapter.calls[-1]["schema"]["properties"]["action"]["enum"], ["answer"])
        self.assertLessEqual(len(prompt.encode()), MAX_CONTEXT_BYTES)

    async def test_each_step_has_its_own_prompt_raw_output_and_metadata_artifact(self):
        owner = FakeOwner(self.root / "run", [evidence()])
        answer = step("answer", content="확인했습니다. [[s1:2:2]]", evidence_ids=["s1:2:2"])
        values = [step("read", material_id="d1"), answer]
        adapter = FakeAdapter(values)
        await run_grounded_model(owner, adapter, self.handoff)
        for index, call in enumerate(adapter.calls):
            raw = json.loads((owner.directory / f"evidence-model-{index:02d}.json").read_bytes())
            self.assertEqual(raw["value"], values[index])
            self.assertEqual(json.loads((call["directory"] / "result.json").read_bytes()), values[index])
            metadata = json.loads((call["directory"] / "execution.json").read_bytes())
            self.assertEqual(metadata["prompt_sha256"], sha256((call["directory"] / "prompt.txt").read_bytes()).hexdigest())
            self.assertEqual(metadata["output_sha256"], sha256((call["directory"] / "result.json").read_bytes()).hexdigest())

    async def test_answer_is_rendered_in_two_model_calls(self):
        owner = FakeOwner(self.root / "default", [evidence()])
        adapter = FakeAdapter([step("read", material_id="d1"),
            step("answer", content="확인 [[s1:2:2]]", evidence_ids=["s1:2:2"])])
        result, _ = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(len(adapter.calls), 2)
        self.assertEqual(result["value"]["content"], "확인 [1]")
        self.assertEqual(result["evidence_ids"], ["s1:2:2"])
        # 판본 지문은 AI가 쓰지 않으므로 보내지 않는다. 나머지는 같다.
        expected = {**self.handoff, "basis": _without_fingerprints(self.handoff["basis"])}
        self.assertEqual(adapter.calls[0]["prompt"], grounding_prompt(expected, []))
        self.assertNotRegex(adapter.calls[0]["prompt"], "[0-9a-f]{64}")

    async def test_answer_cannot_add_an_unread_citation_or_manual_number(self):
        for index, final in enumerate((
            step("answer", content="근거 없는 조건 [[s1:8:8]]", evidence_ids=["s1:8:8"]),
            step("answer", content="수동 번호 [1]", evidence_ids=["s1:2:2"]),
        )):
            owner = FakeOwner(self.root / f"invalid-answer-{index}", [evidence()])
            adapter = FakeAdapter([step("read", material_id="d1"), final])
            with self.subTest(index=index), self.assertRaises(AIAdapterError):
                await run_grounded_model(owner, adapter, self.handoff)
            self.assertEqual(len(adapter.calls), 2)
            self.assertEqual(len(owner.queries), 1)

    async def test_guarded_model_suppresses_step_preview_and_restores_existing_callback(self):
        events, callbacks = [], []
        owner = _QuestionExecution(None, base="http://127.0.0.1:8766", tenant="team", directory=self.root,
            profile="default", on_event=events.append, cancel_event=asyncio.Event(), poll_seconds=1, heartbeat_seconds=60)
        async def monitor():
            await asyncio.Event().wait()
        owner.monitor = monitor
        old = callbacks.append
        class StreamingAdapter:
            on_event = old
            async def run(self, *, prompt, schema, directory, on_event=None):
                callback = on_event or self.on_event
                if callback is not None:
                    callback({"type": "agent_message", "text": '{"content":"Draft [[s1:2:2]]"}'})
                return {"value": {"content": "raw draft"}}
        adapter = StreamingAdapter()
        await owner.guarded_model(adapter, "prompt", {}, allow_preview=False)
        self.assertEqual(events, [])
        self.assertEqual(callbacks, [])
        self.assertIs(adapter.on_event, old)

    async def test_public_work_updates_arrive_before_model_returns_without_changing_the_answer(self):
        for provider in ("codex", "claude"):
            for version in ("personal-question-v5", "personal-question-v6"):
                with self.subTest(provider=provider, version=version):
                    events, callbacks = [], []
                    owner = _QuestionExecution(None, base="http://127.0.0.1:8766", tenant="team", directory=self.root,
                        profile="default", on_event=events.append, cancel_event=asyncio.Event(),
                        poll_seconds=1, heartbeat_seconds=60)
                    owner.provider = provider
                    owner.question_run_id, owner.run_id = "1" * 32, "2" * 32
                    owner.state = {"record": {"data": {"input_contract_version": version}}}
                    async def monitor():
                        await asyncio.Event().wait()
                    owner.monitor = monitor
                    observed, finish = asyncio.Event(), asyncio.Event()
                    old = callbacks.append
                    result = {"value": step("answer", content="조건을 정리한 최종 답변입니다."),
                              "execution": {"prompt_sha256": sha256(b"frozen prompt").hexdigest()}}
                    class StreamingAdapter:
                        on_event = old
                        async def run(self, *, prompt, schema, directory, on_event=None, question_profile=False):
                            self.options = prompt, schema, question_profile
                            on_event({"type": "agent_message", "kind": "public_text", "item_id": "update-1",
                                "text": "[[wiki-work-update]]서명 검증 조건과 예외 조항을 확인하겠습니다.[[/wiki-work-update]]"})
                            on_event({"type": "reasoning", "text": "private reasoning"})
                            on_event({"type": "agent_message", "kind": "structured_output",
                                "text": '{"content":"Unvalidated [[s1:2:2]]"}'})
                            observed.set()
                            await finish.wait()
                            return result
                    adapter = StreamingAdapter()
                    schema = deepcopy(STEP_SCHEMA)
                    running = asyncio.create_task(owner.guarded_model(adapter, "frozen prompt", schema,
                                                                      allow_preview=False))
                    try:
                        await asyncio.wait_for(observed.wait(), 2)
                        self.assertFalse(running.done())
                        self.assertEqual(len(events), 1)
                        self.assertEqual(events[0]["type"], "commentary")
                        self.assertEqual(events[0]["content"], "서명 검증 조건과 예외 조항을 확인하겠습니다.")
                        self.assertEqual(events[0]["question_run_id"], owner.question_run_id)
                        self.assertEqual(events[0]["run_id"], owner.run_id)
                        self.assertFalse(events[0]["saved"])
                        self.assertEqual(events[0]["origin"], "client_reported")
                    finally:
                        finish.set()
                        returned = await running
                    self.assertIs(returned, result)
                    self.assertEqual(adapter.options, ("frozen prompt", STEP_SCHEMA, True))
                    self.assertIs(adapter.on_event, old)
                    self.assertEqual(callbacks, [])

    async def test_missing_usage_is_kept_unknown_in_individual_invocation(self):
        owner = FakeOwner(self.root / "run", [evidence()])
        answer = step("answer", content="범위 내 확인. [[s1:2:2]]", evidence_ids=["s1:2:2"])
        adapter = FakeAdapter([step("search", query="key"), answer],
                              usage_missing_at={2})
        result, _ = await run_grounded_model(owner, adapter, self.handoff)
        self.assertIsNone(result["execution"]["question_invocations"][1]["token_usage"])
        self.assertEqual(len(result["execution"]["token_usage"]["reports"]), 1)

    async def test_unknown_final_id_and_duplicate_ids_are_rejected_without_retry(self):
        for index, ids in enumerate((["s1:9:9"], ["s1:2:2", "s1:2:2"])):
            owner = FakeOwner(self.root / str(index), [evidence()])
            adapter = FakeAdapter([step("read", material_id="d1"), step("answer", content="답변", evidence_ids=ids)])
            with self.subTest(ids=ids), self.assertRaises(AIAdapterError) as caught:
                await run_grounded_model(owner, adapter, self.handoff)
            self.assertEqual(caught.exception.code, "ai_invalid_result")
            self.assertEqual(len(adapter.calls), 2)
            self.assertEqual(len(owner.queries), 1)

    async def test_served_id_and_citation_mapping_mismatch_is_rejected(self):
        for index, change in enumerate(("foreign", "missing", "duplicate")):
            response = evidence()
            if change == "foreign":
                response["citations"][0]["evidence_id"] = "s1:9:9"
            elif change == "missing":
                response["citations"] = []
            else:
                response["citations"].append(deepcopy(response["citations"][0]))
            owner = FakeOwner(self.root / change, [response])
            adapter = FakeAdapter([step("read", material_id="d1"), step("answer", content="답변", evidence_ids=["s1:2:2"])])
            with self.subTest(change=change):
                with self.assertRaises(AIAdapterError) as caught:
                    await run_grounded_model(owner, adapter, self.handoff)
                self.assertEqual(caught.exception.code, "ai_invalid_result")
                self.assertEqual(len(adapter.calls), 1)

    async def cite_many(self, name, written, *, announced=None, declared=None, extra="", **options):
        response = evidence()
        response["citations"] = [{**response["citations"][0], "evidence_id": f"s1:{n}:{n}"} for n in range(1, 131)]
        response["evidence_ids"] = [item["evidence_id"] for item in response["citations"]]
        response["items"] = [{**response["items"][0], "evidence_id": value} for value in response["evidence_ids"]]
        handoff = deepcopy(self.handoff)
        if announced is not None:
            handoff["output"]["max_citations"] = announced
        ids = response["evidence_ids"][:written]
        content = "\n".join(f"- 항목 {n} [[{value}]]" for n, value in enumerate(ids, 1)) + extra
        owner = FakeOwner(self.root / name, [response])
        adapter = FakeAdapter([step("read", material_id="d1"),
                               step("answer", content=content, evidence_ids=ids[:declared])])
        answer = await run_grounded_model(owner, adapter, handoff, **options)
        self.uses = answer[0].get("citation_uses")
        return answer[0]["value"], self.root / name

    async def test_answer_with_many_citations_is_kept_up_to_the_announced_limit(self):
        value, folder = await self.cite_many("within", 77, announced=100, declared=64)
        self.assertEqual(len(value["citations"]), 77)
        self.assertIn("- 항목 77 [77]", value["content"])
        self.assertEqual(list(folder.glob("evidence-citation-limit-*")), [])

    async def test_citations_over_the_limit_are_dropped_but_the_answer_is_kept(self):
        for name, announced, limit in (("old-server", None, 64), ("new-server", 100, 100)):
            with self.subTest(name=name):
                value, folder = await self.cite_many(name, 120, announced=announced, declared=64)
                self.assertEqual(len(value["citations"]), limit)
                self.assertIn(f"- 항목 {limit} [{limit}]\n- 항목 {limit + 1}\n", value["content"])
                self.assertTrue(value["content"].endswith("- 항목 120"))
                record = json.loads(next(folder.glob("evidence-citation-limit-*")).read_text())
                self.assertEqual((record["limit"], len(record["dropped"])), (limit, 120 - limit))
                # 구절을 대조한 답도 남긴 인용의 강조 위치를 그대로 쓴다.
                value, _ = await self.cite_many(name + "-quotes", 120, announced=announced, check_quotes=True)
                self.assertEqual([use["citation"] for use in self.uses], list(range(1, limit + 1)))

    def test_checking_two_long_texts_in_one_step_keeps_both_records(self):
        ids = [f"s1:{n}:{n}" for n in range(1, 121)]
        owner = FakeOwner(self.root / "twice")
        run = _GroundedRun(owner, None, self.handoff, select_tools=False, check_quotes=False, report_support=False, cache_layout=False)
        run.registry = dict.fromkeys(ids, {})
        value = step("answer", content=" ".join(f"[[{value}]]" for value in ids), evidence_ids=ids)
        for _ in range(2):
            self.assertEqual(run.cited_step(3, value, 100)["evidence_ids"], ids[:100])
        self.assertEqual(len(list((self.root / "twice").glob("evidence-citation-limit-03-*"))), 2)

    async def test_unserved_citation_still_rejects_a_long_answer(self):
        with self.assertRaises(AIAdapterError) as caught:
            await self.cite_many("unserved", 120, announced=100, extra=" [[s1:999:999]]")
        self.assertEqual(caught.exception.code, "ai_invalid_result")

    async def test_same_short_id_cannot_change_to_another_full_citation(self):
        changed = evidence(quote="Different retained text.")
        owner = FakeOwner(self.root / "run", [evidence(), changed])
        adapter = FakeAdapter([step("search", query="key"), step("read", material_id="d1")])
        with self.assertRaises(AIAdapterError) as caught:
            await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(caught.exception.code, "ai_invalid_result")
        self.assertEqual(len(adapter.calls), 2)

    async def test_invalid_step_is_preserved_and_not_executed_or_retried(self):
        invalid = [step("invented"), step("read", material_id="d1", content="not a final answer"),
                   step("read", material_id="d1", evidence_ids=["s1:2:2"])]
        for index, value in enumerate(invalid):
            owner = FakeOwner(self.root / str(index))
            adapter = FakeAdapter([value])
            with self.subTest(index=index), self.assertRaises(AIAdapterError):
                await run_grounded_model(owner, adapter, self.handoff)
            self.assertEqual(len(adapter.calls), 1)
            self.assertEqual(owner.queries, [])
            self.assertTrue((owner.directory / "evidence-model-00.json").exists())

    async def test_six_queries_force_answer_with_no_extra_query(self):
        response = {**evidence(), "evidence_ids": [], "citations": [], "items": []}
        owner = FakeOwner(self.root / "run", [response] * MAX_READS)
        adapter = FakeAdapter([step("search", query="condition")] * MAX_READS +
                              [step("answer", content="근거를 확인하지 못했습니다.")])
        result, _ = await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(len(owner.queries), MAX_READS)
        self.assertEqual(len(adapter.calls), MAX_READS + 1)
        self.assertEqual(adapter.calls[-1]["schema"]["properties"]["action"]["enum"], ["answer"])
        self.assertIn("next step must be answer", adapter.calls[-1]["prompt"])
        self.assertEqual(result["value"]["citations"], [])

    async def test_seventh_query_is_rejected_and_never_sent_to_server(self):
        response = {**evidence(), "evidence_ids": [], "citations": [], "items": []}
        owner = FakeOwner(self.root / "run", [response] * MAX_READS)
        adapter = FakeAdapter([step("search", query="condition")] * (MAX_READS + 1))
        with self.assertRaises(AIAdapterError):
            await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(len(owner.queries), MAX_READS)
        self.assertEqual(len(adapter.calls), MAX_READS + 1)

    async def test_v5_never_uses_native_session_resume(self):
        owner = FakeOwner(self.root / "run", [evidence()])
        answer = step("answer", content="확인 [[s1:2:2]]", evidence_ids=["s1:2:2"])
        adapter = FakeAdapter([step("read", material_id="d1"), answer])
        await run_grounded_model(owner, adapter, self.handoff)
        self.assertFalse(adapter.persist_session)
        self.assertTrue(all(call["persist_session"] is False for call in adapter.calls))
        self.assertTrue(all("session_id" not in call["options"] for call in adapter.calls))
        self.assertNotEqual(adapter.calls[0]["directory"], adapter.calls[1]["directory"])

    async def test_question_execution_dispatches_v5_without_legacy_session_lookup(self):
        fake = FakeOwner(self.root / "actual-route", [evidence()])
        owner = _QuestionExecution(None, base="http://127.0.0.1:8766", tenant="team", directory=fake.directory,
            profile="default", on_event=None, cancel_event=asyncio.Event(), poll_seconds=1, heartbeat_seconds=60)
        class ForbiddenSessions:
            def lookup(self, *args, **kwargs):
                raise AssertionError("v5 must not resume an old native session")
        owner.sessions = ForbiddenSessions()
        owner.guarded_model, owner.query_evidence = fake.guarded_model, fake.query_evidence
        adapter = FakeAdapter([step("read", material_id="d1"),
            step("answer", content="확인 [[s1:2:2]]", evidence_ids=["s1:2:2"])])
        result, prompt = await owner.run_model(adapter, self.handoff, "LEGACY_FULL_PROMPT_SENTINEL", {}, record_for(self.handoff))
        self.assertEqual(result["evidence_ids"], ["s1:2:2"])
        self.assertNotIn("LEGACY_FULL_PROMPT_SENTINEL", prompt)
        self.assertFalse(adapter.persist_session)
        self.assertEqual(len(adapter.calls), 2)

    async def test_dialogue_is_fetched_explicitly_and_does_not_create_factual_citations(self):
        dialogue = {"kind": "question_evidence", "action": "dialogue", "items": [
            {"role": "assistant", "content": "OLD_ASSISTANT_UNVERIFIED_STATEMENT"}],
            "evidence_ids": [], "citations": [], "scope": {"purpose": "dialogue_context_only"},
            "complete": True, "truncated": False, "skipped": [], "next_offset": None}
        owner = FakeOwner(self.root / "dialogue", [dialogue, evidence()])
        answer = step("answer", content="현재 근거로 확인했습니다. [[s1:2:2]]", evidence_ids=["s1:2:2"])
        adapter = FakeAdapter([step("dialogue", offset=0, limit=2), step("read", material_id="d1"),
            answer])
        result, _ = await run_grounded_model(owner, adapter, self.handoff)
        self.assertNotIn("OLD_ASSISTANT_UNVERIFIED_STATEMENT", adapter.calls[0]["prompt"])
        self.assertIn("OLD_ASSISTANT_UNVERIFIED_STATEMENT", adapter.calls[1]["prompt"])
        self.assertEqual(len(result["value"]["citations"]), 1)
        self.assertEqual([q["action"] for q in owner.queries], ["dialogue", "read"])

    async def test_cancel_before_start_and_between_steps_stops_without_extra_calls(self):
        first = FakeOwner(self.root / "first")
        first.cancelled = True
        adapter = FakeAdapter([])
        with self.assertRaises(QuestionClientError) as caught:
            await run_grounded_model(first, adapter, self.handoff)
        self.assertEqual(caught.exception.code, "question_cancelled")
        self.assertEqual(adapter.calls, [])
        second = FakeOwner(self.root / "second", [evidence()], cancel_after_query=True)
        adapter = FakeAdapter([step("read", material_id="d1")])
        with self.assertRaises(QuestionClientError):
            await run_grounded_model(second, adapter, self.handoff)
        self.assertEqual(len(adapter.calls), 1)
        self.assertEqual(len(second.queries), 1)

    async def test_model_and_query_failures_do_not_trigger_automatic_model_retry(self):
        owner = FakeOwner(self.root / "model")
        adapter = FakeAdapter([step("answer", content="unused")], fail_at=1)
        with self.assertRaises(AIAdapterError) as caught:
            await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(caught.exception.code, "ai_timeout")
        self.assertEqual(len(adapter.calls), 1)
        self.assertEqual(owner.queries, [])
        self.assertTrue((owner.directory / "evidence-step-00/execution.json").exists())
        owner = FakeOwner(self.root / "query", fail_query=QuestionClientError("conflict"))
        adapter = FakeAdapter([step("read", material_id="d1")])
        with self.assertRaises(QuestionClientError):
            await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(len(adapter.calls), 1)
        self.assertTrue((owner.directory / "evidence-model-00.json").exists())

    async def test_context_byte_limit_rejects_before_first_and_next_model_call(self):
        self.handoff["question"] = "한" * MAX_CONTEXT_BYTES
        owner, adapter = FakeOwner(self.root / "too-big"), FakeAdapter([])
        with self.assertRaises(AIAdapterError) as caught:
            await run_grounded_model(owner, adapter, self.handoff)
        self.assertEqual(caught.exception.code, "ai_input_limit")
        self.assertEqual(adapter.calls, [])
        small = handoff_fixture()
        fixed = len(grounding_prompt(small, []).encode()) - len(small["question"].encode())
        small["question"] = "x" * (MAX_CONTEXT_BYTES - fixed - 1024)
        response = evidence(quote="retrieved " * 512)
        owner, adapter = FakeOwner(self.root / "next", [response]), FakeAdapter([step("read", material_id="d1")])
        with self.assertRaises(AIAdapterError) as caught:
            await run_grounded_model(owner, adapter, small)
        self.assertEqual(caught.exception.code, "ai_input_limit")
        self.assertEqual(len(adapter.calls), 1)
        self.assertEqual(len(owner.queries), 1)

    async def test_v5_answer_schema_keeps_web_and_review_distinct_and_validates_prompt_hash(self):
        self.handoff["basis"]["web"] = {"status": "complete", "sources": []}
        schema = question_answer_schema(self.handoff)
        web = {"kind": "web", "url": "https://example.org/a", "title": "A", "content_sha256": "a" * 64,
               "retrieved_at": "2026-11-06T00:00:00Z", "quote": "Reported capability."}
        review = {"kind": "review", "ledger": "relation", "document": "a.md", "state_revision": "a" * 64,
                  "event_id": "1" * 32}
        self.assertTrue(Draft202012Validator(schema).is_valid({"content": "문맥", "citations": [web, review]}))
        self.assertFalse(Draft202012Validator(schema).is_valid({"content": "문맥", "citations": [{**review, "ledger": "invented"}]}))
        value = handoff_fixture()
        self.assertEqual(assemble_question(value, record_for(value)), grounding_prompt(value, []))
        changed = deepcopy(value)
        changed["question"] = "changed"
        with self.assertRaises(AnalysisClientError):
            assemble_question(changed, record_for(value))
        owner, adapter = FakeOwner(self.root / "hash"), FakeAdapter([step("answer", content="확인 불가")])
        result, prompt = await run_grounded_model(owner, adapter, value)
        result["execution"]["prompt_sha256"] = "0" * 64
        with self.assertRaises(AnalysisClientError):
            answer_payload(result, handoff=value, prompt=prompt)


class FakeResponse:
    def __init__(self, status, value):
        self.status_code, self.value = status, value
        self.content = canonical_json_bytes(value)

    def json(self):
        return deepcopy(self.value)


class FakeHttp:
    def __init__(self, handler):
        self.handler, self.calls = handler, []

    async def request(self, method, path, *, json=None):
        self.calls.append({"method": method, "path": path, "body": deepcopy(json)})
        return self.handler(method, path, json)


class EvidenceTransportTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name).resolve()
        self.initial = {"state_revision": "a" * 64, "lease_status": "active",
            "runtime": {"status": "running", "run_id": "2" * 32},
            "access": {"user_id": "alice", "tenant": "team", "profile_id": "default", "domain": None, "viewpoint": None}}

    def owner(self, http):
        result = _QuestionExecution(http, base="http://127.0.0.1:8766", tenant="team", directory=self.directory,
            profile="default", on_event=None, cancel_event=asyncio.Event(), poll_seconds=1, heartbeat_seconds=60)
        result.question_run_id, result.run_id, result.state = "1" * 32, "2" * 32, deepcopy(self.initial)
        return result

    def response(self, body, **changes):
        payload = {key: value for key, value in body.items() if key != "profile"}
        data = {**deepcopy(self.initial), "record": {"requests": {body["request_id"]: canonical_json_hash(payload)}},
                "evidence_run_id": body["run_id"],
                "evidence": evidence(), "evidence_sha256": canonical_json_hash(evidence())}
        data.update(changes)
        return FakeResponse(200, {"data": data})

    async def test_post_profile_is_body_only_and_exact_intent_precedes_send(self):
        def handler(method, path, body):
            self.assertEqual(method, "POST")
            self.assertNotIn("?", path)
            self.assertEqual(body["profile"], "default")
            intent = json.loads((self.directory / f"evidence-request-{body['request_id']}.json").read_bytes())
            self.assertEqual(intent, {key: value for key, value in body.items() if key != "profile"})
            return self.response(body)
        http = FakeHttp(handler)
        value = await self.owner(http).query_evidence({"action": "read", "material_id": "d1"})
        self.assertEqual(value, evidence())
        self.assertEqual(len(http.calls), 1)
        self.assertEqual(len(list(self.directory.glob("evidence-response-*.json"))), 1)

    async def test_lost_post_response_uses_exact_receipt_get_without_resending(self):
        posted = []
        def handler(method, path, body):
            if method == "POST":
                posted.append(deepcopy(body))
                raise OSError("simulated lost response")
            self.assertIn("/evidence/" + posted[0]["request_id"], path)
            self.assertTrue(path.endswith("?profile=default"))
            self.assertIsNone(body)
            return self.response(posted[0])
        http = FakeHttp(handler)
        value = await self.owner(http).query_evidence({"action": "search", "query": "key"})
        self.assertEqual(value, evidence())
        self.assertEqual([call["method"] for call in http.calls], ["POST", "GET"])

    async def test_different_request_fingerprint_and_response_hash_are_rejected(self):
        for index, corruption in enumerate(("fingerprint", "response", "run")):
            directory = self.directory / str(index)
            directory.mkdir()
            def handler(method, path, body):
                result = self.response(body)
                if corruption == "fingerprint":
                    result.value["data"]["record"]["requests"][body["request_id"]] = "0" * 64
                elif corruption == "response":
                    result.value["data"]["evidence_sha256"] = "0" * 64
                else:
                    result.value["data"]["evidence_run_id"] = "9" * 32
                return result
            http = FakeHttp(handler)
            owner = self.owner(http)
            owner.directory = directory
            with self.subTest(corruption=corruption):
                with self.assertRaises(QuestionClientError) as caught:
                    await owner.query_evidence({"action": "read", "material_id": "d1"})
                self.assertEqual(caught.exception.code, "question_evidence_mismatch")
                self.assertEqual(len(http.calls), 1)

    async def test_failed_receipt_recovery_preserves_original_error_without_retry(self):
        def handler(method, path, body):
            if method == "POST":
                return FakeResponse(400, {"error": {"code": "personal_limit"}})
            return FakeResponse(404, {"error": {"code": "not_found"}})
        http = FakeHttp(handler)
        with self.assertRaises(QuestionClientError) as caught:
            await self.owner(http).query_evidence({"action": "read", "material_id": "d1"})
        self.assertEqual(caught.exception.code, "personal_limit")
        self.assertEqual([call["method"] for call in http.calls], ["POST", "GET"])

    async def test_remote_cancel_or_changed_profile_does_not_accept_evidence(self):
        for index, change in enumerate(("cancel", "profile")):
            directory = self.directory / str(index)
            directory.mkdir()
            def handler(method, path, body):
                result = self.response(body)
                if change == "cancel":
                    result.value["data"]["runtime"]["status"] = "cancelled"
                else:
                    result.value["data"]["access"]["profile_id"] = "other"
                return result
            http = FakeHttp(handler)
            owner = self.owner(http)
            owner.directory = directory
            with self.subTest(change=change):
                with self.assertRaises(QuestionClientError) as caught:
                    await owner.query_evidence({"action": "read", "material_id": "d1"})
                self.assertEqual(caught.exception.code, "question_cancelled" if change == "cancel" else "question_profile_changed")
                self.assertFalse(list(directory.glob("evidence-response-*.json")))


if __name__ == "__main__":
    unittest.main()
