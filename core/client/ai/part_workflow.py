"""큰 문서를 주제(제목) 묶음으로 나눠 따로 추출하고, 모두 통과한 뒤에만 한 그래프로 합친다(D-190).

누적 구간 방식(segmented_workflow)은 매 구간마다 전체 그래프를 다시 써서 AI 한 번의 출력 길이를
넘었다. 여기서는 묶음마다 그 범위의 항목만 받고, 묶음 번호를 ID 접두어로 붙여 겹치지 않게 합친다.
이름이 같다는 이유로 묶음 사이의 개체를 합치지 않는다. 묶음을 넘는 연결은 합친 뒤 part_links가 더한다(D-194).
"""

import asyncio
from copy import deepcopy
from hashlib import sha256

from core.client.inputs import load_input
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.modules.analysis_results.diagnostics import MAX_DIAGNOSTIC_BYTES
from core.runtime.client_platform import private_directory
from . import candidate_recheck, conflicts, part_links, segmented_input, segmented_diagnostics
from .draft_validation import fixed_basis, inspect, repair_prompt, MAX_DRAFT_REPAIRS
from .part_reuse import extraction_binding, read_auxiliary, save_auxiliary
from .segmented_workflow import (COLLECTIONS, _EXECUTION_FIELDS, _REJECT_CACHE, _write, _generation, _cache,
                                 _inspect, MAX_ARTIFACT_BYTES)
from core.client.inputs import _local_bytes
from core.modules.documents.metadata import parse_document
from core.modules.ontology import constants
import json

from jsonschema import Draft202012Validator

_ID_LENGTH = 64


def part_id(index, value):
    """묶음 번호를 붙인 ID. 길면 원래 ID의 지문으로 줄여 스키마 길이(64자)를 지킨다."""
    prefix = f"s{index:02d}-"
    if len(prefix) + len(value) <= _ID_LENGTH:
        return prefix + value
    return prefix + "h" + sha256(value.encode("utf-8")).hexdigest()[:24]


def _context_key(item):
    context = item.get("context") or {}
    return (context.get("domain"), tuple(sorted(context.get("viewpoints") or [])))


def _provenance_key(item):
    provenance = item.get("provenance") or {}
    return tuple(provenance.get(key) for key in ("source_entity", "attributed_to", "basis"))


def _qualifier_key(item):
    qualifiers = item.get("qualifiers") or {}
    return tuple(qualifiers.get(key) for key in ("polarity", "modality", "condition", "scope", "time"))


def _endpoint(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False) if isinstance(value, dict) else value


def _entity_key(item):
    # 서버 검증기가 같은 개체로 보는 기준(종류·이름·맥락·식별자)과 같다. 이 기준이 같으면 한 문서에
    # 두 번 둘 수 없으므로, 묶음 사이에서는 먼저 나온 개체 하나로 합친다(D-190).
    identifiers = tuple(sorted((value.get("namespace"), value.get("value")) for value in item.get("identifiers") or []))
    return (item.get("type"), item.get("label"), _context_key(item), identifiers)


def _claim_key(item):
    mapping = item.get("mapping") or {}
    return (_endpoint(item.get("subject")), item.get("predicate"), _endpoint(item.get("object")),
            mapping.get("within"), _qualifier_key(item), _context_key(item), _provenance_key(item))


def _attribute_key(item):
    return (item.get("subject"), item.get("property"), item.get("datatype"), item.get("value"), item.get("unit"),
            _qualifier_key(item), _context_key(item), _provenance_key(item))


def _rename(item, names, fields):
    def rename(value):
        return names.get(value, value) if type(value) is str else value
    for key in fields:
        item[key] = rename(item.get(key))
    provenance = item.get("provenance")
    if type(provenance) is dict:
        for key in ("attributed_to", "source_entity"):
            if key in provenance:
                provenance[key] = rename(provenance[key])
    mapping = item.get("mapping")
    if type(mapping) is dict and "within" in mapping:
        mapping["within"] = rename(mapping["within"])
    return item


