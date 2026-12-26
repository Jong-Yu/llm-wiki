"""개인 PC에서 고정 질문을 실행하고 정확한 답변 저장 영수증을 확인한다.

서버는 원장·권한·근거·사용권을 검사한다. 이 모듈만 개인 AI 어댑터를 호출한다.
전송 전에 요청을 보존하며 응답 유실을 새 요청/모델 재실행으로 해결하지 않는다.
"""

import asyncio
import inspect
import math
import re
from urllib.parse import urlencode
from uuid import uuid4

import httpx2

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.client.analysis import _identifier, _private_directory, server_url
from core.client.transport import AnalysisClientError, BUSY_PAUSES, storage_busy
from core.client.question_ai import AnswerPreview, assemble_question, answer_payload, question_answer_schema
from core.client.question_commentary import QuestionCommentary
from core.client.question_streaming import GroundedAnswerPreview
from core.client.question_sessions import QuestionSessions
from core.client.supervision import supervise
from core.client.ai.contracts import AIAdapterError
from core.runtime.client_platform import private_directory, write_new

PROTOCOL = "question-cli-v1"
# 알 수 없는 서버 오류/전송 예외 원문에는 비밀이 섞일 수 있어 출력하지 않는다.
_SAFE_CODES = {"conflict", "access_denied", "access_unavailable", "unauthorized", "not_found",
    "invalid_argument", "storage_busy", "personal_limit", "record_corrupt", "storage_error",
    "request_disconnected", "request_too_large", "document_too_large", "catalog_changed", "index_unavailable"}


class QuestionClientError(AnalysisClientError):
    def __init__(self, code, status=None):
        super().__init__(code)
        self.status = status


async def _call(http, method, path, body=None):
    """HTTP/업무 실패 코드를 구분하되 서버 메시지·전송 예외는 내보내지 않는다.

    저장소가 바쁘다는 응답은 아무것도 바뀌지 않은 것이므로 같은 요청을 간격을 늘려 다시 보낸다."""
    try:
        for pause in (*BUSY_PAUSES, None):
            response = await http.request(method, path, json=body)
            if pause is None or not storage_busy(response):
                break
            await asyncio.sleep(pause)
    except asyncio.CancelledError:
        raise
    except Exception as error:
        raise QuestionClientError("connection_failed") from error
    if len(response.content) > 8 * 1024 * 1024:
        raise QuestionClientError("question_response_limit")
    try:
        value = response.json()
        if response.status_code not in {200, 201, 202}:
            code = value.get("error", {}).get("code")
            raise QuestionClientError(code if code in _SAFE_CODES else "api_request_failed", response.status_code)
        if type(value["data"]) is not dict:
            raise ValueError()
        return value["data"]
    except (KeyError, TypeError, ValueError) as error:
        raise QuestionClientError("invalid_api_result") from error


