"""위키 정리본은 PPTX 원자료 줄만 빼고 슬라이드 글·표·관계 문장은 보존한다."""
import unittest

from core.modules.analysis_jobs.registration import wiki_body_v2

LAYOUT = ('원본 좌표·변환 (좌표는 EMU, rot·flip은 원본 속성값, 슬라이드 또는 상위 그룹 기준): '
          'off(x="242888", y="219075"); ext(cx="3563005", cy="161925")')


class WikiCleanupTests(unittest.TestCase):
    def test_raw_shape_lines_are_removed_and_content_relations_kept(self):
        body = "\n\n".join([
            "## 슬라이드 1", '### 도형: id="15", name="Text 0"', LAYOUT, '도형 종류: prst="rect"',
            "테스트 - 프론트엔드", "### 그룹 시작: id=\"3\", name=\"그룹 2\"",
            '### 그림: id="2", name="Image 0", descr="preencoded.png"', "그림 속 글자",
            '### 연결선: id="16", name="직선 화살표 연결선 78"', '연결선 시작 도형 참조: id="15"',
            '선 끝 장식 tailEnd: type="arrow", w="med", len="med"',
            "### 표 1", "행 1 · 열 1", "### 슬라이드 마스터 공통 문자 (표시 여부 미검증)", "12/9/2026",
            "## 슬라이드 2", "### 도식 관계 (연결 1개: 파일의 연결 정보 1개)",
            "- 테스트 [id=15] → 통합 [id=22] · 선 모양 dash · 끝은 위치로 추정 · 연결선 id=90",
            "### 발표자 노트", "노트 내용"]) + "\n"
        cleaned, info = wiki_body_v2(body)
        for removed in ("원본 좌표", "도형 종류", "### 도형:", "### 그룹", "### 그림:", "### 연결선",
                        "연결선 시작", "선 끝 장식", "12/9/2026", "공통 문자", "선 모양", "연결선 id"):
            self.assertNotIn(removed, cleaned)
        for kept in ("## 슬라이드 1", "테스트 - 프론트엔드", "그림 속 글자", "### 표 1", "행 1 · 열 1",
                     "## 슬라이드 2", "- 테스트 [id=15] → 통합 [id=22] · 끝은 위치로 추정",
                     "### 발표자 노트", "노트 내용"):
            self.assertIn(kept, cleaned)
        self.assertNotIn("\n\n\n", cleaned)
        self.assertEqual(info["version"], 2)
        self.assertEqual((info["original_characters"], info["characters"]), (len(body), len(cleaned)))

    def test_lines_that_only_look_similar_are_kept(self):
        body = "도형 종류: 원형 다이어그램 설명\n원본 좌표·변환은 문서에서 설명한다.\n### 도형 설명\n본문\n"
        cleaned, info = wiki_body_v2(body)
        self.assertEqual(cleaned, body)
        self.assertEqual(info["removed_lines"], 0)


if __name__ == "__main__":
    unittest.main()
