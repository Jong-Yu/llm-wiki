"""변환 보고로 만든 위키 본문이 읽고 찾을 수 있는 Markdown인지 확인한다(D-200)."""
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import json
import unittest
import unittest.mock

from core.client.source_conversion_tables import replace_tables
from core.modules.analysis_jobs import registration
from core.modules.analysis_jobs.registration import JobCorruptError
from core.modules.analysis_jobs.wiki_render import close_fences, render


def pages(texts, *, kind="slides", method="pptx_text", corrected=()):
    name = "slide" if kind == "slides" else "page"
    units = [{"unit_id": f"{name}-{at}", "location": {"kind": kind, "start": at, "end": at}}
             for at in range(1, len(texts) + 1)]
    return render(units, {unit["unit_id"]: text for unit, text in zip(units, texts)}, method=method, corrected=corrected)


def open_fence(text):
    opened = None
    for line in text.split("\n"):
        mark = line.strip()
        if mark.startswith("```"):
            run = len(mark) - len(mark.lstrip("`"))
            if opened is None:
                opened = run
            elif run >= opened and not mark.strip("`"):
                opened = None
    return opened


def box(at, x, y, w, h, text):
    """pt 단위 위치에 놓인 도형 하나의 변환 글."""
    x, y, w, h = (value * 12700 for value in (x, y, w, h))
    return (f'### 도형: id="{at}", name="Text {at}"\n원본 좌표·변환 (좌표는 EMU, rot·flip은 원본 속성값, '
            f'슬라이드 또는 상위 그룹 기준): off(x="{x}", y="{y}"), ext(cx="{w}", cy="{h}")\n{text}\n\n')


