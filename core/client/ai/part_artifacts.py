"""묶음 하나의 결과를 검사하고, 다시 시작할 때 이어 쓸 수 있게 보관한다."""

import json
import re

from jsonschema import Draft202012Validator

from core.client.inputs import _local_bytes
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.runtime.client_platform import private_directory, write_new
from . import segmented_input
from .draft_validation import inspect


COLLECTIONS = ("entities", "relations", "relation_candidates", "attributes")
MAX_ARTIFACT_BYTES = 2 * 1024 * 1024
EXECUTION_FIELDS = ("provider", "cli_version", "requested_model", "reported_model",
                     "prompt_sha256", "schema_sha256", "output_sha256")
REJECT_CACHE = frozenset({"analysis_draft_invalid", "analysis_draft_repair_exhausted",
    "segmented_review_incomplete", "segmented_output_mismatch", "segmented_evidence_outside_window",
    "segmented_diagnostic_mismatch", "segmented_cache_mismatch", "segmented_diagnostic_limit"})


def write_artifact(path, value):
    """새 증거만 추가하고 기존 중간 결과를 덮어쓰지 않는다."""
    raw = canonical_json_bytes(value)
    if len(raw) > MAX_ARTIFACT_BYTES:
        raise AnalysisClientError("segmented_artifact_limit")
    write_new(path, raw)


def open_generation(parent, binding):
    """실패한 의미 초안은 남기고 다음 명시 실행에서 새 불변 세대를 고른다."""
    basis = private_directory(parent / canonical_json_hash(binding))
    found = []
    for path in basis.iterdir():
        match = re.fullmatch(r"generation-([0-9]{3})", path.name)
        if match is None or not path.is_dir() or path.is_symlink():
            raise AnalysisClientError("segmented_cache_mismatch")
        private_directory(path)
        found.append((int(match.group(1)), path))
    found.sort()
    if found and not (found[-1][1] / "rejected").exists():
        return found[-1][1]
    number = found[-1][0] + 1 if found else 0
    if number >= segmented_input.MAX_CACHE_GENERATIONS:
        raise AnalysisClientError("segmented_retry_limit")
    return private_directory(basis / f"generation-{number:03}", exist_ok=False)


def _evidence_in_window(items, content):
    """모든 근거는 실제로 제공한 원문 범위에서 가져와야 한다. 인용 위치 관계는 서버가 따로 검사한다."""
    pending = [items]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            evidence = value.get("evidence")
            if evidence is not None and (type(evidence) is not str or evidence not in content):
                raise AnalysisClientError("segmented_evidence_outside_window")
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)


def inspect_part(payload, assembled, basis, segment):
    """전체 판본 검사와 부분 범위 검사를 모두 통과해야 재사용 가능한 결과가 된다."""
    failure = next(Draft202012Validator(assembled["schema"]).iter_errors(payload), None)
    if failure is not None or payload.get("segment") != assembled["identity"]:
        raise AnalysisClientError("segmented_output_mismatch")
    content = basis["source"][segment["start"]:segment["end"]]
    _evidence_in_window(payload["submission"], content)
    # 진단 인용이 다른 범위로 빠져나가 전체 문서를 이미 읽은 것처럼 보고하지 못한다.
    lines = segmented_input._line_view(basis["source"], segment, basis.get("segmented_coordinates"))
    first, last = lines[0]["number"], lines[-1]["number"]
    for item in payload["diagnostics"]["reviewed_ranges"]:
        if not first <= item["start_line"] <= item["end_line"] <= last:
            raise AnalysisClientError("segmented_diagnostic_mismatch")
    for finding in payload["diagnostics"]["findings"]:
        quote = finding["source"]
        if quote is not None and (quote["quote"] not in content
                or not first <= quote["start_line"] <= quote["end_line"] <= last):
            raise AnalysisClientError("segmented_diagnostic_mismatch")
    return inspect({**payload, "document": basis["document"]}, basis)


def read_cached(cache, filename, *, binding, segment, assembled, basis):
    """캐시도 매번 같은 원문·스키마·실행 설정으로 검사한다. 옛 검증 표시는 믿지 않는다."""
    path = cache / filename
    if not path.exists():
        return None
    try:
        value = json.loads(_local_bytes(cache, filename, MAX_ARTIFACT_BYTES))
        if (value["binding"] != binding or value["segment"] != segment
                or value["payload_sha256"] != canonical_json_hash(value["payload"])):
            raise ValueError()
        report = inspect_part(value["payload"], assembled, basis, segment)
        if not report["passed"]:
            raise ValueError()
        return value
    except (KeyError, ValueError, TypeError, RecursionError, UnicodeError):
        raise AnalysisClientError("segmented_cache_mismatch") from None
