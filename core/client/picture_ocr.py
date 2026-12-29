"""PaddleOCR(PP-OCRv5) 모델로 그림 한 장의 글자·위치·신뢰도를 읽는다(D-198).

모델 두 개는 설치 때 받아 둔 파일만 쓴다. 문서를 읽는 동안 네트워크에서 모델을 받지 않으며,
읽은 글자를 사전이나 추측으로 고치지 않는다.
"""

from functools import lru_cache
from hashlib import sha256
from importlib import metadata, util
from pathlib import Path
import re
import statistics
import sys

VERSION = "PP-OCRv5"
_SOURCE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/"
# 위치 찾기 모델은 언어와 무관하고, 글자 읽기 모델 하나가 한국어·영어·숫자를 함께 읽는다.
MODELS = {
    "ch_PP-OCRv5_det_mobile.onnx": {
        "url": _SOURCE + "det/ch_PP-OCRv5_det_mobile.onnx", "sha256": "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae"},
    "korean_PP-OCRv5_rec_mobile.onnx": {
        "url": _SOURCE + "rec/korean_PP-OCRv5_rec_mobile.onnx", "sha256": "cd6e2ea50f6943ca7271eb8c56a877a5a90720b7047fe9c41a2e541a25773c9b"},
}
DETECTION, RECOGNITION = MODELS
MAX_MODEL_BYTES = 64 * 1024 * 1024
PACKAGES = ("rapidocr", "onnxruntime")
# 이 길이를 넘는 변만 줄여 읽는다. 2,000은 화면 그림에서 정확도와 시간이 가장 나았다(D-198).
MAX_SIDE = 2000
# 줄 신뢰도는 0~100이다. 평균이 LOW 미만이거나 WEAK 미만인 글자가 이 비율을 넘으면 저신뢰다.
LOW_SCORE = 90
WEAK_SCORE = 80
WEAK_SHARE = .15
# 코드는 =>, -, { 같은 기호를 빠뜨려도 신뢰도가 높아, 신뢰도와 별개로 다시 읽을 그림으로 고른다.
CODE_LINE = re.compile(r"\b(?:const|import|export|function|return|await|async|expect|describe|class|def|public|"
                       r"private|interface|void|SELECT|INSERT|UPDATE)\b(?=.*[(){};=.,'\"*])|[{}();]{2,}|=>")
CODE_MIN_LINES = 2
CODE_MIN_SHARE = .3


def models_directory():
    """설치한 Python 환경에 딸린 모델 폴더. Mac·Windows 묶음이 같은 위치를 쓴다."""
    return Path(sys.prefix) / "share" / "llm-wiki-ocr"


def model_problem(directory=None):
    """받은 모델이 고정한 파일과 같은지 확인한다. 문제가 없으면 None이다."""
    directory = directory or models_directory()
    for name, model in MODELS.items():
        try:
            digest = sha256((directory / name).read_bytes()).hexdigest()
        except OSError:
            return "models_missing"
        if digest != model["sha256"]:
            return "models_changed"
    return None


def install_models(directory=None, *, fetch=None):
    """없는 모델만 고정 주소에서 받아 hash를 확인한 뒤 공개한다. 설치 명령만 부르며 문서 변환 중에는 받지 않는다."""
    from urllib.request import urlopen
    directory = Path(directory or models_directory())
    directory.mkdir(parents=True, exist_ok=True)
    for name, model in MODELS.items():
        target = directory / name
        if target.is_file() and sha256(target.read_bytes()).hexdigest() == model["sha256"]:
            continue
        with (fetch or (lambda url: urlopen(url, timeout=60)))(model["url"]) as response:
            raw = response.read(MAX_MODEL_BYTES + 1)
        if sha256(raw).hexdigest() != model["sha256"]:
            raise ValueError("ocr_model_hash_mismatch")
        partial = target.with_name(name + ".part")
        partial.write_bytes(raw)
        partial.replace(target)


def diagnostics():
    """실행 라이브러리와 모델 준비 여부만 본다. 읽기 정확도를 뜻하지 않는다."""
    versions = {}
    for name in PACKAGES:
        try:
            versions[name] = metadata.version(name) if util.find_spec(name) else None
        except (ImportError, metadata.PackageNotFoundError):
            versions[name] = None
    status = "packages_missing" if None in versions.values() else model_problem() or "ready"
    return {"available": status == "ready", "ready": status == "ready", "status": status, "engine": VERSION,
            "version": versions["rapidocr"], "packages": versions,
            "install": "Run: python -m tools.setup_runtime --role personal"}


@lru_cache(maxsize=1)
def load():
    """모델을 프로세스에서 한 번만 읽어 재사용한다. 준비 여부는 부르는 쪽이 diagnostics로 먼저 확인한다."""
    from rapidocr import LangDet, LangRec, ModelType, OCRVersion, RapidOCR
    directory = models_directory()
    return RapidOCR(params={
        "Global.use_cls": False, "Global.max_side_len": MAX_SIDE, "Global.log_level": "critical",
        # 기본값 0.5는 자신 없는 글자를 알리지 않고 버린다. 모두 받아 저신뢰로 표시한다.
        "Global.text_score": 0.0,
        "Det.lang_type": LangDet.CH, "Det.ocr_version": OCRVersion.PPOCRV5, "Det.model_type": ModelType.MOBILE,
        "Det.model_path": str(directory / DETECTION),
        "Rec.lang_type": LangRec.KOREAN, "Rec.ocr_version": OCRVersion.PPOCRV5, "Rec.model_type": ModelType.MOBILE,
        "Rec.model_path": str(directory / RECOGNITION)})


