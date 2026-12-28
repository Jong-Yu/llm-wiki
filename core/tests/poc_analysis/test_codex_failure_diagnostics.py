"""A failed CLI keeps useful fixed observations, never provider error text."""
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from core.client.ai.codex import CodexAdapter
from core.client.ai.codex_diagnostics import failure_observation
from core.client.ai.contracts import AIAdapterError
from core.common.json_codec import canonical_json_bytes
from tools import question_cli

SCHEMA = {"type": "object", "properties": {"answer": {"type": "string"}},
          "required": ["answer"], "additionalProperties": False}
SECRET = "sk-private-example-only"


def events(*items):
    return b"\n".join(json.dumps(item).encode() for item in items)


class FailureObservationTests(unittest.TestCase):
    def test_error_labels_and_status_without_error_text_or_identifiers(self):
        raw = events({"type": "error", "message":
            "stream disconnected before completion: unexpected status 503; " + SECRET},
            {"type": "turn.failed", "error": {"code": "invalid_json_schema", "message":
                "Invalid schema for response_format; https://private.invalid/" + SECRET}})
        value = failure_observation(raw, b"Authorization: Bearer " + SECRET.encode())
        self.assertEqual(value["error_count"], 2)
        self.assertEqual(value["errors"][0]["http_statuses"], [503])
        self.assertIn("stream_disconnected", value["errors"][0]["signals"])
        self.assertIn("invalid_schema", value["errors"][1]["signals"])
        self.assertEqual(value["errors"][1]["provider_code"], "invalid_json_schema")
        self.assertNotIn(SECRET, json.dumps(value))
        self.assertNotIn("private.invalid", json.dumps(value))
        self.assertFalse(value["raw_error_text_stored"])

    def test_unknown_and_malformed_events_do_not_mask_original_failure(self):
        raw = b"\xff\nnull\n[]\n" + events({"type": []}, {"type": "error", "message": "\ud800",
                "code": SECRET}, {"type": SECRET})
        value = failure_observation(raw, b"")
        self.assertEqual(value["invalid_lines"], 5)
        self.assertEqual(value["errors"][0]["signals"], ["unclassified"])
        self.assertIsNone(value["errors"][0]["provider_code"])
        self.assertNotIn(SECRET, json.dumps(value))
        self.assertEqual(value["usage_reports"], [])

    def test_bounded_errors_and_usage_only_when_provider_reports_counts(self):
        raw = events(*([{"type": "error", "message": "rate limit exceeded"}] * 20),
            {"type": "turn.failed", "error": {"message": "failed"},
             "usage": {"input_tokens": 9, "output_tokens": 2, "cached_input_tokens": True,
                       "other": SECRET}})
        value = failure_observation(raw, b"")
        self.assertEqual(value["error_count"], 21)
        self.assertEqual(len(value["errors"]), 16)
        self.assertTrue(value["truncated"])
        self.assertEqual(value["usage_reports"], [{"event": "turn.failed", "origin": "provider_reported",
                                                  "tokens": {"input_tokens": 9, "output_tokens": 2}}])

    def test_agent_message_text_never_classifies_the_failure(self):
        value = failure_observation(events({"type": "item.completed", "item": {
            "type": "agent_message", "text": "Authentication error " + SECRET}}), b"")
        self.assertEqual(value["errors"], [])
        self.assertNotIn(SECRET, json.dumps(value))


class FailedAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def invoke(self, root, *, returncode=1, session_id=None, raw=None, result=b""):
        raw = raw if raw is not None else events(
            {"type": "error", "message": "stream disconnected before completion " + SECRET},
            {"type": "turn.failed", "error": {"message": "request timeout"},
             "usage": {"input_tokens": 11, "output_tokens": 3}})
        async def execute(arguments, **kwargs):
            self.assertEqual(kwargs["prompt"], b"unaltered input")
            Path(kwargs["result_path"]).write_bytes(result)
            return returncode, raw, b"Bearer " + SECRET.encode()
        adapter = CodexAdapter()
        adapter._capabilities = (["codex"], "isolated-fixture")
        directory = Path(root).resolve() / "invocation"
        with patch("core.client.ai.codex._execute", execute):
            try:
                output = await adapter.run(prompt="unaltered input", schema=SCHEMA,
                                           directory=directory, session_id=session_id)
            except AIAdapterError as error:
                output = error.code
        receipt = json.loads((directory / "execution.json").read_text())
        self.assertEqual(receipt["prompt_sha256"], sha256(b"unaltered input").hexdigest())
        self.assertEqual((directory / "source-schema.json").read_bytes(), canonical_json_bytes(SCHEMA))
        self.assertEqual((directory / "result.json").read_bytes(), result)
        self.assertNotIn(SECRET, json.dumps(receipt))
        return output, receipt

    async def test_nonzero_exit_preserves_failure_receipt_and_reported_usage(self):
        with TemporaryDirectory() as root:
            output, receipt = await self.invoke(root)
        self.assertEqual(output, "ai_login_or_execution_failed")
        self.assertEqual(receipt["returncode"], 1)
        self.assertEqual(receipt["status"], "failed")
        self.assertEqual(receipt["failure_observation"]["error_count"], 2)
        self.assertEqual(receipt["token_usage"]["reports"][0]["tokens"],
                         {"input_tokens": 11, "output_tokens": 3})

    async def test_usage_limits_are_distinguished_on_both_exit_paths(self):
        limits = ({"code": "usage_limit_reached", "message": "failed"}, {"code": "rate_limit_exceeded"},
                  {"message": "You've hit your usage limit. Try again later."},
                  {"message": "exceeded retry limit, last status: 429 Too Many Requests"})
        for returncode in (0, 1):
            for error in limits:
                with self.subTest(returncode=returncode, error=error), TemporaryDirectory() as root:
                    output, receipt = await self.invoke(root, returncode=returncode,
                                                        raw=events({"type": "turn.failed", "error": error}))
                    self.assertEqual((output, receipt["error_code"]), ("ai_rate_limited", "ai_rate_limited"))
        # 한도 때문에 다시 시도하다가 다른 이유로 끝난 실패는 한도로 보지 않는다.
        raw = events({"type": "error", "message": "Reconnecting... 1/5 (last status: 429 Too Many Requests)"},
                     {"type": "turn.failed", "error": {"message": "request timeout"}})
        for returncode, code in ((0, "ai_execution_failed"), (1, "ai_login_or_execution_failed")):
            with self.subTest(returncode=returncode), TemporaryDirectory() as root:
                self.assertEqual((await self.invoke(root, returncode=returncode, raw=raw))[0], code)

    async def test_zero_exit_error_event_still_rejects_output(self):
        with TemporaryDirectory() as root:
            output, receipt = await self.invoke(root, returncode=0, result=b'{"answer":"not accepted"}')
        self.assertEqual(output, "ai_execution_failed")
        self.assertEqual(receipt["failure_observation"]["error_count"], 2)
        self.assertEqual(receipt["status"], "failed")

    async def test_failure_session_usage_is_not_miscounted_as_incremental(self):
        with TemporaryDirectory() as root:
            _, receipt = await self.invoke(root, session_id=str(uuid4()))
        self.assertNotIn("token_usage", receipt)
        self.assertEqual(receipt["failure_observation"]["usage_reports"][0]["tokens"]["input_tokens"], 11)

    async def test_success_contract_and_usage_unchanged(self):
        with TemporaryDirectory() as root:
            output, receipt = await self.invoke(root, returncode=0,
                raw=events({"type": "turn.completed", "usage": {"input_tokens": 7, "output_tokens": 1}}),
                result=b'{"answer":"accepted"}')
        self.assertEqual(output["value"], {"answer": "accepted"})
        self.assertEqual(receipt["status"], "completed")
        self.assertNotIn("failure_observation", receipt)
        self.assertEqual(receipt["token_usage"]["reports"][0]["tokens"],
                         {"input_tokens": 7, "output_tokens": 1})

    async def test_input_over_codex_character_limit_stops_before_calling_the_cli(self):
        from core.client.ai.codex import MAX_INPUT_CHARS
        async def execute(arguments, **kwargs):
            raise TimeoutError()
        adapter = CodexAdapter()
        adapter._capabilities = (["codex"], "isolated-fixture")
        with TemporaryDirectory() as root, patch("core.client.ai.codex._execute", execute), \
                patch("core.client.ai.codex.is_windows", return_value=False):
            # 한글 한 글자는 3바이트라 바이트 한도(32 MiB) 안에서도 Codex 문자 한도를 넘을 수 있다.
            with self.assertRaises(AIAdapterError) as at_limit:
                await adapter.run(prompt="가" * MAX_INPUT_CHARS, schema=SCHEMA,
                                  directory=Path(root).resolve() / "fits")
            with self.assertRaises(AIAdapterError) as over:
                await adapter.run(prompt="가" * (MAX_INPUT_CHARS + 1), schema=SCHEMA,
                                  directory=Path(root).resolve() / "over")
            self.assertFalse((Path(root) / "over").exists())
        # 한도와 같은 길이는 크기 검사를 통과해 다음 단계(실행 준비 확인)로 간다.
        self.assertNotEqual(at_limit.exception.code, "ai_input_limit")
        self.assertEqual(over.exception.code, "ai_input_limit")

    async def test_question_runs_without_a_time_limit_and_other_limits_stay_checked(self):
        seen = []

        async def execute(arguments, **kwargs):
            seen.append(kwargs["timeout"])
            raise TimeoutError(SECRET)
        with TemporaryDirectory() as root, patch("core.client.ai.codex._execute", execute):
            for name, limit in (("none", None), ("minute", 60)):
                adapter = CodexAdapter(timeout_seconds=limit)
                adapter._capabilities = (["codex"], "isolated-fixture")
                with self.assertRaises(AIAdapterError):
                    await adapter.run(prompt="unaltered", schema=SCHEMA, directory=Path(root).resolve() / name)
        self.assertEqual(seen, [None, 60])
        for limit in (0, -1, float("inf"), True, "60"):
            with self.assertRaises(AIAdapterError):
                CodexAdapter(timeout_seconds=limit)
        with patch("tools.question_cli.execute", new_callable=Mock) as run, patch("tools.question_cli.read_token", return_value="fixture"), \
                patch("tools.question_cli.asyncio.run", return_value={"ok": True, "status": "complete"}), \
                patch("tools.question_cli.emit"):
            question_cli.main(["--server", "http://127.0.0.1:1", "--tenant", "test", "--token-file", "token",
                               "--work-dir", "work", "--question-run-id", "0" * 32, "--run-ai"])
        self.assertIsNone(run.call_args.args[0].ai_timeout)

    async def test_timeout_without_returned_stream_preserves_timeout_and_unknown_usage(self):
        async def execute(arguments, **kwargs):
            raise TimeoutError(SECRET)
        adapter = CodexAdapter()
        adapter._capabilities = (["codex"], "isolated-fixture")
        with TemporaryDirectory() as root, patch("core.client.ai.codex._execute", execute):
            directory = Path(root).resolve() / "timeout"
            with self.assertRaises(AIAdapterError) as caught:
                await adapter.run(prompt="unaltered", schema=SCHEMA, directory=directory)
            receipt = json.loads((directory / "execution.json").read_text())
        self.assertEqual(caught.exception.code, "ai_timeout")
        self.assertEqual(receipt["error_code"], "ai_timeout")
        self.assertNotIn("failure_observation", receipt)
        self.assertNotIn("token_usage", receipt)
        self.assertNotIn(SECRET, json.dumps(receipt))


class StrictSchemaTests(unittest.TestCase):
    def test_unique_items_is_left_to_the_original_schema(self):
        from core.client.ai.codex import _strict_schema
        original = {"type": "object", "properties": {"ids": {"type": "array", "uniqueItems": True,
                    "items": {"type": "string"}}}, "required": ["ids"], "additionalProperties": False}
        strict = _strict_schema(original)
        self.assertNotIn("uniqueItems", strict["properties"]["ids"])
        self.assertTrue(original["properties"]["ids"]["uniqueItems"])


if __name__ == "__main__":
    unittest.main()