def _profile(value):
    if value is not None and (not isinstance(value, str) or re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", value) is None):
        raise QuestionClientError("invalid_profile")
    return value


def _known_receipt(value, question_run_id, request_id, payload=None):
    """반환된 영수증의 정확한 실행/요청 계보를 확인한다. 본문 유사성은 사용하지 않는다."""
    if value.get("record_id") != question_run_id or value.get("request_id") != request_id:
        raise QuestionClientError("question_receipt_mismatch")
    if value.get("saved") is True:
        receipt = value.get("receipt")
        if not isinstance(receipt, dict) or receipt.get("question_run_id") != question_run_id or receipt.get("answer_turn_id") != request_id:
            raise QuestionClientError("question_receipt_mismatch")
        if payload is not None and any(receipt.get("execution", {}).get(key) != payload["execution"][key]
                for key in ("input_sha256", "output_sha256", "prompt_sha256")):
            raise QuestionClientError("question_receipt_mismatch")
    elif value.get("saved") is False and value.get("state") == "rejected":
        if payload is not None and value.get("run_id") != payload["run_id"]:
            raise QuestionClientError("question_receipt_mismatch")
    elif value.get("saved") is not None:
        raise QuestionClientError("question_receipt_mismatch")
    return value


class _QuestionExecution:
    def __init__(self, http, *, base, tenant, directory, profile, on_event, cancel_event,
                 poll_seconds, heartbeat_seconds, session_root=None):
        self.http, self.base = http, base + f"/api/v1/tenants/{tenant}"
        self.tenant, self.profile, self.directory = tenant, profile, directory
        self.on_event, self.cancel_event = on_event, cancel_event or asyncio.Event()
        self.poll_seconds, self.heartbeat_seconds = poll_seconds, heartbeat_seconds
        self.question_run_id = self.run_id = self.request_id = None
        self.state = self.receipt = None
        self.submitted = False
        self.cancellation = None
        self.lock = asyncio.Lock()
        self.provider = None
        self.sessions = QuestionSessions(session_root) if session_root is not None else None
        self.pending_session = None

    def emit(self, kind, **fields):
        if self.on_event is not None:
            try:
                self.on_event({"protocol": PROTOCOL, "type": kind, "question_run_id": self.question_run_id,
                    "run_id": self.run_id, **fields})
            except (OSError, BrokenPipeError):
                self.cancel_event.set()

    def endpoint(self, suffix="", *, query=None):
        path = self.base + "/question-runs/" + self.question_run_id + suffix
        params = {**({"profile": self.profile} if self.profile else {}), **(query or {})}
        return path + ("?" + urlencode(params) if params else "")

    def selected(self, body):
        return {**body, **({"profile": self.profile} if self.profile else {})}

    def record(self, name, value):
        write_new(self.directory / name, canonical_json_bytes(value))

    async def read(self):
        return await _call(self.http, "GET", self.endpoint())

    async def read_registered_template(self, reference):
        """Read the selected immutable template under the same profile and active run."""
        if (not isinstance(reference, dict) or set(reference) != {"id", "revision"}
                or not isinstance(reference["id"], str) or not re.fullmatch(r"[0-9a-f]{32}", reference["id"])
                or not isinstance(reference["revision"], str) or not re.fullmatch(r"[0-9a-f]{64}", reference["revision"])
                or reference != self.state.get("record", {}).get("data", {}).get("template_ref")):
            raise QuestionClientError("question_input_mismatch")
        self.check_cancel()
        async with self.lock:
            self.check_active(await self.read())
            path = self.base + f"/templates/{reference['id']}/versions/{reference['revision']}"
            if self.profile:
                path += "?" + urlencode({"profile": self.profile})
            detail = await _call(self.http, "GET", path)
            self.check_active(await self.read())
        self.check_cancel()
        if any(detail.get("template", {}).get(key) != reference[key] for key in ("id", "revision")):
            raise QuestionClientError("question_input_mismatch")
        return detail

    async def query_evidence(self, query):
        """정확히 한 조회 의도를 보내고 응답 유실은 저장된 조회 영수증으로만 확인한다."""
        async with self.lock:
            request_id = uuid4().hex
            body = {"request_id": request_id, "run_id": self.run_id,
                    "expected_state_revision": self.state["state_revision"], "query": query}
            self.record(f"evidence-request-{request_id}.json", body)
            try:
                current = await _call(self.http, "POST", self.base + "/question-runs/" + self.question_run_id + "/evidence", self.selected(body))
            except QuestionClientError as original:
                try:
                    current = await _call(self.http, "GET", self.endpoint("/evidence/" + request_id))
                except QuestionClientError:
                    raise original
            if current["record"]["requests"].get(request_id) != canonical_json_hash(body):
                raise QuestionClientError("question_evidence_mismatch")
            if current["evidence_run_id"] != self.run_id:
                raise QuestionClientError("question_evidence_mismatch")
            if canonical_json_hash(current["evidence"]) != current["evidence_sha256"]:
                raise QuestionClientError("question_evidence_mismatch")
            self.check_active(current)
            self.state = current
            self.record(f"evidence-response-{request_id}.json", current)
            return current["evidence"]

    async def command(self, operation, fields=None):
        """진행과 heartbeat의 서로 다른 CAS를 직렬화하며 유실 응답은 읽기로 확인한다."""
        async with self.lock:
            request_id = uuid4().hex
            body = {"request_id": request_id, **(fields or {})}
            if operation == "heartbeat":
                body.update(run_id=self.run_id, expected_lease_revision=self.state["lease_revision"])
            else:
                body["expected_state_revision"] = self.state["state_revision"]
                if operation == "progress":
                    body["run_id"] = self.run_id
            self.record(f"{operation}-{request_id}.json", body)
            try:
                current = await _call(self.http, "POST", self.base + "/question-runs/" + self.question_run_id + "/" + operation,
                    self.selected(body))
            except QuestionClientError as error:
                # 명백한 거부도 다시 쓰지 않는다. 읽기에서 바로 이 요청의 지문이 확인돼야 한다.
                try:
                    current = await self.read()
                except QuestionClientError:
                    raise error
                if current["record"]["requests"].get(request_id) != canonical_json_hash(body):
                    raise error
            if operation == "claim":
                # 응답 유실 뒤 읽은 현재 사용권은 이미 다른 실행에 넘어갔을 수 있다.
                claim = next((event for event in current["record"]["events"]
                    if event["id"] == request_id and event["operation"] == "claim"), None)
                if claim is None or claim["runtime"]["run_id"] != current["runtime"]["run_id"]:
                    raise QuestionClientError("question_lease_lost")
                self.run_id = _identifier(claim["runtime"]["run_id"])
            self.state = current
            return current

    def check_cancel(self):
        if self.cancel_event.is_set():
            raise QuestionClientError("question_cancelled")

    def check_active(self, current):
        runtime = current["runtime"]
        if runtime["status"] == "cancelled":
            raise QuestionClientError("question_cancelled")
        if runtime["status"] != "running" or runtime["run_id"] != self.run_id or current["lease_status"] != "active":
            raise QuestionClientError("question_lease_lost")
        if current["state_revision"] != self.state["state_revision"]:
            raise QuestionClientError("question_run_changed")
        before, now = self.state.get("access", {}), current.get("access", {})
        if any(before.get(key) != now.get(key) for key in ("user_id", "tenant", "profile_id", "domain", "viewpoint")):
            raise QuestionClientError("question_profile_changed")

    async def monitor(self):
        next_heartbeat = asyncio.get_running_loop().time() + self.heartbeat_seconds
        while True:
            await asyncio.sleep(self.poll_seconds)
            async with self.lock:
                self.check_active(await self.read())
            if asyncio.get_running_loop().time() >= next_heartbeat:
                # 모델 완료가 이미 보낸 heartbeat의 응답을 버리면 서버만 lease CAS가
                # 바뀐다. 종료 때도 같은 요청의 확인/복구를 마친 뒤 최신 상태를 유지한다.
                heartbeat = asyncio.create_task(self.command("heartbeat"))
                try:
                    current = await asyncio.shield(heartbeat)
                except asyncio.CancelledError:
                    await heartbeat
                    raise
                self.check_active(current)
                self.emit("phase", phase="heartbeat", saved=False)
                next_heartbeat = asyncio.get_running_loop().time() + self.heartbeat_seconds

    async def guarded_model(self, adapter, prompt, schema, *, directory=None, session_id=None, allow_preview=True,
                            stream_answer=False, output_schema=None, cache_prefix_characters=None):
        """취소/원격 취소/사용권 실패가 먼저 오면 어댑터가 자기 자식만 종료할 때까지 기다린다."""
        # 일반 v5/v6의 답변 단계만 별도 파서로 부분 표시한다. 초안/조회/원시 ID는 내보내지 않는다.
        # 공개 작업 설명과 기존 v1~v4 미리보기 계약은 그대로 둔다.
        preview = AnswerPreview(self.emit) if allow_preview else None
        options = {"prompt": prompt, "schema": schema, "directory": directory or self.directory / "invocation"}
        if session_id is not None:
            options["session_id"] = session_id
        old_callback = getattr(adapter, "on_event", None)
        parameters = inspect.signature(adapter.run).parameters
        if output_schema is not None and ("output_schema" in parameters or any(
                parameter.kind is inspect.Parameter.VAR_KEYWORD for parameter in parameters.values())):
            options["output_schema"] = output_schema
        if cache_prefix_characters is not None and getattr(adapter, "supports_cache_prefix", False):
            options["cache_prefix_characters"] = cache_prefix_characters
        state = self.state if isinstance(self.state, dict) else {}
        data = state.get("record", {}).get("data", {})
        contract = data.get("input_contract_version")
        if (stream_answer and contract in {"personal-question-v5", "personal-question-v6"}
                and data.get("template_ref") is None):
            preview = GroundedAnswerPreview(self.emit)
            if ("stream_answer" in parameters or any(
                    parameter.kind is inspect.Parameter.VAR_KEYWORD for parameter in parameters.values())):
                options["stream_answer"] = True
        commentary = QuestionCommentary(self.emit) if contract in {"personal-question-v5", "personal-question-v6"} else None
        callback = preview
        if commentary is not None:
            def callback(event):
                commentary(event)
                if preview is not None:
                    preview(event)
        if (self.provider in {"codex", "claude"} and contract in {"personal-question-v5", "personal-question-v6"}
                and ("question_profile" in parameters or any(
                    value.kind == inspect.Parameter.VAR_KEYWORD for value in parameters.values()))):
            # 선택 조회 질문에만 호출별 안내를 적용한다.
            # 어댑터 모드나 전역 설정을 바꾸지 않는다.
            options["question_profile"] = True
            ref = data.get("template_ref")
            if (self.provider == "codex" and isinstance(ref, dict) and set(ref) == {"id", "revision"}
                    and isinstance(ref["id"], str) and re.fullmatch(r"[0-9a-f]{32}", ref["id"])
                    and isinstance(ref["revision"], str) and re.fullmatch(r"[0-9a-f]{64}", ref["revision"])
                    and ("template_profile" in parameters or any(
                        parameter.kind is inspect.Parameter.VAR_KEYWORD for parameter in parameters.values()))):
                options["template_profile"] = True
        if "on_event" in parameters:
            options["on_event"] = callback
            if callback is None and hasattr(adapter, "on_event"):
                adapter.on_event = None
        elif hasattr(adapter, "on_event"):
            adapter.on_event = callback
        try:
            return await supervise(adapter.run(**options), self.monitor(), self.cancel_event.wait(),
                                   check=self.check_cancel)
        finally:
            if hasattr(adapter, "on_event"):
                adapter.on_event = old_callback

    async def run_model(self, adapter, handoff, prompt, access, record):
        """이 PC에 이어 갈 세션이 있으면 새 질문만 resume으로 보내고, 없거나 실패하면 전체 대화로 새 세션을 연다.

        세션은 어디까지나 비용 절감 수단이다. 대화 정본은 서버 기록이며 어떤 실패도 답변을 막지 않는다.
        """
        if handoff.get("contract_version") in {"personal-question-v5", "personal-question-v6"}:
            from .question_grounding import run_grounded_model
            if self.provider == "codex":
                return await run_grounded_model(self, adapter, handoff, select_tools=True)
            # 인용 구절 글자 대조(D-177)와 근거 상태 자기 보고(D-180)는 실제 평가를 마친 Claude에만 적용한다.
            claude = self.provider == "claude"
            return await run_grounded_model(self, adapter, handoff, check_quotes=claude, report_support=claude,
                                            cache_layout=claude)
        schema = question_answer_schema(handoff)
        sessions = self.sessions
        context = handoff.get("conversation_context")
        # 이전 대화가 없거나 이 어댑터가 세션을 지원하지 않으면 평소처럼 한 번만 실행한다.
        if sessions is None or not (context and context.get("turns")) or not hasattr(adapter, "persist_session"):
            return await self.guarded_model(adapter, prompt, schema), prompt
        data = record["data"]
        identity = dict(server=self.base.split("/api/v1/tenants/")[0], tenant=self.tenant, user_id=access["user_id"],
                        profile=self.profile, conversation_id=data["conversation_id"])
        preceding = len(context["turns"])
        basis_sha = canonical_json_hash(data["basis"])
        provider = self.provider if self.provider in {"codex", "claude"} else None
        if provider is None:
            return await self.guarded_model(adapter, prompt, schema), prompt
        found = sessions.lookup(adapter, provider=provider, preceding_turns=preceding,
                                basis_sha256=basis_sha, consume=True, **identity)
        self.pending_session = dict(**identity, basis_sha256=basis_sha, new_session=False, invocation=None)
        if found is not None:
            session_id, seen = found
            resumed = assemble_question(handoff, record, resumed=True, seen_turns=seen)
            try:
                adapter.persist_session = True
                result = await self.guarded_model(adapter, resumed, schema, session_id=session_id)
                return result, resumed
            except AIAdapterError as error:
                # 이어 가기에 실패하면 같은 입력으로 전체 대화를 다시 넣어 새 세션을 시작한다.
                self.emit("phase", phase="session_resume_failed", saved=False, code=error.code)
        # 새 세션: 처음 실행하는 위치를 보존해 다음 질문에서 이어 갈 수 있게 한다.
        adapter.persist_session = True
        container = private_directory(private_directory(sessions.root) / "invocations")
        directory = private_directory(container / (data["conversation_id"] + "-" + uuid4().hex), exist_ok=False) / "invocation"
        self.emit("phase", phase="session_history_replay", saved=False)
        result = await self.guarded_model(adapter, prompt, schema, directory=directory)
        self.pending_session.update(new_session=True, invocation=directory)
        return result, prompt

    def remember_session(self, result, data, conversation):
        """확인한 영수증과 저장 기준 대화가 세션이 본 순서와 일치할 때만 재개를 허용한다."""
        if (self.pending_session is None or self.receipt.get("saved") is not True
                or self.receipt.get("state") != "complete"):
            return
        execution = result["execution"]
        if execution.get("session_persisted") is not True or not execution.get("session_id"):
            return
        try:
            # 서버는 이 판본에만 답변을 덧붙인다. 질문 뒤에 다른 턴이 끼면 세션과 순서가 다르다.
            turns = data["conversation_context"]["turns"]
            events = [event for event in conversation["record"]["events"]
                      if event.get("role") in {"user", "assistant"}]
            if (self.receipt["run_id"] != self.run_id
                    or self.receipt["receipt"]["conversation_id"] != data["conversation_id"]
                    or conversation["record"]["id"] != data["conversation_id"]
                    or len(events) != len(turns) + 1
                    or events[-1]["role"] != "user" or events[-1]["id"] != data["question_turn_id"]
                    or events[-1]["hash"] != data["question_hash"] or events[-1]["content"] != data["question"]
                    or any(turn[key] != event[key] for turn, event in zip(turns, events)
                           for key in ("id", "hash", "role", "content"))):
                return
            self.sessions.remember(execution=execution, turns_seen=len(events) + 1, **self.pending_session)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, AnalysisClientError):
            self.emit("phase", phase="session_not_saved", saved=False)

    async def submit(self, body):
        """최종 전송 뒤에는 취소보다 저장 영수증 확인이 우선이다. POST를 반복하지 않는다."""
        self.request_id = body["request_id"]
        self.record("answer-request.json", self.selected(body))
        self.emit("answer_request", request_id=self.request_id, saved=False)
        self.check_cancel()
        self.submitted = True
        task = asyncio.create_task(_call(self.http, "POST", self.base + "/question-runs/" + self.question_run_id + "/answers",
            self.selected(body)))
        try:
            # 호출자가 Task를 취소해도 이미 보낸 저장 요청을 버려 성공/실패를 추측하지 않는다.
            try:
                result = await asyncio.shield(task)
            except asyncio.CancelledError:
                self.cancel_event.set()
                result = await task
        except QuestionClientError as original:
            try:
                result = await _call(self.http, "GET", self.endpoint("/answers/" + self.request_id))
            except QuestionClientError:
                if original.status in {400, 401, 403, 404, 409, 413, 422}:
                    self.submitted = False  # 서버가 이 새 요청을 명시 거부했다.
                    raise original
                raise QuestionClientError("question_answer_unconfirmed") from original
        self.receipt = _known_receipt(result, self.question_run_id, self.request_id, body)
        if self.receipt.get("saved") is False:
            self.submitted = False
            await self.stop(cancelled=False)
        return self.finish_receipt()

    def finish_receipt(self):
        saved = self.receipt.get("saved")
        if saved is True:
            return self.finish("stored", True, warnings=self.receipt.get("cleanup_failures", []),
                reconciliation_required=self.receipt.get("state") != "complete")
        return self.finish("failed" if saved is False else "unconfirmed", saved,
            error="question_answer_rejected" if saved is False else "question_answer_unconfirmed")

    def finish(self, status, saved, *, error=None, **extra):
        value = {"ok": status in {"stored", "prepared", "receipt"} or status == "cancelled" and self.cancellation == "confirmed", "status": status, "saved": saved,
            "question_run_id": self.question_run_id, "run_id": self.run_id, "request_id": self.request_id,
            "receipt": self.receipt, "error": {"code": error} if error else None,
            "work_dir": str(self.directory), "origin": "client_reported", "human_approval": False,
            "semantic_validation": "not_run", "cancellation": self.cancellation, **extra}
        try:
            self.record("result.json", value)
        except OSError:
            # 서버 저장 성공과 로컬 파일 보존 실패를 뒤섞지 않는다.
            value["local_record_error"] = "question_local_record_failed"
        return value

    async def stop(self, *, cancelled):
        if self.state is None or self.submitted:
            return
        try:
            if cancelled:
                if self.state["runtime"]["status"] == "cancelled":
                    self.cancellation = "confirmed"
                    return
                current = await self.command("cancel")
                self.cancellation = "confirmed" if current["runtime"]["status"] == "cancelled" else "unconfirmed"
            elif self.run_id:
                await self.command("progress", {"progress": "failed", "message": "Personal question runner stopped; inspect preserved local draft and receipts."})
        except Exception:
            if cancelled:
                # 외부 취소와의 CAS 충돌이면 같은 실행의 취소 상태만 읽어 확인한다.
                try:
                    current = await self.read()
                    if current["runtime"]["status"] == "cancelled" and current["runtime"]["run_id"] == self.run_id:
                        self.cancellation = "confirmed"
                    else:
                        self.cancellation = "unconfirmed"
                except Exception:
                    self.cancellation = "unconfirmed"

    async def execute(self, *, question_run_id, conversation_id, question_turn_id, expected_conversation_revision,
                      create_request_id, adapter, reclaim, cancel, receipt_request_id):
        # 조회로 알게 된 실행 ID만으로는 다른 기기의 실행을 실패·취소 처리할 수 없다.
        owns_claim = False
        try:
            self.check_cancel()
            access = await _call(self.http, "GET", self.base.split("/api/v1/tenants/")[0] + "/api/v1/access-context")
            if self.tenant not in access.get("memberships", {}):
                raise QuestionClientError("access_denied")
            if question_run_id is None:
                if self.profile is None:
                    conversation = await _call(self.http, "GET", self.base + "/conversations/" + conversation_id)
                    question = next((turn for turn in conversation["record"]["events"]
                        if turn["id"] == question_turn_id and turn["role"] == "user"), None)
                    if question is None:
                        raise QuestionClientError("question_turn_missing")
                    self.profile = _profile(question["basis"]["scope"]["profile"]["profile_id"])
                request_id = create_request_id or uuid4().hex
                body = {"request_id": request_id, "conversation_id": conversation_id, "question_turn_id": question_turn_id,
                    "expected_conversation_revision": expected_conversation_revision}
                self.record("create-request.json", self.selected(body))
                try:
                    made = await _call(self.http, "POST", self.base + "/question-runs", self.selected(body))
                except QuestionClientError as original:
                    try:
                        made = await _call(self.http, "GET", self.base + "/personal-requests/question-runs/" + request_id
                            + ("?" + urlencode({"profile": self.profile}) if self.profile else ""))
                    except QuestionClientError:
                        raise original
                    payload = {key: value for key, value in body.items() if key != "request_id"}
                    if made["record"]["requests"].get(request_id) != canonical_json_hash(payload):
                        raise QuestionClientError("question_creation_mismatch")
                question_run_id = made["record"]["id"]
            self.question_run_id = _identifier(question_run_id)
            self.state = await self.read()
            record = self.state["record"]
            if record["tenant"] != self.tenant or record["user_id"] != access["user_id"]:
                raise QuestionClientError("question_owner_mismatch")
            if receipt_request_id:
                # 과거 실행 관점을 더 이상 사용할 수 없어도 현재 read/소유권으로
                # 영수증을 확인한다. 읽기만 하므로 새 실행 권한으로 승격하지 않는다.
                self.request_id, self.run_id = receipt_request_id, self.state["runtime"]["run_id"]
                self.receipt = _known_receipt(await _call(self.http, "GET", self.endpoint("/answers/" + receipt_request_id)),
                    question_run_id, receipt_request_id)
                return self.finish_receipt()
            frozen_profile = record["data"]["basis"]["scope"]["profile"]["profile_id"]
            if self.profile is not None and self.profile != frozen_profile:
                raise QuestionClientError("question_profile_mismatch")
            self.profile = _profile(frozen_profile)
            self.state = await self.read()  # 최초 기본 관점 대신 고정 관점으로 현재 인가를 재확인한다.
            self.emit("phase", phase="prepared", saved=False)
            # 저장·미확인 영수증을 우선하고, 거절만 있어도 다시 접수하지 않는다.
            requests = self.state["answer_requests"]
            existing = [item for item in requests if item.get("saved") is not False] or requests
            if existing:
                self.receipt = _known_receipt(existing[-1], question_run_id, existing[-1]["request_id"])
                self.request_id = self.receipt["request_id"]
                return self.finish_receipt()
            if cancel:
                self.run_id = self.state["runtime"]["run_id"]
                await self.stop(cancelled=True)
                return self.finish("cancelled" if self.cancellation == "confirmed" else "unconfirmed", False,
                    error=None if self.cancellation == "confirmed" else "question_cancel_unconfirmed")
            if adapter is None:
                return self.finish("prepared", False)
            self.check_cancel()
            self.provider = (await adapter.preflight()).get("provider")
            self.check_cancel()
            claimed = await self.command("claim", {"reclaim": reclaim})
            self.check_active(claimed)
            owns_claim = True
            self.record("claimed.json", claimed)
            self.check_cancel()
            handoff = await _call(self.http, "GET", self.endpoint("/input", query={"run_id": self.run_id}))
            prompt = assemble_question(handoff, self.state["record"])
            self.record("input.json", handoff)
            # 모델 실행 직전 읽은 대화 기준을 저장까지 유지한다. 충돌 때 새 revision만 바꾸지 않는다.
            conversation = await _call(self.http, "GET", self.base + "/conversations/" + record["data"]["conversation_id"]
                + "?" + urlencode({"profile": self.profile}))
            self.record("conversation-basis.json", {"conversation_id": record["data"]["conversation_id"], "revision": conversation["revision"]})
            await self.command("progress", {"progress": "input_ready", "message": "Frozen question input verified on the personal PC."})
            self.emit("phase", phase="input_ready", saved=False)
            self.check_cancel()
            await self.command("progress", {"progress": "answering", "message": "Personal AI is generating an unsaved answer."})
            self.emit("phase", phase="answering", saved=False)
            result, prompt = await self.run_model(adapter, handoff, prompt, access, record)
            # 유효하지 않은 모델 식별자도 원시 출력 그대로 남긴다. 추측 보정/자동 재호출하지 않는다.
            self.record("answer-result.json", result)
            payload = answer_payload(result, handoff=handoff, prompt=prompt)
            self.record("answer-draft.json", payload)
            self.emit("answer_preview", content=payload["content"], saved=False, origin="client_reported")
            self.check_cancel()
            self.check_active(await self.read())
            # 사용권/현재 근거/현재 쓰기 권한을 다시 검사한 뒤 전송한다.
            await self.command("heartbeat")
            self.check_cancel()
            body = {"request_id": uuid4().hex, "run_id": self.run_id, "expected_state_revision": self.state["state_revision"],
                "expected_conversation_revision": conversation["revision"], **payload}
            self.emit("phase", phase="submitting", saved=False)
            outcome = await self.submit(body)
            self.remember_session(result, record["data"], conversation)
            return outcome
        except BaseException as error:
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            code = error.code if isinstance(error, AnalysisClientError) else "question_cancelled" if isinstance(error, asyncio.CancelledError) else "question_execution_failed"
            if self.submitted or receipt_request_id is not None:
                return self.finish("unconfirmed", None, error=code)
            cancelled = code == "question_cancelled"
            if owns_claim:
                await self.stop(cancelled=cancelled)
            return self.finish("cancelled" if cancelled else "failed", False, error=code)


