"""공개 Word·Excel·PDF 샘플에서 찾은 문제의 회귀 검사(D-204). 자료는 모두 합성이다."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest
from unittest.mock import AsyncMock, patch

from core.client import source_conversion_formats as formats
from core.client import source_conversion_parts as transport
from core.client import source_conversion_tables as tables
from core.client import transport as client_transport
from core.client.ai.lease import LeaseKeeper
from core.client.source_conversion_worker import Checkpoints
from core.modules.analysis_jobs.wiki_render import render
from core.modules.analysis_plans import corrections


def character(char, left, y=100, width=10):
    return char, left + width / 2, y, left, left + width, left, left + width, 12


class PdfTextTests(unittest.TestCase):
    def test_table_owns_only_characters_inside_its_borders(self):
        rows = [(y, 0, 160) for y in (150, 200, 250)]
        columns = [(x, 150, 250) for x in (0, 80, 160)]
        for tail in ("-1%", "-10%", "-23%", "10"):
            with self.subTest(tail=tail):
                items = []
                for y, left, right in ((220, "항목", "수치"), (170, "합계", "10"), (120, tail, "")):
                    items.extend(character(c, 10 + i * 10, y) for i, c in enumerate(left))
                    if right:
                        items.append(character(" ", 40, y))
                        items.extend(character(c, 90 + i * 10, y) for i, c in enumerate(right))
                        items.extend([character("\r", 110, y), character("\n", 110, y)])
                table = tables._table(rows, columns, items)
                original = f"항목 수치\n합계 10\n{tail}"
                text, count = tables.replace_tables(original, [table])
                self.assertEqual(count, 1)
                self.assertIn("| 합계 | 10 |", text)
                self.assertEqual(text.splitlines()[-1], tail)
                changed = original.replace("합계 10", "합계 -10%")
                self.assertEqual(tables.replace_tables(changed, [table]), (changed, 0))
                self.assertEqual(tables.replace_tables(original, [table, table]), (original, 0))

    def read(self, characters):
        return "".join(item[0] for item in tables._in_reading_order(characters))

    def test_late_punctuation_returns_to_its_place_with_spaces(self):
        # 저장 순서: 계약 를 “ ” (따옴표가 뒤에 저장된 한글 PDF)
        self.assertEqual(self.read([character("계", 20), character("약", 30), character("를", 50),
                                    character("“", 10), character("”", 40)]), "“계약”를")
        self.assertEqual(self.read([character("나", 40), character("다", 50), character("가", 10)]), "나다가")
        self.assertEqual(self.read([*(character(c, 40 + 10 * i) for i, c in enumerate("나다라마")), character("가", 10)]),
                         "가 나다라마")

    def test_a_following_line_without_a_break_is_split(self):
        self.assertEqual(self.read([character("가", 10), character("나", 20), character("다", 10, y=80)]), "가나\n다")

    def test_reversed_text_and_normal_lines_keep_the_stored_order(self):
        self.assertEqual(self.read([character(c, 50 - 10 * i) for i, c in enumerate("가나다라")]), "가나다라")
        self.assertEqual(self.read([character("가", 10), (" ", *character("가", 10)[1:]), character("나", 25)]), "가 나")

    def test_table_of_contents_leaders_are_not_unreadable_text(self):
        self.assertIsNone(formats.pdf_text_problem("1. 사업 개요 " + "·" * 200 + " 1\n2. 추진 배경 " + "· " * 200 + "3"))
        self.assertEqual(formats.pdf_text_problem("가나 " + "#" * 60), "pdf_text_mostly_symbols")


def picture():
    from PIL import Image
    stream = BytesIO()
    Image.new("RGB", (40, 40), "white").save(stream, "PNG")
    return stream.getvalue()


class WordTests(unittest.TestCase):
    def test_unresolved_picture_requires_review_of_the_block_with_its_text(self):
        def build(document):
            document.add_paragraph("본문")
            document.add_picture(BytesIO(picture()), width=3_000_000)
        found = dict(text="합계 19", origin="ai_picture_reading", low_confidence=True,
                     warnings=["ai_and_ocr_numbers_differ"])
        value = self.convert(build, read=found)
        self.assertFalse(value["complete"])
        self.assertIn("block 2: ai_and_ocr_numbers_differ", value["warnings"])
        self.assertEqual(value["unread_ranges"], [f"block 2: {corrections.LOW}"])
        components = {unit["unit_id"]: unit["content"] for unit in value["units"]}
        self.assertIn("합계 19", components["block-2"])
        self.assertEqual(corrections.review_targets(value, components), [dict(unit_id="block-2")])
        self.assertEqual(corrections.inputs_required(dict(manifest=value, components=components), [dict(unit_id="block-2")]), [False])

    def convert(self, build, *, ocr="auto", read=None):
        from docx import Document
        document = Document()
        build(document)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "original"
            document.save(path)
            found = {"text": "주문 서버", "score": 95.0, "count": 5, "weak": 0, "low_confidence": False}
            with patch.object(formats, "ocr_engine", return_value={}), \
                    patch.object(formats, "ocr_region_text", side_effect=lambda *_: read or found):
                return formats.convert_file(path, "docx", ocr=ocr, language="kor+eng")

    def body(self, value):
        return render([{key: unit[key] for key in ("unit_id", "location")} for unit in value["units"]],
                      {unit["unit_id"]: unit["content"] for unit in value["units"]},
                      method=value["method"], warnings=value["warnings"])

    def test_pictures_headers_and_empty_footers_do_not_leave_the_document_unread(self):
        def build(document):
            document.add_heading("구성", 1)
            document.add_picture(BytesIO(picture()), width=3_000_000)
            document.add_paragraph("뒤 문단")
            document.sections[0].header.paragraphs[0].text = "운영 지침 v2"
            document.sections[0].footer.paragraphs[0].text = "- 3 -"
        value = self.convert(build)
        self.assertEqual((value["complete"], value["unread_ranges"]), (True, []))
        text = self.body(value)
        self.assertLess(text.index("## 구성"), text.index("주문 서버"))
        self.assertLess(text.index("주문 서버"), text.index("뒤 문단"))
        self.assertIn("### 머리글\n\n- 운영 지침 v2", text)
        self.assertNotIn("바닥글\n\n-", text)
        # OCR을 끄면 읽지 않은 그림을 끝난 것으로 적지 않는다.
        value = self.convert(build, ocr="never")
        self.assertEqual(value["unread_ranges"], ["block 2: picture_content_not_read"])

    def test_small_logo_is_a_warning_only(self):
        value = self.convert(lambda document: (document.add_paragraph("본문"),
                                               document.add_picture(BytesIO(picture()), width=200_000)), ocr="never")
        self.assertTrue(value["complete"])
        self.assertTrue(any("small_picture_not_ocr" in item for item in value["warnings"]))

    def test_pagination_fields_omit_only_their_results_around_version_numbers(self):
        from docx.oxml import parse_xml
        from docx.oxml.ns import nsdecls
        simple = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>7</w:t></w:r></w:fldSimple>'
        complex_field = ('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                         '<w:r><w:instrText> PA</w:instrText></w:r><w:r><w:instrText>GE </w:instrText></w:r>'
                         '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>8</w:t></w:r>'
                         '<w:r><w:fldChar w:fldCharType="end"/></w:r>')

        def build(document):
            document.add_paragraph("본문")
            section = document.sections[0]
            for part, before, after in ((section.header, simple, complex_field),
                                        (section.footer, complex_field, simple)):
                part._element.append(parse_xml(
                    f'<w:p {nsdecls("w")}><w:r><w:t>규정 v3 </w:t></w:r>{after}'
                    f'<w:r><w:t>/</w:t></w:r>{before}<w:r><w:t> 운영 지침 v2</w:t></w:r></w:p>'))

        value = self.convert(build)
        self.assertTrue(value["complete"])
        notes = value["units"][-1]["content"]
        for title in ("머리글", "바닥글"):
            self.assertIn(f"### {title}\n\n- 규정 v3 / 운영 지침 v2", notes)

    def test_bold_larger_text_becomes_headings_only_without_heading_styles(self):
        from docx.shared import Pt

        def build(document, styled=False):
            if styled:
                document.add_heading("스타일 제목", 1)
            for number in range(1, 6):
                run = document.add_paragraph().add_run(f"{number}. 장 제목")
                run.bold, run.font.size = True, Pt(14)
                document.add_paragraph().add_run(f"{number}.1 절 제목").bold = True
                for _ in range(3):
                    document.add_paragraph("본문 설명 문장이 이어진다.")
        text = self.body(self.convert(build))
        self.assertIn("\n## 2. 장 제목\n", text)
        self.assertIn("\n### 2.1 절 제목\n", text)
        self.assertNotIn("# 1. 장 제목", self.body(self.convert(lambda document: build(document, True))))

    def test_text_box_is_kept_after_its_paragraph(self):
        from docx.oxml import parse_xml
        names = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
                 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"')
        box = "<w:txbxContent><w:p><w:r><w:t>상자 글</w:t></w:r></w:p></w:txbxContent>"

        def build(document):
            document.add_paragraph("앞 문단")._p.append(parse_xml(
                f"<w:r {names}><mc:AlternateContent><mc:Choice Requires='wps'>{box}</mc:Choice>"
                f"<mc:Fallback>{box}</mc:Fallback></mc:AlternateContent></w:r>"))
        value = self.convert(build)
        self.assertTrue(value["complete"])
        self.assertEqual(self.body(value).count("상자 글"), 1)


class ExcelTests(unittest.TestCase):
    def test_picture_review_targets_the_workbook_even_when_the_anchor_has_a_cell_value(self):
        from openpyxl import Workbook
        from openpyxl.drawing.image import Image as SheetImage
        workbook = Workbook()
        sheet = workbook.active
        sheet["B2"] = "원래 셀"
        sheet.add_image(SheetImage(BytesIO(picture())), "B2")
        with TemporaryDirectory() as directory:
            path = Path(directory) / "original"
            workbook.save(path)
            with patch.object(formats, "picture_reader", return_value=lambda raw: dict(text="합계 19", low_confidence=True)):
                value = formats.convert_file(path, "xlsx")
        self.assertFalse(value["complete"])
        self.assertEqual(value["unread_ranges"], [f"workbook: {corrections.LOW}"])
        components = {unit["unit_id"]: unit["content"] for unit in value["units"]}
        self.assertEqual(corrections.review_targets(value, components), [dict(unit_id="workbook-structure")])
        self.assertIn("### Sheet!B2", components["workbook-structure"])
        self.assertIn("합계 19", components["workbook-structure"])

    def test_workbook_notes_share_one_location_and_render_like_separate_notes(self):
        from openpyxl import Workbook
        from openpyxl.comments import Comment
        workbook = Workbook()
        workbook.active["A1"] = "항목"
        workbook.active["A1"].comment = Comment("메모 내용", "작성자")
        workbook.create_sheet("빈 시트")
        with TemporaryDirectory() as directory:
            path = Path(directory) / "original"
            workbook.save(path)
            value = formats.convert_file(path, "xlsx", ocr="never")
        whole = [unit for unit in value["units"] if unit["location"]["kind"] == "whole"]
        self.assertEqual(len(whole), 1)
        text = WordTests.body(self, value)
        self.assertIn("내용이 없는 시트: 빈 시트", text)
        self.assertEqual(text.count("Sheet!A1: 메모 내용"), 1)
        structure, notes = whole[0]["content"].split("### 메모", 1)
        old = [{**whole[0], "content": structure}, *value["units"][1:],
               dict(unit_id="workbook-notes", location=dict(kind="whole"), content="### 메모" + notes)]
        self.assertEqual(text, WordTests.body(self, {**value, "units": old}))

    def test_pictures_comments_and_charts_do_not_block_the_workbook(self):
        from openpyxl import Workbook
        from openpyxl.chart import BarChart, Reference
        from openpyxl.comments import Comment
        from openpyxl.drawing.image import Image as SheetImage
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "현황"
        for row in (("구분", "값"), ("주문", 3), ("결제", 5)):
            sheet.append(row)
        sheet["B2"].comment = Comment("잠정 값", "작성자")
        image = SheetImage(BytesIO(picture()))
        image.width = image.height = 400
        sheet.add_image(image, "D4")
        chart = BarChart()
        chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=3), titles_from_data=True)
        sheet.add_chart(chart, "D30")
        found = {"text": "주문 서버", "score": 95.0, "count": 5, "weak": 0, "low_confidence": False}
        with TemporaryDirectory() as directory:
            path = Path(directory) / "original"
            workbook.save(path)
            with patch.object(formats, "ocr_engine", return_value={}), \
                    patch.object(formats, "ocr_region_text", return_value=found):
                value = formats.convert_file(path, "xlsx", ocr="auto", language="kor+eng")
            skipped = formats.convert_file(path, "xlsx", ocr="never", language="kor+eng")
        self.assertEqual((value["complete"], value["unread_ranges"]), (True, []))
        self.assertTrue(any("현황!D30: chart_not_read" in item for item in value["warnings"]))
        self.assertEqual(skipped["unread_ranges"], ["현황!D4: picture_content_not_read"])
        text = WordTests.body(self, value)
        self.assertIn("| 구분 | 값 |", text)
        self.assertIn("### 현황!D4", text)
        self.assertIn("주문 서버", text)
        self.assertIn("### 메모\n\n- 현황!B2: 잠정 값", text)


class RenderTests(unittest.TestCase):
    def sheet(self, cells, version=4):
        units = [{"unit_id": key, "location": {"kind": "cells", "sheet": "표", "cells": key}} for key in cells]
        return render(units, cells, method="xlsx_values", version=version)

    def test_spacer_columns_and_calculation_noise_are_dropped(self):
        cells = {"A1": "구분", "B1": "\u00a0", "C1": "차이", "A2": "공업", "B2": " ", "C2": "0.01999999999999602",
                 "A3": "농업", "C3": "2.3108125685"}
        self.assertIn("| 구분 | 차이 |\n| --- | --- |\n| 공업 | 0.02 |\n| 농업 | 2.3108125685 |", self.sheet(cells))
        self.assertIn("0.01999999999999602", self.sheet(cells, version=3))

    def test_office_arrows_become_plain_characters_except_in_user_text(self):
        units = [{"unit_id": f"slide-{n}", "location": {"kind": "slides", "start": n, "end": n}} for n in (1, 2)]
        parts = {"slide-1": "전환\n무엇 \uf0e0 어떻게", "slide-2": "수정\n앞 \uf0e0 뒤"}
        text = render(units, parts, method="pptx_text", corrected=("slide-2",))
        self.assertIn("무엇 → 어떻게", text)
        self.assertIn("앞 \uf0e0 뒤", text)
        self.assertIn("무엇 \uf0e0 어떻게", render(units, parts, method="pptx_text", version=3))

    def test_running_header_is_not_the_title_of_every_page(self):
        parts = {f"page-{n}": f"표준 운영 지침\n- {n} -\n{n}장 절차\n내용 {n} " + "·" * 30 + f" {n}" for n in range(1, 11)}
        units = [{"unit_id": key, "location": {"kind": "pages", "start": n, "end": n}} for n, key in enumerate(parts, 1)]
        text = render(units, parts, method="pdf_text")
        self.assertIn("## 쪽 7 · 7장 절차", text)
        self.assertEqual(text.count("표준 운영 지침"), 1)
        self.assertIn("- 7 -", text)
        self.assertIn("내용 7  … 7", text)
        self.assertIn("## 쪽 7 · 표준 운영 지침", render(units, parts, method="pdf_text", version=3))


class TransferTests(unittest.IsolatedAsyncioTestCase):
    def test_checkpoints_are_spaced_but_the_last_state_is_always_kept(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "conversion.json"
            checkpoints = Checkpoints(path)
            checkpoints.MIN_INTERVAL = 60
            for count in range(3):
                checkpoints({"state": "running", "count": count})
            self.assertEqual(json.loads(path.read_text())["count"], 0)
            checkpoints.flush()
            self.assertEqual(json.loads(path.read_text())["count"], 2)
            checkpoints({"state": "complete", "count": 3})
            self.assertEqual(json.loads(path.read_text())["count"], 3)

    async def test_busy_storage_repeats_the_same_request_and_other_failures_do_not(self):
        import httpx2
        for code, calls in (("storage_busy", 2), ("service_unavailable", 1)):
            seen = []

            def answer(request):
                if request.method == "GET":
                    return httpx2.Response(404, json={})
                seen.append(request.content)
                if len(seen) == 1:
                    return httpx2.Response(503, json={"error": {"code": code}})
                return httpx2.Response(201, json={"data": "saved"})
            async with httpx2.AsyncClient(transport=httpx2.MockTransport(answer), base_url="http://test") as http:
                with patch.object(client_transport.asyncio, "sleep", AsyncMock()):
                    if calls == 2:
                        self.assertEqual(await transport._write_then_read(http, "/p", "/g", {"a": 1}, lambda value: value), "saved")
                    else:
                        with self.assertRaises(transport.AnalysisClientError):
                            await transport._write_then_read(http, "/p", "/g", {"a": 1}, lambda value: value)
            self.assertEqual((len(seen), len(set(seen))), (calls, 1))

    async def test_a_busy_heartbeat_keeps_the_running_extraction(self):
        import httpx2
        for code, kept in (("storage_busy", True), ("service_unavailable", False)):
            seen = []

            def answer(request):
                seen.append(request.content)
                if len(seen) == 1:
                    return httpx2.Response(503, json={"error": {"code": code}})
                return httpx2.Response(200, json={"data": {"lease_revision": "new"}})
            async with httpx2.AsyncClient(transport=httpx2.MockTransport(answer), base_url="http://test") as http:
                keeper = LeaseKeeper(http, tenant="t", job_id="j", run_id="r", lease_revision="old")
                with patch("core.client.ai.lease.BUSY_RETRY_SECONDS", 0):
                    if kept:
                        await keeper._renew()
                    else:
                        with self.assertRaises(client_transport.AnalysisClientError):
                            await keeper._renew()
            self.assertEqual((len(seen), keeper.revision), (2, "new") if kept else (1, "old"))


if __name__ == "__main__":
    unittest.main()
