"""PaddleOCR이 자신 없어 한 그림과 코드 그림만 개인 AI로 다시 읽는다(D-198).

변환 작업자는 그림 읽기 결과를 이 폴더에 남기고, AI 호출은 서버 토큰을 받지 않는 개인 AI 어댑터의
별도 프로세스가 맡는다. AI를 쓰지 못하면 PaddleOCR 글자와 확인 표시가 그대로 남아 변환은 계속된다.
"""

import asyncio
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import time

from core.runtime.client_platform import read_private, write_new

ORIGIN = "ai_picture_reading"
FAILED = "ai_picture_reading_failed_ocr_text_kept"
OMITTED = "ai_picture_reading_limit_ocr_text_kept"
NUMBERS_DIFFER = "ai_and_ocr_numbers_differ"
# 한 문서에서 자동으로 AI에 보내는 그림 수. 넘는 그림은 PaddleOCR 글자와 확인 표시로 남는다.
MAX_PICTURES = 40
# 한 호출이 실패해도 나머지 그림은 살리도록 묶음으로 나누며, 동시에 띄우는 개인 AI는 PARALLEL개까지다.
BATCH_PICTURES = 8
BATCH_BYTES = 6 * 1024 * 1024
PARALLEL = 2
CALL_SECONDS = 240
TOTAL_SECONDS = 600
LONG_EDGE = 2400
LARGE_PNG = 1536 * 1024
MAX_FILE_BYTES = 4 * 1024 * 1024
MAX_RECORD_BYTES = 64 * 1024 * 1024


def numbers(text):
    return Counter(re.findall(r"\d+", text))


def _attachment(image):
    """글자를 알아볼 크기를 지키며 AI에 붙일 파일을 만든다. 원본 그림은 바꾸지 않는다."""
    image = image.convert("RGB")
    image.thumbnail((LONG_EDGE, LONG_EDGE))
    for options in ({"format": "PNG"}, {"format": "JPEG", "quality": 90}):
        buffer = BytesIO()
        image.save(buffer, **options)
        if buffer.tell() <= LARGE_PNG:
            break
    return buffer.getvalue(), "png" if options["format"] == "PNG" else "jpg"


class Pictures:
    """작업자 쪽 기록. 첫 변환은 결과와 다시 읽을 그림을 남기고, 둘째 변환은 그 결과와 AI 답을 재사용한다."""

    def __init__(self, directory):
        self.directory = Path(directory)
        self.found, self.pending, self.answers = {}, [], {}
        if (self.directory / "answers.json").exists():
            self.found = json.loads(read_private(self.directory / "ocr.json", MAX_RECORD_BYTES))
            self.answers = json.loads(read_private(self.directory / "answers.json", MAX_RECORD_BYTES))

    def settle(self, key, image, read):
        """key 그림의 읽기 결과. image는 바로 선 흰 배경 그림을 돌려주는 함수로, AI에 보낼 때만 부른다."""
        key = sha256(key.encode()).hexdigest()
        if key not in self.found:
            found = self.found[key] = read()
            if found and found["text"] and found["low_confidence"]:
                self._keep(key, image(found))
        found, answer = self.found[key], self.answers.get(key)
        if found is None or answer is None or not answer["text"].strip():
            return found
        warnings, differ = [], numbers(answer["text"]) != numbers(found["text"])
        if differ:
            warnings.append(NUMBERS_DIFFER)
        # 두 읽기의 숫자가 같고 AI가 못 읽은 곳이 없을 때만 확인 표시를 뺀다.
        return {**found, "text": answer["text"].strip("\n"), "origin": ORIGIN, "code": False, "warnings": warnings,
                "low_confidence": differ or bool(answer["unread"])}

    def _keep(self, key, image):
        if len(self.pending) >= MAX_PICTURES:
            self.pending.append(None)
            return
        raw, suffix = _attachment(image)
        if len(raw) > MAX_FILE_BYTES:
            self.pending.append(None)
            return
        path = self.directory / f"{key}.{suffix}"
        try:
            write_new(path, raw)
        except OSError:
            # 다시 읽기 준비가 실패해도 이미 읽은 글자로 변환을 끝낸다.
            self.pending.append(None)
            return
        self.pending.append({"id": key, "path": str(path), "bytes": len(raw)})

    def save(self):
        """첫 변환이 끝난 뒤 한 번만 쓴다."""
        if self.answers:
            return
        for name, value in (("ocr.json", self.found), ("pending.json", {
                "images": [item for item in self.pending if item], "omitted": self.pending.count(None)})):
            write_new(self.directory / name, json.dumps(value, ensure_ascii=False).encode())


def _batches(images):
    groups = []
    for item in images:
        if (not groups or len(groups[-1]) >= BATCH_PICTURES
                or sum(kept["bytes"] for kept in groups[-1]) + item["bytes"] > BATCH_BYTES):
            groups.append([])
        groups[-1].append(item)
    return groups


async def read_pending(directory, *, provider, cli=None, model=None, cancel_file=None, adapter=None, deadline=None):
    """남겨 둔 그림을 묶음별로 AI에 보내고 받은 답을 파일로 남긴다. 실패한 묶음은 답이 없을 뿐 예외가 되지 않는다."""
    from .ai import create_adapter
    from .source_image_recovery import GUIDANCE, SCHEMA, _responses, _supervise
    from .transport import AnalysisClientError
    pending = json.loads(read_private(directory / "pending.json", MAX_RECORD_BYTES))
    images, answers = pending["images"], {}
    summary = {"requested": len(images), "read": 0, "omitted": pending["omitted"], "errors": []}
    if not images:
        return summary
    try:
        adapter = adapter or create_adapter(provider, cli=cli, model=model, timeout_seconds=CALL_SECONDS)
    except Exception as error:
        summary["errors"].append(getattr(error, "code", None) or type(error).__name__)
        return summary
    slots = asyncio.Semaphore(PARALLEL)

    async def ask(index, group):
        prompt = GUIDANCE + "\n그림 순서와 id:\n" + "\n".join(
            f"{number}: {item['id']}" for number, item in enumerate(group, 1))
        async with slots:
            try:
                response = await adapter.run(prompt=prompt, schema=SCHEMA, directory=directory / f"ai-{index}",
                                             images=[Path(item["path"]) for item in group])
                answers.update(_responses(response.get("value"), group))
            except Exception as error:
                summary["errors"].append(getattr(error, "code", None) or type(error).__name__)

    async def ask_all():
        async with asyncio.TaskGroup() as tasks:
            for index, group in enumerate(_batches(images)):
                tasks.create_task(ask(index, group))
    try:
        remaining = TOTAL_SECONDS if deadline is None else min(TOTAL_SECONDS, deadline - time.monotonic())
        if remaining <= 0:
            raise AnalysisClientError("image_recovery_timeout")
        await _supervise(ask_all(), cancel_file, remaining)
    except AnalysisClientError as error:
        # 취소·시간 초과 전에 받은 답은 남긴다. 취소 자체는 변환 쪽이 다시 확인한다.
        summary["errors"].append(error.code)
    summary["read"] = len(answers)
    if answers:
        write_new(directory / "answers.json", json.dumps(answers, ensure_ascii=False).encode())
    return summary