class SlideTests(unittest.TestCase):
    def test_unclosed_fence_in_one_slide_does_not_reach_the_next(self):
        first = "\n".join(["## 슬라이드 1", "", '### 도형: id="2", name="제목 1"', "문서 예시", "",
                           '### 도형: id="3", name="Text 1"', "# 규칙", "```java", "class A {", "}"])
        second = '## 슬라이드 2\n\n### 도형: id="2", name="제목 1"\n다음 장\n'
        body = pages([first, second])
        self.assertIsNone(open_fence(body))
        self.assertIsNone(open_fence(body.split("## 슬라이드 2")[0]))
        self.assertIn("\n## 슬라이드 2 · 다음 장", body)
        self.assertNotIn("\n# 규칙", body)  # 코드 안의 줄이 문서 제목이 되지 않는다.

    def test_table_cells_become_one_table_with_merged_rows_repeated(self):
        text = "\n".join(["## 슬라이드 1", "", '### 도형: id="2", name="제목 1"', "권한", "", "### 표 1",
                          "행 1 · 열 1", "구분", "행 1 · 열 2", "관리자", "행 2 · 열 1 (rowSpan=2)", "조회",
                          "행 2 · 열 2", "O|X", "행 3 · 열 1 (vMerge=1)", "", "행 3 · 열 2", "첫 줄", "둘째 줄"])
        body = pages([text])
        self.assertIn("| 구분 | 관리자 |\n| --- | --- |\n| 조회 | O\\|X |\n| 조회 | 첫 줄 / 둘째 줄 |", body)
        self.assertNotIn("행 1 · 열 1", body)

    def test_table_drawn_with_boxes_keeps_rows_together(self):
        def box(at, x, y, height, text):
            return (f'### 도형: id="{at}", name="Text {at}"\n원본 좌표·변환 (좌표는 EMU, rot·flip은 원본 속성값, '
                    f'슬라이드 또는 상위 그룹 기준): off(x="{x}", y="{y}"); ext(cx="100", cy="{height}")\n{text}\n')
        cells = [box(1, 0, 0, 20, "코드"), box(2, 0, 20, 20, "400"), box(3, 0, 40, 20, "401"),
                 box(4, 100, 0, 20, "의미"), box(5, 100, 20, 20, "잘못된 요청"), box(6, 100, 40, 20, "세션 만료")]
        body = pages(['## 슬라이드 1\n\n### 도형: id="9", name="제목 1"\n응답\n' + "\n".join(cells)])
        self.assertIn("- 코드 | 의미\n- 400 | 잘못된 요청\n- 401 | 세션 만료", body)
        pair = [box(1, 0, 0, 20, "Space"), box(2, 0, 20, 60, "spaceId\nname")]
        self.assertIn("Space / spaceId / name",
                      pages(['## 슬라이드 1\n\n### 도형: id="9", name="제목 1"\n모델\n' + "\n".join(pair)]))

    def test_section_slide_drops_the_bar_beside_its_title(self):
        text = '## 슬라이드 1\n\n### 도형: id="2", name="Text 1"\nI\n\n### 도형: id="3", name="제목 1"\n테스트\n'
        self.assertEqual(pages([text]), "## 슬라이드 1 · 테스트\n")
        units = [{"unit_id": "s", "location": {"kind": "slides", "start": 1, "end": 1}}]
        self.assertEqual(render(units, {"s": text}, method="pptx_text", version=3), "## 슬라이드 1 · 테스트\n\nI\n")
        self.assertIn("\n1\n", pages([text.replace("\nI\n", "\n1\n")]))

    def test_table_drawn_with_touching_boxes_keeps_merged_cells_on_every_row(self):
        head = [box(2, 0, 100, 40, 20, "코드"), box(3, 40, 100, 100, 20, "의미"), box(4, 140, 100, 100, 20, "메시지")]
        body = [box(5, 0, 120, 40, 20, "403"), box(6, 40, 120, 100, 20, "권한 없음"), box(7, 0, 140, 40, 20, "404"),
                box(8, 40, 140, 100, 20, "없음"), box(9, 140, 120, 100, 40, "백엔드 메시지")]
        side = [box(10, 0, 82, 120, 12, "1. 응답 코드"), box(11, 400, 120, 90, 20, "옆 상자"), box(12, -10, 70, 260, 100, "")]
        drawn = "1. 응답 코드\n\n| 코드 | 의미 | 메시지 |\n| --- | --- | --- |\n| 403 | 권한 없음 | 백엔드 메시지 |\n| 404 | 없음 | 백엔드 메시지 |"
        text = "## 슬라이드 1\n\n" + "".join([box(1, 0, 0, 200, 20, "제목"), *head, *body, *side])
        view = pages([text])
        self.assertIn(drawn, view)
        self.assertIn("옆 상자", view)
        units = [{"unit_id": "s", "location": {"kind": "slides", "start": 1, "end": 1}}]
        self.assertNotIn("| --- |", render(units, {"s": text}, method="pptx_text", version=3))

        def without(*boxes):
            return pages(["## 슬라이드 1\n\n" + "".join([box(1, 0, 0, 200, 20, "제목"), *boxes])])
        # 빈 상자는 빈칸이 되고, 상자가 없는 자리·떨어진 상자는 표로 단정하지 않는다.
        self.assertIn("| 404 |  | 백엔드 메시지 |", without(*head, *body[:3], box(8, 40, 140, 100, 20, ""), body[4]))
        self.assertNotIn("| --- |", without(*head, *body[:3], body[4]))
        covered = without(*head, *body, box(13, 100, 110, 90, 40, "덮은 글"))  # 위에 얹은 글은 칸에 섞지 않고 따로 남긴다.
        self.assertIn("- 덮은 글\n\n| 코드 | 의미 | 메시지 |", covered)
        self.assertNotIn("| --- |", without(*(box(n, n % 3 * 60, 100 + n // 3 * 40, 50, 30, f"단계 {n}") for n in range(2, 11))))

    def test_boxes_side_by_side_are_written_one_after_another(self):
        def panel(at, left, name, *texts):
            return [box(at, left, 100, 100, 100, ""), box(at + 1, left + 5, 104, 80, 10, name),
                    *(box(at + 2 + n, left + 10, 130 + n * 30, 60, 20, text) for n, text in enumerate(texts))]

        def view(*boxes):
            return pages(["## 슬라이드 1\n\n" + "".join([box(1, 0, 0, 200, 20, "제목"), *boxes])])
        body = view(*panel(10, 0, "vessel", "endpoint", "store"), *panel(20, 150, "ota", "service", "event"))
        self.assertIn("- vessel\n  - endpoint\n  - store\n- ota\n  - service\n  - event", body)
        # 상자에 직접 쓴 글도 제목이다.
        self.assertIn("- 분석 단계\n  - 가\n  - 나\n- 설계 단계\n  - 다\n  - 라", view(
            box(10, 0, 100, 100, 100, "분석 단계"), box(11, 10, 130, 60, 20, "가"), box(12, 10, 160, 60, 20, "나"),
            box(20, 150, 100, 100, 100, "설계 단계"), box(21, 160, 130, 60, 20, "다"), box(22, 160, 160, 60, 20, "라")))
        # 제목이 없으면 어느 상자의 글인지 적을 수 없으므로 줄 배치를 지킨다.
        self.assertIn("- 가 | 다\n- 나 | 라", view(
            box(10, 0, 100, 100, 100, ""), box(11, 10, 130, 60, 20, "가"), box(12, 10, 160, 60, 20, "나"),
            box(20, 150, 100, 100, 100, ""), box(21, 160, 130, 60, 20, "다"), box(22, 160, 160, 60, 20, "라")))

    def test_contents_list_appears_for_long_decks_only(self):
        slides = [f'## 슬라이드 {at}\n\n### 도형: id="2", name="제목 1"\n주제 {at}\n' for at in range(1, 11)]
        self.assertTrue(pages(slides).startswith("## 목차\n\n- 슬라이드 1 · 주제 1\n"))
        self.assertNotIn("## 목차", pages(slides[:9]))

    def test_user_corrected_slide_keeps_its_markdown_and_is_closed(self):
        text = "## 슬라이드 1\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n```\ncode"
        body = pages([text], corrected={"slide-1"})
        self.assertEqual(body, text + "\n```\n")

    def test_shape_heading_in_a_correction_is_parsed_only_for_recovery_or_legacy_replay(self):
        units = [{"unit_id": "slide-1", "location": {"kind": "slides", "start": 1, "end": 1}}]
        text = "## 화면\n### 도형: 상자\n- 확인 절차"
        parts = {"slide-1": text}
        args = dict(method="pptx_text", corrected={"slide-1"})
        self.assertEqual(render(units, parts, **args), text + "\n")
        legacy = "## 슬라이드 1 · 화면\n\n\\## 화면\n\n- 확인 절차\n"
        self.assertEqual(render(units, parts, version=5, **args), legacy)
        self.assertEqual(render(units, parts, recovered={"slide-1"}, **args), legacy)

    def test_close_fences_keeps_closed_text(self):
        for text in ("앞\n```\ncode\n```\n뒤", "````\n```\n````"):
            self.assertEqual(close_fences(text), text)
        self.assertEqual(close_fences("앞\n~~~\n```"), "앞\n~~~\n```\n~~~")


class DocumentTests(unittest.TestCase):
    def test_word_paragraphs_and_table_cells_stay_in_order(self):
        rows = [("paragraphs", {"start": 1, "end": 1}, "## 개요"), ("paragraphs", {"start": 2, "end": 2}, "- 첫째"),
                ("table_cells", {"table": 1, "row": 1, "column": 1}, "항목"),
                ("table_cells", {"table": 1, "row": 1, "column": 2}, "값"),
                ("table_cells", {"table": 1, "row": 2, "column": 1}, "포인트"),
                ("table_cells", {"table": 1, "row": 2, "column": 2}, "10"),
                ("paragraphs", {"start": 3, "end": 3}, "끝")]
        units = [{"unit_id": str(at), "location": {"kind": kind, **where}} for at, (kind, where, _) in enumerate(rows)]
        body = render(units, {str(at): row[2] for at, row in enumerate(rows)}, method="docx_text",
                      warnings=["docx_heading_and_list_marks_from_paragraph_styles: DOCX"])
        self.assertEqual(body, "## 개요\n\n- 첫째\n\n| 항목 | 값 |\n| --- | --- |\n| 포인트 | 10 |\n\n끝\n")


class PdfTableTests(unittest.TestCase):
    TABLE = {"grid": [["구분", "값"], ["포인트", "10"]], "source_lines": {1: "구분 값", 2: "포인트 10"}}

    def test_table_text_is_replaced_in_place(self):
        text, count = replace_tables("앞 문장\n구분 값\n포인트 10\n뒤 문장", [self.TABLE])
        self.assertEqual(count, 1)
        self.assertIn("| 구분 | 값 |\n| --- | --- |\n| 포인트 | 10 |", text)
        self.assertTrue(text.startswith("앞 문장") and text.endswith("뒤 문장"))

    def test_running_header_cleanup_keeps_every_table_and_its_repeated_rows(self):
        units = [{"unit_id": f"page-{n}", "location": {"kind": "pages", "start": n}} for n in range(1, 6)]
        parts = {unit["unit_id"]: f"[표 1 · 선으로 나눈 칸을 위치로 읽음]\n| 항목 | 값 |\n| --- | --- |\n"
                                  f"| 상품{n} | 100 |\n| 배송비 | 10 |" for n, unit in enumerate(units, 1)}
        body = render(units, parts, method="pdf_text")
        for row in ("| 항목 | 값 |", "| --- | --- |", "| 배송비 | 10 |"):
            self.assertEqual(body.count(row), 5)
        self.assertNotRegex(body, r"## 쪽 \d+ ·")
        old = render(units, parts, method="pdf_text", version=4)
        self.assertEqual(old.count("| 배송비 | 10 |"), 1)
        self.assertIn("## 쪽 2 · | --- | --- |", old)

    def test_page_text_is_kept_when_cells_do_not_match(self):
        original = "앞 문장\n구분 값\n다른 내용\n뒤 문장"
        self.assertEqual(replace_tables(original, [self.TABLE]), (original, 0))


class WorkbookTests(unittest.TestCase):
    def test_ranges_keep_each_sheet_and_multiline_text_without_inventing_cells(self):
        units = [{"unit_id": name, "location": {"kind": "cells", "sheet": name, "cells": "A1:B2"}}
                 for name in ("현황", "계획")]
        body = render(units, {"현황": "가동\n점검", "계획": "보류"}, method="xlsx_values")
        self.assertEqual(body, "## 시트 · 현황\n\n### 범위 · A1:B2\n\n가동\n점검\n\n"
                               "## 시트 · 계획\n\n### 범위 · A1:B2\n\n보류\n")

    def test_only_numeric_formula_noise_is_shortened(self):
        literal = "100000000000.5000000000"
        noise = "0.01999999999999602"

        def formula(value, kind):
            return f'formula: =C1-D1\ncached_value: {value}\ncached_raw: "{value}"\ncached_type: {kind}\nformula_raw: "C1-D1"'

        parts = {"A1": "항목", "B1": "값", "A2": "총액", "B2": f'```text\n"현황"!B2\n{literal}\n```',
                 "A3": "원문", "B3": noise, "A4": "숫자", "B4": formula(noise, "n"),
                 "A5": "문자", "B5": formula(noise, "str"), "A6": "금액", "B6": formula(literal, "n"),
                 "A7": "형식 없음", "B7": f"formula: =C1-D1\ncached_value: {noise}"}
        units = [{"unit_id": key, "location": {"kind": "cells", "sheet": "현황", "cells": key}} for key in parts]
        body = render(units, parts, method="xlsx_values")
        for label, value in (("총액", literal), ("원문", noise), ("숫자", "0.02"), ("문자", noise),
                             ("금액", literal), ("형식 없음", noise)):
            self.assertIn(f"| {label} | {value} |", body)
        self.assertIn("| 총액 | 100000000000 |", render(units, parts, method="xlsx_values", version=4))


class CleanupVersionTests(unittest.TestCase):
    def test_accepted_jobs_keep_their_version_and_new_jobs_use_the_current_one(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            job = {"job_id": "a" * 32, "actor": {"user_id": "tester"}}
            target = root / "job"
            target.mkdir()
            jobs = SimpleNamespace(job_root=lambda _: target, store=SimpleNamespace(data_dir=root))
            self.assertEqual(registration._cleanup_version(jobs, job), 6)
            for saved, expected in (({}, 2), ({"wiki_cleanup": {"version": 1}}, 2),
                                    ({"wiki_cleanup": {"version": 2}}, 2), ({"wiki_cleanup": {"version": 3}}, 3),
                                    ({"wiki_cleanup": {"version": 4}}, 4), ({"wiki_cleanup": {"version": 5}}, 5),
                                    ({"wiki_cleanup": {"version": 6}}, 6)):
                with unittest.mock.patch("core.modules.analysis_jobs.records.read", return_value=saved):
                    (target / "conversion.json").write_text(json.dumps(saved), encoding="utf-8")
                    self.assertEqual(registration._cleanup_version(jobs, job), expected)
            with unittest.mock.patch("core.modules.analysis_jobs.records.read",
                                     return_value={"wiki_cleanup": {"version": 9}}):
                self.assertRaises(JobCorruptError, registration._cleanup_version, jobs, job)


if __name__ == "__main__":
    unittest.main()
