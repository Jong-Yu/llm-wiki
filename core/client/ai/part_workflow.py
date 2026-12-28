"""큰 문서를 주제(제목) 묶음으로 나눠 따로 추출하고, 모두 통과한 뒤에만 한 그래프로 합친다(D-190).

묶음마다 그 범위의 항목만 받고, 묶음 번호를 ID 접두어로 붙여 겹치지 않게 합친다.
이름이 같다는 이유로 묶음 사이의 개체를 합치지 않는다. 묶음을 넘는 연결은 합친 뒤 part_links가 더한다(D-194).
"""

import asyncio
from copy import deepcopy
import json

from jsonschema import Draft202012Validator

from core.client.inputs import load_input, _local_bytes
from core.client.transport import AnalysisClientError
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.modules.analysis_results.diagnostics import MAX_DIAGNOSTIC_BYTES
from core.modules.documents.metadata import parse_document
from core.modules.ontology import constants
from core.runtime.client_platform import private_directory
from . import candidate_recheck, conflicts, part_links, segmented_input, segmented_diagnostics
from .draft_validation import fixed_basis, inspect, repair_prompt, MAX_DRAFT_REPAIRS
from .part_artifacts import (COLLECTIONS, EXECUTION_FIELDS, REJECT_CACHE, write_artifact, open_generation, read_cached,
                             inspect_part, MAX_ARTIFACT_BYTES)
from .part_merge import merge_parts
from .part_reuse import extraction_binding, read_auxiliary, save_auxiliary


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
    work = _PartRun(**arguments)
    try:
        return await work.run()
    except AnalysisClientError as error:
        # 묶음은 하나씩 검사를 통과한 뒤에만 보관한다. 합친 뒤의 거부는 묶음 탓이 아니므로 보관을 남겨
        # 합치기를 고친 다음 실행이 AI를 다시 부르지 않게 한다.
        if work.cache is not None and error.code in REJECT_CACHE and not work.merging:
            marker = private_directory(work.cache / "rejected")
            if not (marker / "reason.json").exists():
                write_artifact(marker / "reason.json", {"code": error.code, "automatic_retry": False,
                                                        "original_artifacts_retained": True})
        raise


