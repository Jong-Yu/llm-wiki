"""읽기 좋은 위키 본문 조립: 닫히지 않은 코드 표시가 뒤로 번지지 않는지 확인한다."""
import unittest

from core.modules.analysis_jobs.wiki_render import close_fences


class CloseFencesTest(unittest.TestCase):
    def test_unclosed_fence_is_closed_and_closed_text_is_kept(self):
        self.assertEqual(close_fences("앞\n```\ncode").count("```"), 2)
        self.assertEqual(close_fences("앞\n```\ncode\n```\n뒤"), "앞\n```\ncode\n```\n뒤")


if __name__ == "__main__":
    unittest.main()
