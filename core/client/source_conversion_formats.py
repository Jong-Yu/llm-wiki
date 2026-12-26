"""개인 PC의 문자 변환. 원본을 수정하지 않고 실제 읽은 위치와 미독을 기록한다.

라이브러리는 해당 형식을 실행할 때만 import한다. 도구 부재·부분 실패도 결과이며,
문자 추출 성공을 원본 전체 또는 의미 정확성의 검증으로 표시하지 않는다.
"""

from hashlib import sha256
from importlib import metadata, util
from io import BytesIO
from pathlib import Path
import json
import math
import re
import unicodedata
from zipfile import ZipFile
from xml.etree import ElementTree

from . import picture_ocr
from . import source_conversion_xlsx as xlsx_view
from . import source_conversion_presentation as presentation_view
from . import source_conversion_relations as relations_view
from . import source_conversion_tables as tables_view
from .source_conversion_report import CheckpointError, Conversion, OutputLimit, LOW_CONFIDENCE, MAX_TEXT, MAX_UNITS

MAX_PAGES = 500
MAX_PIXELS = 40_000_000
PDF_OCR_DPI = 300
# 내장 문자 판독 신호(D-157). 대체·사용자 정의·제어 문자가 이 비율 이상이거나,
# 글자·숫자가 이 비율 미만이면 깨진 내장 문자로 보고 OCR한다.
PDF_TEXT_MAX_ODD = .3
PDF_TEXT_MIN_ALNUM = .3
# 정상 내장 문자가 있는 쪽은 그림 영역만 따로 읽어 덧붙인다(D-159). 쪽 면적의 이 비율보다 작은
# 그림(로고·아이콘)은 읽지 않고, 읽은 결과도 글자 수·신뢰도가 기준 미만이면 배경 잡음으로 버린다.
PDF_IMAGE_OCR_MIN_FRACTION = .01
PDF_IMAGE_OCR_MAX_PER_PAGE = 12
PDF_IMAGE_TEXT_MIN_CHARS = 8
PDF_IMAGE_TEXT_MIN_CONFIDENCE = 50
PAGE_TEXT_MIN_CHARS = 12
CODE_PICTURE = "ocr_code_picture_symbols_may_be_missing"
PACKAGES = {"pypdf": "pypdf", "pypdfium2": "pypdfium2", "openpyxl": "openpyxl",
            "python-docx": "docx", "Pillow": "PIL"}


def diagnostics():
    """설치 여부를 조회할 뿐 설치하거나 로그인/정책을 바꾸지 않는다."""
    packages = {}
    for distribution, module in PACKAGES.items():
        try:
            version = metadata.version(distribution) if util.find_spec(module) else None
        except (ImportError, metadata.PackageNotFoundError):
            version = None
        packages[distribution] = {"available": version is not None, "version": version,
                                  "install": f"Install the personal runtime dependency: {distribution}"}
    return {"packages": packages, "ocr": picture_ocr.diagnostics()}


def location(kind, **kwargs):
    return {"kind": kind, **kwargs}


class DependencyMissing(Exception):
    def __init__(self, name):
        self.name = name


class OcrFailure(Exception):
    """외부 OCR의 알려진 실패 종류만 보고에 노출한다."""


def require(module, package=None):
    if util.find_spec(module) is None:
        raise DependencyMissing(package or module)


def check_archive(path):
    """압축 해제 전에 총 크기/항목 수를 제한한다. 원본 ZIP은 수정하지 않는다."""
    with ZipFile(path) as archive:
        info = archive.infolist()
        if len(info) > 10000 or sum(item.file_size for item in info) > 128 * 1024 * 1024:
            raise OutputLimit()


def ocr_engine():
    """읽기 전에 실행 라이브러리·모델을 확인한다. 준비되지 않으면 알려진 실패로 멈춘다."""
    state = picture_ocr.diagnostics()
    if not state["ready"]:
        raise DependencyMissing("ocr_" + state["status"])
    try:
        return picture_ocr.load()
    except Exception:
        raise OcrFailure("ocr_engine_failed") from None


def _read(action, *args):
    """엔진 내부 오류의 원문 대신 알려진 실패 종류만 보고에 남긴다."""
    try:
        return action(*args)
    except MemoryError:
        raise
    except Exception:
        raise OcrFailure("ocr_engine_failed") from None


def _white_background(image):
    from PIL import Image
    rgba = image.convert("RGBA")
    background = Image.new("RGBA", rgba.size, "white")
    return Image.alpha_composite(background, rgba).convert("RGB")


