"""고정 입력 → 개인 AI → 서버 저장 영수증을 한 작업에 연결한다.

호출 입구는 run_analysis다. 실제 모델 실행은 adapter.run에, 입력 확인은
inputs/assembly에, 저장은 서버의 기존 결과 도구에 맡긴다. 토큰은 AI에 넘기지 않는다.
이번 어댑터는 대상 문서 한 개를 처리하며 큰 고정 입력은 검증된 범위로 나누어 처리한다.
"""

import asyncio
from contextlib import nullcontext
from hashlib import sha256
import json
import os
import stat
from uuid import uuid4

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.runtime.client_platform import open_new, is_windows, read_private, private_directory
from core.client.inputs import receive_input, load_input
from core.client.transport import AnalysisClientError, tool_call
from .assembly import assemble_input
from .part_artifacts import EXECUTION_FIELDS
from .lease import LeaseKeeper
from .contracts import MAX_LITERAL_SOURCE_BYTES


def _record(path, value):
    # x 모드처럼 O_EXCL로 기존 초안/증거를 덮어쓰지 않는다. JSON은 같은 공통 인코더를 쓴다.
    descriptor = open_new(path)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(canonical_json_bytes(value))


def _original_text(path, source_ref):
    if is_windows():
        read_private(path, MAX_LITERAL_SOURCE_BYTES)
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(descriptor, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise AnalysisClientError("unsafe_original_file")
        raw = stream.read(MAX_LITERAL_SOURCE_BYTES + 1)
    if len(raw) > MAX_LITERAL_SOURCE_BYTES:
        raise AnalysisClientError("analysis_source_limit")
    if len(raw) != source_ref["size_bytes"] or sha256(raw).hexdigest() != source_ref["source_sha256"]:
        raise AnalysisClientError("source_hash_mismatch")
    # 현재 지원 형식은 이미 UTF-8이다. 변환하지 않은 실제 문자 그대로 제출해 AI 전사와 구분한다.
    return raw.decode("utf-8")


async def _current(client, common, expected_revision):
    job = await tool_call(client, "analysis_job_query", {"tenant": common["tenant"], "job_id": common["job_id"]})
    if (job["job_revision"] != expected_revision or job["run_id"] != common["run_id"]
            or job["state"] != "claimed" or job["lease_status"] != "active" or job["basis_status"] != "current"):
        raise AnalysisClientError("analysis_job_changed")
    return job


async def _current_input(client, common, selected, fixed, expected_revision):
    # job 조회의 basis_status는 원본 등록만 본다. 기존 bundle read가 관점·규약·
    # 원문·명시 맥락·검토/전체 이력의 현재 기준을 다시 대조하며 쓰기는 하지 않는다.
    bundle = await tool_call(client, "analysis_job_input_read", {**common, **selected,
        "bundle_id": fixed["bundle_id"], "bundle_revision": fixed["bundle_revision"]})
    if (bundle.get("job_revision") != expected_revision or bundle.get("complete") is not True
            or any(bundle.get(key) != fixed[key] for key in ("bundle_id", "bundle_revision", "ruleset_ref"))):
        raise AnalysisClientError("analysis_job_changed")


async def _store_result(client, tool, arguments, directory):
    """송신 전 요청을 보관한다. 응답을 잃으면 조회만 하며 저장을 자동 재전송하지 않는다."""
    _record(directory / "request.json", {"tool": tool, "arguments": arguments})
    try:
        result = await tool_call(client, tool, arguments)
    except asyncio.CancelledError:
        raise
    except Exception:
        try:
            result = await tool_call(client, "analysis_job_result_query", {
                key: arguments[key] for key in ("tenant", "job_id", "request_id", "profile") if key in arguments})
        except Exception as error:
            raise AnalysisClientError("analysis_result_unconfirmed") from error
    _record(directory / "receipt.json", result)
    if arguments.get("save") is False and result.get("state") == "draft" and result.get("saved") is False:
        return result
    if result.get("state") == "rejected" and result.get("saved") is False:
        raise AnalysisClientError("analysis_result_rejected")
    if result.get("saved") is not True or result.get("state") != "complete":
        raise AnalysisClientError("analysis_result_unconfirmed")
    return result


async def run_analysis(http, client, *, tenant, job_id, run_id, directory, original, source_ref,
                       job_revision, lease_revision, fixed_input, adapter, profile=None, context_documents=None,
                       completed_stages=None, prior_receipts=None, semantic_check=False, input_view="full",
                       rules_view="full", execution_configuration=None, execution_config_sha256=None,
                       session_registry=None, timings=None, part_cache=None, lease=None):
    """한 문서를 저장한다. 수정 가능한 초안 검사만 두 번까지 고치며 저장은 재시도하지 않는다."""
    from .rule_selection import rules_view_configuration
    rules_view_configuration(rules_view)
    work = _AnalysisRun(http, client, tenant=tenant, job_id=job_id, run_id=run_id, directory=directory,
        original=original, source_ref=source_ref, revision=job_revision, fixed_input=fixed_input, adapter=adapter,
        context_documents=context_documents, completed_stages=completed_stages, prior_receipts=prior_receipts,
        semantic_check=semantic_check, input_view=input_view, rules_view=rules_view,
        execution_configuration=execution_configuration, execution_config_sha256=execution_config_sha256,
        session_registry=session_registry, timings=timings, part_cache=part_cache)
    try:
        async with (nullcontext(lease) if lease is not None
                    else LeaseKeeper(http, **work.common, lease_revision=lease_revision)) as work.lease:
            return await work.run()
    except BaseException as error:
        await work.report_failure(error)
        raise


class _AnalysisRun:
    """한 문서의 분석 실행 하나. 위키 준비와 관계 추출을 차례로 저장하고 서버 영수증을 모은다."""

    def __init__(self, http, client, *, tenant, job_id, run_id, directory, original, source_ref, revision, fixed_input,
                 adapter, context_documents, completed_stages, prior_receipts, semantic_check, input_view, rules_view,
                 execution_configuration, execution_config_sha256, session_registry, timings, part_cache):
        from .observations import ObservedAdapter
        from .timings import StageTimings
        self.http, self.client, self.directory = http, client, directory
        self.common = {"tenant": tenant, "job_id": job_id, "run_id": run_id}
        self.original, self.source_ref, self.fixed_input = original, source_ref, fixed_input
        self.context_documents, self.completed_stages = context_documents, completed_stages or set()
        self.semantic_check, self.input_view, self.rules_view = semantic_check, input_view, rules_view
        self.execution_configuration = execution_configuration
        self.execution_config_sha256 = execution_config_sha256
        self.session_registry, self.part_cache = session_registry, part_cache
        self.timings = timings or StageTimings()
        self.underlying_adapter, self.adapter = adapter, ObservedAdapter(adapter, timings=self.timings)
        self.lease = None
        # 서버가 마지막으로 확인해 준 작업 버전. 저장할 때마다 영수증의 값으로 바뀐다.
        self.revision = revision
        self.receipts, self.executions, self.semantic_reports = list(prior_receipts or []), [], []
        self.extraction = self.continuation = self.session_ref_error = None

    async def run(self):
        self.job = await self.check_job()
        if len(self.job["targets"]) != 1:
            raise AnalysisClientError("analysis_target_scope_required")
        self.document = self.job["targets"][0]["document"]
        # 이름만으로 원본을 추정하지 않고 이미 받은 고정 입력의 지문을 다시 확인한다.
        with self.timings.measure("preparation", operation="load_initial_input"):
            self.actor = load_input(self.fixed_input, self.directory)["manifest"]["actor"]
        # 기본 관점이 바뀌어도 이번 작업은 처음 관측한 관점과 같은 정의를 사용한다.
        self.selected = {"profile": self.actor["profile_id"]}
        outputs = self.job["outputs"]
        if (not self.job.get("registration") and "wiki" in outputs
                and (self.document, "prepare_wiki") not in self.completed_stages):
            await self.submit_reading()
        for stage, output in (("prepare_wiki", "wiki"), ("extract_ontology", "ontology")):
            if output not in outputs:
                continue
            if (self.document, stage) in self.completed_stages:
                with self.timings.measure("reuse", stage=stage, reused_result=True):
                    pass
                continue
            self.lease.check()
            await self.check_job(stage=stage)
            await self.run_stage(stage)
        return await self.finish()

    async def check_job(self, **labels):
        return await self.timings.wait("currentness", _current(self.client, self.common, self.revision),
                                       operation="job", **labels)

    async def check_input(self, stage, fixed):
        """작업과 고정 입력이 모두 아직 유효한지 본다."""
        await self.check_job(stage=stage)
        await self.timings.wait("currentness", _current_input(self.client, self.common, self.selected, fixed,
            self.revision), operation="input", stage=stage)

    def check_profile(self, manifest):
        if any(manifest["actor"][key] != self.actor[key] for key in ("profile_id", "domain", "viewpoint")):
            raise AnalysisClientError("analysis_profile_changed")

    def keep_session(self, value):
        if hasattr(self.underlying_adapter, "persist_session"):
            self.underlying_adapter.persist_session = value

    def request(self, fixed, **values):
        """이 작업의 저장 요청. 매번 새 요청 번호를 붙인다."""
        return {**self.common, **self.selected, "expected_job_revision": self.revision,
                "bundle_id": fixed["bundle_id"], "bundle_revision": fixed["bundle_revision"],
                "request_id": uuid4().hex, **values}

    async def store(self, tool, arguments, directory, stage, operation):
        receipt = await self.timings.wait("storage", _store_result(self.client, tool, arguments, directory),
                                          stage=stage, operation=operation)
        self.revision = receipt["job_revision"]
        return receipt

    async def submit_reading(self):
        """원본을 바꾸지 않은 글자 그대로 먼저 보낸다."""
        with self.timings.measure("preparation", operation="read_original"):
            content = _original_text(self.original, self.source_ref)
        request = self.request(self.fixed_input, content=content, method="verbatim", warnings=[], omissions=[],
                               scope={"selection": "whole_original", "unread_ranges": []})
        _record(self.directory / "reading-request.json", {"tool": "source_extraction_submit", "arguments": request})
        self.extraction = await self.timings.wait("preparation",
            tool_call(self.client, "source_extraction_submit", request), operation="source_extraction_submit")
        _record(self.directory / "reading-receipt.json", self.extraction)
        if self.extraction.get("state") != "complete" or self.extraction.get("complete") is not True:
            raise AnalysisClientError("analysis_reading_unconfirmed")
        self.revision = self.extraction["job_revision"]

    async def run_stage(self, stage):
        directory = private_directory(self.directory / stage, exist_ok=False)
        fixed = await self.timings.wait("preparation", self.lease.guard(receive_input(self.client, **self.common,
            expected_job_revision=self.revision, directory=directory, stage=stage, target_document=self.document,
            extraction_id=self.extraction["extraction_id"] if stage == "prepare_wiki" and self.extraction else None,
            context_documents=self.context_documents, profile=self.selected["profile"],
            ruleset_ref=self.fixed_input["ruleset_ref"])), operation="receive_input", stage=stage)
        self.revision = fixed["job_revision"]
        if stage == "prepare_wiki" and self.job.get("registration"):
            return await self.save_registration(stage, fixed, directory)
        try:
            with self.timings.measure("preparation", operation="assemble_input", stage=stage):
                assembled = self.assemble(stage, fixed, directory)
        except AnalysisClientError as error:
            if stage != "extract_ontology" or error.code != "analysis_prompt_limit":
                raise
            return await self.extract_parts(stage, fixed, directory)
        self.check_profile(assembled["manifest"])
        await self.ask_and_save(stage, fixed, directory, assembled)

    async def save_registration(self, stage, fixed, directory):
        """기본 변환은 고정된 전체 문자를 보존한다. 모델 요약/재작성과 구분한다."""
        with self.timings.measure("preparation", operation="load_registration", stage=stage):
            captured = load_input(fixed, directory)
        manifest = captured["manifest"]
        arguments = self.request(fixed, document=self.document,
                                 expected_revision=self.target(manifest).get("source_revision"))
        if manifest.get("input_mode") == "registration-reference-v1":
            arguments["content_ref"] = {"component": "data/registration.md",
                                        "sha256": manifest["components"]["data/registration.md"]["sha256"]}
        else:
            arguments["content"] = captured["components"]["data/registration.md"]
        await self.check_job(stage=stage)
        self.lease.check()
        self.receipts.append(await self.store("analysis_job_wiki_write", arguments, directory, stage,
                                              "save_and_confirm_receipt"))

    def target(self, manifest):
        return next(item for item in manifest["dependency"]["documents"] if item["document"] == self.document)

    def assemble(self, stage, fixed, directory):
        assembled = assemble_input(fixed, directory, stage=stage, target_document=self.document,
                                   input_view=self.input_view, rules_view=self.rules_view)
        if stage == "extract_ontology":
            from .draft_validation import fixed_basis
            from .segmented_input import needs_parts
            if needs_parts(assembled["prompt"], fixed_basis(fixed, directory, self.document)["source"],
                           self.underlying_adapter):
                # 8 MiB 초과와 같은 나눠 추출로 보낸다.
                raise AnalysisClientError("analysis_prompt_limit")
        return assembled

    async def extract_parts(self, stage, fixed, directory):
        """한 번에 담을 수 없는 문서를 묶음으로 나눠 추출하고 합친 결과만 저장한다."""
        from .part_reuse import PartStore, complete_registration, scope
        from .part_workflow import run as run_parts
        from .segmented_input import part_characters_for
        captured = load_input(fixed, directory)
        manifest = captured["manifest"]
        self.check_profile(manifest)
        # 하나의 대화 세션이 전체 문서를 읽었다고 재사용하지 않는다.
        self.keep_session(False)
        part_characters = part_characters_for(self.underlying_adapter)
        reuse = PartStore(self.part_cache, scope(manifest, document=self.document, adapter=self.underlying_adapter,
            part_characters=part_characters, input_view=self.input_view, rules_view=self.rules_view,
            components=captured["components"],
            execution_config_sha256=self.execution_config_sha256)) if self.part_cache else None
        # 앱은 실행마다 새 작업 폴더를 쓴다. 묶음과 저장 요청의 회차는 작업별 고정 위치에 둔다.
        job_id = self.common["job_id"]
        job_directory = (private_directory(private_directory(self.part_cache) / job_id) if self.part_cache
                         else self.directory.parent)
        result = await run_parts(fixed=fixed, directory=directory, reuse=reuse, job_directory=job_directory,
            document=self.document, adapter=self.adapter, lease=self.lease,
            current=lambda: self.check_input(stage, fixed), executions=self.executions,
            execution_config_sha256=self.execution_config_sha256, input_view=self.input_view,
            rules_view=self.rules_view, semantic_check=self.semantic_check, timings=self.timings,
            part_characters=part_characters)
        target = self.target(manifest)
        arguments = self.request(fixed, document=self.document, expected_revision=target["source_revision"],
            expected_state_revision=target["state_revision"], execution=result["execution"], **result["payload"])
        await self.check_input(stage, fixed)
        self.lease.check()
        if reuse:
            from core.client.proposal_records import result_payload
            reuse.bind(job_directory / f"part-round-{arguments['request_id']}.json", target["source_revision"],
                       [fixed["bundle_revision"], canonical_json_hash(result_payload(arguments))])
        receipt = await self.store("analysis_job_ontology_generate", arguments, directory, stage,
                                   "save_complete_segmented_graph")
        if reuse and receipt.get("request_id") == arguments["request_id"]:
            complete_registration(self.part_cache, job_id, receipt)
        self.receipts.append(receipt)
        _record(directory / "finished.json", {"status": "stored", "request_id": arguments["request_id"],
                                              "segmented": True})

    async def attach_page_images(self, stage, fixed, directory, assembled):
        """변환이 도식 연결을 정리하지 못한 쪽만 원본 화면 그림을 같은 추출 호출에 붙인다(D-169)."""
        prompt = assembled["prompt"]
        if (stage != "extract_ontology" or not self.job.get("registration")
                or not getattr(self.underlying_adapter, "supports_images", False)):
            return prompt, None
        from . import page_images
        conversion = json.loads(load_input(fixed, directory)["components"].get("data/conversion.json", "{}"))
        paths, audit = await self.timings.wait("preparation", page_images.prepare(self.http,
            tenant=self.common["tenant"], source_ref=self.source_ref, conversion=conversion,
            directory=directory / "page-images", prompt=prompt,
            available=getattr(self.underlying_adapter, "image_input_available", None)),
            operation="page_images", stage=stage)
        if paths:
            prompt = page_images.with_section(prompt, audit["attached"])
            audit["prompt_sha256"] = sha256(prompt.encode("utf-8")).hexdigest()
        assembled["assembly"]["page_images"] = audit
        return prompt, paths

    async def ask_and_save(self, stage, fixed, directory, assembled):
        """AI에 한 번에 물어 저장한다. 미독이 있는 위키 본문은 초안으로만 남기고 멈춘다."""
        prompt, images = await self.attach_page_images(stage, fixed, directory, assembled)
        _record(directory / "assembly.json", assembled["assembly"])
        _record(directory / "pending.json", {"status": "running", "stage": stage, "bundle_id": fixed["bundle_id"]})
        extracting = stage == "extract_ontology"
        options = {}
        if extracting and getattr(self.underlying_adapter, "compact_extraction", False):
            options["extraction_profile"] = True
        if images:
            options["images"] = images
        if getattr(self.underlying_adapter, "supports_cache_prefix", False):
            # 공통 지침·규약 앞부분만 캐시 표시한다(D-181). 수정 호출도 이 앞부분은 같다.
            options["cache_prefix_characters"] = assembled["cache_prefix_characters"]
        self.keep_session(extracting)
        tool = "analysis_job_ontology_generate" if extracting else "analysis_job_wiki_write"
        arguments, session, invocation = await self.draft(stage, fixed, directory, assembled, prompt, options)
        incomplete = not arguments["save"]
        if extracting and self.semantic_check and not incomplete:
            await self.check_meaning(stage, fixed, directory, tool, arguments)
        receipt = await self.store(tool, arguments, directory, stage, "save_and_confirm_receipt")
        self.receipts.append(receipt)
        if incomplete:
            # 초안/미독 진단의 서버 보존을 먼저 확인하고 다음 단계의 저장을 중단한다.
            raise AnalysisClientError("analysis_input_incomplete")
        _record(directory / "finished.json", {"status": "stored", "request_id": arguments["request_id"]})
        if extracting and hasattr(self.underlying_adapter, "persist_session"):
            self.continuation = (receipt["receipt"], session)
            self.remember_session(session, invocation)

    async def draft(self, stage, fixed, directory, assembled, base_prompt, options):
        """저장할 요청을 만든다. 관계 추출은 검사를 통과할 때까지 정해진 횟수만 고친다."""
        from .conflicts import separate
        from .draft_validation import MAX_DRAFT_REPAIRS, fixed_basis, inspect, repair_prompt
        extracting = stage == "extract_ontology"
        with self.timings.measure("preparation", operation="validation_basis", stage=stage):
            basis = fixed_basis(fixed, directory, self.document) if extracting else None
        target = self.target(assembled["manifest"])
        prompt = base_prompt
        for repair_number in range(MAX_DRAFT_REPAIRS + 1):
            # 각 수정은 같은 고정 원문·job·lease 아래 새 호출이며 기존 초안을 덮어쓰지 않는다.
            await self.check_input(stage, fixed)
            self.lease.check()
            attempt = (directory if repair_number == 0 else
                       private_directory(directory / f"repair-{repair_number}", exist_ok=False))
            invocation = attempt / "invocation"
            result = await self.timings.wait("ai_initial" if repair_number == 0 else "ai_repair",
                self.lease.guard(self.adapter.run(prompt=prompt, schema=assembled["schema"],
                    output_schema=assembled["cli_schema"], directory=invocation, **options)),
                stage=stage, attempt=repair_number)
            execution = {key: result["execution"].get(key) for key in EXECUTION_FIELDS}
            if self.execution_config_sha256 is not None:
                execution["execution_config_sha256"] = self.execution_config_sha256
            if extracting:
                execution["published_schema_sha256"] = assembled["assembly"]["published_schema_sha256"]
            self.executions.append(execution)
            # 모델 실행 중 바뀐 작업 버전으로 숫자만 교체해 오래된 결과를 저장하지 않는다.
            await self.check_input(stage, fixed)
            self.lease.check()
            payload = result["value"]
            diagnostics = payload["diagnostics"]
            arguments = self.request(fixed, document=self.document, expected_revision=target.get("source_revision"),
                                     execution=execution, diagnostics=diagnostics, save=True)
            if not extracting:
                # 미독은 원래 save=false 진단 보존 경로로 보낸다. 재생성으로 숨기지 않는다.
                # 관계 추출의 미독·누락은 저장하고 진단으로 남긴다(D-191). 위키 본문 준비만 막는다.
                arguments.update(content=payload["content"],
                                 save=not (diagnostics["unread_ranges"] or diagnostics["omissions"]))
                return arguments, None, invocation
            arguments.update(submission=payload["submission"], expected_state_revision=target["state_revision"])
            with self.timings.measure("validation", stage=stage, attempt=repair_number) as observation:
                validation = inspect(arguments, basis)
                observation["passed"] = validation["passed"]
                private_directory(invocation, exist_ok=True)
                _record(invocation / "draft-validation.json", validation)
            if validation["passed"]:
                # 문서가 서로 다르게 적은 관계는 확정하지 않고 사람이 승인할 후보로 옮긴다(D-210).
                payload = await separate(payload, source=basis["source"], call=self.asker(stage, attempt),
                                         inspect=lambda value: inspect({**arguments, **value}, basis))
                arguments.update(submission=payload["submission"], diagnostics=payload["diagnostics"])
                return arguments, result["execution"], invocation
            if not validation["repairable"]:
                raise AnalysisClientError("analysis_draft_invalid")
            if repair_number < MAX_DRAFT_REPAIRS:
                with self.timings.measure("preparation", operation="repair_prompt", stage=stage):
                    prompt = repair_prompt(base_prompt, payload, validation, repair_number + 1)
        raise AnalysisClientError("analysis_draft_repair_exhausted")

    def asker(self, stage, directory):
        async def ask(name, prompt, schema):
            await self.check_job(stage=stage)
            self.lease.check()
            answer = await self.timings.wait("ai_initial", self.lease.guard(self.adapter.run(prompt=prompt,
                schema=schema, output_schema=schema, directory=directory / name)), stage=stage, segment_phase="conflicts")
            self.executions.append({key: answer["execution"].get(key) for key in EXECUTION_FIELDS})
            return answer["value"]
        return ask

    async def check_meaning(self, stage, fixed, directory, tool, arguments):
        """저장하기 전에 다른 AI 호출로 의미를 대조한 보고를 먼저 남긴다."""
        from core.client.semantic_check import run_semantic_check
        self.keep_session(False)
        _record(directory / "generation-diagnostics.json", arguments["diagnostics"])
        report = await self.timings.wait("semantic_check", self.lease.guard(run_semantic_check(fixed_input=fixed,
            directory=directory, target_document=self.document, submission=arguments["submission"],
            adapter=self.adapter, output_directory=directory / "semantic-check")), stage=stage)
        await self.check_job(stage=stage)
        report_directory = private_directory(directory / "semantic-report", exist_ok=False)
        self.semantic_reports.append(await self.store(tool,
            {**arguments, "request_id": uuid4().hex, "diagnostics": report, "save": False}, report_directory, stage,
            "semantic_report_and_confirm_receipt"))
        arguments["expected_job_revision"] = self.revision
        await self.check_job(stage=stage)
        self.lease.check()

    def remember_session(self, session, invocation):
        from core.client.session_refs import SessionRefs, binding, registry_path
        try:
            SessionRefs(registry_path(self.directory, self.session_registry)).remember(
                scope=binding(server=str(self.http.base_url), tenant=self.common["tenant"],
                    user_id=self.actor["user_id"], profile=self.selected["profile"], document=self.document,
                    job_id=self.common["job_id"]), execution=session, invocation=invocation)
        except (AnalysisClientError, OSError) as error:
            # 그래프 저장은 이미 확인됐다. 로컬 세션을 보존하지 못해도 다시 추출하지 않는다.
            self.session_ref_error = (error.code if isinstance(error, AnalysisClientError)
                                      else "comparison_session_ref_write_failed")

    async def compare(self):
        """저장한 관계를 기존 지식과 견준다. 같은 AI 대화를 이어 쓸 수 있을 때만 한다."""
        if self.continuation is None:
            return None
        from core.client.post_extraction import compare_stored_extraction
        receipt, session = self.continuation
        with self.timings.measure("comparison") as observation:
            comparison = await self.lease.guard(compare_stored_extraction(self.http, self.adapter,
                tenant=self.common["tenant"], profile=self.selected["profile"], job_id=self.common["job_id"],
                receipt=receipt, session=session, directory=self.directory))
            observation["result_status"] = comparison["status"]
        if self.session_ref_error is not None:
            comparison["session_ref_error"] = self.session_ref_error
        return comparison

    async def finish(self):
        job = await self.check_job()
        if job["result_summary"]["status"] != "complete":
            raise AnalysisClientError("analysis_result_unconfirmed")
        comparison = await self.compare()
        # CLI 종료 보고와 서버의 저장 증거는 별개다. complete라는 자기보고는 보내지 않는다.
        stopped = await self.timings.wait("finalization", self.report("stopped",
            "Personal AI adapter finished; inspect the server storage receipts."))
        self.timings.finish("stored")
        value = {"status": "stored", "job_revision": stopped["job_revision"], "receipts": self.receipts,
                 "lease_revision": stopped["lease_revision"], "executions": self.executions,
                 "semantic_validation": "client_reported" if self.semantic_reports else "not_run",
                 "semantic_reports": self.semantic_reports,
                 "resumed_stages": [list(item) for item in sorted(self.completed_stages)],
                 "execution_configuration": self.execution_configuration,
                 "usage_observations": self.adapter.summary(), "comparison": comparison, "human_approval": False}
        _record(self.directory / "ai-result.json", value)
        return value

    def report(self, status, message):
        return tool_call(self.client, "analysis_job_update", {**self.common, "expected_job_revision": self.revision,
                         "reported_status": status, "message": message})

    async def report_failure(self, error):
        from .timings import outcome
        self.timings.finish(outcome(error))
        cancelled = isinstance(error, asyncio.CancelledError)
        code = (error.code if isinstance(error, AnalysisClientError)
                else "ai_cancelled" if cancelled else "analysis_execution_failed")
        _record(self.directory / "ai-failure.json", {"status": "stopped", "error_code": code,
            "receipts": self.receipts, "executions": self.executions, "automatic_retry": False,
            "execution_configuration": self.execution_configuration, "usage_observations": self.adapter.summary()})
        # 상태 보고에 실패해도 이미 성공한 위키·그래프를 취소하거나 재실행하지 않는다.
        if not cancelled:
            try:
                await self.report("failed", "Personal AI adapter stopped; preserved drafts and receipts require inspection.")
            except Exception:
                pass