class _PartRun:
    """한 문서를 묶음으로 나눠 추출하는 실행 하나.

    묶음 결과는 서버에 보내지 않고, 합친 전체 산출물만 호출자에게 돌려준다.
    reuse는 문서별 보관함(PartStore)이다. 이전 판본과 글이 같은 묶음은 AI를 다시 부르지 않는다(D-193)."""

    def __init__(self, *, fixed, directory, job_directory, document, adapter, lease, current, executions,
                 execution_config_sha256, input_view, rules_view, semantic_check, timings,
                 part_characters=segmented_input.PART_CHARACTERS, reuse=None):
        if semantic_check:
            raise AnalysisClientError("segmented_semantic_check_unavailable")
        self.fixed, self.directory, self.job_directory, self.document = fixed, directory, job_directory, document
        self.adapter, self.lease, self.outer_current, self.executions = adapter, lease, current, executions
        self.execution_config_sha256, self.timings, self.reuse = execution_config_sha256, timings, reuse
        self.input_view, self.rules_view, self.part_characters = input_view, rules_view, part_characters
        # 거부됐을 때 어느 캐시 세대를 폐기 표시할지, 합치기까지 갔는지 run()이 확인한다.
        self.cache, self.merging = None, False
        self.reused, self.last_execution = [], {}
        # 첫 인용 밖에 있어 후보의 이유에만 적은 조건·범위·시점을 재대조까지 ID별로 보존한다.
        self.displaced = {}
        self.gate = asyncio.Semaphore(segmented_input.MAX_PARALLEL_PARTS)
        self.checking = asyncio.Lock()

    async def run(self):
        await self.prepare()
        payloads = await self.extract()
        self.merging = True
        graph, reports = merge_parts(payloads)
        return await self.finish(*await self.refine(graph, segmented_diagnostics.merge(reports)))

    async def current(self):
        """최신 판본 확인은 한 번에 하나씩 한다(시간 기록이 순차 구간을 쌓는다)."""
        async with self.checking:
            await self.outer_current()
        self.lease.check()

    async def prepare(self):
        """입력을 고정하고 묶음 경계를 정한다. 시작한 작업은 처음 정한 경계를 끝까지 쓴다."""
        self.captured = load_input(self.fixed, self.directory)
        self.basis = fixed_basis(self.fixed, self.directory, self.document)
        self.source, self.revision = self.basis["source"], self.basis["expected_revision"]
        self.coordinates = self.basis["segmented_coordinates"] = segmented_input.source_coordinates(self.source)
        profile = extraction_binding(self.adapter)
        self.extraction_options = {"extraction_profile": True} if profile else {}
        self.binding = {**segmented_input.cache_binding(self.captured["manifest"], source_revision=self.revision,
            execution_config_sha256=self.execution_config_sha256, input_view=self.input_view,
            rules_view=self.rules_view, policy=segmented_input.part_configuration(self.part_characters)), **profile}
        # 이전 재사용 기준으로 만든 분할 계획과 묶음 결과를 이어 쓰지 않는다.
        if self.reuse:
            self.binding["document_reuse_sha256"] = canonical_json_hash(self.reuse.key)
        parent = private_directory(self.job_directory / "segmented")
        await self.current()
        self.cache = open_generation(parent, self.binding)
        planner = self.reuse.open(self.revision).plan if self.reuse else segmented_input.plan_parts
        if (self.cache / "plan.json").exists():
            self.parts = self.saved_plan()
        else:
            self.parts = planner(self.source, part_characters=self.part_characters, coordinates=self.coordinates)
            write_artifact(self.cache / "plan.json", {"binding": self.binding, "segments": self.parts})
        write_artifact(self.directory / "segmented-plan.json", {"policy": segmented_input.PART_POLICY,
            "segments": self.parts, "binding_sha256": canonical_json_hash(self.binding), "phase_count": 1,
            "publication": "only_after_all_parts_pass"})

    def saved_plan(self):
        """보관한 경계가 본문을 빈틈없이 덮는지 다시 확인한다."""
        try:
            previous = json.loads(_local_bytes(self.cache, "plan.json", MAX_ARTIFACT_BYTES))
            parts = previous["segments"]
            at = len(self.source) - len(parse_document(self.source).body)
            for index, part in enumerate(parts):
                if part != segmented_input.part_range(self.source, index, at, part["end"]) or part["end"] <= at:
                    raise ValueError()
                at = part["end"]
            if previous["binding"] != self.binding or at != len(self.source):
                raise ValueError()
        except (KeyError, ValueError, TypeError, UnicodeError):
            raise AnalysisClientError("segmented_cache_mismatch") from None
        return parts

    async def extract(self):
        tasks = [asyncio.ensure_future(self.one(part)) for part in self.parts]
        try:
            return await asyncio.gather(*tasks)
        except BaseException:
            # 한 묶음이 실패하면 나머지를 멈춘다. 이미 끝난 묶음은 캐시에 남아 다시 시작할 때 재사용된다.
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

    async def one(self, part):
        """묶음 하나의 결과. 끝낸 것이 있으면 다시 검사해 쓰고, 없으면 AI를 부른다."""
        assembled = segmented_input.assemble(self.captured, self.fixed, document=self.document, segment=part,
            input_view=self.input_view, rules_view=self.rules_view, coordinates=self.coordinates)
        filename = f"part-{part['index']:03}.json"
        async with self.gate:
            await self.current()
            saved = read_cached(self.cache, filename, binding=self.binding, segment=part, assembled=assembled,
                                basis=self.basis)
            if saved is None and self.reuse:
                saved = self.adopt(part, assembled, filename)
            if saved is None:
                payload, execution = await self.ask_part(part, assembled)
                self.keep(filename, part, payload, execution)
            else:
                payload, execution = saved["payload"], saved["execution"]
                self.reused.append({"phase": "part", "index": part["index"]})
            # 검토 보고에서 빠진 줄은 돌려줄 사본에만 미독으로 표시하고, 보관은 원래 판정으로 한다.
            reviewed = deepcopy(payload)
            _part_review(reviewed, self.basis, part)
            if self.reuse:
                # 이번 회차만 보면 전체 묶음이 있게 한다. 다음 수정은 직전 회차만 찾는다.
                self.reuse.save(part, source=self.source, coordinates=self.coordinates,
                                payload=payload, execution=execution)
            self.last_execution[part["index"]] = execution
            return reviewed

    def keep(self, filename, part, payload, execution):
        write_artifact(self.cache / filename, {"binding": self.binding, "segment": part,
            "payload": payload, "payload_sha256": canonical_json_hash(payload), "execution": execution})

    def adopt(self, part, assembled, filename):
        """이전 판본의 같은 묶음을 현재 원문으로 다시 검사하고, 통과한 것만 이번 결과로 쓴다."""
        found = self.reuse.find(part, source=self.source, coordinates=self.coordinates, identity=assembled["identity"])
        if found is None:
            return None
        try:
            if not inspect_part(found["payload"], assembled, self.basis, part)["passed"]:
                return None
        except AnalysisClientError:
            return None
        execution = self.with_config(
            {key: value for key, value in found["execution"].items() if key != "execution_config_sha256"})
        self.keep(filename, part, found["payload"], execution)
        return {"payload": found["payload"], "execution": execution}

    def with_config(self, execution):
        if self.execution_config_sha256 is not None:
            execution["execution_config_sha256"] = self.execution_config_sha256
        return execution

    async def ask_part(self, part, assembled):
        """검사를 통과할 때까지 정해진 횟수만 고쳐 달라고 한다."""
        root = private_directory(self.directory / f"part-{part['index']:03}", exist_ok=False)
        write_artifact(root / "assembly.json", assembled["assembly"])
        prompt = assembled["prompt"]
        for repair in range(MAX_DRAFT_REPAIRS + 1):
            await self.current()
            attempt = private_directory(root / f"attempt-{repair}", exist_ok=False)
            result = await self.timings.parallel("ai_initial" if repair == 0 else "ai_repair",
                self.lease.guard(self.adapter.run(prompt=prompt, schema=assembled["schema"],
                    output_schema=assembled["cli_schema"], directory=attempt / "invocation", **self.extraction_options)),
                stage="extract_ontology", segment_phase="part", segment=part["index"], attempt=repair)
            execution = self.with_config({**{key: result["execution"].get(key) for key in EXECUTION_FIELDS},
                "published_schema_sha256": assembled["assembly"]["published_schema_sha256"]})
            self.executions.append(execution)
            await self.current()
            payload = result["value"]
            write_artifact(attempt / "output.json", payload)
            try:
                validation = inspect_part(payload, assembled, self.basis, part)
            except AnalysisClientError as error:
                validation = {"passed": False, "repairable": True,
                    "errors": [{"path": "/", "code": error.code,
                        "message": "Use literal evidence within this window. For ambiguous evidence, quote enough "
                                   "adjacent source text to identify one full-file occurrence."}]}
            write_artifact(attempt / "validation.json", validation)
            if validation["passed"]:
                return payload, execution
            if not validation["repairable"]:
                raise AnalysisClientError("analysis_draft_invalid")
            prompt = repair_prompt(assembled["prompt"], payload, validation, repair + 1)
        raise AnalysisClientError("analysis_draft_repair_exhausted")

    async def ask(self, root, name, prompt, schema, phase):
        """합친 뒤의 작은 질문 하나를 보낸다."""
        async with self.gate:
            await self.current()
            attempt = private_directory(root / name, exist_ok=False)
            result = await self.timings.parallel("ai_initial", self.lease.guard(self.adapter.run(prompt=prompt,
                schema=schema, output_schema=schema, directory=attempt / "invocation")), stage="extract_ontology",
                segment_phase=phase, segment=name)
            self.executions.append({key: result["execution"].get(key) for key in EXECUTION_FIELDS})
            if not Draft202012Validator(schema).is_valid(result["value"]):
                raise AnalysisClientError("ai_invalid_result")
            return result["value"]

    def asker(self, phase):
        """이 단계의 질문 폴더를 만들고 질문 함수를 돌려준다."""
        root = private_directory(self.directory / phase, exist_ok=False)
        return lambda name, prompt, schema: self.ask(root, name, prompt, schema, phase)

    def inspect(self, graph, diagnostics):
        return inspect({"submission": graph, "diagnostics": diagnostics, "document": self.document}, self.basis)

    async def refine(self, graph, diagnostics):
        """합친 그래프에 묶음 사이 연결, 후보 재대조, 서로 다른 값 분리를 차례로 적용한다."""
        summary = {}
        if part_links.crosses(graph) and self.inspect(graph, diagnostics)["passed"]:
            graph, summary["cross_part_relations"] = await self.connect(graph, diagnostics)
        if graph["relation_candidates"] and self.inspect(graph, diagnostics)["passed"]:
            graph, diagnostics, summary["rechecked_candidates"] = await self.recheck(graph, diagnostics)
        # 재대조로 확인된 관계까지 포함해 마지막에 살핀다.
        if len(graph["relations"]) > 1 and self.inspect(graph, diagnostics)["passed"]:
            graph, diagnostics, summary["conflicting_relations"] = await self.separate(graph, diagnostics)
        return graph, diagnostics, summary

    async def connect(self, graph, diagnostics):
        """묶음 사이 연결을 붙인다(D-194). 같은 그래프로 끝낸 결과가 있으면 AI를 부르지 않는다."""
        # ID가 겹쳐 일부 후보가 빠졌을 수 있는 이전 결과는 이어 쓰되 완료로 보지 않는다.
        basis_sha256 = canonical_json_hash({"policy": part_links.POLICY, "graph": graph, "candidate_ids": "unique"})

        def check(submission):
            return self.inspect(submission, diagnostics)

        def valid(value):
            # 같은 작업의 판정은 이전 판본과 달리 모든 개체와 인용이 그대로 있어야 한다.
            return (part_links.valid_cache(value)
                    and len(part_links._carried(value["items"], graph, self.source)) == len(value["items"]))

        path = self.cache / f"links-{basis_sha256}.json"
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        previous = self.reuse.links() if self.reuse else None
        if done is None and previous and previous["basis_sha256"] == basis_sha256:
            done = previous
        if done is not None:
            linked, kept = part_links.add(graph, part_links._carried(done["items"], graph, self.source), check,
                                          displaced=self.displaced)
            if self.reuse:
                entities = {item["id"]: item for item in graph["entities"]}
                self.reuse.save_links({"basis_sha256": basis_sha256, "items": part_links._portable(kept, entities)})
            return linked, {**part_links.counts(kept), "reused": True}
        linked, items, warnings = await part_links.find(graph, source=self.source, parts=self.parts,
            call=self.asker("links"), check=check, saved=previous["items"] if previous else None,
            displaced=self.displaced)
        if warnings:
            _add_warnings(diagnostics, warnings)
        else:
            value = {"basis_sha256": basis_sha256, "items": items}
            save_auxiliary(path, value)
            if self.reuse:
                self.reuse.save_links(value)
        return linked, {**part_links.counts(items), "reused": False, "complete": not warnings}

    async def recheck(self, graph, diagnostics):
        """정하지 못한 후보를 문서 전체와 다시 대조한다(D-205). 같은 그래프로 끝낸 판정이 있으면 AI를 부르지 않는다.

        (새 그래프, 항목 번호를 맞춘 진단, 요약)을 돌려준다."""
        basis_sha256 = canonical_json_hash({"policy": candidate_recheck.POLICY, "graph": graph, "source": self.revision})
        source = parse_document(self.source).body

        def valid(value):
            checks = value["checks"]
            if type(checks) is not dict:
                return False
            response = {"checks": [{**row, "id": key} for key, row in checks.items()]}
            return (Draft202012Validator(candidate_recheck.SCHEMA).is_valid(response)
                    and candidate_recheck.accept(response, graph["relation_candidates"], source) == checks)

        path = self.cache / f"recheck-{basis_sha256}.json"
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        warnings = []
        if done is None:
            checks, warnings = await candidate_recheck.find(graph, source=source, call=self.asker("recheck"))
            done = {"basis_sha256": basis_sha256, "checks": checks}
            if not warnings:
                save_auxiliary(path, done)
        settled, applied, places = candidate_recheck.apply(graph, done["checks"], self.checker(diagnostics),
                                                           displaced=self.displaced)
        if not applied and any(row["verdict"] != "unresolved" for row in done["checks"].values()):
            warnings.append("문서 전체와 다시 대조한 판정이 저장 전 검사를 통과하지 못해 반영하지 않았다. 남은 관계는 직접 확인할 목록에 둔다.")
        diagnostics = candidate_recheck.retarget(diagnostics, places)
        _add_warnings(diagnostics, warnings)
        # 뺀 후보와 확인 이유는 실행 기록에 남긴다.
        write_artifact(self.directory / "rechecked-candidates.json", {"policy": candidate_recheck.POLICY, "applied": applied,
            "candidates": [item for item in graph["relation_candidates"] if item["id"] in applied], "human_approval": False})
        return settled, diagnostics, {**candidate_recheck.counts(applied), "complete": not warnings}

    async def separate(self, graph, diagnostics):
        """문서가 서로 다르게 적은 관계를 사람이 승인할 후보로 옮긴다(D-210). (새 그래프, 진단, 요약)을 돌려준다."""
        basis_sha256 = canonical_json_hash({"policy": conflicts.POLICY, "relations": graph["relations"],
                                            "entities": graph["entities"], "source": self.revision})

        def valid(value):
            found = value["found"]
            if type(found) is not dict:
                return False
            response = {"conflicts": [{**row, "relations": [int(at)]} for at, row in found.items()]}
            if not Draft202012Validator(conflicts.SCHEMA).is_valid(response):
                return False
            accepted = conflicts.accept(response, graph["relations"], self.source)
            return {str(at): row for at, row in accepted.items()} == found

        path = self.cache / f"conflicts-{basis_sha256}.json"
        warnings = []
        done = read_auxiliary(path, valid, basis_sha256=basis_sha256)
        if done is not None:
            found = {int(at): row for at, row in done["found"].items()}
        else:
            found, warnings = await conflicts.find(graph, source=self.source, call=self.asker("conflicts"))
            if not warnings:
                save_auxiliary(path, {"basis_sha256": basis_sha256, "found": {str(at): row for at, row in found.items()}})
        separated, moved, places = conflicts.apply(graph, found, self.checker(diagnostics))
        if found and not moved:
            warnings = [conflicts.NOT_MOVED]
        diagnostics = candidate_recheck.retarget(diagnostics, places)
        _add_warnings(diagnostics, warnings)
        write_artifact(self.directory / "conflicting-relations.json", {"policy": conflicts.POLICY, "moved": moved,
            "found": {str(at): row for at, row in found.items()}, "human_approval": False})
        return separated, diagnostics, {"moved": len(moved), "complete": not warnings}

    def checker(self, diagnostics):
        """항목을 옮긴 그래프를 그 자리에 맞춘 진단과 함께 검사한다."""
        return lambda graph, places: self.inspect(graph, candidate_recheck.retarget(diagnostics, places))

    async def finish(self, graph, diagnostics, summary):
        """문서당 상한과 전체 검사를 통과한 그래프만 돌려준다."""
        limits = dict(zip(COLLECTIONS, (constants.MAX_ENTITIES, constants.MAX_RELATIONS,
                                        constants.MAX_RELATION_CANDIDATES, constants.MAX_ATTRIBUTES)))
        item_counts = {name: len(graph[name]) for name in COLLECTIONS}
        if any(item_counts[name] > limits[name] for name in COLLECTIONS):
            # 합친 그래프가 문서당 상한을 넘으면 잘라 저장하지 않는다. 묶음 결과는 캐시에 남는다.
            write_artifact(self.directory / "segmented-over-limit.json", {"item_counts": item_counts, "limits": limits})
            raise AnalysisClientError("segmented_graph_limit")
        validation = self.inspect(graph, diagnostics)
        if not validation["passed"]:
            write_artifact(self.directory / "segmented-merge-validation.json", validation)
            raise AnalysisClientError("analysis_draft_invalid")
        await self.current()
        payload = {"submission": graph, "diagnostics": diagnostics}
        write_artifact(self.directory / "segmented-complete.json", {"policy": segmented_input.PART_POLICY,
            "source_revision": self.revision, "segment_count": len(self.parts), "reused": self.reused,
            "payload_sha256": canonical_json_hash(payload), "item_counts": item_counts,
            "schema_limit_count": sum(item["verdict"] == "schema_limit" for item in diagnostics["findings"]),
            **{name: summary.get(name) or "not_checked"
               for name in ("cross_part_relations", "rechecked_candidates", "conflicting_relations")},
            "semantic_completeness": "not_certified", "semantic_validation": "ai_self_check", "human_approval": False})
        # 실행 영수증에는 이번에 실제로 부른 AI 호출을 우선 싣는다.
        called = sorted(set(self.last_execution) - {item["index"] for item in self.reused}) or sorted(self.last_execution)
        return {"payload": payload, "execution": self.last_execution[called[-1]],
                "part_count": len(self.parts), "reused_count": len(self.reused)}
