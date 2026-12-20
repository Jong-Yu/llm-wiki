"""큰 문서를 주제(제목) 묶음으로 나눠 따로 추출하고, 모두 통과한 뒤에만 한 그래프로 합친다(D-190).

누적 구간 방식(segmented_workflow)은 매 구간마다 전체 그래프를 다시 써서 AI 한 번의 출력 길이를
넘었다. 여기서는 묶음마다 그 범위의 항목만 받고, 묶음 번호를 ID 접두어로 붙여 겹치지 않게 합친다.
이름이 같다는 이유로 묶음 사이의 개체를 합치지 않는다.
"""

import asyncio
from copy import deepcopy
from hashlib import sha256

from core.client.inputs import load_input
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_hash
from core.runtime.client_platform import private_directory
from . import segmented_input, segmented_diagnostics
from .draft_validation import fixed_basis, inspect, repair_prompt, MAX_DRAFT_REPAIRS
from .segmented_workflow import (COLLECTIONS, _EXECUTION_FIELDS, _REJECT_CACHE, _write, _generation, _cache,
                                 _inspect, MAX_ARTIFACT_BYTES)
from core.client.inputs import _local_bytes
from core.modules.ontology import constants
import json

_ID_LENGTH = 64


def part_id(index, value):
    """묶음 번호를 붙인 ID. 길면 원래 ID의 지문으로 줄여 스키마 길이(64자)를 지킨다."""
    prefix = f"s{index:02d}-"
    if len(prefix) + len(value) <= _ID_LENGTH:
        return prefix + value
    return prefix + "h" + sha256(value.encode("utf-8")).hexdigest()[:24]


def _rename(item, index, fields):
    for key in fields:
        if type(item.get(key)) is str:
            item[key] = part_id(index, item[key])
    provenance = item.get("provenance")
    if type(provenance) is dict:
        for key in ("attributed_to", "source_entity"):
            if type(provenance.get(key)) is str:
                provenance[key] = part_id(index, provenance[key])
    mapping = item.get("mapping")
    if type(mapping) is dict and type(mapping.get("within")) is str:
        mapping["within"] = part_id(index, mapping["within"])
    return item


def merge_parts(payloads):
    """묶음 결과를 순서대로 이어 붙인다. 진단의 대상 번호도 합친 목록 기준으로 옮긴다."""
    versions = {payload["submission"]["schema_version"] for payload in payloads}
    if len(versions) != 1:
        raise AnalysisClientError("segmented_schema_mismatch")
    merged = {"schema_version": versions.pop(), **{name: [] for name in COLLECTIONS}}
    reports = []
    for index, payload in enumerate(payloads):
        submission = deepcopy(payload["submission"])
        offsets = {name: len(merged[name]) for name in COLLECTIONS}
        merged["entities"] += [_rename(item, index, ("id",)) for item in submission["entities"]]
        merged["relations"] += [_rename(item, index, ("subject", "object")) for item in submission["relations"]]
        merged["relation_candidates"] += [_rename(item, index, ("id", "subject", "object"))
                                          for item in submission["relation_candidates"]]
        merged["attributes"] += [_rename(item, index, ("id", "subject")) for item in submission["attributes"]]
        report = deepcopy(payload["diagnostics"])
        for finding in report["findings"]:
            target = finding.get("target")
            if type(target) is dict and target.get("collection") in offsets:
                target["index"] += offsets[target["collection"]]
        reports.append(report)
    return merged, reports


def accept_reported(report, *, submission=None):
    """한 번에 추출할 때와 같은 기준(D-191): 누락·미독·애매함은 막지 않고 진단으로 저장한다."""


def _part_review(payload, basis, part):
    """묶음 범위를 다 검토했다고 보고했는지 본다. 보고에 빠진 줄은 막지 않고 미독으로 드러낸다."""
    report = payload["diagnostics"]
    if report["reviewer_kind"] != "ai_self_check":
        raise AnalysisClientError("segmented_review_incomplete")
    lines = segmented_input._line_view(basis["source"], part, basis.get("segmented_coordinates"))
    expected, last, gaps = lines[0]["number"], lines[-1]["number"], []
    for item in sorted(report["reviewed_ranges"], key=lambda item: (item["start_line"], item["end_line"])):
        if item["start_line"] > expected:
            gaps.append((expected, item["start_line"] - 1))
        expected = max(expected, item["end_line"] + 1)
    if expected <= last:
        gaps.append((expected, last))
    for start, end in gaps:
        text = f"{start}~{end}행은 AI의 검토 보고에 없어 확인하지 못한 범위로 남긴다."
        if text not in report["unread_ranges"]:
            report["unread_ranges"].append(text)