def read_lines(engine, image):
    """RGB 그림에서 글자 조각을 {text, score, left, top, right, bottom}으로 돌려준다. 읽기 순서는 정하지 않는다."""
    import numpy
    # 엔진의 배열 입력은 OpenCV의 BGR 순서다.
    found = engine(numpy.asarray(image.convert("RGB"))[:, :, ::-1])
    if found.boxes is None or not found.txts:
        return []
    lines = []
    for text, score, box in zip(found.txts, found.scores, found.boxes):
        # 점·선 같은 도형을 기호 하나로 읽은 조각만 뺀다. 글자나 숫자가 있으면 자신 없어도 남긴다.
        if not text.strip() or (score * 100 < WEAK_SCORE and not any(char.isalnum() for char in text)):
            continue
        across, down = [float(point[0]) for point in box], [float(point[1]) for point in box]
        lines.append({"text": text.strip(), "score": float(score) * 100, "left": min(across), "top": min(down),
                      "right": max(across), "bottom": max(down)})
    return lines


def _height(line):
    return line["bottom"] - line["top"]


def _columns(lines):
    """긴 문장이 나란히 있는 두 단만 나눈다. 표와 화면은 같은 줄을 옆으로 읽어야 하므로 나누지 않는다."""
    if len(lines) < 10:
        return None
    gutter = statistics.median(_height(line) for line in lines)
    edges, reach = sorted(lines, key=lambda line: line["left"]), None
    for index, line in enumerate(edges):
        if reach is not None and line["left"] - reach >= gutter and index >= 5 and len(edges) - index >= 5:
            sides = edges[:index], edges[index:]
            if all(statistics.median(item["right"] - item["left"] for item in side)
                   >= .6 * (max(item["right"] for item in side) - min(item["left"] for item in side))
                   and statistics.median(len(item["text"]) for item in side) >= 12 for side in sides):
                return sides
        reach = max(reach or 0, line["right"])
    return None


def reading_text(lines):
    """위에서 아래로, 같은 높이는 왼쪽에서 오른쪽으로 잇는다. 원문의 논리 순서를 보증하지 않는다."""
    if not lines:
        return ""
    # 두 단을 가로지르는 제목은 먼저 떼어 제자리에 둔다.
    left, right = min(line["left"] for line in lines), max(line["right"] for line in lines)
    middle = (left + right) / 2
    wide = [line for line in lines if line["right"] - line["left"] > .55 * (right - left)
            and line["left"] < middle < line["right"]]
    body = [line for line in lines if not any(line is item for item in wide)]
    sides = _columns(body)
    if sides:
        first, last = min(line["top"] for line in body), max(line["bottom"] for line in body)
        above = [line for line in wide if line["bottom"] <= first + _height(line)]
        below = [line for line in wide if line["top"] >= last - _height(line)]
        if len(above) + len(below) == len(wide):
            return "\n".join(part for part in (_rows(above), *map(_rows, sides), _rows(below)) if part)
    return _rows(lines)


def _rows(lines):
    rows = []
    for line in sorted(lines, key=lambda item: item["top"] + item["bottom"]):
        center = (line["top"] + line["bottom"]) / 2
        if rows and abs(center - rows[-1]["center"]) < min(_height(line), rows[-1]["height"]) * .5:
            rows[-1]["lines"].append(line)
        else:
            rows.append({"center": center, "height": _height(line), "lines": [line]})
    return "\n".join(" ".join(line["text"] for line in sorted(row["lines"], key=lambda item: item["left"]))
                     for row in rows)


def assess(lines):
    """이은 글, 글자 수·평균 신뢰도와 다시 읽어야 할 이유를 정한다. 신뢰도가 높아도 정확하다는 뜻은 아니다."""
    sizes = [(len("".join(line["text"].split())), line["score"]) for line in lines]
    count = sum(size for size, _ in sizes)
    if not count:
        return {"text": "", "count": 0, "score": None, "weak": 0, "code": False, "low_confidence": False}
    score = sum(size * value for size, value in sizes) / count
    weak = sum(size for size, value in sizes if value < WEAK_SCORE)
    text = reading_text(lines)
    rows = text.splitlines()
    marked = sum(bool(CODE_LINE.search(row)) for row in rows)
    code = marked >= CODE_MIN_LINES and marked >= len(rows) * CODE_MIN_SHARE
    return {"text": text, "count": count, "score": score, "weak": weak, "code": code,
            "low_confidence": code or score < LOW_SCORE or weak > count * WEAK_SHARE}


def upright(engine, image):
    """똑바로 읽히는 방향을 찾아 (줄, 시계방향 회전각)을 돌려준다. 글자 방향이 의심될 때만 다른 각도를 읽는다."""
    lines = read_lines(engine, image)
    if not lines:
        return lines, 0
    long = [line for line in lines if len(line["text"]) >= 3]
    tall = sum(_height(line) > 1.5 * (line["right"] - line["left"]) for line in long)
    state = assess(lines)
    if long and tall > len(long) * .5:
        angles = (90, 270)
    elif state["score"] < WEAK_SCORE:
        angles = (180,)
    else:
        return lines, 0
    best, chosen, value = lines, 0, state["score"]
    for angle in angles:
        candidate = read_lines(engine, image.rotate(-angle, expand=True))
        found = assess(candidate)
        # 글자가 크게 줄거나 신뢰도가 분명히 오르지 않으면 원래 방향을 유지한다. 옆으로 누운 쪽은 줄 순서 때문에
        # 신뢰도가 비슷해도 가로로 읽힌 방향을 고른다.
        needed = value + 5 if angles == (180,) or chosen else value - 2
        if found["score"] is not None and found["count"] >= state["count"] * .8 and found["score"] >= needed:
            best, chosen, value = candidate, angle, found["score"]
    return best, chosen
