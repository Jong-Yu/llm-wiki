"""Word 문서의 본문 문단·표 밖에 있는 글(글상자·그림 속 글자·머리글·바닥글·각주·메모)을 읽는다(D-204).

python-docx의 문단 글에는 들어 있지 않으므로 따로 꺼낸다. 놓인 문단·표 바로 뒤에 두고, 읽지 못한 것만 미독으로 남긴다.
"""
from lxml import etree
import re

from .source_conversion_report import LOW_CONFIDENCE

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
VML = "{urn:schemas-microsoft-com:vml}"
FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"
OBJECTS = {"{http://schemas.openxmlformats.org/drawingml/2006/chart}chart",
           "{http://schemas.openxmlformats.org/drawingml/2006/diagram}relIds",
           "{urn:schemas-microsoft-com:office:office}OLEObject"}
MIN_FRACTION = .01      # 쪽 넓이에서 이보다 작은 그림(로고·아이콘)은 읽지 않는다. PDF·PPT와 같다.
MAX_PICTURE_BYTES = 20 * 1024 * 1024
TEXT_BOX = "[글상자]"
SECTIONS = (("header", "머리글"), ("footer", "바닥글"), ("footnotes", "각주"), ("endnotes", "미주"), ("comments", "메모"))
_PAGE_NUMBER = re.compile(r"(?:page|of|쪽|페이지|\d|[\s\-–—/|.·])*", re.I)
_PAGE_FIELD = re.compile(r"\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b", re.I)


def _walk(node):
    """같은 그림을 옛 형식으로 한 번 더 담은 Fallback은 건너뛴다."""
    for child in node:
        if child.tag != FALLBACK:
            yield child
            yield from _walk(child)


def _pagination_results(root):
    """쪽 번호 필드의 표시값만 제외한다. 필드가 중첩되거나 명령이 여러 instrText에 나뉠 수 있다."""
    excluded = set()
    fields = []
    items = list(_walk(root))
    for index, item in enumerate(items):
        if item.tag == W + "fldSimple" and _PAGE_FIELD.match(item.get(W + "instr", "")):
            excluded.update(item.iter())
        elif item.tag == W + "instrText" and fields:
            fields[-1]["code"].append(item.text or "")
        elif item.tag == W + "fldChar":
            kind = item.get(W + "fldCharType")
            if kind == "begin":
                fields.append({"code": [], "start": None})
            elif kind == "separate" and fields and _PAGE_FIELD.match("".join(fields[-1]["code"])):
                fields[-1]["start"] = index + 1
            elif kind == "end" and fields:
                start = fields.pop()["start"]
                if start is not None:
                    excluded.update(items[start:index])
    return excluded


def _text(node, *, excluded=()):
    """문단마다 한 줄. 글상자 안의 글은 바깥 문단에 섞지 않는다."""
    lines = []
    for paragraph in [item for item in [node, *_walk(node)] if item.tag == W + "p"]:
        line = ""
        for item in _walk(paragraph):
            if item in excluded:
                continue
            owner = next(parent for parent in item.iterancestors() if parent.tag == W + "p")
            if owner is not paragraph:
                continue
            if item.tag == W + "t":
                line += item.text or ""
            elif item.tag in {W + "tab", W + "br"} and item.getparent().tag == W + "r":
                line += " "
        if line.strip():
            lines.append(re.sub(r"\s+", " ", line).strip())
    return "\n".join(lines)


def _fraction(node, page_area):
    frame = next((item for item in node.iterancestors() if item.tag in {WP + "inline", WP + "anchor"}), None)
    extent = frame.find(WP + "extent") if frame is not None else None
    try:
        return int(extent.get("cx")) * int(extent.get("cy")) / page_area
    except (AttributeError, TypeError, ValueError, ZeroDivisionError):
        return 1.0  # 크기를 모르면 작다고 보지 않는다.


def settled_picture(found, result, scope):
    """그림을 읽은 결과를 표시와 함께 돌려준다. 글자가 없거나 읽지 못했으면 이유를 남기고 None이다."""
    if found is None:
        result.note("picture_without_readable_text", scope, unread=False)
        return None
    for code in found.get("warnings", []):
        result.note(code, scope, unread=False)
    if "failure" in found:
        result.note(found["failure"], scope)
        return None
    if found["low_confidence"]:
        result.note("ocr_low_or_missing_confidence_picture_text_retained", scope, unread=False)
        # Excel의 그림은 놓인 셀과 별개로 통합 문서 단위에 보관한다.
        result.note(LOW_CONFIDENCE, "workbook" if result.result["format"] == "xlsx" else scope)
    label = "AI 전사" if found.get("origin") == "ai_picture_reading" else "OCR"
    return f"[그림 속 글자 · {label}]\n" + found["text"]


def block_extras(block, part, page_area, result, scope, picture_text):
    """문단·표 하나에 놓인 글상자와 그림의 글자를 순서대로 돌려준다."""
    output, seen = [], set()
    for node in _walk(block):
        if node.tag == W + "txbxContent":
            if text := _text(node):
                output.append(TEXT_BOX + "\n" + text)
        elif node.tag in OBJECTS:
            result.note("docx_chart_diagram_or_embedded_object_not_read", scope)
        elif node.tag in {A + "blip", VML + "imagedata"}:
            reference = node.get(R + "embed") or node.get(R + "id")
            if _fraction(node, page_area) < MIN_FRACTION:
                result.note("small_picture_not_ocr", scope, unread=False)
                continue
            if reference in seen:
                continue
            seen.add(reference)
            try:
                raw = part.related_parts[reference].blob
            except (KeyError, AttributeError):
                raw = b""  # 문서 밖을 가리키는 그림
            if picture_text is None or not raw or len(raw) > MAX_PICTURE_BYTES:
                result.note("picture_content_not_read", scope)
                continue
            if text := settled_picture(picture_text(raw), result, scope):
                output.append(text)
    return "\n\n".join(output)


def package_notes(document, result):
    """머리글·바닥글에서만 쪽 번호를 제외하고 각주·미주·메모의 숫자는 보존한다."""
    found = {kind: [] for kind, _ in SECTIONS}
    for part in document.part.package.iter_parts():
        match = re.fullmatch(r"/word/(header|footer|footnotes|endnotes|comments)\d*\.xml", str(part.partname))
        if not match:
            continue
        root = getattr(part, "element", None)
        if root is None:
            root = etree.fromstring(part.blob, etree.XMLParser(resolve_entities=False, no_network=True))
        kind = match[1]
        if kind in {"header", "footer"}:
            text = _text(root, excluded=_pagination_results(root))
            values = [] if _PAGE_NUMBER.fullmatch(text) else [text]
            if any(item.tag in {A + "blip", VML + "imagedata"} for item in _walk(root)):
                result.note("header_or_footer_picture_not_ocr", kind, unread=False)
        else:
            # 구분선처럼 Word가 만든 항목에는 type이 있다.
            values = [_text(item) for item in root if item.get(W + "type") in {None, "normal"}]
        for value in values:
            if value and value not in found[kind]:
                found[kind].append(value)
    return "\n\n".join(f"### {title}\n\n" + "\n".join("- " + value.replace("\n", " / ") for value in found[kind])
                       for kind, title in SECTIONS if found[kind])
