"""분석 결과를 받아 위키 또는 그래프에 저장하는 전체 순서를 관리한다.

읽는 순서: write_wiki / generate_ontology → _submit → _ResultSave.run.
저장한 결과를 다시 확인할 때는 query에서 시작하면 된다.

주요 변수는 모두 이름과 값의 쌍을 담은 딕셔너리(dict)다.
  payload: 클라이언트가 제출한 본문/그래프와 작업·입력 버전 정보.
  manifest: 서버가 앞서 고정해 둔 입력 묶음의 설명서와 버전 정보.
  record: 이번 요청의 처리 상태·검사 보고·저장 영수증을 묶은 기록.
  receipt: 실제 저장된 문서와 버전을 가리키는 저장 영수증.

job_id는 분석 작업, run_id는 그 작업의 이번 실행, request_id는 한 번의
제출을 구분한다. revision은 내용의 지문 같은 값이며, 준비할 때 읽은 내용이
지금도 같은지 비교하는 데 쓴다. 서로 다른 종류의 ID나 revision을 섞지 않는다.
"""

from contextlib import nullcontext

from core.common.cleanup import cleanup_details
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.sensitive import mask_text
from core.modules.access.policy import AccessDenied, PolicyError
from core.modules.analysis_inputs import bundles, capture, contracts as inputs_limits
from core.modules.analysis_inputs.store import InputStore
from core.modules.analysis_jobs import commands, contracts as job_limits, records
from core.modules.documents.store import RevisionConflictError, StorageBusyError
from core.modules.ontology.errors import OntologyValidationError
from core.modules.ontology.store import OntologyStore
from . import diagnostics as diagnostic_reports, repository, validation, rule_checks
from .contracts import MAX_SUBMISSION_BYTES, ResultError


