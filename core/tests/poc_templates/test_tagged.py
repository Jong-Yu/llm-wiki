"""반복 표시가 있는 Word 양식을 실제 DOCX로 채우고 잘못된 양식·답변을 거부하는지 확인한다."""

from io import BytesIO
import json
import unittest
from zipfile import ZipFile

from docx import Document

from core.modules.templates.render import TemplateRenderError, inspect_template, render_template

HEADER = "| 번호 | 요건 |\n| --- | --- |"


def docx(document):
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def form(rows=("{%tr for r in 요건목록 %}", ("{{ r.번호 }}", "{{ r.요건 }}"), "{%tr endfor %}"), extra=()):
    document = Document()
    document.sections[0].header.paragraphs[0].text = "{{ 문서명 }}"
    paragraph = document.add_paragraph("작성자: ")
    # Word는 표시 하나를 여러 글자 조각으로 나누곤 한다.
    for piece in ("{", "{ 작성", "자 }", "}"):
        paragraph.add_run(piece).bold = True
    for text in ("{%p if 비공개 %}", "대외비 문서입니다.", "{%p endif %}", *extra):
        document.add_paragraph(text)
    table = document.add_table(rows=1, cols=2, style="Table Grid")
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "번호", "요건"
    for row in rows:
        cells = table.add_row().cells
        for cell, text in zip(cells, (row,) if isinstance(row, str) else row):
            cell.text = text
    return docx(document)


def answer(original, **values):
    ids = {item["location"].split(" · ")[1]: item["id"] for item in inspect_template("양식.docx", original)["fields"]}
    items = [{"id": ids[name], "text": text} for name, text in values.items()]
    return "```wiki-template-result\n" + json.dumps({"version": 1, "replacements": items}, ensure_ascii=False) + "\n```"


class TaggedTemplate(unittest.TestCase):
    def fill(self, original, **values):
        return render_template("양식.docx", original, answer(original, **values))

    def test_fields_describe_blanks_choices_and_tables(self):
        found = inspect_template("양식.docx", form())
        self.assertTrue(found["supported"], found["reason"])
        self.assertEqual([(item["location"], item["text"]) for item in found["fields"]], [
            ("빈칸 · 작성자", "{{ 작성자 }}"), ("조건 · 비공개", "예 또는 아니오"),
            ("반복 표 · 요건목록", HEADER), ("빈칸 · 문서명", "{{ 문서명 }}")])

    def test_rows_grow_and_other_parts_keep_their_bytes(self):
        original = form()
        rows = [(f"R-{n:03d}", f"요건 {n} <b>&amp;</b> {{{{ 7*7 }}}}") for n in range(1, 101)]
        text = HEADER + "\n" + "\n".join(f"| {a} | {b} |" for a, b in rows)
        result = self.fill(original, 문서명="요건서", 작성자="김하나 & 이두리", 비공개="예", 요건목록=text)
        document = Document(BytesIO(result))
        self.assertEqual([tuple(cell.text for cell in row.cells) for row in document.tables[0].rows][1:], rows)
        self.assertEqual(document.sections[0].header.paragraphs[0].text, "요건서")
        texts = [paragraph.text for paragraph in document.paragraphs]
        self.assertIn("작성자: 김하나 & 이두리", texts)
        self.assertIn("대외비 문서입니다.", texts)
        with ZipFile(BytesIO(original)) as before, ZipFile(BytesIO(result)) as after:
            self.assertEqual(before.namelist(), after.namelist())
            changed = {name for name in before.namelist() if before.read(name) != after.read(name)}
        self.assertTrue(all(name == "word/document.xml" or name.startswith("word/header") for name in changed), changed)

    def test_choice_removes_paragraph_and_cell_escapes(self):
        result = self.fill(form(), 비공개="아니오", 요건목록=HEADER + "\n| A\\|B | 첫 줄<br>둘째 줄 [1] |")
        document = Document(BytesIO(result))
        self.assertNotIn("대외비 문서입니다.", [paragraph.text for paragraph in document.paragraphs])
        self.assertEqual([cell.text for cell in document.tables[0].rows[1].cells], ["A|B", "첫 줄\n둘째 줄 [1]"])
        # 쓰지 않은 빈칸은 기존 양식처럼 표시를 남겨 눈에 띄게 한다.
        self.assertIn("작성자: {{ 작성자 }}", [paragraph.text for paragraph in document.paragraphs])

    def test_empty_table_must_be_explicit(self):
        result = self.fill(form(), 비공개="아니오", 요건목록="(없음)")
        self.assertEqual(len(Document(BytesIO(result)).tables[0].rows), 1)
        for values in ({"작성자": "가"}, {"비공개": "아니오", "작성자": "가"}, {"비공개": "아마도", "요건목록": "(없음)"},
                       {"비공개": "예", "요건목록": HEADER + "\n| 하나뿐 |"},
                       {"비공개": "예", "요건목록": "| 번호 | 다른칸 |\n| --- | --- |\n| 1 | 2 |"},
                       {"비공개": "예", "요건목록": "표 대신 쓴 글"}):
            with self.subTest(values), self.assertRaises(TemplateRenderError) as caught:
                self.fill(form(), **values)
            self.assertEqual(caught.exception.code, "template_result_invalid")

    def test_template_cannot_compute_or_reach_objects(self):
        for text in ("{{ 작성자.__class__ }}", "{{ 7*7 }}", "{{ range(9) }}", "{{ 작성자|upper }}", "{% set x = 1 %}",
                     "{% include 'x' %}", "{{ 작성자['a'] }}", "{% for a in b %}", "{{ __x }}"):
            with self.subTest(text):
                found = inspect_template("양식.docx", form(extra=(text,)))
                self.assertFalse(found["supported"])
                self.assertTrue(found["reason"])
        nested = form(("{%tr for r in 목록 %}", "{%tr for s in 다른목록 %}", ("{{ r.a }}", "{{ s.b }}"),
                       "{%tr endfor %}", "{%tr endfor %}"))
        self.assertFalse(inspect_template("양식.docx", nested)["supported"])

    def test_plain_placeholders_keep_the_original_engine(self):
        document = Document()
        document.add_paragraph("{{화면 이름}}")
        found = inspect_template("양식.docx", docx(document))
        self.assertEqual([(item["text"], item["location"]) for item in found["fields"]], [("{{화면 이름}}", "본문 · 문단 1")])


if __name__ == "__main__":
    unittest.main()