def ocr_region_text(image, engine):
    """그림 한 장의 문자를 읽는다(D-159·D-198). 신뢰도·글자 수가 기준 미만인 잡음은 None으로 버린다.

    방향 보정은 하지 않는다. 화면 캡처·도식 그림은 바로 선 것으로 보고, 문자를 사전·추측으로 교정하지 않는다.
    코드 그림은 신뢰도가 높아도 기호가 빠질 수 있어 저신뢰와 같은 확인 대상으로 돌려준다.
    """
    if image.width * image.height > MAX_PIXELS:
        raise OutputLimit()
    if image.width < 16 or image.height < 8:
        return None
    lines = _read(picture_ocr.read_lines, engine, _white_background(image))
    state = picture_ocr.assess(lines)
    if state["count"] < PDF_IMAGE_TEXT_MIN_CHARS or state["score"] < PDF_IMAGE_TEXT_MIN_CONFIDENCE:
        return None
    text = picture_ocr.reading_text(lines)
    if len(text.encode("utf-8")) > MAX_TEXT:
        raise OutputLimit()
    return {"text": text, "score": state["score"], "count": state["count"], "weak": state["weak"],
            "code": state["code"], "low_confidence": state["low_confidence"],
            "warnings": [CODE_PICTURE] if state["code"] else []}


def ocr_image(image, *, note=None, pictures=None):
    """스캔한 쪽·이미지 파일 전체를 읽는다. 방향을 확인하고, 짧거나 자신 없는 결과는 확인 대상으로 남긴다."""
    from PIL import ImageOps
    note = note or (lambda code, **kwargs: None)
    if image.width * image.height > MAX_PIXELS:
        raise OutputLimit()
    # 카메라의 방향 메타데이터를 적용하고 투명 영역은 종이색으로 합성한다.
    exif = image.getexif().get(274, 1)
    page = _white_background(ImageOps.exif_transpose(image))

    def read():
        lines, turned = _read(picture_ocr.upright, ocr_engine(), page)
        state = picture_ocr.assess(lines)
        # 짧은 표제·접수 번호는 앞뒤 글로 오류를 알아채기 어려우므로 신뢰도가 높아도 다시 확인할 대상이다.
        return {**state, "text": picture_ocr.reading_text(lines), "applied": turned,
                "warnings": [CODE_PICTURE] if state["code"] else [],
                "low_confidence": state["low_confidence"] or 0 < state["count"] < PAGE_TEXT_MIN_CHARS}
    if pictures is None:
        state = read()
    else:
        state = pictures.settle("page:" + sha256(page.tobytes()).hexdigest() + f":{page.size}",
                                lambda found: page.rotate(-found["applied"], expand=True), read)
    text, applied = state["text"], state["applied"]
    if len(text.encode("utf-8")) > MAX_TEXT:
        raise OutputLimit()
    if applied:
        note("ocr_orientation_corrected_manual_review_required", unread=False)
    for code in state["warnings"]:
        note(code, unread=False)
    if state.get("origin"):
        note(state["origin"], unread=False)
    if text and state["low_confidence"]:
        note(LOW_CONFIDENCE, unread=True)
    note(f"ocr_exif={exif if exif in range(1, 9) else 'unknown'};applied_clockwise={applied};"
         f"mean_line_confidence={None if state['score'] is None else round(state['score'], 2)};"
         "confidence_is_not_accuracy", unread=False)
    return text


def picture_reader(pictures=None):
    """슬라이드 그림 파일의 문자를 읽는 함수(D-159). 같은 그림은 한 번만 읽고, 실패는 알려진 코드로 돌려준다."""
    state = {"cache": {}}

    def read(raw):
        key = sha256(raw).hexdigest()
        if key in state["cache"]:
            return state["cache"][key]
        from PIL import Image
        try:
            with Image.open(BytesIO(raw)) as source:
                if source.width * source.height > MAX_PIXELS:
                    return {"failure": "picture_too_large_not_read"}
                picture = source.convert("RGBA")
        except (OSError, ValueError, Image.DecompressionBombError):
            # EMF·WMF·SVG 등 그림 형식을 읽지 못하면 미독으로 남긴다.
            return {"failure": "picture_format_not_read"}
        try:
            found = _region(pictures, "picture:" + key, picture, state)
        except DependencyMissing as error:
            return {"failure": "dependency_missing:" + error.name}
        except OcrFailure as error:
            return {"failure": str(error)}
        except OutputLimit:
            return {"failure": "picture_too_large_not_read"}
        state["cache"][key] = found
        return found
    return read


def _region(pictures, key, image, state):
    """그림 한 장을 읽고, 기록이 있으면 다시 읽을 그림을 남기거나 이미 받은 AI 답을 쓴다."""
    def read():
        if "engine" not in state:
            state["engine"] = ocr_engine()
        return ocr_region_text(image, state["engine"])

    if pictures is None:
        return read()
    return pictures.settle(key, lambda found: _white_background(image), read)


