"""공개 웹 조회 경계·실제 읽은 텍스트·기본 도구 차단을 격리 자료로 검사한다."""

import asyncio
from contextlib import redirect_stdout
from email.message import Message
from hashlib import sha256
from http.client import HTTPResponse
import json
from io import BytesIO, StringIO
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import AsyncMock, Mock, patch

from core.client.ai.codex import CodexAdapter, _events
from core.client.ai.claude import ClaudeAdapter, _Events
from core.client.ai.contracts import AIAdapterError
from core.client.web_research import (
    MAX_CONTENT, MAX_PAGE_BYTES, UNKNOWN_QUESTION_QUERY, PageReadError, _PinnedConnection, _public_addresses, _text,
    public_url, read_page, research,
)


def codex_events(item_type="web_search"):
    return b"\n".join(json.dumps(event).encode() for event in [
        {"type": "item.started", "item": {"type": item_type}},
        {"type": "item.completed", "item": {"type": item_type, "status": "completed", "query": "public query"}},
        {"type": "turn.completed"}])


class WebEventTests(unittest.IsolatedAsyncioTestCase):
    def test_codex_web_search_requires_opt_in_and_still_blocks_other_tools(self):
        with self.assertRaises(AIAdapterError):
            _events(codex_events(), [])
        trace, _ = _events(codex_events(), [], web_search=True)
        self.assertEqual(sum(bool(item.get("web_search_completed")) for item in trace), 1)
        self.assertEqual(trace[1]["web_search_queries"], ["public query"])
        self.assertTrue(trace[1]["web_search_queries_complete"])
        with self.assertRaises(AIAdapterError):
            _events(codex_events("command_execution"), [], web_search=True)

    def test_claude_web_result_requires_matching_search_and_opt_in(self):
        search = json.dumps({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "search-1", "name": "WebSearch", "input": {"query": "public topic"}}]}})
        result = json.dumps({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "search-1", "content": "public results"}]}})
        with self.assertRaises(AIAdapterError):
            _Events()(search, lambda _: None)
        events = _Events(web_search=True)
        events(search, lambda _: None)
        self.assertFalse(events.web_completed_ids)
        events(result, lambda _: None)
        self.assertEqual(events.web_completed_ids, {"search-1"})
        self.assertEqual(events.web_queries, ["public topic"])
        with self.assertRaises(AIAdapterError):
            _Events(web_search=True)(result, lambda _: None)
        with self.assertRaises(AIAdapterError):
            _Events(web_search=True)(search.replace('"WebSearch"', '"WebFetch"'), lambda _: None)

    async def test_codex_flags_and_completed_search_requirement(self):
        calls = []
        async def execute(arguments, **kwargs):
            calls.append(arguments)
            Path(kwargs["result_path"]).write_text('{"urls":[]}', encoding="utf-8")
            return 0, codex_events() if len(calls) == 1 else b'{"type":"turn.completed"}', b""
        adapter = CodexAdapter()
        adapter._capabilities = (["codex"], "isolated-fixture")
        schema = {"type": "object", "properties": {"urls": {"type": "array", "items": {"type": "string"}}},
            "required": ["urls"], "additionalProperties": False}
        with TemporaryDirectory() as root, patch("core.client.ai.codex._execute", execute):
            first = await adapter.run(prompt="public query", schema=schema, directory=Path(root).resolve()/"first", web_search=True)
            self.assertEqual(first["execution"]["web_search_completed"], 1)
            self.assertEqual(first["execution"]["web_search_queries"], ["public query"])
            self.assertTrue(first["execution"]["web_search_queries_complete"])
            self.assertIn('web_search="live"', calls[0])
            self.assertIn("shell_tool", calls[0])
            self.assertIn("--ephemeral", calls[0])
            with self.assertRaises(AIAdapterError) as caught:
                await adapter.run(prompt="public query", schema=schema, directory=Path(root).resolve()/"second", web_search=True)
            self.assertEqual(caught.exception.code, "ai_web_search_not_used")

    async def test_search_cannot_resume_a_conversation(self):
        for adapter in (CodexAdapter(), ClaudeAdapter()):
            adapter.persist_session = True
            with self.assertRaises(AIAdapterError) as caught:
                await adapter.run(prompt="public", schema={}, directory="unused", web_search=True)
            self.assertEqual(caught.exception.code, "ai_invalid_input")

    async def test_claude_flags_keep_only_websearch_and_require_a_successful_tool_result(self):
        calls = []
        async def execute(arguments, **kwargs):
            calls.append(arguments)
            events = [
                {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "s1", "name": "WebSearch", "input": {"query": "public"}}]}},
                {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "s1", "content": "result"}]}},
                {"type": "result", "subtype": "success", "is_error": False, "structured_output": {"urls": []}},
            ]
            for event in events if len(calls) == 1 else events[-1:]:
                kwargs["event_parser"](json.dumps(event), kwargs["on_event"])
            return 0, b"", b""
        adapter = ClaudeAdapter()
        adapter._capabilities = (["claude"], "isolated-fixture")
        schema = {"type": "object", "properties": {"urls": {"type": "array", "items": {"type": "string"}}},
            "required": ["urls"], "additionalProperties": False}
        with TemporaryDirectory() as root, patch("core.client.ai.claude._execute", execute):
            first = await adapter.run(prompt="public", schema=schema, directory=Path(root).resolve()/"first", web_search=True)
            self.assertEqual(first["execution"]["web_search_completed"], 1)
            self.assertEqual(first["execution"]["web_search_queries"], ["public"])
            self.assertTrue(first["execution"]["web_search_queries_complete"])
            self.assertEqual(calls[0][calls[0].index("--tools") + 1], "WebSearch")
            self.assertEqual(calls[0][calls[0].index("--allowedTools") + 1], "WebSearch")
            self.assertIn("mcp__*", calls[0])
            self.assertIn("--no-session-persistence", calls[0])
            with self.assertRaises(AIAdapterError) as caught:
                await adapter.run(prompt="public", schema=schema, directory=Path(root).resolve()/"second", web_search=True)
            self.assertEqual(caught.exception.code, "ai_web_search_not_used")

    def test_codex_keeps_all_action_queries_and_marks_unknown_inputs(self):
        items = [
            {"action": {"type": "search", "query": "first", "queries": ["first", "second"]}},
            {"action": {"type": "search", "queries": ["third", "x" * 201]}},
            {"action": {"type": "search"}},
        ]
        raw = b"\n".join(json.dumps(event).encode() for event in [
            *({"type": "item.completed", "item": {"type": "web_search", **item}} for item in items),
            {"type": "turn.completed"},
        ])
        trace, _ = _events(raw, [], web_search=True)
        self.assertEqual(trace[0]["web_search_queries"], ["first", "second"])
        self.assertEqual(trace[1]["web_search_queries"], ["third", "x" * 201])
        self.assertFalse(trace[2]["web_search_queries_complete"])

    def test_claude_records_only_completed_queries_and_keeps_multiple_searches(self):
        events = _Events(web_search=True)
        for tool_id, query in (("first", "one"), ("second", "two"), ("unfinished", "three")):
            events(json.dumps({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": tool_id, "name": "WebSearch", "input": {"query": query}}]}}), lambda _: None)
        for tool_id in ("second", "first"):
            events(json.dumps({"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": tool_id, "content": "results"}]}}), lambda _: None)
        self.assertEqual(events.web_queries, ["two", "one"])
        self.assertTrue(events.web_queries_complete)


