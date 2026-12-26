"""파서·프로세스와 독립된 변환 보고의 누적, 상한, 부분 실패 상태를 관리한다.

읽은 문자와 위치는 보존하고 checkpoint는 호출자가 맡는다. 보고된 단위의
완료를 원본 전체 포함이나 의미 검증으로 표현하지 않는다.
"""

import re

MAX_TEXT = 20 * 1024 * 1024
MAX_UNITS = 64000  # 전송 상한(1,000단위 부분 64개, source_conversion_parts)과 같다.
MAX_UNIT_TEXT = 4 * 1024 * 1024
LOW_CONFIDENCE = "ocr_low_or_missing_confidence_text_retained_manual_review_required"
# 서버 보고의 경고·미독은 100항목까지다. 마지막 몇 칸은 분석 단계가 읽는 요약(AI 해석 후보 쪽 목록)에 남겨 둔다(D-169).
MAX_NOTES = 100
RESERVED_NOTES = 10
OVERFLOW = "remaining scopes: additional diagnostics exceed the report limit"


def attempted_method(format):
    """원본 형식에 해당하는 시도 방식을 반환하며 변환 성공을 뜻하지 않는다."""
    return {"pdf": "pdf_text", "xlsx": "xlsx_values", "docx": "docx_text",
            "pptx": "pptx_text", "ppt": "pptx_text", "txt": "verbatim", "md": "verbatim"}.get(format, "ocr")


def retain_empty_attempt(value, format):
    """검증된 원본을 worker에 전달했으나 문자가 없는 실패의 근거를 별도 보고에 남긴다."""
    if value['units'] or value.get('state') != 'failed':
        return False
    value['method'] = value.get('method') or attempted_method(format)
    value['complete'] = False
    marker = 'conversion_attempt_no_text'
    if not value['unread_ranges']:
        value['unread_ranges'] = ['whole source: no_readable_units']
    if len(value['warnings']) < 100:
        value['warnings'].append(marker)
    else:
        index = next((index for index, text in enumerate(value['warnings']) if len(text) <= 970), None)
        if index is None:
            return False  # 진단 보존 한도를 넘으면 기존 경고를 덮지 않는다.
        value['warnings'][index] += ' | ' + marker
    if len(value['diagnostics']) < 100:
        value['diagnostics'].append(dict(code=marker, scope='whole source', unread=True))
    return True


class OutputLimit(Exception):
    pass


class CheckpointError(OSError):
    """변환 도중 발생한 저장 오류는 파서나 OCR의 실패와 구분한다."""


def _new_report(format, method):
    return {"format": format, "method": method,
        "units": [], "complete": False, "unread_ranges": [], "warnings": [],
        "diagnostics": [], "unit_methods": {}, "origin": "client_reported",
        "coverage": "reported_units_only", "original_coverage": "not_verified",
        "semantic_validation": "not_run", "state": "running"}


class Conversion:
    def __init__(self, format, checkpoint=None):
        self.result = _new_report(format, attempted_method(format))
        self.checkpoint = checkpoint or (lambda result: None)
        self.total_bytes = 0
        self.slide_pictures = None
        self.checkpoint(self.result)

    def note(self, code, scope, *, unread=True, reserved=False):
        self._record_note(code, scope, unread=unread, reserved=reserved)
        self.checkpoint(self.result)

    def _record_note(self, code, scope, *, unread=True, reserved=False):
        # 진단 상한에 닿으면 추가 미독이 있음을 표시한다. reserved는 남겨 둔 칸을 쓰는 소수의 요약 항목이다.
        key = "unread_ranges" if unread else "warnings"
        value = f"{scope}: {code}"[:1000]
        items = self.result[key]
        if value not in items:
            if reserved:
                if len(items) < MAX_NOTES:
                    items.append(value)
            elif OVERFLOW not in items:
                items.append(value if len(items) < MAX_NOTES - RESERVED_NOTES - 1 else OVERFLOW)
        if len(self.result["diagnostics"]) < 100:
            self.result["diagnostics"].append({"code": re.sub(r"[^a-zA-Z0-9_.-]", "_", code)[:128],
                                               "scope": scope[:300], "unread": unread})

    def add(self, unit_id, where, text, method):
        size = len(text.encode("utf-8"))
        if size > MAX_UNIT_TEXT:
            self.note("conversion_unit_limit", unit_id)
            raise OutputLimit()
        if len(self.result["units"]) >= MAX_UNITS or self.total_bytes + size > MAX_TEXT:
            self.note("conversion_output_limit", "remaining source")
            raise OutputLimit()
        self.total_bytes += size
        self.result["units"].append({"unit_id": unit_id, "location": where, "content": text})
        self.result["unit_methods"][unit_id] = method
        self.checkpoint(self.result)

    def ocr_note(self, scope, code, *, unread=False):
        # 서버 경고의 기존 100항목 상한과 별도로 로컬 checkpoint에는 모든 처리 이력을 둔다.
        self.result.setdefault("ocr_processing", {}).setdefault(scope, []).append({"code": code, "unread": unread})
        self.note(code, scope, unread=unread)

    def finish(self):
        if not self.result["units"] and not self.result["unread_ranges"]:
            self._record_note("no_readable_units", "whole source")
        # 보고 모델의 단일 method를 보완하는 단위별 방법은 서버 warnings에도 보존한다.
        methods = {}
        for unit, method in self.result["unit_methods"].items():
            methods.setdefault(method, []).append(unit)
        for method, units in methods.items():
            for offset in range(0, len(units), 40):
                self._record_note("unit_method=" + method, ",".join(units[offset:offset + 40]), unread=False)
        # 기존 미독·도식 진단을 밀어내지 않고, AI 실패·생략과 가림 경고 자리도 남긴다.
        # 순번 목록이 잘리면 다른 그림을 고를 수 있어 한 슬라이드 전체가 들어갈 때만 남긴다.
        warnings = self.result["warnings"]
        for scope, flags in (self.slide_pictures or {}).items():
            if len(warnings) >= MAX_NOTES - 3:
                break
            positions = ", ".join(str(i) for i, low in enumerate(flags, 1) if low)
            note = f"{scope}: 그림 문자 {len(flags)}개 중 확인할 순번 {positions}"
            if positions and len(note) <= 1000:
                warnings.append(note)
        self.result["complete"] = not self.result["unread_ranges"] and bool(self.result["units"])
        self.result["state"] = "complete" if self.result["complete"] else "partial" if self.result["units"] else "failed"
        self.checkpoint(self.result)
        return self.result


def empty_conversion(format, code):
    """worker가 보고를 만들기 전 실패한 경우에도 같은 범위·검증 표시를 유지한다."""
    value = _new_report(format, None)
    value.update(method=None, state="failed", unread_ranges=["whole source: " + code], diagnostics=[{"code": code}])
    return value


def interrupt_conversion(value, code, *, diagnostic=True):
    """이미 읽은 단위는 그대로 두고 남은 범위의 취소·시간 초과·실패를 덧붙인다."""
    value["complete"] = False
    value["state"] = "cancelled" if code == "conversion_cancelled" else "partial" if value["units"] else "failed"
    value["unread_ranges"] = value["unread_ranges"][:99] + ["remaining source: " + code]
    if diagnostic:
        value["diagnostics"] = value["diagnostics"][:99] + [{"code": code, "scope": "remaining source", "unread": True}]
    return value