async def run_question(*, base_url, tenant, token, work_dir, question_run_id=None, conversation_id=None,
                       question_turn_id=None, expected_conversation_revision=None, create_request_id=None,
                       adapter=None, profile=None, reclaim=False, cancel=False, receipt_request_id=None,
                       on_event=None, cancel_event=None, http=None, poll_seconds=2, heartbeat_seconds=30,
                       session_dir=None):
    """명시 adapter가 있을 때만 AI를 실행한다. http 주입은 격리 API 검증에 사용한다."""
    base = server_url(base_url)
    if not isinstance(tenant, str) or re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", tenant) is None:
        raise QuestionClientError("invalid_tenant")
    _profile(profile)
    if question_run_id is not None:
        _identifier(question_run_id)
        if any(value is not None for value in (conversation_id, question_turn_id, expected_conversation_revision, create_request_id)):
            raise QuestionClientError("question_input_conflict")
    else:
        _identifier(conversation_id); _identifier(question_turn_id)
        if not isinstance(expected_conversation_revision, str) or re.fullmatch(r"[0-9a-f]{64}", expected_conversation_revision) is None:
            raise QuestionClientError("question_conversation_revision_required")
        if cancel or receipt_request_id:
            raise QuestionClientError("question_run_required")
    for value in (create_request_id, receipt_request_id):
        if value is not None:
            _identifier(value)
    if sum((adapter is not None, cancel, receipt_request_id is not None)) > 1:
        raise QuestionClientError("question_mode_conflict")
    if any(type(value) not in (int, float) or not math.isfinite(value) or value <= 0 for value in (poll_seconds, heartbeat_seconds)) or heartbeat_seconds >= 120:
        raise QuestionClientError("question_interval_invalid")
    root = _private_directory(work_dir)
    directory = root / ("question-" + uuid4().hex)
    private_directory(directory, exist_ok=False)
    write_new(directory / "session.json", canonical_json_bytes({"tenant": tenant, "profile": profile, "question_run_id": question_run_id,
        "automatic_retry": False, "protocol": PROTOCOL}))
    options = dict(base=base, tenant=tenant, directory=directory, profile=profile, on_event=on_event,
        cancel_event=cancel_event, poll_seconds=poll_seconds, heartbeat_seconds=heartbeat_seconds,
        session_root=_private_directory(session_dir) if session_dir is not None else None)
    arguments = dict(question_run_id=question_run_id, conversation_id=conversation_id, question_turn_id=question_turn_id,
        expected_conversation_revision=expected_conversation_revision, create_request_id=create_request_id,
        adapter=adapter, reclaim=reclaim, cancel=cancel, receipt_request_id=receipt_request_id)
    if http is not None:
        return await _QuestionExecution(http, **options).execute(**arguments)
    async with httpx2.AsyncClient(base_url=base + "/", headers={"Authorization": "Bearer " + token},
            timeout=15, trust_env=False, follow_redirects=False) as connection:
        return await _QuestionExecution(connection, **options).execute(**arguments)