def pdf_text_problem(text):
    """내장 문자의 판독 불가 신호만 본다. 읽을 수 있다고 판정해도 정확도를 보증하지 않는다."""
    # 차례의 점선은 글이 깨진 신호가 아니다.
    visible = [char for char in re.sub(r"(?:[·.…‥]\s?){6,}", " ", text) if not char.isspace()]
    if not visible:
        return "pdf_text_empty"
    odd = sum(char == "\ufffd" or unicodedata.category(char) in ("Co", "Cc", "Cs", "Cn") for char in visible)
    if odd >= max(3, len(visible) * PDF_TEXT_MAX_ODD):
        return "pdf_text_replacement_private_or_control_characters"
    if len(visible) >= 10 and sum(char.isalnum() for char in visible) < len(visible) * PDF_TEXT_MIN_ALNUM:
        return "pdf_text_mostly_symbols"
    return None


def pdf_image_regions(document, index, minimum=PDF_IMAGE_OCR_MIN_FRACTION):
    """쪽 안 그림 객체(서식 묶음 안 포함)의 쪽 면적 비율과 위치. 쪽 밖으로 나간 부분은 뺀다.

    minimum 이상인 그림만 원본 해상도 그림을 꺼낸다. 위치는 쪽 왼쪽 위 기준 백분율이다.
    """
    import pypdfium2.raw as pdfium_c
    page = document[index]
    try:
        left, bottom, right, top = page.get_bbox()
        width, height = right - left, top - bottom
        if width <= 0 or height <= 0:
            raise ValueError("empty page box")
        regions = []
        for item in page.get_objects(filter=(pdfium_c.FPDF_PAGEOBJ_IMAGE,)):
            # 그림의 단위 사각형에 안쪽 서식부터 차례로 적용한 뒤 쪽 경계로 자른다.
            matrix, parent = item.get_matrix(), item.container
            while parent is not None:
                matrix = matrix.multiply(parent.get_matrix())
                parent = parent.container
            x0, y0, x1, y1 = matrix.on_rect(0, 0, 1, 1)
            shown_width = max(0.0, min(x1, right) - max(x0, left))
            shown_height = max(0.0, min(y1, top) - max(y0, bottom))
            region = {"fraction": shown_width * shown_height / (width * height),
                      "box": tuple(round(value * 100) for value in ((max(x0, left) - left) / width,
                          (top - min(y1, top)) / height, shown_width / width, shown_height / height))}
            if region["fraction"] >= minimum:
                # PDFium이 소유한 원본 그림 버퍼이므로 직접 닫지 않고 복사본만 쓴다.
                region["image"] = item.get_bitmap(render=False).to_pil().convert("RGBA")
            regions.append(region)
        return regions
    finally:
        page.close()


def pdf(path, result, ocr, *, selected_page=None, pictures=None):
    require("pypdf")
    from pypdf import PdfReader
    reader = PdfReader(path)
    state = {"cache": {}}

    def document():
        if "document" not in state:
            require("pypdfium2")
            import pypdfium2
            state["document"] = pypdfium2.PdfDocument(str(path))
        return state["document"]

    def regions(index):
        return pdf_image_regions(document(), index)

    def read_region(image):
        # 같은 그림(장 구분 배경 등)은 문서 안에서 한 번만 읽는다.
        key = sha256(image.tobytes()).hexdigest() + f":{image.size}"
        if key not in state["cache"]:
            state["cache"][key] = _region(pictures, "region:" + key, image, state)
        return state["cache"][key]

    def relations(index, boxes):
        return relations_view.pdf_page_relations(document(), index, tables=boxes)

    def tables(index):
        return tables_view.page_tables(document(), index)

    try:
        _pdf_pages(path, reader, result, ocr, selected_page, regions, read_region, relations, tables, pictures,
                   lambda index: tables_view.page_text(document(), index))
    finally:
        if "document" in state:
            state["document"].close()