class PublicReadTests(unittest.TestCase):
    def test_url_rejects_credentials_ips_local_names_ports_and_controls(self):
        for url in ("file:///etc/passwd", "https://127.0.0.1/", "http://[::1]/", "http://localhost/",
                "https://public.example:444/", "https://user:pass@public.example/", "https://a.local/",
                "https://public.example/\nsecret", "https://public.example\\@127.0.0.1/"):
            with self.subTest(url=url), self.assertRaises(PageReadError):
                public_url(url)
        self.assertEqual(public_url("https://PUBLIC.EXAMPLE/path#fragment"), "https://public.example/path")

    def test_dns_rejects_any_private_or_mixed_address(self):
        for addresses in (["127.0.0.1"], ["10.0.0.1"], ["169.254.169.254"], ["::1"], ["8.8.8.8", "192.168.0.1"]):
            rows = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443)) for address in addresses]
            with self.subTest(addresses=addresses), patch("socket.getaddrinfo", return_value=rows), self.assertRaises(PageReadError):
                _public_addresses("public.example", 443)
        rows = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))]
        with patch("socket.getaddrinfo", return_value=rows):
            self.assertEqual(_public_addresses("public.example", 443), ["8.8.8.8"])

    def test_tls_connects_to_the_checked_ip_and_verifies_the_original_host(self):
        connection = _PinnedConnection("public.example", 443, ["8.8.8.8"], secure=True, timeout=5)
        with patch("socket.create_connection") as connect, patch("ssl.create_default_context") as context:
            connection.connect()
        connect.assert_called_once_with(("8.8.8.8", 443), 5)
        context.return_value.wrap_socket.assert_called_once_with(connect.return_value, server_hostname="public.example")

    def test_html_discards_executable_and_hidden_text_preserves_original_excerpt(self):
        raw = b'<title> Public &amp; title </title><script>steal()</script><style>bad</style><p>First <b>sentence</b>.</p><div hidden>secret<br>also hidden</div><input hidden><p>Second sentence.</p>'
        title, content, truncated = _text(raw, "text/html", "utf-8", "public.example")
        self.assertEqual(title, "Public & title")
        self.assertEqual(content, "First sentence.\nSecond sentence.")
        self.assertFalse(truncated)

    def test_adjacent_table_cells_are_separate_but_inline_text_stays_together(self):
        raw = ("<table><tr><th>수량</th><th>단가</th></tr>"
               "<tr><td>10</td><td>500원</td></tr></table><p><b>10</b>원</p>")
        _, content, _ = _text(raw.encode(), "text/html", "utf-8", "public.example")
        self.assertEqual(content, "수량 단가\n10 500원\n10원")

    def test_html_preserves_trailing_text_with_an_ampersand(self):
        raw = "<p>알림</p>AT&T".encode()
        _, content, truncated = _text(raw, "text/html", "utf-8", "public.example")
        self.assertEqual(content, "알림\nAT&T")
        self.assertFalse(truncated)

    def fake_connection(self, responses):
        owner = self
        class Connection:
            def __init__(self, host, port, addresses, **kwargs):
                owner.connections.append((host, port, addresses, kwargs))
                self.response = responses.pop(0)
                self.sock = None
            def request(self, method, path, headers):
                owner.requests.append((method, path, headers))
            def getresponse(self):
                return self.response
            def close(self):
                pass
        return Connection

    def response(self, body=b"plain public text", status=200, **headers):
        class Response:
            length = None

            def __init__(self):
                self.status, self.body = status, body
                self.headers = Message()
                self.headers["Content-Type"] = headers.pop("content_type", "text/plain; charset=utf-8")
                for key, value in headers.items():
                    self.headers[key] = value
            def getheader(self, name, default=None):
                return self.headers.get(name, default)
            def read1(self, size):
                block, self.body = self.body[:size], self.body[size:]
                return block
        return Response()

    def setUp(self):
        self.connections, self.requests = [], []

    def test_reads_pinned_dns_address_and_records_text_hash(self):
        connection = self.fake_connection([self.response()])
        with patch("core.client.web_research._public_addresses", return_value=["8.8.8.8"]) as resolve, patch(
                "core.client.web_research._PinnedConnection", connection):
            source, truncated = read_page("https://public.example/article")
        resolve.assert_called_once_with("public.example", 443)
        self.assertEqual(self.connections[0][2], ["8.8.8.8"])
        self.assertEqual(source["content_sha256"], sha256(b"plain public text").hexdigest())
        self.assertTrue(source["retrieved_at"].endswith("+00:00"))
        self.assertFalse(truncated)
        self.assertNotIn("Authorization", self.requests[0][2])
        self.assertNotIn("Cookie", self.requests[0][2])

    def test_redirect_to_private_url_is_rejected_before_connecting(self):
        connection = self.fake_connection([self.response(status=302, Location="http://127.0.0.1/private")])
        with patch("core.client.web_research._public_addresses", return_value=["8.8.8.8"]), patch(
                "core.client.web_research._PinnedConnection", connection), self.assertRaises(PageReadError):
            read_page("https://public.example/article")
        self.assertEqual(len(self.connections), 1)

    def test_redirect_dns_is_rechecked_and_rebinding_cannot_change_pinned_ip(self):
        connection = self.fake_connection([self.response(status=302, Location="https://next.example/final"), self.response()])
        with patch("core.client.web_research._public_addresses", side_effect=[["8.8.8.8"], ["1.1.1.1"]]) as resolve, patch(
                "core.client.web_research._PinnedConnection", connection):
            source, _ = read_page("https://public.example/article")
        self.assertEqual(resolve.call_count, 2)
        self.assertEqual(self.connections[1][2], ["1.1.1.1"])
        self.assertEqual(source["url"], "https://next.example/final")

    def test_bounded_body_is_explicitly_partial_and_binary_is_refused(self):
        connection = self.fake_connection([self.response(body=b"a" * (MAX_PAGE_BYTES + 100))])
        with patch("core.client.web_research._public_addresses", return_value=["8.8.8.8"]), patch(
                "core.client.web_research._PinnedConnection", connection):
            source, truncated = read_page("https://public.example/article")
        self.assertEqual(len(source["content"]), MAX_CONTENT)
        self.assertTrue(truncated)
        connection = self.fake_connection([self.response(content_type="application/pdf")])
        with patch("core.client.web_research._public_addresses", return_value=["8.8.8.8"]), patch(
                "core.client.web_research._PinnedConnection", connection), self.assertRaises(PageReadError):
            read_page("https://public.example/file.pdf")


