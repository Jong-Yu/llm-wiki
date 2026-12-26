"""질문 답변 요청이 저장소 사용 중 응답만 같은 요청으로 다시 보내는지 확인한다."""

import unittest
from unittest.mock import AsyncMock, patch

import httpx2

from core.client.question import QuestionClientError, _call


class QuestionBusyRetryTests(unittest.IsolatedAsyncioTestCase):
    async def call(self, *replies):
        sent = []

        def handle(request):
            sent.append(request.content)
            status, code = replies[min(len(sent), len(replies)) - 1]
            return httpx2.Response(status, json={"data": {"ok": 1}} if status == 200 else {"error": {"code": code}})

        with patch("core.client.question.asyncio.sleep", AsyncMock()) as sleep:
            async with httpx2.AsyncClient(transport=httpx2.MockTransport(handle), base_url="http://test") as http:
                try:
                    result = await _call(http, "POST", "/x", {"request_id": "same"})
                except QuestionClientError as error:
                    result = error.code
        return result, sent, [call.args[0] for call in sleep.await_args_list]

    async def test_busy_storage_resends_the_same_request(self):
        result, sent, pauses = await self.call((503, "storage_busy"), (503, "storage_busy"), (200, None))
        self.assertEqual((result, pauses), ({"ok": 1}, [1, 2]))
        self.assertEqual(len(set(sent)), 1)

    async def test_busy_storage_is_reported_after_the_last_try(self):
        result, sent, _ = await self.call((503, "storage_busy"))
        self.assertEqual((result, len(sent)), ("storage_busy", 5))

    async def test_other_failures_are_not_resent(self):
        for status, code in ((409, "conflict"), (503, "storage_error"), (403, "access_denied")):
            with self.subTest(code=code):
                result, sent, _ = await self.call((status, code))
                self.assertEqual((result, len(sent)), (code, 1))


if __name__ == "__main__":
    unittest.main()