def _pdf_pages(path, reader, result, ocr, selected_page, regions, read_region, relations, tables, pictures,
               stored_text):
    if reader.is_encrypted:
        result.note("encrypted_pdf_not_read", "whole source")
        return
    count = len(reader.pages)
    result.result["total_units"] = count
    if selected_page is not None:
        if not 1 <= selected_page <= count:
            result.note("selected_pdf_page_out_of_range", "PDF")
            return
        # 후보를 전체 문서 변환 완료로 오인하지 않도록 건드리지 않은 범위를 남긴다.
        result.note("selected_pdf_page_ocr_candidate", f"page {selected_page}", unread=False)
        if selected_page > 1:
            result.note("not_selected_for_page_ocr", f"pages 1-{selected_page - 1}")
        if selected_page < count:
            result.note("not_selected_for_page_ocr", f"pages {selected_page + 1}-{count}")
    indices = [selected_page - 1] if selected_page is not None else range(min(count, MAX_PAGES))
    summary = {"small": [], "added": [], "no_text": [], "relations": [], "review": [], "relation_failed": [],
               "tables": [], "table_failed": []}
    for index in indices:
        page = reader.pages[index]
        scope = f"page {index + 1}"
        text, method, problem, image_regions, boxes = "", "pdf_text", None, None, []
        try:
            # 선택 쪽 재인식에서는 깨진 내장 문자 추출 때문에 OCR까지 막지 않는다.
            if selected_page is None:
                # 띄어쓰기·문장부호 위치는 PDFium이 정확하다. 읽지 못한 쪽만 pypdf로 다시 읽는다.
                try:
                    text = stored_text(index)
                    problem = pdf_text_problem(text)
                except Exception:
                    problem = "pdf_text_empty"
                if problem:
                    text = page.extract_text() or ""
                    problem = pdf_text_problem(text)
                needs_ocr = problem is not None
                # 정상 내장 문자를 기본으로 쓰고 그림은 영역만 따로 읽어 덧붙인다(D-157·D-159).
                if not needs_ocr and ocr == "auto":
                    try:
                        image_regions = regions(index)
                    except DependencyMissing:
                        raise
                    except Exception:
                        # 그림 위치를 재지 못하면 그림 안 문자를 놓치지 않도록 전체 쪽 OCR을 유지한다.
                        result.note("pdf_image_size_unknown_whole_page_ocr_kept", scope, unread=False)
                        needs_ocr = True
            else:
                needs_ocr = True
            if selected_page is not None or ocr == "always" or (ocr == "auto" and needs_ocr):
                if problem and problem != "pdf_text_empty":
                    result.ocr_note(scope, problem + "_ocr_used")
                require("pypdfium2")
                require("PIL", "Pillow")
                import pypdfium2
                with pypdfium2.PdfDocument(str(path)) as document:
                    rendered = document[index]
                    try:
                        width, height = rendered.get_size()
                        if width * height * 4 > MAX_PIXELS:
                            raise OutputLimit()
                        # 300 dpi 목표. 기존 144 dpi에서도 상한을 넘는 페이지는 계속 거부한다.
                        scale = min(PDF_OCR_DPI / 72, math.sqrt(MAX_PIXELS / (width * height)))
                        while math.ceil(width * scale) * math.ceil(height * scale) > MAX_PIXELS:
                            scale *= .999
                        result.ocr_note(scope, f"pdf_rotation_metadata={page.rotation};render_applies_metadata;"
                                        f"ocr_render_scale={scale:.4f};target_dpi={PDF_OCR_DPI}")
                        bitmap = rendered.render(scale=scale)
                        try:
                            converted = ocr_image(bitmap.to_pil(), pictures=pictures,
                                note=lambda code, **kwargs: result.ocr_note(scope, code, **kwargs))
                        finally:
                            bitmap.close()
                    finally:
                        rendered.close()
                if converted.strip():
                    text, method = converted, "ocr"
                    result.result["method"] = "ocr"
                else:
                    result.note("ocr_no_text_detected_manual_review_required", scope)
            elif needs_ocr:
                result.note("ocr_required_but_disabled", scope)
            else:
                text, boxes = _with_tables(text, tables, index, summary)
            if image_regions and method == "pdf_text":
                text = _with_image_text(text, image_regions, read_region, result, scope, summary, index + 1)
        except DependencyMissing as error:
            result.note("dependency_missing:" + error.name, scope)
        except OcrFailure as error:
            result.note(str(error), scope)
        except OutputLimit:
            result.note("page_render_or_text_limit", scope)
        except CheckpointError:
            raise
        except Exception:
            result.note("pdf_page_or_ocr_failed", scope)
        if selected_page is None and method == "pdf_text" and text.strip():
            # 도식이 있으면 상자·선 위치로 추정한 관계를 덧붙인다(D-160). 실패해도 쪽 변환은 계속한다.
            try:
                block, status = relations(index, boxes)
            except Exception:
                summary["relation_failed"].append(index + 1)
            else:
                if status == "added":
                    text = text.rstrip() + "\n\n" + block + "\n"
                    summary["relations"].append(index + 1)
                elif status == "review":
                    summary["review"].append(index + 1)
        if not text.strip():
            result.note("no_text_detected_manual_review_required", scope)
        result.add(f"page-{index + 1}", location("pages", start=index + 1, end=index + 1), text, method)
    if selected_page is None and count > MAX_PAGES:
        result.note("page_limit", f"pages {MAX_PAGES + 1}-{count}")
    # 쪽마다 경고를 늘리지 않고 쪽 번호를 묶어서 남긴다.
    for code, numbers in (("pdf_text_kept_small_images_not_ocr", summary["small"]),
                          ("pdf_image_text_added_marked_as_ocr", summary["added"]),
                          ("pdf_images_without_readable_text", summary["no_text"]),
                          ("pdf_diagram_relations_added_estimated_by_position", summary["relations"]),
                          ("pdf_diagram_relations_need_review", summary["review"]),
                          ("pdf_diagram_relations_failed", summary["relation_failed"]),
                          ("pdf_ruled_tables_read_by_position", summary["tables"]),
                          ("pdf_ruled_tables_failed", summary["table_failed"])):
        for offset in range(0, len(numbers), 40):
            # AI 해석 후보 목록은 분석 단계가 쪽 그림을 붙일 때 읽으므로 상한에 밀리지 않게 남긴다(D-169).
            result.note(code, "pages " + ",".join(map(str, numbers[offset:offset + 40])), unread=False,
                        reserved=code == "pdf_diagram_relations_need_review")
    result.note("layout_annotations_images_and_reading_order_not_verified", "PDF", unread=False)