async def run(**arguments):
    """의미/초안 거부는 캐시 세대를 폐기 표시하고 일시 실행 오류는 재개용으로 보존한다."""
    state = {}
    try:
        return await _run(**arguments, state=state)
    except AnalysisClientError as error:
        cache = state.get("cache")
        if cache is not None and error.code in _REJECT_CACHE:
            marker = private_directory(cache / "rejected")
            if not (marker / "reason.json").exists():
                _write(marker / "reason.json", {"code": error.code, "automatic_retry": False,
                                               "original_artifacts_retained": True})
        raise


async def _run(*, fixed, directory, job_directory, document, adapter, lease, current, executions,
               execution_config_sha256, input_view, rules_view, semantic_check, timings, state,
               part_characters=segmented_input.PART_CHARACTERS):
    """묶음 결과는 서버에 보내지 않고, 합친 전체 산출물만 호출자에게 돌려준다."""
    if semantic_check:
        raise AnalysisClientError("segmented_semantic_check_unavailable")
    captured = load_input(fixed, directory)
    basis = fixed_basis(fixed, directory, document)
    basis["segmented_coordinates"] = segmented_input.source_coordinates(basis["source"])
    parts = segmented_input.plan_parts(basis["source"], part_characters=part_characters,
                                       coordinates=basis["segmented_coordinates"])
    basis["segmented_body_start"] = parts[0]["start"]
    binding = segmented_input.cache_binding(captured["manifest"], source_revision=basis["expected_revision"],
        execution_config_sha256=execution_config_sha256, input_view=input_view, rules_view=rules_view,
        policy=segmented_input.part_configuration(part_characters))
    parent = private_directory(job_directory / "segmented")
    await current()
    lease.check()
    cache = _generation(parent, binding)
    state["cache"] = cache
    manifest = {"binding": binding, "segments": parts}
    if (cache / "plan.json").exists():
        try:
            previous = json.loads(_local_bytes(cache, "plan.json", MAX_ARTIFACT_BYTES))
        except (ValueError, TypeError, UnicodeError):
            raise AnalysisClientError("segmented_cache_mismatch") from None
        if previous != manifest:
            raise AnalysisClientError("segmented_cache_mismatch")
    else:
        _write(cache / "plan.json", manifest)
    _write(directory / "segmented-plan.json", {"policy": segmented_input.PART_POLICY, "segments": parts,
        "binding_sha256": canonical_json_hash(binding), "phase_count": 1,
        "publication": "only_after_all_parts_pass"})
    reused, last_execution = [], {}
    gate = asyncio.Semaphore(segmented_input.MAX_PARALLEL_PARTS)
    checking = asyncio.Lock()
    outer_current = current

    async def current():
        # 최신 판본 확인은 한 번에 하나씩 한다(시간 기록이 순차 구간을 쌓는다).
        async with checking:
            await outer_current()

    async def one(part):
        assembled = segmented_input.assemble(captured, fixed, document=document, segment=part,
            input_view=input_view, rules_view=rules_view, coordinates=basis["segmented_coordinates"], phase="part")
        filename = f"part-{part['index']:03}.json"
        async with gate:
            await current()
            lease.check()
            saved = _cache(cache, filename, binding=binding, segment=part, assembled=assembled, graph=None,
                           basis=basis, initial_report=None)
            if saved is not None:
                _part_review(saved["payload"], basis, part)
                reused.append({"phase": "part", "index": part["index"]})
                last_execution[part["index"]] = saved["execution"]
                return deepcopy(saved["payload"])
            attempt_root = private_directory(directory / f"part-{part['index']:03}", exist_ok=False)
            _write(attempt_root / "assembly.json", assembled["assembly"])
            prompt = assembled["prompt"]
            for repair in range(MAX_DRAFT_REPAIRS + 1):
                await current()
                lease.check()
                attempt = private_directory(attempt_root / f"attempt-{repair}", exist_ok=False)
                result = await timings.parallel("ai_initial" if repair == 0 else "ai_repair",
                    lease.guard(adapter.run(prompt=prompt, schema=assembled["schema"],
                        output_schema=assembled["cli_schema"], directory=attempt / "invocation")),
                    stage="extract_ontology", segment_phase="part", segment=part["index"], attempt=repair)
                execution = {key: result["execution"].get(key) for key in _EXECUTION_FIELDS}
                execution.update(published_schema_sha256=assembled["assembly"]["published_schema_sha256"])
                if execution_config_sha256 is not None:
                    execution["execution_config_sha256"] = execution_config_sha256
                executions.append(execution)
                await current()
                lease.check()
                payload = result["value"]
                _write(attempt / "output.json", payload)
                try:
                    validation = _inspect(payload, assembled, basis, part, None, None)
                except AnalysisClientError as error:
                    validation = {"passed": False, "repairable": True,
                        "errors": [{"path": "/", "code": error.code,
                            "message": "Use literal evidence within this window. For ambiguous evidence, quote enough "
                                       "adjacent source text to identify one full-file occurrence."}]}
                _write(attempt / "validation.json", validation)
                if validation["passed"]:
                    # 묶음마다 범위 전체 검토·미독 없음을 확인한다. 미독을 합친 뒤로 미루지 않는다.
                    # 형식이 맞은 결과는 먼저 남긴다. 미독으로 멈춰도 다시 시작할 때 AI를 또 부르지 않는다.
                    _write(cache / filename, {"binding": binding, "segment": part,
                        "input_graph_sha256": None, "initial_diagnostics_sha256": None,
                        "payload": payload, "payload_sha256": canonical_json_hash(payload), "execution": execution})
                    _part_review(payload, basis, part)
                    last_execution[part["index"]] = execution
                    return deepcopy(payload)
                if not validation["repairable"]:
                    raise AnalysisClientError("analysis_draft_invalid")
                if repair == MAX_DRAFT_REPAIRS:
                    raise AnalysisClientError("analysis_draft_repair_exhausted")
                prompt = repair_prompt(assembled["prompt"], payload, validation, repair + 1)
            raise AnalysisClientError("analysis_draft_invalid")

    tasks = [asyncio.ensure_future(one(part)) for part in parts]
    try:
        payloads = await asyncio.gather(*tasks)
    except BaseException:
        # 한 묶음이 실패하면 나머지를 멈춘다. 이미 끝난 묶음은 캐시에 남아 다시 시작할 때 재사용된다.
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
    graph, reports = merge_parts(payloads)
    limits = dict(zip(COLLECTIONS, (constants.MAX_ENTITIES, constants.MAX_RELATIONS,
                                    constants.MAX_RELATION_CANDIDATES, constants.MAX_ATTRIBUTES)))
    if any(len(graph[name]) > limits[name] for name in COLLECTIONS):
        # 합친 그래프가 문서당 상한을 넘으면 잘라 저장하지 않는다. 묶음 결과는 캐시에 남는다.
        _write(directory / "segmented-over-limit.json", {"item_counts": {name: len(graph[name]) for name in COLLECTIONS},
                                                         "limits": limits})
        raise AnalysisClientError("segmented_graph_limit")
    payload = {"submission": graph, "diagnostics": segmented_diagnostics.merge(reports, submission=graph, check=accept_reported)}
    validation = inspect({**payload, "document": document}, basis)
    if not validation["passed"]:
        _write(directory / "segmented-merge-validation.json", validation)
        raise AnalysisClientError("analysis_draft_invalid")
    await current()
    lease.check()
    _write(directory / "segmented-complete.json", {"policy": segmented_input.PART_POLICY,
        "source_revision": basis["expected_revision"], "segment_count": len(parts), "reused": reused,
        "payload_sha256": canonical_json_hash(payload),
        "item_counts": {name: len(graph[name]) for name in COLLECTIONS},
        "schema_limit_count": sum(item["verdict"] == "schema_limit" for item in payload["diagnostics"]["findings"]),
        "cross_part_relations": "not_reconciled", "semantic_completeness": "not_certified",
        "semantic_validation": "ai_self_check", "human_approval": False})
    return {"payload": payload, "execution": last_execution[parts[-1]["index"]]}