class ResultStore:
    """위키·입력·작업 저장 기능을 연결하는 서비스 객체다.

    self는 '지금 사용 중인 이 ResultStore 객체'를 뜻한다. 이름이 _로 시작하는
    메서드는 이 클래스 내부에서 쓸 보조 함수라는 관례이며 접근 권한 설정은 아니다.
    """

    def __init__(self, store, rulesets, *, jobs=None):
        """사용할 저장소와 규약을 받는다. 생성하는 것만으로 파일을 저장하지 않는다.

        store는 기존 WikiStore, rulesets는 사용할 규약을 확인하는 객체다.
        * 뒤의 jobs는 jobs=...처럼 이름을 붙여 전달한다. 생략하면 InputStore가
        작업 저장 객체를 구성하고, 전달하면 그 객체를 함께 사용한다.
        """
        self.store, self.rulesets = store, rulesets
        self.inputs = InputStore(store, rulesets, jobs=jobs)
        self.jobs = self.inputs.jobs

    def _write_receipt(self, path, value):
        """처리 기록을 파일로 남긴다. 위키 본문을 쓰는 함수와는 별도다."""
        # The delivery pointer is durable before the actual Wiki/graph save. A
        # later notification failure must not affect the canonical saved receipt.
        from core.modules.notifications.store import NotificationStore
        job = records.owned_state(self.jobs, value["job_id"], value["tenant"], value["user_id"])
        notifications = NotificationStore(self.store, job["actor"], rulesets=self.rulesets, clock=self.jobs.clock)
        pending = notifications.pending_path("job", value["job_id"], value["request_id"])
        if value.get("state") == "pending_reconcile" and value.get("saved") is None:
            notifications.stage_locked("job", value["job_id"], event_id=value["request_id"])
        records.write(self.jobs, path, value)
        if value.get("state") != "pending_reconcile":
            notifications.deliver_locked(pending)

    def write_wiki(self, job_id, *, tenant, user_id, run_id, expected_job_revision,
                   bundle_id, bundle_revision, request_id, document, expected_revision, authorize,
                   content=None, content_ref=None, execution=None, diagnostics=None, save=True):
        """위키 본문 저장의 시작점. 결과 딕셔너리를 반환하고 거부 사유는 예외로 알린다.

        document는 상대 문서 경로, content는 저장할 전체 본문이다.
        보존 등록의 content_ref는 같은 고정 입력의 구성·지문으로 전체 본문을
        서버에서 읽으며 content와 함께 제출하지 않는다. 요청 지문에는 참조만 남긴다.
        expected_revision은 본문을 작성할 때 읽었던 버전이며 신규 생성에만 None을 쓴다.
        bundle_id/bundle_revision은 참고한 고정 입력을 가리킨다.
        authorize는 최신 권한을 확인할 '함수'이며 저장 직전에도 다시 호출한다.
        나머지 작업·실행·요청 ID의 의미는 이 파일 맨 위 설명을 참고한다.
        """
        # 실행 정보는 선택값이다. 생략한 옛 호출의 payload/hash가 달라지지 않게 키 자체를 추가하지 않는다.
        if (content is None) == (content_ref is None):
            raise ResultError("invalid_submission")
        if content_ref is not None:
            validation.content_reference(content_ref)
            value = {"content_ref": content_ref}
        else:
            if type(content) is not str:
                raise ResultError("invalid_submission")
            value = {"content": mask_text(content)}
        if execution is not None:
            value["execution"] = execution
        self._report_options(value, diagnostics, save)
        return self._submit(job_id, tenant, user_id, run_id, expected_job_revision, bundle_id,
            bundle_revision, request_id, document, expected_revision, authorize, "prepare_wiki", value)

    def generate_ontology(self, job_id, *, tenant, user_id, run_id, expected_job_revision,
                          bundle_id, bundle_revision, request_id, document, expected_revision,
                          submission, authorize, expected_state_revision=None, execution=None,
                          diagnostics=None, save=True):
        """그래프 저장의 시작점. 위키 저장과 같은 접수·중복 방지 절차를 사용한다.

        submission은 개체·관계·인용 등을 담은 원시 딕셔너리다.
        expected_revision은 실제 위키 본문 버전, expected_state_revision은
        검토 상태의 기준 버전이다. 뒤의 값을 생략해도 고정 입력에 담긴 상태를 검사한다.
        """
        value = {"submission": submission, "expected_state_revision": expected_state_revision}
        if execution is not None:
            value["execution"] = execution
        self._report_options(value, diagnostics, save)
        return self._submit(job_id, tenant, user_id, run_id, expected_job_revision, bundle_id,
            bundle_revision, request_id, document, expected_revision, authorize, "extract_ontology", value)

    @staticmethod
    def _report_options(value, diagnostics, save):
        """옛 제출의 hash를 유지하고 명시적인 초안 보관/진단만 추가한다."""
        if type(save) is not bool:
            raise ResultError("invalid_submission")
        if diagnostics is not None:
            value["diagnostics"] = diagnostics
        if not save:
            value["save"] = False

    def query(self, job_id, *, tenant, user_id, request_id, authorize):
        """현재 read·소유권만 확인한다. 만료·취소·규약 철회 후에도 자기 결과를 확인할 수 있다."""
        job_limits.identifier(job_id); job_limits.identifier(request_id)
        with self.jobs.sources._coordination_lock():
            actor = records.authorized(lambda: authorize("read"), tenant, user_id)
            job = records.owned_state(self.jobs, job_id, tenant, user_id)
            record, _ = repository.load(self, job, request_id)
            value = self._response(record, job, replayed=False)
            value["current_output"] = self._observe(record["receipt"], actor) if record["saved"] is True else None
            # 과거 저장 성공은 계속 읽을 수 있다. 새 실행에서 재사용할 때에는 현재의
            # 검토·맥락·규약·권한까지 별도로 대조한 상태를 사용한다.
            from .reuse import observe as reuse_basis
            value["reuse_basis"] = reuse_basis(self, job, actor) if record["saved"] is True else None
            return value

    @staticmethod
    def _response(record, job, *, replayed):
        """내부 기록에서 응답에 필요한 항목을 골라 새 딕셔너리로 만든다.

        @staticmethod는 self 없이 호출할 수 있다는 뜻이다. 아래의 { ... for ... }는
        여러 키를 반복해서 담는 표현이고, dict | dict는 두 딕셔너리를 합친다.
        replayed=True는 새로 저장한 것이 아니라 같은 요청의 기록을 반환했다는 뜻이다.
        """
        return {key: record.get(key) for key in (
            "request_id", "state", "saved", "receipt", "validation_report", "cleanup_failures", "diagnostics")} | {
                "job_id": job["job_id"], "job_revision": canonical_json_hash(job), "replayed": replayed,
                "submission_ref": {"request_id": record["request_id"], "payload_hash": record["payload_hash"],
                                   "retained": True, "format": "canonical_json_values"}}

    @staticmethod
    def _raise_record(record):
        """앞서 거부한 요청이 다시 오면 저장하지 않고 같은 거부 사유를 알린다."""
        raise ResultError(record.get("error_code", "invalid_submission"), request_id=record["request_id"],
                          state=record["state"], validation_report=record["validation_report"])

    def _submit(self, job_id, tenant, user_id, run_id, expected_job_revision, bundle_id,
                bundle_revision, request_id, document, expected_revision, authorize, stage, value):
        """위키와 그래프 저장이 공통으로 거치는 접수·중복 확인·오류 처리다.

        처리 순서: ID/크기 확인 → 현재 권한/소유자 확인 → 기존 요청 확인 →
        원시 제출 보관 → 실제 저장(_ResultSave) → 응답 또는 실패 보고.
        """
        for identifier in (job_id, run_id, bundle_id, request_id):
            job_limits.identifier(identifier)
        job_limits.revision(expected_job_revision); job_limits.revision(bundle_revision)
        if expected_revision is not None:
            job_limits.revision(expected_revision)
        permission = inputs_limits.stage_permission(stage)
        # **value는 딕셔너리의 항목을 펼쳐 넣는다. 위키라면 content가,
        # 그래프라면 submission과 expected_state_revision이 공통 항목에 추가된다.
        payload = {"job_id": job_id, "run_id": run_id, "request_id": request_id,
            "expected_job_revision": expected_job_revision, "bundle_id": bundle_id,
            "bundle_revision": bundle_revision, "document": document, "expected_revision": expected_revision,
            "stage": stage, **value}
        raw = canonical_json_bytes(payload)
        if len(raw) > MAX_SUBMISSION_BYTES:
            raise ResultError("result_limit")
        # with는 아래 처리가 끝나거나 예외가 나도 잠금을 해제한다.
        # 잠금을 보유하는 동안 같은 tenant의 원본/작업 상태 변경을 순서대로 처리한다.
        with self.jobs.sources._coordination_lock():
            # lambda는 나중에 실행할 짧은 함수다. 저장된 옛 허가 대신 지금 권한을 확인한다.
            actor = records.authorized(lambda: authorize(permission), tenant, user_id)
            job = records.owned_state(self.jobs, job_id, tenant, user_id)
            directory = repository.directory(self, job_id, request_id)
            # 같은 request_id가 다시 오면 '새 저장'보다 '기존 요청 확인'을 먼저 한다.
            if directory.exists():
                record, prior = repository.load(self, job, request_id)
                if canonical_json_hash(payload) != record["payload_hash"] or prior != payload:
                    raise ResultError("request_conflict", request_id=request_id)
                if record["state"] == "rejected":
                    self._raise_record(record)
                if record["state"] != "storage_busy":
                    return self._response(record, job, replayed=True)
            else:
                # 검사가 실패하더라도 어떤 원문/그래프를 제출했는지 확인할 수 있게 보관한다.
                repository.publish(self, job, request_id, payload)
            # saved=None: 아직 저장 여부를 확정하지 못함. False: 저장이 거부됨.
            # True: 저장 함수의 성공 결과를 받음. state는 영수증 연결 상태까지 따로 나타낸다.
            record = {"job_id": job_id, "tenant": tenant, "user_id": user_id, "request_id": request_id,
                "payload_hash": canonical_json_hash(payload), "state": "pending_reconcile", "saved": None,
                "receipt": None, "validation_report": validation.report(stage), "cleanup_failures": [], "diagnostics": None}
            if payload.get("diagnostics") is not None:
                try:
                    diagnostic_reports.check_size(payload["diagnostics"])
                    record["diagnostics"] = diagnostic_reports.observation(payload)
                    records.preflight(record)
                except (ResultError, job_limits.JobLimitError):
                    # 큰 진단은 불변 제출에서 복원한다. 저장 전 거부를 미확인 상태로 남기지 않는다.
                    record["diagnostics"] = None
                    rule_checks.start(record["validation_report"], "R-A05")
                    self._reject(record, directory, "diagnostic_limit")
                    self._raise_record(record)
            # 접수 근거를 기록한 뒤에만 원문·그래프를 쓴다. 불명확한 결과는 조회로 확인한다.
            self._write_receipt(directory / "receipt.json", record)
            # try는 오류가 날 수 있는 처리를 실행하고, except는 오류 종류별로 대응한다.
            # 모든 오류를 '저장 실패' 하나로 묶으면 이미 성공한 저장을 반복할 수 있다.
            try:
                return _ResultSave(self, job, actor, payload, record, directory, authorize).run()
            except (AccessDenied, PolicyError) as error:
                self._reject(record, directory, "access_denied" if isinstance(error, AccessDenied) else "access_unavailable")
                raise
            except StorageBusyError:
                # 다른 쓰기가 잠금을 보유한 경우다. 입력 기준을 바꾸지 않고 나중에 재시도한다.
                self._reject(record, directory, "storage_busy", state="storage_busy")
                raise
            except (ResultError, inputs_limits.InputConflictError, job_limits.JobConflictError,
                    ValueError, TypeError, RevisionConflictError) as error:
                if record["saved"] is True:
                    # 본문/그래프 저장 뒤 기록 연결만 실패했을 수 있다. 저장 성공을 취소하지 않는다.
                    record["state"] = "pending_reconcile"
                    return self._response(record, job, replayed=False)
                code = ("conflict" if isinstance(error, RevisionConflictError) else getattr(error, "code", None)
                        or ("invalid_ontology" if isinstance(error, OntologyValidationError) else "invalid_submission"))
                self._reject(record, directory, code, details=getattr(error, "details", {}))
                # from error는 이번 오류의 원인이 된 원래 예외도 함께 추적할 수 있게 남긴다.
                raise ResultError(code, request_id=request_id, state="rejected",
                                  validation_report=record["validation_report"]) from error
            except OSError as error:
                # 저장 호출 중 예외는 일부 공개 가능성이 있어 hash 비교로 성공을 추정하지 않는다.
                rule_checks.failure(record["validation_report"], "storage_error")
                record["cleanup_failures"] = self._warnings(error)
                self._best_effort_receipt(directory, record)
                return self._response(record, job, replayed=False)

    def _reject(self, record, directory, code, *, state="rejected", details=None):
        """저장 전 거부 사유를 기록한다. 원시 제출이나 기존 위키/그래프는 삭제하지 않는다."""
        record.update(state=state, saved=False, error_code=code)
        rule_checks.failure(record["validation_report"], code)
        if code in {"invalid_submission", "invalid_ontology", "invalid_execution_report"}:
            record["validation_report"]["automatic"] = "failed"
        if details:
            record["validation_report"]["details"] = details
        self._best_effort_receipt(directory, record)

    def _best_effort_receipt(self, directory, record):
        """가능하면 실패 보고도 저장한다. 보고 저장 오류로 원래 결과를 덮어쓰지 않는다."""
        try:
            self._write_receipt(directory / "receipt.json", record)
        except OSError:
            pass  # 원래 저장 결과와 불변 제출을 남기고 쓰기를 자동 재시도하지 않는다.

    def _warnings(self, value):
        """정리 경고가 객체/딕셔너리 중 어느 형태든 응답에 넣을 공통 형태로 맞춘다."""
        failures = getattr(value, "cleanup_failures", ())
        if failures and isinstance(failures[0], dict):
            from core.modules.sources.validation import cleanup_failures
            result = list(failures)
            cleanup_failures(result)
            return result
        return cleanup_details(self.store.data_dir, failures) if failures else []

    def _candidate(self, job, actor, payload, **revisions):
        """추가할 작업 이벤트를 만든다. **revisions는 이름 있는 버전 인자들을 모은 dict다."""
        return bundles.after(self.inputs, job, actor, "result_saved", request_id=payload["request_id"],
            stage=payload["stage"], document=payload["document"], **revisions)

    def _observe(self, receipt, actor, *, locked=False):
        """과거 성공 영수증과 현재 출력을 구분한다. 조회 실패 때문에 저장을 반복하지 않는다."""
        try:
            with nullcontext() if locked else self.store._write_lock():
                _, values, _ = capture.documents_locked(self.store,
                    [{"document": receipt["document"], "required": True, "reason": "result_observation"}], actor)
            value = values[0]
            same = value["source_revision"] == receipt["source_revision"] and (
                receipt["graph_revision"] is None or value["graph_revision"] == receipt["graph_revision"])
            return {"status": "current" if same else "changed",
                    "state_changed": (value["state_revision"] != receipt["state_revision"]
                                      if receipt.get("state_revision") is not None else None),
                    **{name: value[name] for name in ("source_revision", "graph_revision", "state_revision", "history_revision")}}
        except (OSError, ValueError, TypeError, StorageBusyError):
            return {"status": "unavailable", "source_revision": None, "graph_revision": None, "state_revision": None}