def _with_tables(text, tables, index, summary):
    """선으로 칸을 나눈 표의 글자를 그 자리에서 표로 바꾼다(D-200). 실패하면 쪽 글을 그대로 둔다."""
    try:
        found = tables(index)
        view, count = tables_view.replace_tables(text, found) if found else (text, 0)
    except Exception:
        summary["table_failed"].append(index + 1)
        return text, []
    if count:
        summary["tables"].append(index + 1)
    return view, [table["box"] for table in found] if count == len(found) else []


def _with_image_text(text, regions, read_region, result, scope, summary, number):
    """내장 문자 뒤에 그림 영역의 OCR 문자를 위치와 함께 덧붙인다. 내장 문자는 바꾸지 않는다."""
    readable = sorted((region for region in regions if "image" in region), key=lambda region: region["box"][1::-1])
    if len(readable) < len(regions):
        summary["small"].append(number)
    if len(readable) > PDF_IMAGE_OCR_MAX_PER_PAGE:
        result.note("pdf_image_ocr_limit_remaining_images_not_read", scope)
        largest = sorted(readable, key=lambda region: -region["fraction"])[:PDF_IMAGE_OCR_MAX_PER_PAGE]
        readable = [region for region in readable if any(region is chosen for chosen in largest)]
    sections, low = [], False
    for region in readable:
        try:
            found = read_region(region["image"])
        except OutputLimit:
            result.note("pdf_image_too_large_not_read", scope)
            continue
        except OcrFailure as error:
            result.note(str(error), scope)
            continue
        if found is None:
            continue
        for code in found.get("warnings", []):
            result.note(code, scope, unread=False)
        left, top, width, height = region["box"]
        sections.append(f"[그림 속 글자 {len(sections) + 1} · 쪽 안 위치: 왼쪽 {left}% 위 {top}% "
                        f"크기 {width}%×{height}% · {'AI 전사' if found.get('origin') else 'OCR'}]\n{found['text']}")
        low = low or found["low_confidence"]
    if not sections:
        if readable:
            summary["no_text"].append(number)
        return text
    summary["added"].append(number)
    if low:
        # 기존 저신뢰 검토·등록 계속 흐름(D-153·D-154)이 그대로 다루는 같은 표시를 쓴다.
        result.note(LOW_CONFIDENCE, scope)
    return text.rstrip() + "\n\n" + "\n\n".join(sections) + "\n"


def cell_text(value):
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def preserve_xlsx_cell_blocks(result):
    cells = [unit for unit in result.result["units"] if unit["location"]["kind"] == "cells"]
    contents = xlsx_view.cell_blocks(cells)
    size = sum(len(value.encode("utf-8")) for value in contents)
    other = sum(len(unit["content"].encode("utf-8")) for unit in result.result["units"] if unit["location"]["kind"] != "cells")
    if size + other > MAX_TEXT:
        result.note("cell_literal_blocks_output_limit", "workbook")
        return
    for unit, content in zip(cells, contents):
        unit["content"] = content
    result.total_bytes = size + other


