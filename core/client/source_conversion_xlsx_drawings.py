"""Excel 시트 위에 놓인 글상자·그림 속 글자와 셀 메모를 읽는다(D-204).

차트의 값은 셀에 있어 이미 읽었으므로 경고만 남긴다. 읽지 못한 그림과 포함 개체는 미독으로 남긴다.
"""
import posixpath
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from .source_conversion_word import MAX_PICTURE_BYTES, MIN_FRACTION, TEXT_BOX, settled_picture
from .source_conversion_xlsx import NS, OFFICE_REL, part_path, workbook_parts

XDR = "{http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "{" + OFFICE_REL.rstrip("/") + "}"
S = "{" + NS + "}"
CHARTS = {"http://schemas.openxmlformats.org/drawingml/2006/chart",
          "http://schemas.microsoft.com/office/drawing/2014/chartex"}
PAGE_AREA = 7_560_000 * 10_692_000  # 시트에는 쪽 넓이가 없어 A4로 비교한다.


def _relations(archive, part):
    """관계 ID → (종류, 파일 안 경로). 바깥을 가리키면 경로가 None이다."""
    name = posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels")
    try:
        root = ET.fromstring(archive.read(name))
    except KeyError:
        return {}
    return {item.get("Id"): (item.get("Type", "").rsplit("/", 1)[-1], None if item.get("TargetMode") == "External"
                             else part_path(item.get("Target", ""), posixpath.dirname(part))) for item in root}


def _paragraphs(node, paragraph, text):
    lines = ["".join(item.text or "" for item in line.iter(text)) for line in node.iter(paragraph)]
    return "\n".join(re.sub(r"\s+", " ", line).strip() for line in lines if line.strip())


def _anchor(anchor, archive, relations, result, scope, picture_text):
    output = []
    for shape in anchor.iter(XDR + "sp"):
        if text := _paragraphs(shape, A + "p", A + "t"):
            output.append(TEXT_BOX + "\n" + text)
    for frame in anchor.iter(A + "graphicData"):
        if frame.get("uri") in CHARTS:
            result.note("chart_not_read_values_come_from_cells", scope, unread=False)
        else:
            result.note("embedded_diagram_or_object_not_read", scope)
    for picture in anchor.iter(XDR + "pic"):
        extent = picture.find(XDR + "spPr/" + A + "xfrm/" + A + "ext")
        try:
            fraction = int(extent.get("cx")) * int(extent.get("cy")) / PAGE_AREA
        except (AttributeError, TypeError, ValueError):
            fraction = 1.0
        # 크기가 0으로 적힌 파일은 크기를 모르는 것으로 본다.
        if 0 < fraction < MIN_FRACTION:
            result.note("small_picture_not_ocr", scope, unread=False)
            continue
        blip = picture.find(".//" + A + "blip")
        kind, path = relations.get(blip.get(R + "embed") if blip is not None else None, (None, None))
        try:
            readable = kind == "image" and path is not None and archive.getinfo(path).file_size <= MAX_PICTURE_BYTES
        except KeyError:
            readable = False
        if picture_text is None or not readable:
            result.note("picture_content_not_read", scope)
        elif text := settled_picture(picture_text(archive.read(path)), result, scope):
            output.append(text)
    return output


def notes(path, result, picture_text):
    """시트마다 놓인 자리를 제목으로 한 글. 없으면 빈 문자열이다."""
    output, comments = [], []
    with ZipFile(path) as archive:
        _, _, sheets = workbook_parts(archive)
        for sheet, part in sheets:
            for kind, target in _relations(archive, part).values():
                if kind in {"oleObject", "package"}:
                    result.note("embedded_diagram_or_object_not_read", sheet)
                elif kind == "comments" and target:
                    for item in ET.fromstring(archive.read(target)).iter(S + "comment"):
                        text = " / ".join("".join(node.text or "" for node in item.iter(S + "t")).split("\n")).strip(" /")
                        if text:
                            comments.append(f"- {sheet}!{item.get('ref')}: {text}")
                elif kind == "drawing" and target:
                    relations = _relations(archive, target)
                    for anchor in ET.fromstring(archive.read(target)):
                        start = anchor.find(XDR + "from")
                        scope = sheet
                        if start is not None:
                            from openpyxl.utils.cell import get_column_letter
                            scope += "!" + get_column_letter(int(start.findtext(XDR + "col")) + 1) \
                                + str(int(start.findtext(XDR + "row")) + 1)
                        found = _anchor(anchor, archive, relations, result, scope, picture_text)
                        if found:
                            output.append(f"### {scope}\n" + "\n\n".join(found))
    if comments:
        output.append("### 메모\n" + "\n".join(comments))
    return "\n\n".join(output)