class _ResultSave:
    """접수한 결과 하나를 고정 입력과 대조하고 기존 WikiStore/OntologyStore로 저장한다.

    만들 때 _submit이 이미 원본/작업 조정 잠금을 보유하고 있다. 실제 위키 잠금은 각 저장
    함수가 잡으며 _before_commit에서 최종 확인을 한다. rule_checks.start의 순서는 실패했을 때
    어느 규칙에서 멈췄는지 보고에 남으므로 검사 순서와 함께 유지한다.
    """

    def __init__(self, results, job, actor, payload, record, directory, authorize):
        from core.modules.analysis_jobs.registration import registration

        self.results, self.store, self.jobs = results, results.store, results.jobs
        self.job, self.actor, self.payload, self.record = job, actor, payload, record
        self.directory, self.authorize = directory, authorize
        self.report = record["validation_report"]
        self.stage, self.document = payload["stage"], payload["document"]
        self.permission = inputs_limits.stage_permission(self.stage)
        self.wiki = self.stage == "prepare_wiki"
        self.registration = registration(job)
        self.registered = self.registration is not None
        self.authorship_entry_created = False

    def run(self):
        """입력 대조 → 저장 전 검사 → 실제 저장 → 영수증 연결 순서로 처리한다."""
        self._open_input()
        self._check_input()
        if self.payload.get("save") is False:
            return self._keep_draft()
        self._check_saveable()
        # 실제 저장 뒤 이벤트 한도에 걸리지 않도록 같은 크기의 후보로 먼저 검사한다.
        self.results._candidate(self.job, self.actor, self.payload, source_revision="0" * 64, graph_revision="0" * 64)
        result, observed = self._save_wiki() if self.wiki else self._save_graph()
        return self._finish(result, self._receipt(result, observed))

    def _open_input(self):
        """작업과 권한을 다시 확인하고 고정 입력 묶음과 저장할 본문을 읽는다."""
        rule_checks.start(self.report, "R-A01")
        if self.results.rulesets is None:
            raise ResultError("ruleset_unavailable")
        payload = self.payload
        rule_checks.start(self.report, "R-A02")
        self.job, self.actor = bundles.opened(self.results.inputs, self.job["job_id"], self.job["tenant"],
            self.job["user_id"], payload["run_id"], self.authorize, self.permission, payload["expected_job_revision"])
        # 재추출 작업은 실제 결과 초안만 제출하며 canonical 적용은 추출안의 명시 apply로 남긴다.
        from core.modules.analysis_proposals.executions import ensure_proposal_job_draft
        ensure_proposal_job_draft(self.store, self.job, self.actor, payload, rulesets=self.results.rulesets)
        try:
            self.manifest, _, self.components = bundles.load_locked(
                self.results.inputs, self.job, payload["bundle_id"], payload["bundle_revision"])
        except FileNotFoundError as error:
            # 고정 입력을 읽는 단계라 아직 위키나 그래프를 저장하지 않았다.
            raise ResultError("not_found") from error
        self.content = self._content()

    def _content(self):
        """등록 작업의 본문은 고정 입력에 보관한 변환 글과 같아야 한다."""
        preserved = self.components.get("data/registration.md")
        content = self.payload.get("content")
        if "content_ref" in self.payload:
            reference = self.payload["content_ref"]
            validation.content_reference(reference)
            descriptor = self.manifest["components"].get("data/registration.md", {})
            if not self.wiki or not self.registered or reference["sha256"] != descriptor.get("sha256"):
                raise ResultError("preservation_content_mismatch")
            content = preserved
        if self.wiki and self.registered and (content != preserved or type(content) is not str):
            raise ResultError("preservation_content_mismatch")
        return content

    def _check_input(self):
        """제출이 고정 입력의 단계·문서·규약·판본과 같은지 확인하고 보고에 남긴다."""
        job, payload, manifest, report = self.job, self.payload, self.manifest, self.report
        # 위키 작성용 입력으로 그래프를 저장하거나, 다른 문서를 대상으로 바꾸는 것을 막는다.
        if (manifest["stage"] != self.stage or manifest["target_document"] != self.document
                or ("wiki" if self.wiki else "ontology") not in job["outputs"]
                or self.document not in {target["document"] for target in job["targets"]}):
            raise ResultError("input_scope_mismatch")
        rule_checks.mark(report, "R-A02", "pass", "authorized_live_job_and_bundle_scope")
        rule_checks.run(report, "R-A01", lambda: self.results.rulesets.validate_reference(job["tenant"], manifest["ruleset_ref"]))
        report["basis"] = {key: payload[key] for key in ("job_id", "run_id", "bundle_id", "bundle_revision", "document")}
        report["basis"].update(ruleset_ref=manifest["ruleset_ref"], source_revision=payload["expected_revision"],
                               submission_sha256=canonical_json_hash(payload.get("submission", self.content)),
                               schema_version=payload.get("submission", {}).get("schema_version"),
                               analysis_basis_revision=manifest.get("analysis_basis_revision"))
        rule_checks.start(report, "R-A04")
        if not manifest["input_ready"]:
            raise ResultError("input_incomplete")
        rule_checks.mark(report, "R-A04", "pass", "fixed_required_components_available_not_model_comprehension")
        # _submit이 원시 제출을 먼저 보관한 다음 여기로 온다. 잘못된 실행 신고도 확인할 근거를 남긴다.
        rule_checks.start(report, "R-A05")
        self.execution = validation.execution_report(payload.get("execution"))
        # 여러 문서의 입력 기록 중 이번 대상 문서에 해당하는 하나를 고른다.
        self.target = next(item for item in manifest["dependency"]["documents"] if item["document"] == self.document)
        self.source_revision = self.target.get("source_revision")
        rule_checks.start(report, "R-A03")
        if payload["expected_revision"] != self.source_revision or not self.wiki and (
                payload["expected_state_revision"] not in (None, self.target.get("state_revision"))):
            raise ResultError("conflict")
        rule_checks.start(report, "R-A05")
        diagnostic_reports.validate(payload.get("diagnostics"), manifest, self.components, payload)
        self.record["diagnostics"] = diagnostic_reports.observation(payload, manifest, validated=True,
            submission_hash=report["basis"]["submission_sha256"])
        report["semantic"] = diagnostic_reports.semantic_summary(payload.get("diagnostics"))

    def _incomplete_reading(self) -> bool:
        diagnostics = self.payload.get("diagnostics")
        return bool(self.wiki and diagnostics and (diagnostics["unread_ranges"] or diagnostics["omissions"]))

    def _check_current(self):
        """위키 잠금 안에서 권한·원본·실행 사용권·입력 판본이 지금도 같은지 확인한다."""
        rule_checks.start(self.report, "R-A02")
        current = records.authorized(lambda: self.authorize(self.permission), self.job["tenant"], self.job["user_id"])
        commands.check_basis(self.jobs, self.job["source_ref"])
        commands.live(self.jobs, self.job, self.payload["run_id"])
        rule_checks.start(self.report, "R-A03")
        bundles.validate_current_locked(self.results.inputs, self.job, self.manifest, current)
        return current

    def _write_receipt(self):
        self.results._write_receipt(self.directory / "receipt.json", self.record)

    def _keep_draft(self):
        """초안 보존은 저장/승인이 아니다. 현재 권한·기준을 검사한 뒤 보고 영수증만 기록한다."""
        with self.store._write_lock():
            self._check_current()
            rule_checks.mark(self.report, "R-A03", "pass", "current_fixed_basis_checked_draft_only")
            self.report.pop("active_rule", None)
            # 초안에는 그래프 검사를 실행하지 않는다. 신고된 미독도 숨기지 않는다.
            if self._incomplete_reading():
                rule_checks.mark(self.report, "R-A04", "fail", "diagnostic_input_incomplete")
            self.record.update(state="draft", saved=False)
            self._write_receipt()
        return self.results._response(self.record, self.job, replayed=False)

    def _check_saveable(self):
        # 위키 본문 준비의 미독·누락은 자동 차단한다. 관계 추출의 미독·누락은 저장하고 진단으로
        # 검토 화면에 남긴다(D-191). 의미상 의심만으로 전체 그래프를 거부하지 않는다.
        rule_checks.start(self.report, "R-A04")
        if self._incomplete_reading():
            raise ResultError("diagnostic_input_incomplete")
        if self.wiki:
            if self.registered:
                # 기준을 다시 잡아도 최초 등록 후 사람이 편집한 판본은 변환본으로 교체할 수 없다.
                conversion = records.read(self.jobs, self.jobs.job_root(self.job["job_id"]) / "conversion.json")
                first = conversion["first_markdown"]
                if first is not None and (first["document"] != self.document or first["revision"] != self.source_revision):
                    raise ResultError("conflict")
                # 이어 쓰는 등록은 사용자가 비교해 본 판본 위에만 저장한다. 그 뒤의 편집을 덮지 않는다.
                base = self.registration.get("base")
                expected = base["revision"] if base else None
                # 본문은 저장됐지만 완료 기록만 끊긴 재실행은 이미 저장한 같은 본문 위에서 이어 간다.
                if first is None and self.source_revision not in (expected, conversion["planned_document_revision"]):
                    raise ResultError("conflict")
            return
        if "wiki" in self.job["outputs"]:
            # 본문→그래프 작업에서는 앞서 같은 실행에서 저장한 위키의 영수증이 필요하다.
            predecessor = repository.wiki_receipt(self.results, self.job, self.document, self.source_revision,
                                                  history_revision=self.target.get("history_revision"))
            if self.manifest.get("previous_result") != predecessor:
                raise ResultError("wiki_result_required")
        submission = self.payload["submission"]
        source = diagnostic_reports.source_text(self.manifest, self.components, self.payload)
        rule_checks.graph_checks(self.report, submission, source, self.document, self.source_revision,
                                 lambda: validation.graph_submission(self.results.rulesets, submission))

    def _before_commit(self):
        """저장 함수가 위키 잠금을 잡은 뒤, 실제 자료 변경 직전에 호출하는 함수다."""
        self.actor = self._check_current()
        if self.wiki:
            history = self.store._document_path(self.store.history_dir, self.document)
            self.authorship_entry_created = not (history / "changes.json").exists()
        rule_checks.mark(self.report, "R-A03", "pass", "current_fixed_basis_and_storage_cas_checked")
        rule_checks.mark(self.report, "R-A05", "pass", "schema_and_canonical_storage_validation_completed")
        self.report.pop("active_rule", None)
        self.report["automatic"] = "passed"
        for check in self.report["checks"]:
            check["status"] = "passed"
        self._write_receipt()

    def _save_wiki(self) -> tuple:
        rule_checks.start(self.report, "R-A05")
        observed = {}

        def observe_saved(revision):
            # 다른 쓰기가 끼어들기 전에 저장한 판본의 검토·이력 버전을 함께 읽는다.
            observed.update(self.results._observe({"document": self.document, "source_revision": revision,
                                                   "graph_revision": None}, self.actor, locked=True))

        # before_commit은 여기서 실행하지 않고 함수 자체를 넘긴다.
        # WikiStore가 잠금을 보유한 정확한 시점에 이 함수를 실행해야 하기 때문이다.
        saved = self.store.save(self.document, self.content, expected_revision=self.source_revision,
                                before_commit=self._before_commit, _observe_saved=observe_saved, actor=self.actor,
                                origin={"kind": "ai", "tool": "analysis", "job_id": self.job["job_id"],
                                        "run_id": self.job["run_id"]},
                                reason="preserve_source" if self.registered else "analysis_wiki")
        return {"source_revision": saved.revision, "graph_revision": None, "changed": saved.changed,
                "history_entry": saved.history_path.name if saved.history_path is not None else None,
                "cleanup_failures": cleanup_details(self.store.data_dir, saved.cleanup_failures),
                "audit_status": saved.audit_status, "audit_error": saved.audit_error}, observed

    def _save_graph(self) -> tuple:
        # 새 분석 계획은 전체 재추출 요청이다. 같은 내용도 새 세대로 저장해
        # 이전 승인과 새 실행의 검토 상태가 섞이지 않게 한다. 옛 작업의 no-op은 유지한다.
        generation = {"force_generation": True} if self.job["events"][0]["details"].get("analysis_plan") else {}
        rule_checks.start(self.report, "R-A05")
        result = OntologyStore(self.store).generate(self.document, self.source_revision,
            **self.payload["submission"], **generation,
            expected_state_revision=self.target["state_revision"], before_commit=self._before_commit)
        observed = self.results._observe({"document": self.document, "source_revision": result["source_revision"],
                                          "graph_revision": result["graph_revision"]}, self.actor)
        return result, observed

    def _receipt(self, result, observed) -> dict:
        """실제로 저장한 판본과 그때의 입력·규약을 가리키는 영수증을 만든다."""
        manifest, payload = self.manifest, self.payload
        receipt = {"document": self.document, "stage": self.stage, "source_revision": result["source_revision"],
            "graph_revision": result["graph_revision"], "state_revision": None, "changed": result["changed"],
            "ruleset_ref": manifest["ruleset_ref"], "bundle_id": payload["bundle_id"],
            "bundle_revision": payload["bundle_revision"], "payload_hash": self.record["payload_hash"],
            "source_ref": self.job["source_ref"], "extraction_ref": manifest["dependency"]["extraction"],
            "previous_result": manifest.get("previous_result"), "review_status": "unreviewed",
            "execution": self.execution, "analysis_basis_revision": manifest.get("analysis_basis_revision"),
            "history_entry": result.get("history_entry")}
        if self.wiki:
            receipt["authorship_entry_created"] = self.authorship_entry_created and result["changed"]
            if result["audit_status"] != "recorded":
                # 본문은 저장됐고 작성 이력만 확정되지 않았다. 정상 영수증의 모양은 바꾸지 않는다.
                receipt.update(audit_status=result["audit_status"], audit_error=result["audit_error"])
        if observed["status"] == "current":
            receipt["state_revision"] = observed["state_revision"]
            receipt["history_revision"] = observed["history_revision"]
        # 저장 함수의 source/graph revision과, 그 뒤 관측한 검토 상태의 시점을 구분한다.
        receipt.update(state_revision_basis="post_save_snapshot", base_state_revision=self.target.get("state_revision"),
                       actor=self.actor, recorded_at=self.jobs._now().isoformat())
        return receipt

    def _finish(self, result, receipt):
        """저장 성공을 먼저 남기고 작업 이력과 완료 영수증을 잇는다."""
        record = self.record
        record.update(saved=True, receipt=receipt, cleanup_failures=result["cleanup_failures"])
        try:
            # 파일 기록 순서는 중요하다: 실제 성공 증거 → 작업 이력 연결 → 완료 영수증.
            # 마지막 파일을 쓰다가 끊겨도 앞의 성공 증거로 '자료는 저장됨'을 확인할 수 있다.
            # Canonical 저장이 반환한 revision을 별도로 남긴다. 영수증 실패가 저장 재실행을 유도하지 않는다.
            records.write(self.jobs, self.directory / "saved.json", record)
            if self.wiki and self.registered:
                from core.modules.analysis_jobs.registration import confirm
                confirm(self.jobs, self.job, receipt)
            candidate = self.results._candidate(self.job, self.actor, self.payload,
                source_revision=receipt["source_revision"], graph_revision=receipt["graph_revision"])
            self.jobs._write(records.state_path(self.jobs, self.job["job_id"]), candidate)
            record["state"] = "complete"
            self._write_receipt()
        except (OSError, ValueError, TypeError):
            record["state"] = "pending_reconcile"
            return self.results._response(record, self.job, replayed=False)
        return self.results._response(record, candidate, replayed=False)