def xlsx(path, result, *, picture_text=None):
    require("openpyxl")
    check_archive(path)
    from openpyxl import load_workbook
    # 서버의 검증된 작업 사본 이름은 확장자 없는 original이다. 바이트로 연다.
    raw = Path(path).read_bytes()
    formulas = load_workbook(BytesIO(raw), read_only=True, data_only=False, keep_links=False)
    values = load_workbook(BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    raw_formulas, populated_bounds = {}, {}
    structure, structure_text = None, ""
    safe_view = True
    result.result["execution"]["converter"] = "openpyxl"
    try:
        try:
            raw_formulas = xlsx_view.raw_formula_cells(path)
        except (OSError, ValueError, KeyError, ElementTree.ParseError, StopIteration):
            result.note("original_formula_cache_metadata_not_read", "workbook")
            safe_view = False
        try:
            structure = xlsx_view.read_structure(path, populated_bounds=populated_bounds)
            structure_text = xlsx_view.structure_markdown(structure)
            for issue in structure["issues"]:
                result.note(issue["code"], issue["scope"])
                safe_view = False
        except CheckpointError:
            raise
        except (OSError, ValueError, KeyError, ElementTree.ParseError, StopIteration):
            result.note("original_workbook_structure_not_read", "workbook")
            safe_view = False
        for sheet_index, sheet in enumerate(formulas, 1):
            # 저장된 dimension이 실제 값보다 작아도 수식과 캐시를 같은 범위로 읽는다.
            rows, columns = populated_bounds.get(sheet.title, (sheet.max_row, sheet.max_column))
            if len(sheet.title) > 200 or (rows or 0) * (columns or 0) > 1_000_000:
                result.note("worksheet_dimension_limit", f"sheet {sheet_index}")
                safe_view = False
                continue
            if rows == 0:
                continue
            cached_rows = values[sheet.title].iter_rows(max_row=rows, max_col=columns)
            for row, cached_row in zip(sheet.iter_rows(max_row=rows, max_col=columns), cached_rows):
                for cell, cached in zip(row, cached_row):
                    if cell.value is None:
                        continue
                    text = cell_text(cell.value)
                    if cell.data_type == "f":
                        original = raw_formulas.get((sheet.title, cell.coordinate))
                        formula = cell.value if isinstance(cell.value, str) else getattr(cell.value, "text", None)
                        if formula is None:
                            formula = "=" + (original["formula"] if original else "")
                            result.note("formula_representation_not_verified", f"{sheet.title}!{cell.coordinate}")
                        empty_string = original is not None and original["cached_type"] == "str" and original["cached_raw"] == ""
                        text = "formula: " + formula + "\ncached_value: " + (cell_text(cached.value) if cached.value is not None
                                                                                   else '""' if empty_string else "[unavailable]")
                        if original is not None:
                            text += "\ncached_raw: " + json.dumps(original["cached_raw"], ensure_ascii=False)
                            text += "\ncached_type: " + original["cached_type"]
                            text += "\nformula_raw: " + json.dumps(original["formula"], ensure_ascii=False)
                            if original["attributes"]:
                                text += "\nformula_attributes: " + json.dumps(original["attributes"], ensure_ascii=False, sort_keys=True)
                            if original["cached_type"] == "e":
                                result.note("formula_cached_error_retained_not_recalculated", f"{sheet.title}!{cell.coordinate}", unread=False)
                        if cached.value is None and not empty_string:
                            result.note("formula_cached_value_unavailable", f"{sheet.title}!{cell.coordinate}")
                    result.add(f"sheet-{sheet_index}-{cell.coordinate}",
                        location("cells", sheet=sheet.title, cells=cell.coordinate), text, "xlsx_values")
        try:
            from . import source_conversion_xlsx_drawings as drawings_view
            notes = drawings_view.notes(path, result, picture_text)
        except CheckpointError:
            raise
        except (OSError, ValueError, KeyError, TypeError, ElementTree.ParseError, StopIteration):
            result.note("embedded_images_charts_drawings_not_read", "workbook")
            notes = ""
    finally:
        formulas.close()
        values.close()
    if structure is not None:
        for issue in xlsx_view.non_anchor_issues(structure, result.result["units"]):
            # 화면에 보이지 않는 값일 수 있지만 글자는 칸 기록에 남아 있으므로 미독이 아니다.
            result.note(issue["code"], issue["scope"], unread=False)
    result.note("raw_values_and_formulas_only_no_recalculation_or_visual_layout", "workbook", unread=False)
    # 구조 설명을 맨 앞에 두고, 정확한 셀 기록은 코드 블록에 보존해 원문의 Markdown 기호가 문법으로 사라지지 않게 한다.
    if structure_text:
        # 구조와 그림·메모는 같은 통합 문서 위치이므로 한 단위로 보관한다.
        result.add("workbook-structure", location("whole"), structure_text + notes, "xlsx_structure")
        result.result["units"].insert(0, result.result["units"].pop())
    elif notes:
        result.add("workbook-notes", location("whole"), notes, "xlsx_values")
    preserve_xlsx_cell_blocks(result)


DOCX_MARKS = "docx_heading_and_list_marks_from_paragraph_styles"


def docx_mark(paragraph, qn):
    """문단 스타일의 제목 수준·목록 여부를 Markdown 표시로 바꾼다. 글자·번호는 만들지 않는다."""
    if not paragraph.text.strip():
        return ""
    level, listed, style = None, None, paragraph.style
    properties = [paragraph._p.pPr]
    while style is not None and len(properties) < 12:
        name = style.name or ""
        if level is None and (match := re.fullmatch(r"(?:heading|제목) ([1-9])", name, re.I)):
            level = int(match[1])
        elif level is None and name == "Title":
            level = 0
        properties.append(style.element.pPr)
        style = style.base_style
    for item in properties:
        if item is None:
            continue
        outline = item.find(qn("w:outlineLvl"))
        if level is None and outline is not None and (value := outline.get(qn("w:val"), "")).isdigit() and int(value) < 9:
            level = int(value) + 1
        number = item.find(qn("w:numPr"))
        if listed is None and number is not None:
            identifier, depth = number.find(qn("w:numId")), number.find(qn("w:ilvl"))
            listed = (-1 if identifier is not None and identifier.get(qn("w:val")) == "0"
                      else int(depth.get(qn("w:val"), "0")) if depth is not None else 0)
    if level is not None:
        # 문서 제목과 1수준 제목을 위키의 절 경계(##)로 쓴다.
        return "" if "\n" in paragraph.text else "#" * min(6, max(2, level + 1)) + " "
    return "  " * min(listed, 8) + "- " if listed is not None and listed >= 0 else ""


def docx_estimated_headings(document, qn):
    """제목 스타일을 한 번도 쓰지 않은 문서에서 굵고 본문보다 작지 않은 짧은 문단을 제목으로 추정한다.

    {문단 요소: 제목 수준(2부터)}을 돌려준다. 표지처럼 몇 번만 쓴 큰 글자는 가장 큰 절 제목과 같은 수준으로 둔다.
    """
    from docx.text.paragraph import Paragraph
    paragraphs = [Paragraph(item, document) for item in document.element.body.iterchildren(qn("w:p"))]
    if any(docx_mark(item, qn).startswith("#") for item in paragraphs):
        return {}

    def looks(paragraph):
        runs = [run for run in paragraph.runs if run.text.strip()]
        styles, style = [], paragraph.style
        while style is not None and len(styles) < 12:
            styles.append(style.font)
            style = style.base_style
        sizes = [run.font.size or next((font.size for font in styles if font.size), None) for run in runs]
        bold = all(run.bold if run.bold is not None else next((font.bold for font in styles if font.bold is not None), False)
                   for run in runs)
        return bool(runs) and bold, max((size.pt if size else 0 for size in sizes), default=0)
    normal = document.styles.element.xpath("w:docDefaults/w:rPrDefault/w:rPr/w:sz/@w:val")
    base = float(normal[0]) / 2 if normal else 10.0
    seen, weights = [], {}
    for paragraph in paragraphs:
        text = paragraph.text.strip()
        if not text:
            continue
        bold, size = looks(paragraph)
        size = size or base
        if bold and len(text) <= 80 and not re.search(r"[\n\t]", text) and not docx_mark(paragraph, qn):
            seen.append((paragraph._p, size))
        else:
            weights[size] = weights.get(size, 0) + len(text)
    body = max(weights, key=weights.get) if weights else base
    seen = [(item, size) for item, size in seen if size >= body]
    cells = sum(1 for _ in document.element.body.iter(qn("w:tc")))
    if len(seen) < 3 or len(seen) > (sum(bool(item.text.strip()) for item in paragraphs) + cells) * .4:
        return {}
    counts = {}
    for _, size in seen:
        counts[size] = counts.get(size, 0) + 1
    top = max((size for size, count in counts.items() if count >= 5), default=max(counts))
    order = sorted((size for size in counts if size <= top), reverse=True)
    return {item: 2 if size >= top else min(6, 2 + order.index(size)) for item, size in seen}


def docx(path, result, *, picture_text=None):
    """본문 순서와 표 좌표로 문단·셀을 읽는다. 쪽 위치는 제공하지 않는다."""
    result.result["execution"]["converter"] = "python-docx"
    require("docx", "python-docx")
    check_archive(path)
    from docx import Document
    from docx.oxml.ns import qn
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    from . import source_conversion_word as word_view
    document = Document(path)
    section = document.sections[0] if len(document.sections) else None
    page_area = (section.page_width or 0) * (section.page_height or 0) if section is not None else 0
    result.note(DOCX_MARKS, "DOCX", unread=False)
    estimated = docx_estimated_headings(document, qn)
    if estimated:
        result.note("docx_headings_estimated_from_bold_text_and_size", "DOCX", unread=False)
    paragraph_index, table_index = 0, 0
    for block_index, block in enumerate(document.element.body.iterchildren(), 1):
        if block.tag == qn("w:p"):
            paragraph_index += 1
            paragraph = Paragraph(block, document)
            result.add(f"paragraph-{paragraph_index}", location("paragraphs", start=paragraph_index, end=paragraph_index),
                       ("#" * estimated[block] + " " if block in estimated else docx_mark(paragraph, qn))
                       + paragraph.text.lstrip("\n"), "docx_text")
        elif block.tag == qn("w:tbl"):
            table_index += 1
            table = Table(block, document)
            seen = set()
            for row_index, row in enumerate(table.rows, 1):
                for column_index, cell in enumerate(row.cells, row.grid_cols_before + 1):
                    if cell._tc in seen:
                        continue
                    seen.add(cell._tc)
                    result.add(f"table-{table_index}-{row_index}-{column_index}",
                        location("table_cells", table=table_index, row=row_index, column=column_index), cell.text, "docx_text")
                    if cell.tables:
                        result.note("nested_table_not_read", f"table {table_index} row {row_index} column {column_index}")
        elif block.tag != qn("w:sectPr"):
            result.note("unsupported_body_block", "DOCX body")
        extras = word_view.block_extras(block, document.part, page_area, result, f"block {block_index}", picture_text)
        if extras:
            result.add(f"block-{block_index}", location("blocks", start=block_index, end=block_index), extras, "docx_text")
    notes = word_view.package_notes(document, result)
    if notes:
        result.add("notes", location("whole"), notes, "docx_text")
    if document.element.xpath(".//w:del | .//w:ins | .//w:sym | .//w:altChunk"):
        result.note("revision_markup_symbols_or_external_content_not_read", "DOCX body")
    result.note("body_order_and_table_coordinates_only_no_physical_page_mapping", "DOCX", unread=False)


def image(path, result, ocr, pictures=None):
    require("PIL", "Pillow")
    from PIL import Image
    if ocr == "never":
        result.note("ocr_required_but_disabled", "whole image")
        return
    with Image.open(path) as source:
        count = getattr(source, "n_frames", 1)
        result.result["total_units"] = count
        for index in range(min(count, MAX_PAGES)):
            text = ""
            try:
                source.seek(index)
                text = ocr_image(source, pictures=pictures,
                    note=lambda code, **kwargs: result.ocr_note(f"frame {index + 1}", code, **kwargs))
                if not text.strip():
                    result.note("ocr_no_text_detected_manual_review_required", f"frame {index + 1}")
            except DependencyMissing as error:
                result.note("dependency_missing:" + error.name, f"frame {index + 1}")
            except OcrFailure as error:
                result.note(str(error), f"frame {index + 1}")
            except CheckpointError:
                raise
            except Exception:
                result.note("image_ocr_failed_or_limit", f"frame {index + 1}")
            result.add(f"frame-{index + 1}", location("pages", start=index + 1, end=index + 1), text, "ocr")
        if count > MAX_PAGES:
            result.note("frame_limit", f"frames {MAX_PAGES + 1}-{count}")


def convert_file(path, format, *, ocr="auto", language="eng", checkpoint=None, selected_page=None, pictures=None):
    """검증한 원본 사본을 읽으며 단위마다 부분 결과를 알린다. pictures는 AI로 다시 읽을 그림의 기록이다(D-198).

    한국어·영어를 한 모델이 함께 읽으므로 language는 읽기에 쓰지 않고, 저장된 보고와 비교하도록 보고에만 남긴다.
    """
    if selected_page is not None:
        if format != "pdf" or type(selected_page) is not int or not 1 <= selected_page <= 1_000_000:
            raise ValueError("invalid_page_conversion_options")
        ocr = "always"
    result = Conversion(format, checkpoint)
    installed = diagnostics()
    versions = {name: value["version"] for name, value in installed["packages"].items() if value["available"]}
    result.result["execution"] = {"adapter": "llm-wiki-source-conversion-v1", "packages": versions,
                                  "ocr": ocr, "ocr_language": language, "pdf_render_scale": PDF_OCR_DPI / 72,
                                  "pdf_ocr_target_dpi": PDF_OCR_DPI,
                                  "ocr_engine": installed["ocr"]["engine"],
                                  "ocr_engine_version": installed["ocr"]["version"]}
    result.note("adapter=llm-wiki-source-conversion-v1", "tools", unread=False)
    for name, version in versions.items():
        result.note(f"{name}={version}", "tools", unread=False)
    result.note(f"ocr={ocr};language={language};pdf_ocr_target_dpi={PDF_OCR_DPI}", "settings", unread=False)
    if installed["ocr"]["version"]:
        result.note(f"ocr_engine={installed['ocr']['engine']};rapidocr={installed['ocr']['version']}", "tools", unread=False)
    try:
        if format == "pdf":
            pdf(path, result, ocr, selected_page=selected_page, pictures=pictures)
        elif format == "xlsx":
            xlsx(path, result, picture_text=picture_reader(pictures) if ocr != "never" else None)
        elif format == "docx":
            docx(path, result, picture_text=picture_reader(pictures) if ocr != "never" else None)
        elif format == "pptx":
            presentation_view.pptx(path, result, picture_text=picture_reader(pictures) if ocr != "never" else None)
        elif format == "ppt":
            presentation_view.ppt(path, result, picture_text=picture_reader(pictures) if ocr != "never" else None)
        elif format in {"png", "jpeg", "jpg", "tiff", "tif", "webp", "bmp", "gif"}:
            image(path, result, ocr, pictures)
        elif format in {"md", "txt"}:
            raw = Path(path).read_bytes()
            if len(raw) > MAX_TEXT:
                raise OutputLimit()
            result.add("whole", location("whole"), raw.decode("utf-8"), "verbatim")
        else:
            result.note("unsupported_format", "whole source")
    except DependencyMissing as error:
        result.note("dependency_missing:" + error.name, "remaining source")
    except OutputLimit:
        result.note("conversion_output_or_archive_limit", "remaining source")
    except CheckpointError:
        raise
    except Exception:
        result.note("parser_failed", "remaining source")
    if "ocr" in result.result["unit_methods"].values():
        result.note("ocr_characters_reading_order_and_orientation_not_verified_no_character_boxes", "OCR", unread=False)
    return result.finish()