def merge_parts(payloads):
    """묶음 결과를 순서대로 합친다. 서버 기준으로 같은 개체·주장은 하나만 남기고,
    진단의 대상 목록과 번호도 먼저 남긴 항목으로 옮긴다."""
    versions = {payload["submission"]["schema_version"] for payload in payloads}
    if not versions <= {3, 4, 5, 6}:
        raise AnalysisClientError("segmented_schema_mismatch")
    # 스키마 3~6은 앞 판의 항목을 그대로 받는 확장이다. 묶음마다 고른 판이 달라도 가장 높은 판으로
    # 합친다. 합친 결과는 저장 전 전체 검사를 다시 거친다.
    merged = {"schema_version": max(versions), **{name: [] for name in COLLECTIONS}}
    entity_at, claim_at, attribute_at = {}, {}, {}
    reports = []
    for index, payload in enumerate(payloads):
        submission = deepcopy(payload["submission"])
        positions = {}
        names = {}
        for at, item in enumerate(submission["entities"]):
            key = _entity_key(item)
            if key in entity_at:
                names[item["id"]] = merged["entities"][entity_at[key]]["id"]
                positions["entities", at] = ("entities", entity_at[key])
                continue
            names[item["id"]] = part_id(index, item["id"])
            item["id"] = names[item["id"]]
            entity_at[key] = len(merged["entities"])
            positions["entities", at] = ("entities", entity_at[key])
            merged["entities"].append(item)
        for at, item in enumerate(submission["relations"]):
            _rename(item, names, ("subject", "object"))
            key = _claim_key(item)
            if key not in claim_at:
                claim_at[key] = ("relations", len(merged["relations"]))
                merged["relations"].append(item)
            positions["relations", at] = claim_at[key]
        for at, item in enumerate(submission["relation_candidates"]):
            _rename(item, names, ("subject", "object"))
            key = _claim_key(item)
            if key not in claim_at:
                item["id"] = part_id(index, item["id"])
                claim_at[key] = ("relation_candidates", len(merged["relation_candidates"]))
                merged["relation_candidates"].append(item)
            positions["relation_candidates", at] = claim_at[key]
        for at, item in enumerate(submission["attributes"]):
            _rename(item, names, ("subject",))
            key = _attribute_key(item)
            if key in attribute_at:
                positions["attributes", at] = ("attributes", attribute_at[key])
                continue
            item["id"] = part_id(index, item["id"])
            attribute_at[key] = len(merged["attributes"])
            positions["attributes", at] = ("attributes", attribute_at[key])
            merged["attributes"].append(item)
        reports.append(candidate_recheck.retarget(deepcopy(payload["diagnostics"]), positions))
    return merged, reports


def accept_reported(report, *, submission=None):
    """한 번에 추출할 때와 같은 기준(D-191): 누락·미독·애매함은 막지 않고 진단으로 저장한다."""


def _add_warnings(diagnostics, warnings):
    """기존 진단을 보존한다. 추가 경고가 들어가지 않아도 실행 요약에는 미완료로 남긴다."""
    if not warnings or len(diagnostics["warnings"]) + len(warnings) > 100:
        return
    combined = diagnostics["warnings"] + warnings
    if len(canonical_json_bytes({**diagnostics, "warnings": combined})) <= MAX_DIAGNOSTIC_BYTES:
        diagnostics["warnings"] = combined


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
        # 묶음은 하나씩 검사를 통과한 뒤에만 보관한다. 합친 뒤의 거부는 묶음 탓이 아니므로 보관을 남겨
        # 합치기를 고친 다음 실행이 AI를 다시 부르지 않게 한다.
        if cache is not None and error.code in _REJECT_CACHE and not state.get("merging"):
            marker = private_directory(cache / "rejected")
            if not (marker / "reason.json").exists():
                _write(marker / "reason.json", {"code": error.code, "automatic_retry": False,
                                               "original_artifacts_retained": True})
        raise