class ResearchTests(unittest.IsolatedAsyncioTestCase):
    def adapter(self, urls, completed=1):
        owner = self
        class Adapter:
            async def run(self, **kwargs):
                owner.invocation = kwargs
                return {"value": {"urls": urls}, "execution": {"web_search_completed": completed}}
        return Adapter()

    def reader(self, url):
        if "bad" in url:
            raise PageReadError("page_timeout")
        text = "An actual public statement."
        return {"url": url, "title": "Public source", "content": text,
            "content_sha256": sha256(text.encode()).hexdigest(), "retrieved_at": "2026-11-05T00:00:00+00:00"}, False

    async def test_only_public_query_goes_to_separate_search_and_actual_text_returns(self):
        result = await research("public topic", directory="unused", adapter=self.adapter(["https://public.example/a"]), reader=self.reader)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["sources"][0]["content"], "An actual public statement.")
        self.assertTrue(self.invocation["web_search"])
        self.assertTrue(self.invocation["prompt"].endswith('"public topic"'))
        self.assertNotIn("session_id", self.invocation)

    async def test_partial_failure_retains_read_source_and_warning(self):
        result = await research("public topic", directory="unused", adapter=self.adapter([
            "https://public.example/a", "https://bad.example/a"]), reader=self.reader)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(len(result["sources"]), 1)
        self.assertEqual(result["warnings"], ["page_timeout"])

    async def test_only_premature_http_eof_marks_retained_text_as_partial(self):
        body = "읽은 본문".encode()
        for length, status, warnings in ((1000, "partial", ["content_truncated"]),
                (len(body), "complete", []), (None, "complete", [])):
            header = b"" if length is None else f"Content-Length: {length}\r\n".encode()
            sock = Mock()
            sock.makefile.return_value = BytesIO(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n" + header + b"\r\n" + body)
            with self.subTest(length=length), HTTPResponse(sock) as response, patch(
                    "core.client.web_research._public_addresses", return_value=["8.8.8.8"]), patch(
                    "core.client.web_research._PinnedConnection") as connection:
                response.begin()
                connection.return_value.getresponse.return_value = response
                result = await research("public topic", directory="unused", adapter=self.adapter(["https://public.example/a"]))
                self.assertEqual(result["status"], status)
                self.assertEqual(result["warnings"], warnings)
                self.assertEqual(result["sources"][0]["content"], body.decode())

    async def test_no_search_event_and_no_results_are_different(self):
        result = await research("public topic", directory="unused", adapter=self.adapter([], completed=0), reader=self.reader)
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["warnings"], ["search_not_performed"])
        result = await research("public topic", directory="unused", adapter=self.adapter([]), reader=self.reader)
        self.assertEqual(result, {"query": "public topic", "status": "empty", "sources": [], "warnings": []})

    async def test_cancel_is_propagated_instead_of_becoming_empty_results(self):
        class Adapter:
            async def run(self, **kwargs):
                raise asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await research("public topic", directory="unused", adapter=Adapter())

    async def test_question_is_preserved_and_one_invocation_derives_query_and_searches(self):
        question = "질문 앞부분의 비교 조건을 보존합니다. " * 100 + "마지막 질문 조건"
        calls = []
        class Adapter:
            async def run(self, **kwargs):
                calls.append(kwargs)
                return {"value": {"query": "공개 검토 절차 비교", "urls": ["https://public.example/a"]},
                    "execution": {"web_search_completed": 1, "web_search_queries": ["공개 검토 절차 비교"],
                        "web_search_queries_complete": True}}
        result = await research(question=question, directory="unused", adapter=Adapter(), reader=self.reader)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["query"], "공개 검토 절차 비교")
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0]["prompt"].endswith(json.dumps(question, ensure_ascii=False)))
        self.assertTrue(calls[0]["web_search"])
        self.assertEqual(calls[0]["schema"]["properties"]["query"]["maxLength"], 200)
        self.assertEqual(set(calls[0]), {"prompt", "schema", "directory", "web_search"})

    async def test_question_search_does_not_record_model_query_as_used_without_search(self):
        class Adapter:
            async def run(self, **kwargs):
                return {"value": {"query": "공개 검토 절차", "urls": []}, "execution": {}}
        result = await research(question="비교해 주세요", directory="unused", adapter=Adapter())
        self.assertEqual(result["query"], UNKNOWN_QUESTION_QUERY)
        self.assertEqual(result["warnings"], ["search_not_performed", "search_query_unavailable"])

    async def test_question_search_uses_observed_query_and_preserves_sources_on_mismatch(self):
        async def execute(arguments, **kwargs):
            events = [
                {"type": "assistant", "message": {"content": [
                    {"type": "tool_use", "id": "search", "name": "WebSearch", "input": {"query": "실제 검색어"}}]}},
                {"type": "user", "message": {"content": [
                    {"type": "tool_result", "tool_use_id": "search", "content": "results"}]}},
                {"type": "result", "subtype": "success", "is_error": False,
                    "structured_output": {"query": "모델이 다르게 반환한 검색어", "urls": ["https://public.example/a"]}},
            ]
            for event in events:
                kwargs["event_parser"](json.dumps(event), kwargs["on_event"])
            return 0, b"", b""
        adapter = ClaudeAdapter()
        adapter._capabilities = (["claude"], "isolated-fixture")
        with TemporaryDirectory() as root, patch("core.client.ai.claude._execute", execute):
            result = await research(question="비교해 주세요", directory=Path(root).resolve()/"invocation",
                adapter=adapter, reader=self.reader)
        self.assertEqual(result["query"], "실제 검색어")
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["warnings"], ["search_query_mismatch"])
        self.assertEqual(len(result["sources"]), 1)

    async def test_question_search_keeps_sources_when_query_observation_is_incomplete(self):
        for observed, complete in ((None, False), (["observed", ""], True), (["observed"], False), (["x" * 201], True)):
            class Adapter:
                async def run(self, **kwargs):
                    return {"value": {"query": "reported", "urls": ["https://public.example/a"]},
                        "execution": {"web_search_completed": 1, "web_search_queries": observed,
                            "web_search_queries_complete": complete}}
            with self.subTest(observed=observed, complete=complete):
                result = await research(question="question", directory="unused", adapter=Adapter(), reader=self.reader)
                self.assertEqual(result["query"], UNKNOWN_QUESTION_QUERY)
                self.assertEqual(result["status"], "partial")
                self.assertEqual(len(result["sources"]), 1)
                self.assertTrue(result["warnings"])

    async def test_multiple_native_queries_keep_sources_and_matching_representative(self):
        urls = ["https://public.example/a", "https://public.example/b"]
        class Adapter:
            async def run(self, **kwargs):
                return {"value": {"query": "second", "urls": urls},
                    "execution": {"web_search_completed": 2, "web_search_queries": ["first", "second"],
                        "web_search_queries_complete": True}}
        result = await research(question="compare", directory="unused", adapter=Adapter(), reader=self.reader)
        self.assertEqual(result["query"], "second")
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["warnings"], ["multiple_search_queries"])
        self.assertEqual(len(result["sources"]), 2)
        urls.clear()
        empty = await research(question="compare", directory="unused", adapter=Adapter(), reader=self.reader)
        self.assertEqual(empty["status"], "empty")
        self.assertEqual(empty["warnings"], ["multiple_search_queries"])

    async def test_missing_or_invalid_generated_query_is_explicitly_unknown(self):
        for value in (None, "", "x" * 201):
            class Adapter:
                async def run(self, **kwargs):
                    return {"value": {"query": value, "urls": []}, "execution": {"web_search_completed": 1}}
            with self.subTest(value=value):
                result = await research(question="질문", directory="unused", adapter=Adapter())
                self.assertEqual(result["query"], UNKNOWN_QUESTION_QUERY)
                self.assertEqual(result["status"], "unavailable")
                self.assertIn("search_query_unavailable", result["warnings"])
                self.assertEqual(result["sources"], [])

    async def test_question_failure_and_cancellation_are_not_empty_successes(self):
        class FailedAdapter:
            async def run(self, **kwargs):
                raise RuntimeError("provider details")
        result = await research(question="질문", directory="unused", adapter=FailedAdapter())
        self.assertEqual(result["query"], UNKNOWN_QUESTION_QUERY)
        self.assertEqual(result["warnings"], ["search_unavailable", "search_query_unavailable"])
        class CancelledAdapter:
            async def run(self, **kwargs):
                raise asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await research(question="질문", directory="unused", adapter=CancelledAdapter())

    async def test_question_and_legacy_query_are_mutually_exclusive_and_bounded(self):
        for arguments in ({"query": "public", "question": "질문"}, {"question": " "},
                {"question": "x" * 16001}, {"query": "x" * 201}):
            with self.subTest(arguments=arguments), self.assertRaises(ValueError):
                await research(directory="unused", **arguments)


class WebSearchCliTests(unittest.TestCase):
    def test_question_file_is_not_truncated_and_does_not_become_a_query_file(self):
        from tools.web_search_cli import main
        text = "긴 질문의 조건 " * 200 + "마지막 조건"
        web = {"query": "생성 검색어", "status": "empty", "sources": [], "warnings": []}
        with TemporaryDirectory() as root:
            path = Path(root) / "question.txt"
            path.write_text(text, encoding="utf-8")
            output = StringIO()
            with patch("tools.web_search_cli.research", new_callable=AsyncMock, return_value=web) as run, redirect_stdout(output):
                code = main(["--work-dir", root, "--question-file", str(path)])
            self.assertEqual(code, 0)
            self.assertIsNone(run.call_args.args[0])
            self.assertEqual(run.call_args.kwargs["question"], text)
            self.assertEqual(json.loads(output.getvalue())["web"], web)


if __name__ == "__main__":
    unittest.main()
