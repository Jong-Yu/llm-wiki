"""원본 파일을 서버로 보내기 전에 이 PC에서 읽어 비밀번호·키·주민등록번호가 있는지 확인한다(D-212).

값이 있으면 파일 대신 가린 글(Markdown)을 등록할 수 있게 만들고, 읽은 자료는 모두 지운다. 값이 없으면
읽은 결과를 남겨 등록 뒤의 변환이 같은 파일을 다시 읽지 않게 한다.
"""

from hashlib import sha256
import json
from pathlib import Path

from core.common.sensitive import WARNING, mask_text
from core.modules.analysis_jobs.wiki_render import render
from .source_conversion import MAX_CONVERSION_SECONDS, MAX_IDLE_SECONDS, cancelled, convert_original
from .source_conversion_worker import atomic_json
from .transport import AnalysisClientError

RESULT, BASIS, MASKED = "conversion.json", "check.json", "masked.md"
MAX_LISTED = 100


def masked_document(conversion, filename):
    """가린 변환 보고를 위키와 같은 모양의 글로 조립한다. 읽지 못한 부분은 글에 함께 적어 빠진 내용을 숨기지 않는다."""
    units = conversion["units"]
    body = render(units, {unit["unit_id"]: unit["content"] for unit in units}, method=conversion["method"],
                  warnings=conversion["warnings"])
    note = [f"> {mask_text(filename)}에서 읽은 글입니다. 비밀번호·인증키·주민등록번호 값은 가렸습니다."]
    unread = conversion["unread_ranges"]
    if unread:
        note += [">", "> 읽지 못했거나 확인이 필요한 부분입니다. 여기에 가려야 할 값이 있는지는 확인하지 못했습니다."]
        note += ["> - " + " ".join(mask_text(item).split()) for item in unread[:MAX_LISTED]]
        if len(unread) > MAX_LISTED:
            note.append(f"> - 그 밖에 {len(unread) - MAX_LISTED}곳")
    # 조립하면서 이웃하게 된 이름표와 값까지 한 번 더 본다.
    return mask_text("\n".join(note) + "\n\n" + body)


async def check_source(*, path, format, filename, ocr="auto", ocr_language="eng", ai=None, cancel_file=None,
                       timeout=MAX_CONVERSION_SECONDS, idle_timeout=MAX_IDLE_SECONDS, on_event=None):
    """path는 호출자가 이번 확인을 위해 만든 사본이며 끝나면 지운다. 확인하지 못한 파일은 오류로 끝낸다."""
    path = Path(path)
    directory = path.parent
    def emit(stage, **values):
        if on_event:
            on_event({"schema_version": 1, "type": "progress", "stage": stage, **values})
    keep = set()
    try:
        digest = sha256(path.read_bytes()).hexdigest()
        conversion, pictures, _ = await convert_original(path, format, directory / RESULT, ocr=ocr, language=ocr_language,
            timeout=timeout, idle_timeout=idle_timeout, cancel_file=cancel_file, emit=emit, ai=ai)
        if cancelled(cancel_file):
            raise AnalysisClientError("conversion_cancelled")
        if conversion.get("worker_failure"):
            raise AnalysisClientError(conversion["worker_failure"]["code"])
        if conversion["state"] not in {"complete", "partial"}:
            # 한 글자도 읽지 못한 파일에는 값이 없다고 말할 수 없다.
            legacy = any("legacy_ppt_requires_libreoffice_or_pptx" in item for item in conversion["unread_ranges"])
            raise AnalysisClientError("legacy_ppt_unsupported" if legacy else "source_unreadable")
        if any(WARNING in item for item in conversion["warnings"]):
            (directory / MASKED).write_text(masked_document(conversion, filename), encoding="utf-8")
            keep = {MASKED}
            return {"masked": True}
        atomic_json(directory / BASIS, {"schema_version": 1, "source_sha256": digest, "format": format, "ocr": ocr,
                                        "language": ocr_language, "ai_pictures": pictures})
        keep = {RESULT, BASIS}
        return {"masked": False}
    finally:
        for item in directory.iterdir():
            if item.is_file() and item.name not in keep:
                item.unlink()


def reuse(directory, *, source_sha256, format, ocr, language):
    """같은 파일을 같은 설정으로 읽은 결과만 다시 쓴다. 없거나 맞지 않으면 None이고 처음부터 변환한다."""
    try:
        basis = json.loads((Path(directory) / BASIS).read_text(encoding="utf-8"))
        if any(basis.get(key) != value for key, value in (("source_sha256", source_sha256), ("format", format),
                                                          ("ocr", ocr), ("language", language))):
            return None
        return json.loads((Path(directory) / RESULT).read_text(encoding="utf-8")), basis["ai_pictures"]
    except (OSError, ValueError, KeyError):
        return None