async def _run(*, fixed, directory, job_directory, document, adapter, lease, current, executions,
               execution_config_sha256, input_view, rules_view, semantic_check, timings, state,
               part_characters=segmented_input.PART_CHARACTERS, reuse=None):
    """묶음 결과는 서버에 보내지 않고, 합친 전체 산출물만 호출자에게 돌려준다.

    reuse는 문서별 보관함(PartStore)이다. 이전 판본과 글이 같은 묶음은 AI를 다시 부르지 않는다(D-193)."""
    if semantic_check:
        raise AnalysisClientError("segmented_semantic_check_unavailable")
    captured = load_input(fixed, directory)
    basis = fixed_basis(fixed, directory, document)
    basis["segmented_coordinates"] = segmented_input.source_coordinates(basis["source"])
    binding = segmented_input.cache_binding(captured["manifest"], source_revision=basis["expected_revision"],
        execution_config_sha256=execution_config_sha256, input_view=input_view, rules_view=rules_view,
        policy=segmented_input.part_configuration(part_characters))
    profile = extraction_binding(adapter)
    binding.update(profile)
    extraction_options = {"extraction_profile": True} if profile else {}
    # 이전 재사용 기준으로 만든 분할 계획과 묶음 결과를 이어 쓰지 않는다.
    if reuse:
        binding["document_reuse_sha256"] = canonical_json_hash(reuse.key)
    parent = private_directory(job_directory / "segmented")
    await current()
    lease.check()
    cache = _generation(parent, binding)
    state["cache"] = cache
    planner = reuse.open(basis["expected_revision"]).plan if reuse else segmented_input.plan_parts
    if (cache / "plan.json").exists():
        try:
            previous = json.loads(_local_bytes(cache, "plan.json", MAX_ARTIFACT_BYTES))
            parts = previous["segments"]
            # 시작한 작업은 처음 정한 경계를 끝까지 쓴다. 본문을 빈틈없이 덮는지 다시 확인한다.
            at = len(basis["source"]) - len(parse_document(basis["source"]).body)
            for index, part in enumerate(parts):
                if part != segmented_input.part_range(basis["source"], index, at, part["end"]) or part["end"] <= at:
                    raise ValueError()
                at = part["end"]
            if previous["binding"] != binding or at != len(basis["source"]):
                raise ValueError()
        except (KeyError, ValueError, TypeError, UnicodeError):
            raise AnalysisClientError("segmented_cache_mismatch") from None
    else:
        parts = planner(basis["source"], part_characters=part_characters, coordinates=basis["segmented_coordinates"])
        _write(cache / "plan.json", {"binding": binding, "segments": parts})
    basis["segmented_body_start"] = parts[0]["start"]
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

    def keep(filename, part, payload, execution):
        _write(cache / filename, {"binding": binding, "segment": part,
            "input_graph_sha256": None, "initial_diagnostics_sha256": None,
            "payload": payload, "payload_sha256": canonical_json_hash(payload), "execution": execution})

    def adopt(part, assembled, filename):
        """이전 판본의 같은 묶음을 현재 원문으로 다시 검사하고, 통과한 것만 이번 결과로 쓴다."""
        found = reuse.find(part, source=basis["source"], coordinates=basis["segmented_coordinates"],
                           identity=assembled["identity"])
        if found is None:
            return None
        try:
            if not _inspect(found["payload"], assembled, basis, part, None, None, unique_evidence=False)["passed"]:
                return None
        except AnalysisClientError:
            return None
        execution = {key: value for key, value in found["execution"].items() if key != "execution_config_sha256"}
        if execution_config_sha256 is not None:
            execution["execution_config_sha256"] = execution_config_sha256
        keep(filename, part, found["payload"], execution)
        return {"payload": found["payload"], "execution": execution}

    async def one(part):
        assembled = segmented_input.assemble(captured, fixed, document=document, segment=part,
            input_view=input_view, rules_view=rules_view, coordinates=basis["segmented_coordinates"], phase="part")
        filename = f"part-{part['index']:03}.json"
        async with gate:
            await current()
            lease.check()
            saved = _cache(cache, filename, binding=binding, segment=part, assembled=assembled, graph=None,
                           basis=basis, initial_report=None, unique_evidence=False)
            if saved is None and reuse:
                saved = adopt(part, assembled, filename)
            if saved is not None:
                if reuse:
                    # 이번 회차만 보면 전체 묶음이 있게 한다. 다음 수정은 직전 회차만 찾는다.
                    reuse.save(part, source=basis["source"], coordinates=basis["segmented_coordinates"],
                               payload=saved["payload"], execution=saved["execution"])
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
                        output_schema=assembled["cli_schema"], directory=attempt / "invocation", **extraction_options)),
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
                    validation = _inspect(payload, assembled, basis, part, None, None, unique_evidence=False)
                except AnalysisClientError as error:
                    validation = {"passed": False, "repairable": True,
                        "errors": [{"path": "/", "code": error.code,
                            "message": "Use literal evidence within this window. For ambiguous evidence, quote enough "
                                       "adjacent source text to identify one full-file occurrence."}]}
                _write(attempt / "validation.json", validation)
                if validation["passed"]:
                    # 검토 범위에서 빠진 줄을 미독으로 표시하기 전에 원래 판정을 보관한다.
                    keep(filename, part, payload, execution)
                    original = deepcopy(payload)
                    _part_review(payload, basis, part)
                    if reuse:
                        reuse.save(part, source=basis["source"], coordinates=basis["segmented_coordinates"],
                                   payload=original, execution=execution)
                    last_execution[part["index"]] = execution
                    return deepcopy(payload)
                if not validation["repairable"]:
                    raise AnalysisClientError("analysis_draft_invalid")
                if repair == MAX_DRAFT_REPAIRS:
                    raise AnalysisClientError("analysis_draft_repair_exhausted")
                prompt = repair_prompt(assembled["prompt"], payload, validation, repair + 1)
            raise AnalysisClientError("analysis_draft_invalid")

    async def ask(root, name, prompt, schema, phase):
        async with gate:
            await current()
            lease.check()
            attempt = private_directory(root / name, exist_ok=False)
            result = await timings.parallel("ai_initial", lease.guard(adapter.run(prompt=prompt, schema=schema,
                output_schema=schema, directory=attempt / "invocation")), stage="extract_ontology",
                segment_phase=phase, segment=name)
            executions.append({key: result["execution"].get(key) for key in _EXECUTION_FIELDS})
            if next(Draft202012Validator(schema).iter_errors(result["value"]), None) is not None:
                raise AnalysisClientError("ai_invalid_result")
            return result["value"]

    async def recheck(graph, diagnostics):
        """정하지 못한 후보를 문서 전체와 다시 대조한다(D-205). 같은 그래프로 끝낸 판정이 있으면 AI를 부르지 않는다.

        (새 그래프, 항목 번호를 맞춘 진단, 요약)을 돌려준다."""
        basis_sha256 = canonical_json_hash({"policy": candidate_recheck.POLICY, "graph": graph,
                                            "source": basis["expected_revision"]})

        def check(submission, places):
            return inspect({"submission": submission, "document": document,
                            "diagnostics": candidate_recheck.retarget(diagnostics, places)}, basis)

        source = parse_document(basis["source"]).body

        def valid(value):
            checks = value["checks"]
            if type(checks) is not dict:
                return False
            response = {"checks": [{**row, "id": key} for key, row in checks.items()]}
            return (Draft202012Validator(candidate_recheck.SCHEMA).is_valid(response)
                    and candidate_recheck.accept(response, graph["relation_candidates"], source) == checks)

        path = cache / f"recheck-{basis_sha256}.json"
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        warnings = []
        if done is None:
            root = private_directory(directory / "recheck", exist_ok=False)
            checks, warnings = await candidate_recheck.find(graph, source=source,
                call=lambda name, prompt, schema: ask(root, name, prompt, schema, "recheck"))
            done = {"basis_sha256": basis_sha256, "checks": checks}
            if not warnings:
                save_auxiliary(path, done)
        settled, applied, places = candidate_recheck.apply(graph, done["checks"], check, displaced=displaced)
        if not applied and any(row["verdict"] != "unresolved" for row in done["checks"].values()):
            warnings.append("문서 전체와 다시 대조한 판정이 저장 전 검사를 통과하지 못해 반영하지 않았다. 남은 관계는 직접 확인할 목록에 둔다.")
        diagnostics = candidate_recheck.retarget(diagnostics, places)
        _add_warnings(diagnostics, warnings)
        # 뺀 후보와 확인 이유는 실행 기록에 남긴다.
        _write(directory / "rechecked-candidates.json", {"policy": candidate_recheck.POLICY, "applied": applied,
            "candidates": [item for item in graph["relation_candidates"] if item["id"] in applied], "human_approval": False})
        return settled, diagnostics, {
            **candidate_recheck.counts(applied), "complete": not warnings}

    async def separate(graph, diagnostics):
        """문서가 서로 다르게 적은 관계를 사람이 승인할 후보로 옮긴다(D-210). (새 그래프, 진단, 요약)을 돌려준다."""
        basis_sha256 = canonical_json_hash({"policy": conflicts.POLICY, "relations": graph["relations"],
                                            "entities": graph["entities"], "source": basis["expected_revision"]})

        def check(submission, places):
            return inspect({"submission": submission, "document": document,
                            "diagnostics": candidate_recheck.retarget(diagnostics, places)}, basis)

        def valid(value):
            found = value["found"]
            if type(found) is not dict:
                return False
            response = {"conflicts": [{**row, "relations": [int(at)]} for at, row in found.items()]}
            if not Draft202012Validator(conflicts.SCHEMA).is_valid(response):
                return False
            accepted = conflicts.accept(response, graph["relations"], basis["source"])
            return {str(at): row for at, row in accepted.items()} == found

        path = cache / f"conflicts-{basis_sha256}.json"
        warnings = []
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        if done is not None:
            found = {int(at): row for at, row in done["found"].items()}
        else:
            root = private_directory(directory / "conflicts", exist_ok=False)
            found, warnings = await conflicts.find(graph, source=basis["source"],
                call=lambda name, prompt, schema: ask(root, name, prompt, schema, "conflicts"))
            if not warnings:
                save_auxiliary(path, {"basis_sha256": basis_sha256, "found": {str(at): row for at, row in found.items()}})
        separated, moved, places = conflicts.apply(graph, found, check)
        if found and not moved:
            warnings = [conflicts.NOT_MOVED]
        diagnostics = candidate_recheck.retarget(diagnostics, places)
        _add_warnings(diagnostics, warnings)
        _write(directory / "conflicting-relations.json", {"policy": conflicts.POLICY, "moved": moved,
            "found": {str(at): row for at, row in found.items()}, "human_approval": False})
        return separated, diagnostics, {"moved": len(moved), "complete": not warnings}

    async def connect(graph, diagnostics):
        """묶음 사이 연결을 붙인다(D-194). 같은 그래프로 끝낸 결과가 있으면 AI를 부르지 않는다."""
        # ID가 겹쳐 일부 후보가 빠졌을 수 있는 이전 결과는 이어 쓰되 완료로 보지 않는다.
        basis_sha256 = canonical_json_hash({"policy": part_links.POLICY, "graph": graph, "candidate_ids": "unique"})

        def check(submission):
            return inspect({"submission": submission, "diagnostics": diagnostics, "document": document}, basis)

        def valid(value):
            # 같은 작업의 판정은 이전 판본과 달리 모든 개체와 인용이 그대로 있어야 한다.
            return (part_links.valid_cache(value)
                    and len(part_links._carried(value["items"], graph, basis["source"])) == len(value["items"]))

        path = cache / f"links-{basis_sha256}.json"
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        previous = reuse.links() if reuse else None
        if done is None and previous and previous["basis_sha256"] == basis_sha256:
            done = previous
        if done is not None:
            linked, kept = part_links.add(graph, part_links._carried(done["items"], graph, basis["source"]), check,
                                          displaced=displaced)
            if reuse:
                entities = {item["id"]: item for item in graph["entities"]}
                reuse.save_links({"basis_sha256": basis_sha256, "items": part_links._portable(kept, entities)})
            return linked, {**part_links.counts(kept), "reused": True}
        root = private_directory(directory / "links", exist_ok=False)

        async def call(name, prompt, schema):
            return await ask(root, name, prompt, schema, "links")

        linked, items, warnings = await part_links.find(graph, source=basis["source"], parts=parts, call=call, check=check,
                                                        saved=previous["items"] if previous else None, displaced=displaced)
        if warnings:
            _add_warnings(diagnostics, warnings)
        else:
            value = {"basis_sha256": basis_sha256, "items": items}
            save_auxiliary(path, value)
            if reuse:
                reuse.save_links(value)
        return linked, {**part_links.counts(items), "reused": False, "complete": not warnings}

    tasks = [asyncio.ensure_future(one(part)) for part in parts]
    try:
        payloads = await asyncio.gather(*tasks)
    except BaseException:
        # 한 묶음이 실패하면 나머지를 멈춘다. 이미 끝난 묶음은 캐시에 남아 다시 시작할 때 재사용된다.
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
    state["merging"] = True
    graph, reports = merge_parts(payloads)
    diagnostics = segmented_diagnostics.merge(reports, submission=graph, check=accept_reported)
    # 첫 인용 밖에 있어 후보의 이유에만 적은 조건·범위·시점을 재대조까지 ID별로 보존한다.
    displaced = {}
    found = None
    if part_links.crosses(graph) and inspect({"submission": graph, "diagnostics": diagnostics, "document": document}, basis)["passed"]:
        graph, found = await connect(graph, diagnostics)
    rechecked = None
    if graph["relation_candidates"] and inspect({"submission": graph, "diagnostics": diagnostics, "document": document}, basis)["passed"]:
        graph, diagnostics, rechecked = await recheck(graph, diagnostics)
    # 재대조로 확인된 관계까지 포함해 마지막에 살핀다.
    separated = None
    if len(graph["relations"]) > 1 and inspect({"submission": graph, "diagnostics": diagnostics, "document": document}, basis)["passed"]:
        graph, diagnostics, separated = await separate(graph, diagnostics)
    limits = dict(zip(COLLECTIONS, (constants.MAX_ENTITIES, constants.MAX_RELATIONS,
                                    constants.MAX_RELATION_CANDIDATES, constants.MAX_ATTRIBUTES)))
    if any(len(graph[name]) > limits[name] for name in COLLECTIONS):
        # 합친 그래프가 문서당 상한을 넘으면 잘라 저장하지 않는다. 묶음 결과는 캐시에 남는다.
        _write(directory / "segmented-over-limit.json", {"item_counts": {name: len(graph[name]) for name in COLLECTIONS},
                                                         "limits": limits})
        raise AnalysisClientError("segmented_graph_limit")
    payload = {"submission": graph, "diagnostics": diagnostics}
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
        "cross_part_relations": found or "not_checked", "rechecked_candidates": rechecked or "not_checked",
        "conflicting_relations": separated or "not_checked", "semantic_completeness": "not_certified",
        "semantic_validation": "ai_self_check", "human_approval": False})
    # 실행 영수증에는 이번에 실제로 부른 AI 호출을 우선 싣는다.
    called = sorted(set(last_execution) - {item["index"] for item in reused}) or sorted(last_execution)
    return {"payload": payload, "execution": last_execution[called[-1]],
            "part_count": len(parts), "reused_count": len(reused)}
