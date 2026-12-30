"""Codex를 한 번 실행하고 구조화 결과와 로컬 실행 근거를 보존한다.

읽는 순서: CodexAdapter.run → _execute → _events. 답을 쓰는 동안 보여 주는 질문은 _execute 대신
codex_app_server.execute를 거친다.
이 파일은 서버 토큰을 받지 않고 위키/그래프를 저장하지도 않는다. 부모 흐름이
검증한 입력을 prompt로 주고, 반환한 value를 기존 서버 저장 도구에 제출한다.
"""

import asyncio
from copy import deepcopy
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time
from uuid import UUID

from jsonschema import Draft202012Validator

from core.common.json_codec import canonical_json_bytes
from core.runtime.client_platform import (private_directory, write_new, read_private, is_windows,
    ClientPlatformError, platform_error_code)
from core.runtime.client_process import cli_command, stop_windows, start_owned_process
from .contracts import (
    AIAdapterError, CODEX_EVENTS, MAX_EVENTS, MAX_PROMPT_BYTES, MAX_RESULT_BYTES, MAX_SCHEMA_BYTES, MAX_TRACE_BYTES,
    raise_recorded,
)


# 로그인에 필요한 기존 HOME/CODEX_HOME은 전달하지만 서버 토큰/API 키/디버그 환경은 넘기지 않는다.
_ENVIRONMENT = ("SYSTEMROOT", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE",
                "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "PATH", "HOME", "CODEX_HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE")
_DISABLED = ("apps", "plugins", "shell_tool", "multi_agent", "memories", "hooks", "computer_use",
             "browser_use", "image_generation", "goals", "sleep_tool", "skill_search", "view_image")
_REQUIRED_FLAGS = ("--ephemeral", "--ignore-user-config", "--output-schema", "--output-last-message", "--json",
                   "--sandbox", "--skip-git-repo-check", "--disable", "--enable")


# 제공자 한 그림 한도(5 MB)보다 작게 둔다. 그림 수 한도는 호출하는 쪽(page_images)이 정한다.
MAX_IMAGE_FILE_BYTES = 4 * 1024 * 1024
MAX_IMAGE_FILES = 100
# Codex CLI는 한 번의 입력 문자 수(유니코드 문자)를 이 값까지만 받는다. 넘으면 호출 직후
# input_too_large로 끝나 로그인 문제처럼 보였으므로, 실행 전에 크기 한도로 구분한다.
MAX_INPUT_CHARS = 1_048_576


def new_directory(directory):
    """실행 기록을 담을 빈 비공개 폴더를 만든다. 링크를 따라간 위치에는 쓰지 않는다."""
    directory = Path(directory).absolute()
    if any(path.is_symlink() for path in (directory, *directory.parents)):
        raise AIAdapterError("ai_unsafe_directory")
    private_directory(directory, exist_ok=False)
    return directory


def valid_session(session_id):
    try:
        return None if session_id is None else str(UUID(session_id))
    except (ValueError, TypeError, AttributeError) as error:
        raise AIAdapterError("ai_invalid_session") from error


def write_inputs(directory, prompt, original_schema, schema):
    write_new(directory / "prompt.txt", prompt)
    write_new(directory / "source-schema.json", original_schema)
    write_new(directory / "schema.json", schema)


def execution_record(provider, version, model, *, prompt, original_schema, schema, images):
    """두 CLI가 똑같이 남기는 실행 기록의 첫 값. 끝까지 성공해야 status가 completed로 바뀐다."""
    record = {"provider": provider, "cli_version": version, "requested_model": model,
        "model_selection": "explicit" if model is not None else "provider_default",
        "reported_model": None, "evidence_kind": "client_observed", "semantic_validation": "not_run",
        "prompt_sha256": sha256(prompt).hexdigest(), "schema_sha256": sha256(schema).hexdigest(),
        "input_schema_sha256": sha256(original_schema).hexdigest(), "status": "failed"}
    if images:
        record["input_images"] = [{key: item[key] for key in ("media_type", "sha256", "bytes")} for item in images]
    return record


def check_result(value, schema, effective_schema, *, same):
    """원본 규약과 CLI용 형식을 모두 만족하는 결과만 받는다. 두 형식의 저장 바이트가 같으면 한 번만 검사한다."""
    schemas = (schema,) if same else (schema, effective_schema)
    if not isinstance(value, dict) or any(
            next(Draft202012Validator(schema).iter_errors(value), None) is not None for schema in schemas):
        raise AIAdapterError("ai_invalid_result")


def read_images(paths):
    """첨부할 그림(PNG·JPEG)을 비공개 파일에서 읽어 형식·hash를 확인한다. 없으면 빈 목록이다."""
    if paths is None:
        return []
    if not isinstance(paths, (list, tuple)) or len(paths) > MAX_IMAGE_FILES:
        raise AIAdapterError("ai_invalid_input")
    items = []
    for value in paths:
        path = Path(value).absolute()
        try:
            raw = read_private(path, MAX_IMAGE_FILE_BYTES)
        except ClientPlatformError as error:
            raise AIAdapterError("ai_input_limit" if str(error) == "file_limit" else "ai_invalid_input") from None
        except OSError as error:
            raise AIAdapterError("ai_invalid_input") from error
        media = ("image/png" if raw.startswith(b"\x89PNG\r\n\x1a\n") else
                 "image/jpeg" if raw.startswith(b"\xff\xd8\xff") else None)
        if media is None:
            raise AIAdapterError("ai_invalid_input")
        items.append({"path": path, "raw": raw, "media_type": media, "sha256": sha256(raw).hexdigest(),
                      "bytes": len(raw)})
    return items


def _strict_schema(schema):
    # Codex의 구조화 출력은 객체의 모든 키가 명시된 형태를 사용한다.
    # 원본 규약은 수정하지 않고 CLI에 전달할 복사본만 더 엄격하게 만든다.
    value = deepcopy(schema)

    def object_branch(item, seen=()):
        if not isinstance(item, dict):
            return False
        if item.get("type") == "object":
            return True
        reference = item.get("$ref")
        if isinstance(reference, str) and reference.startswith("#/") and reference not in seen:
            target = value
            try:
                for part in reference[2:].split("/"):
                    target = target[part.replace("~1", "/").replace("~0", "~")]
            except (KeyError, TypeError):
                return False
            return object_branch(target, (*seen, reference))
        return False

    def visit(item):
        if isinstance(item, dict):
            item.pop("default", None)
            if item.get("type") == "array":
                # 엄격 구조화 출력은 uniqueItems를 거부한다(구간 분석의 unresolved_concerns).
                # 중복 금지는 원본 규약 검증에서 그대로 확인한다.
                item.pop("uniqueItems", None)
            # Published v1/v2 diagnostics is type=object + anyOf object refs.
            # The provider requires properties on every explicit object node.
            # Drop only this redundant type; adding empty properties would forbid
            # all report keys. Unknown/non-object branches retain the restriction.
            branches = item.get("anyOf")
            if (item.get("type") == "object" and "properties" not in item
                    and isinstance(branches, list) and branches
                    and all(object_branch(branch) for branch in branches)):
                del item["type"]
            if item.get("type") == "object" and isinstance(item.get("properties"), dict):
                item["required"] = list(item["properties"])
                item["additionalProperties"] = False
            for child in item.values():
                visit(child)
        elif isinstance(item, list):
            for child in item:
                visit(child)

    visit(value)
    return value


async def _signal_group(process, number):
    """이번 실행의 그룹에 신호를 보낸다. macOS는 끝나는 중인 프로세스만 남은 그룹에 잠깐 EPERM을 준다.

    그대로 올리면 취소가 다른 오류로 바뀌어 호출자가 다음 AI 호출을 시작한다. 그룹이 사라질 때까지 다시 보내고,
    계속 거부되면 자식이 남았을 수 있으므로 오류로 알린다."""
    for remaining in range(100, -1, -1):
        try:
            os.killpg(process.pid, number)
            return
        except ProcessLookupError:
            return
        except PermissionError:
            if sys.platform != "darwin" or not remaining:
                raise
        await asyncio.sleep(0.01)


async def _stop(process):
    if is_windows():
        await stop_windows(process)
        return
    # 새 프로세스 그룹으로 시작했으므로 이번 실행의 자식만 종료한다. 다른 Codex는 건드리지 않는다.
    await _signal_group(process, signal.SIGTERM)
    try:
        await asyncio.wait_for(process.wait(), 2)
    except TimeoutError:
        await _signal_group(process, signal.SIGKILL)
        await process.wait()
    # 부모 CLI가 먼저 종료돼도 같은 그룹의 도구 프로세스가 남지 않게 마지막으로 회수한다.
    await _signal_group(process, signal.SIGKILL)


async def _cleanup(process, tasks):
    await _stop(process)
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def _execute(arguments, *, directory, environment, prompt=b"", timeout=15, result_path=None,
                   on_event=None, event_parser=None):
    # create_subprocess_exec는 인자 목록을 그대로 실행한다. 셸 문자열을 조합하지 않는다.
    process = await start_owned_process(arguments, cwd=directory, env=environment,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    job = getattr(process, "_wiki_job", None)
    remaining = [MAX_TRACE_BYTES]

    async def read(stream, *, events=False):
        value, pending = bytearray(), bytearray()
        count = 0
        while block := await stream.read(65536):
            remaining[0] -= len(block)
            if remaining[0] < 0:
                raise AIAdapterError("ai_output_limit")
            value.extend(block)
            if events and on_event is not None:
                pending.extend(block)
                while b"\n" in pending:
                    line, _, pending = pending.partition(b"\n")
                    count += 1
                    if count > MAX_EVENTS:
                        raise AIAdapterError("ai_output_limit")
                    (event_parser or _preview_event)(line, on_event)
        if events and pending and on_event is not None:
            count += 1
            if count > MAX_EVENTS:
                raise AIAdapterError("ai_output_limit")
            (event_parser or _preview_event)(pending, on_event)
        return bytes(value)

    async def feed():
        try:
            process.stdin.write((b"\0" if is_windows() else b"") + prompt)
            await process.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            process.stdin.close()

    async def watch_result():
        while process.returncode is None:
            if result_path is not None and result_path.exists():
                info = result_path.stat(follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_RESULT_BYTES:
                    raise AIAdapterError("ai_output_limit")
            await asyncio.sleep(0.05)

    tasks = [asyncio.create_task(read(process.stdout, events=True)), asyncio.create_task(read(process.stderr)),
             asyncio.create_task(feed()), asyncio.create_task(process.wait()), asyncio.create_task(watch_result())]
    try:
        results = await asyncio.wait_for(asyncio.gather(*tasks), timeout)
        return process.returncode, results[0], results[1]
    except BaseException:
        # asyncio 취소도 예외다. 종료/회수를 마치기 전에 호출자에게 제어를 돌려주지 않는다.
        cleanup = asyncio.create_task(_cleanup(process, tasks))
        cancelled = await finish_cleanup(cleanup)
        cleanup.result()
        if cancelled is not None:
            # 다른 오류를 정리하던 중 받은 취소를 삼키면 호출자가 다음 AI 호출을 이어서 시작한다.
            raise cancelled
        raise
    finally:
        if job is not None:
            job.close()


async def finish_cleanup(cleanup):
    """정리를 끝까지 기다리고 그동안 받은 마지막 취소를 돌려준다.

    취소·시간 초과를 삼키면 다음 세션이 새 AI 턴을 시작하므로 호출한 쪽이 정리 뒤에 다시 던진다.
    """
    cancelled = None
    while not cleanup.done():
        try:
            await asyncio.shield(cleanup)
        except asyncio.CancelledError as error:
            cancelled = error
    return cancelled


def _preview_event(line, callback):
    """생성 중 공개 답변만 전달한다. reasoning/error/원시 이벤트는 내보내지 않는다."""
    if not line.strip():
        return
    try:
        event = json.loads(line)
        item = event.get("item")
        if (event.get("type") in {"item.updated", "item.completed"} and isinstance(item, dict)
                and item.get("type") == "agent_message" and isinstance(item.get("text"), str)):
            callback({"type": "agent_message", "kind": "public_text", "text": item["text"], "event": event["type"],
                      "item_id": item.get("id") if isinstance(item.get("id"), str) else None})
    except (ValueError, UnicodeError, AttributeError):
        raise AIAdapterError("ai_invalid_events") from None


def _tool_label(item_type, item):
    """막은 도구의 종류와 이름만 남긴다. 도구에 넘긴 값은 원문이 섞일 수 있어 남기지 않는다."""
    names = [item.get(key) for key in ("tool", "name", "tool_name")] if isinstance(item, dict) else []
    name = next((value for value in names if isinstance(value, str)
                 and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,63}", value)), None)
    return "item:" + (item_type or "unknown") + (":" + name if name else "")


def _web_search_queries(value):
    """실제 도구 입력의 단일·복수 검색어를 자르지 않고 모으며 미관측 입력을 구분한다."""
    if not isinstance(value, dict):
        return [], False
    queries, complete = [], True
    for key in ("query", "queries"):
        entry = value.get(key)
        if entry is None:
            continue
        entries = [entry] if key == "query" else entry
        if not isinstance(entries, list) or not entries:
            complete = False
            continue
        for query in entries:
            if not isinstance(query, str) or not query.strip():
                complete = False
            elif query.strip() not in queries:
                queries.append(query.strip())
    return queries, complete and bool(queries)


def _events(raw, trace, *, web_search=False):
    completed, reported_model = False, None
    try:
        lines = raw.decode("utf-8").splitlines()
        if len(lines) > MAX_EVENTS:
            raise AIAdapterError("ai_output_limit")
        for line in lines:
            if not line.strip():
                continue
            event = json.loads(line)
            kind = event["type"]
            if kind not in CODEX_EVENTS:
                raise AIAdapterError("ai_invalid_events")
            item = event.get("item")
            item_type = item.get("type") if isinstance(item, dict) else None
            # 오류 본문은 남기지 않지만 짧은 ASCII 타입 이름은 남겨 실패와 도구 호출을 구분한다.
            safe_type = item_type if isinstance(item_type, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", item_type) else None
            trace.append({"type": kind, "item_type": safe_type})
            if kind == "thread.started" and event.get("thread_id") is not None:
                trace[-1]["session_id"] = str(UUID(event["thread_id"]))
            if kind == "turn.completed":
                from .observations import reported_usage
                usage = reported_usage(event.get("usage"))
                if usage is not None:
                    trace[-1]["token_usage"] = usage
            if (kind == "error" and isinstance(event.get("message"), str)
                    and event["message"].startswith("Reconnecting...")):
                # CLI가 스스로 다시 시도한다는 안내다. 끝내 실패하면 turn.failed가 따로 온다.
                completed, trace[-1]["will_retry"] = False, True
                continue
            if kind in {"error", "turn.failed"} or (kind.startswith("item.") and item_type == "error"):
                from .codex_diagnostics import failure_code
                raise AIAdapterError(failure_code(item if kind.startswith("item.") else event.get("error", event)))
            allowed_items = {"reasoning", "agent_message"} | ({"web_search"} if web_search else set())
            if kind.startswith("item.") and item_type not in allowed_items:
                raise AIAdapterError("ai_unexpected_tool_activity", event=_tool_label(safe_type, item))
            if kind == "item.completed" and item_type == "web_search":
                if item.get("status") in {"failed", "cancelled"}:
                    raise AIAdapterError("ai_web_search_failed")
                trace[-1]["web_search_completed"] = True
                action = item.get("action", item)
                queries, known = _web_search_queries(action if not isinstance(action, dict)
                    or action.get("type") in {None, "search", "web_search"} else None)
                trace[-1].update(web_search_queries=queries, web_search_queries_complete=known)
            if kind == "turn.started":
                completed = False
            if kind == "turn.completed":
                completed = True
            if isinstance(event.get("model"), str):
                reported_model = event["model"][:200]
        if not completed:
            raise AIAdapterError("ai_incomplete_turn")
        return trace, reported_model
    except (ValueError, TypeError, KeyError, AttributeError, UnicodeError) as error:
        raise AIAdapterError("ai_invalid_events") from error


def _object(pairs):
    # JSON의 같은 키가 두 번 나오면 뒤 값으로 덮어 해석하지 않고 원래 결과를 거부한다.
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("Duplicate result key")
        value[key] = item
    return value


class CodexAdapter:
    """로그인된 개인 Codex CLI를 호출한다. session_id를 받은 호출만 그 세션을 이어 쓰고 나머지는 새 세션이다."""
    # 한 번에 넘길 수 있는 입력 문자 수. 넘는 추출은 분석 흐름이 구간 분할로 보낸다.
    max_input_chars = MAX_INPUT_CHARS

    def __init__(self, cli="codex", model=None, timeout_seconds=900, on_event=None, *, compact_extraction=False):
        # self는 이번 어댑터 객체다. 모델 이름은 사용자가 지정할 때만 전달한다.
        # timeout_seconds가 None이면 끝나거나 취소할 때까지 기다린다(D-238).
        if (type(compact_extraction) is not bool or not isinstance(cli, str) or not cli
                or model is not None and (not isinstance(model, str) or not model)
                or timeout_seconds is not None and (type(timeout_seconds) not in (int, float)
                    or not math.isfinite(timeout_seconds) or timeout_seconds <= 0)):
            raise AIAdapterError("ai_invalid_configuration")
        self.cli, self.model, self.timeout_seconds = cli, model, timeout_seconds
        self._capabilities = None
        self.on_event = on_event
        self.compact_extraction = compact_extraction
        self.persist_session = False
        # 켜 두면 답변 단계의 대화를 닫지 않고 다음 단계가 이어 쓴다. 다 쓰면 close_thread로 닫는다.
        self.keep_thread, self._thread = False, None
        self.session_id = None
        self._session_usage = {}
        self._question_profile_checked = False

    async def _check(self, environment):
        return await self._check_cli_capabilities(environment, command=cli_command, execute=_execute,
            help_arguments=("exec", "--help"), required_flags=_REQUIRED_FLAGS)

    async def _check_cli_capabilities(self, environment, *, command, execute, help_arguments, required_flags):
        """제공자별 실행 경계를 유지하며 경로를 재확인하고 성공한 지원 옵션 검사만 보관한다."""
        try:
            executable = command(self.cli)
        except ClientPlatformError as error:
            raise AIAdapterError(str(error)) from None
        if self._capabilities is None:
            for arguments in (("--version",), help_arguments):
                code, output, _ = await execute([*executable, *arguments], directory=None, environment=environment)
                if code != 0:
                    raise AIAdapterError("ai_cli_unavailable")
                if arguments[0] == "--version":
                    version = output.decode("utf-8").strip()[:200]
                elif not all(flag in output.decode("utf-8") for flag in required_flags):
                    raise AIAdapterError("ai_cli_incompatible")
            self._capabilities = executable, version
        return self._capabilities

    async def preflight(self):
        """작업 claim 전에 실행 파일·지원 옵션만 확인한다. AI 호출이나 자동 로그인은 하지 않는다."""
        environment = {name: os.environ[name] for name in _ENVIRONMENT if name in os.environ}
        try:
            executable, version = await self._check(environment)
            if self.compact_extraction:
                await self._check_profile_feature(executable, environment)
        except ImportError as error:
            raise AIAdapterError("ai_windows_dependency_missing") from error
        except (OSError, TimeoutError) as error:
            # 앱의 실행 준비 실패는 CLI 설치 문제로 바꾸지 않고 고정 코드를 유지한다.
            raise AIAdapterError(platform_error_code(error) or "ai_cli_unavailable") from error
        info = {"provider": "codex", "cli_version": version, "requested_model": self.model,
                "capabilities_checked": True, "login_checked": False}
        if self.compact_extraction:
            from .extraction_profile import configuration
            info["extraction_profile"] = configuration()
        return info

    async def _check_profile_feature(self, executable, environment):
        """스킬 설명 생략 기능을 읽기 전용으로 확인하고 성공한 확인만 재사용한다."""
        if self._question_profile_checked:
            return
        from .question_profile import FEATURE
        try:
            code, output, _ = await _execute([*executable, "features", "list"],
                                            directory=None, environment=environment)
        except (OSError, TimeoutError) as error:
            # 앱의 실행 준비 실패는 CLI 설치 문제로 바꾸지 않고 고정 코드를 유지한다.
            raise AIAdapterError(platform_error_code(error) or "ai_cli_unavailable") from error
        try:
            supported = any(len(parts := line.split()) >= 3 and parts[0] == FEATURE
                            and parts[-1] in {"true", "false"}
                            for line in output.decode("utf-8").splitlines())
        except UnicodeError as error:
            raise AIAdapterError("ai_cli_incompatible") from error
        if code != 0 or not supported:
            raise AIAdapterError("ai_cli_incompatible")
        self._question_profile_checked = True

    supports_images = True
    _image_help = ("exec", "--help")
    _image_flag = b"--image"

    async def _image_help_output(self, arguments):
        return await _execute(arguments, directory=None,
                              environment={name: os.environ[name] for name in _ENVIRONMENT if name in os.environ})

    async def image_input_available(self):
        """설치된 CLI가 그림 첨부를 받는지 도움말로만 확인한다. 확인하지 못하면 예외 대신 False다(D-169)."""
        if getattr(self, "_image_input", None) is None:
            try:
                await self.preflight()
                executable, _ = self._capabilities
                code, output, _ = await self._image_help_output([*executable, *self._image_help])
                self._image_input = code == 0 and self._image_flag in output
            except (AIAdapterError, OSError, TimeoutError):
                self._image_input = False
        return self._image_input

    def _check_options(self, prompt, schema, output_schema, session_id, *, web_search, question_profile,
                       template_profile, stream_answer, images, extraction_profile):
        """함께 쓸 수 없는 선택이면 실행 전에 거부한다."""
        if (not isinstance(prompt, str) or not isinstance(schema, dict)
                or output_schema is not None and not isinstance(output_schema, dict)
                or type(web_search) is not bool or web_search and (session_id is not None or self.persist_session)
                or type(question_profile) is not bool
                or type(extraction_profile) is not bool
                or extraction_profile and (question_profile or web_search or session_id is not None)
                or type(template_profile) is not bool or template_profile and not question_profile
                or type(stream_answer) is not bool or stream_answer and (not question_profile or template_profile)
                or question_profile and (self.persist_session or session_id is not None or web_search)
                or images is not None and (session_id is not None or web_search or question_profile)):
            raise AIAdapterError("ai_invalid_input")

    def _base_arguments(self, executable, directory, result_path, *, images, session_id, web_search):
        arguments = [*executable, "exec"]
        for item in images:
            # 그림은 CLI가 첫 메시지에 붙인다. 모델의 그림 보기 도구(view_image)는 계속 끈다(D-169).
            arguments.extend(["--image", str(item["path"])])
        arguments.extend(["--sandbox", "read-only", "-C", str(directory)])
        if session_id is not None:
            arguments.extend(["resume", session_id])
        if not self.persist_session and session_id is None:
            arguments.append("--ephemeral")
        arguments.extend(["--ignore-user-config", "--skip-git-repo-check", "--json",
            "--output-schema", str(directory / "schema.json"),
            "--output-last-message", str(result_path)])
        # 설치된 CLI는 개발 중 기능의 안내도 error 항목으로 보낼 수 있다. 설정 파일을
        # 바꾸지 않고 이번 실행의 안내만 숨기며, 실제 error 이벤트는 계속 실패로 처리한다.
        for setting in ("project_doc_max_bytes=0", 'web_search="live"' if web_search else 'web_search="disabled"', "agents.enabled=false",
                        "suppress_unstable_features_warning=true"):
            arguments.extend(["-c", setting])
        for feature in _DISABLED:
            arguments.extend(["--disable", feature])
        return [*arguments, "--enable", "skip_host_skill_discovery"]

    @staticmethod
    def _profile(directory, *, extraction):
        """질문·추출 전용 짧은 지침을 켜는 인자와 그 기록. 지침 파일은 실행 폴더에 남긴다."""
        if extraction:
            from . import extraction_profile as profile
        else:
            from . import question_profile as profile
        instructions = profile.INSTRUCTIONS.encode("utf-8")
        path = directory / profile.FILENAME
        write_new(path, instructions)
        switched_off = profile.SETTINGS if extraction else profile.QUESTION_SETTINGS
        settings = {"model_instructions_file": str(path), **dict.fromkeys(switched_off, False)}
        arguments = ["-c", "model_instructions_file=" + json.dumps(str(path)), "--enable", profile.FEATURE]
        for setting in switched_off:
            arguments.extend(["-c", setting + "=false"])
        effort = None if extraction else profile.question_effort()
        if effort is not None:
            # 앱에서 고른 생각 깊이를 질문 답변에만 요청한다(D-186). 고르지 않았으면 도구 기본값을 둔다.
            arguments.extend(["-c", "model_reasoning_effort=" + json.dumps(effort)])
            settings["model_reasoning_effort"] = effort
        return arguments, {"version": profile.VERSION, "instructions_file": profile.FILENAME,
            "instructions_sha256": sha256(instructions).hexdigest(), "settings": settings,
            "enabled_features": [profile.FEATURE], "feature_support_checked": False}

    async def run(self, *, prompt, schema, directory, output_schema=None, on_event=None, session_id=None,
                  web_search=False, question_profile=False, template_profile=False, stream_answer=False, images=None,
                  extraction_profile=False, continuation=None, effort=None):
        """전체 prompt/schema로 한 번 실행해 {'value': 결과 dict, 'execution': 관측 기록}을 반환한다.

        effort는 app-server로 답하는 질문의 생각 깊이다. 앞 단계의 대화가 열려 있으면 prompt 대신 새로 알릴 내용인 continuation만 그 대화에 보낸다.
        """
        thread, self._thread = self._thread, None
        if thread is not None and (continuation is None or not question_profile):
            await thread.close()
            thread = None
        try:
            return await self._run(prompt=prompt if thread is None else continuation, schema=schema, directory=directory,
                output_schema=output_schema, on_event=on_event, session_id=session_id, web_search=web_search,
                question_profile=question_profile, template_profile=template_profile,
                stream_answer=stream_answer or thread is not None, images=images,
                extraction_profile=extraction_profile, thread=thread, effort=effort)
        except BaseException:
            if thread is not None:
                await thread.close()
            raise

    async def close_thread(self):
        thread, self._thread = self._thread, None
        if thread is not None:
            await thread.close()

    async def _run(self, *, prompt, schema, directory, output_schema, on_event, session_id, web_search, question_profile,
                   template_profile, stream_answer, images, extraction_profile, thread, effort):
        self._check_options(prompt, schema, output_schema, session_id, web_search=web_search,
            question_profile=question_profile, template_profile=template_profile, stream_answer=stream_answer,
            images=images, extraction_profile=extraction_profile)
        attached = read_images(images)
        if any("," in str(item["path"]) for item in attached):
            # --image 값은 쉼표로 나뉜다. 경로를 잘못 나눠 다른 파일을 붙이지 않도록 거부한다.
            raise AIAdapterError("ai_unsafe_directory")
        prompt_bytes = prompt.encode("utf-8")
        original_schema = canonical_json_bytes(schema)
        # schema는 원본 규약, output_schema는 CLI가 출력할 수 있게 조립한 별도 형식이다.
        # 실제 결과는 양쪽을 모두 만족해야 하므로 원본을 CLI 형식으로 덮어쓰지 않는다.
        effective_schema = _strict_schema(schema if output_schema is None else output_schema)
        schema_bytes = canonical_json_bytes(effective_schema)
        if (len(prompt_bytes) > MAX_PROMPT_BYTES or len(prompt) + is_windows() > MAX_INPUT_CHARS
                or max(len(schema_bytes), len(original_schema)) > MAX_SCHEMA_BYTES):
            raise AIAdapterError("ai_input_limit")
        environment = {name: os.environ[name] for name in _ENVIRONMENT if name in os.environ}
        await self.preflight()
        executable, version = self._capabilities
        session_id = valid_session(session_id)
        directory = new_directory(directory)
        write_inputs(directory, prompt_bytes, original_schema, schema_bytes)
        result_path = directory / "result.json"
        options = []
        metadata = execution_record("codex", version, self.model, prompt=prompt_bytes,
                                    original_schema=original_schema, schema=schema_bytes, images=attached)
        profile_record = None
        if question_profile or extraction_profile:
            added, profile_record = self._profile(directory, extraction=extraction_profile)
            options.extend(added)
            metadata["extraction_profile" if extraction_profile else "question_profile"] = profile_record
        if self.model is not None:
            options.extend(["--model", self.model])
        if template_profile:
            from .question_profile import TEMPLATE_VERSION, TEMPLATE_SETTINGS
            for key, value in TEMPLATE_SETTINGS.items():
                options.extend(["-c", key + "=" + json.dumps(value)])
            metadata["template_profile"] = {"version": TEMPLATE_VERSION, "settings": dict(TEMPLATE_SETTINGS),
                                             "provider_effective_settings": "not_reported"}
        if stream_answer:
            from .question_profile import CODEX_ANSWER_EFFORT, question_effort
            effort = effort or question_effort(CODEX_ANSWER_EFFORT)
            metadata["answer_stream"] = {"transport": "app-server", "config_verified": False}
            metadata["requested_effort"] = effort
        callback = on_event if on_event is not None else self.on_event
        started = time.monotonic()
        output = stderr = None
        try:
            if profile_record is not None:
                await self._check_profile_feature(executable, environment)
                profile_record["feature_support_checked"] = True
            if attached and not await self.image_input_available():
                raise AIAdapterError("ai_cli_incompatible")
            if stream_answer:
                from .codex_app_server import execute
                output, streamed, self._thread = await execute(executable, directory=directory, environment=environment,
                    prompt=prompt, schema=effective_schema, model=self.model, timeout=self.timeout_seconds,
                    on_event=callback, effort=effort, session=thread, keep=self.keep_thread)
                code, stderr = 0, b""
                metadata.update(answer_stream=streamed, returncode=code,
                    normalized_events_sha256=sha256(output).hexdigest(),
                    stdout_sha256=streamed.get("raw_stdout_sha256"), stderr_sha256=streamed.get("raw_stderr_sha256"))
            else:
                arguments = [*self._base_arguments(executable, directory, result_path, images=attached,
                    session_id=session_id, web_search=web_search), *options, "-"]
                code, output, stderr = await _execute(arguments, directory=directory, environment=environment,
                    prompt=prompt_bytes, timeout=self.timeout_seconds, result_path=result_path, on_event=callback)
                metadata.update(returncode=code, stdout_sha256=sha256(output).hexdigest(),
                                stderr_sha256=sha256(stderr).hexdigest())
            if code != 0:
                # 로그인은 사용자가 별도로 수행한다. 여기서 자격 증명을 읽거나 자동 로그인하지 않는다.
                from .codex_diagnostics import exit_failure_code
                raise AIAdapterError(exit_failure_code(output))
            trace = []
            try:
                _, metadata["reported_model"] = _events(output, trace, web_search=web_search)
                self._record_trace(metadata, trace, session_id=session_id, web_search=web_search)
            finally:
                write_new(directory / "trace.jsonl", b"".join(canonical_json_bytes(event) for event in trace))
            raw = _read_result(result_path)
            value = json.loads(raw.decode("utf-8"), object_pairs_hook=_object,
                               parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            check_result(value, schema, effective_schema, same=schema_bytes == original_schema)
            metadata.update(status="completed", output_sha256=sha256(raw).hexdigest())
            return {"value": value, "execution": metadata}
        except (Exception, asyncio.CancelledError) as error:
            raise_recorded(metadata, error)
        finally:
            if output is not None and metadata["status"] != "completed":
                self._record_failure(metadata, output, stderr or b"", session_id)
            metadata["duration_seconds"] = round(time.monotonic() - started, 3)
            write_new(directory / "execution.json", canonical_json_bytes(metadata))

    def _record_trace(self, metadata, trace, *, session_id, web_search):
        """CLI가 보고한 웹 검색·대화 세션·사용량을 실행 기록에 옮긴다."""
        if web_search:
            searches = [event for event in trace if event.get("web_search_completed")]
            metadata["web_search_completed"] = len(searches)
            metadata["web_search_queries"] = list(dict.fromkeys(
                query for event in searches for query in event["web_search_queries"]))
            metadata["web_search_queries_complete"] = bool(searches) and all(
                event["web_search_queries_complete"] for event in searches)
            if not searches:
                raise AIAdapterError("ai_web_search_not_used")
        reports = [event["token_usage"] for event in trace if "token_usage" in event]
        if not self.persist_session and session_id is None:
            metadata["token_usage"] = {"origin": "provider_reported", "reports": reports} if reports else None
            return
        observed = {event["session_id"] for event in trace if "session_id" in event}
        if len(observed) != 1 or session_id is not None and session_id not in observed:
            raise AIAdapterError("ai_session_mismatch")
        self.session_id = next(iter(observed))
        # exec는 대화 누적 사용량을 보고하므로 재개 호출을 합산할 때 앞 턴을 중복 계산하지 않는다.
        current = reports[-1]["tokens"] if reports else None
        previous = self._session_usage.get(self.session_id)
        spent = current if session_id is None else None
        if current is not None and previous is not None and all(
                key in previous and count >= previous[key] for key, count in current.items()):
            spent = {key: count - previous[key] for key, count in current.items()}
        metadata.update(session_id=self.session_id, session_persisted=True, provider_session_usage=current,
            token_usage=None if spent is None else {"origin": "provider_reported", "tokens": spent,
                "calculation": "session_total_difference" if session_id else "initial_session_total"})
        if current is not None:
            self._session_usage[self.session_id] = current

    def _record_failure(self, metadata, output, stderr, session_id):
        from .codex_diagnostics import failure_observation
        observation = failure_observation(output, stderr)
        metadata["failure_observation"] = observation
        # Resumed CLI usage is cumulative; do not present it as this
        # failed invocation's incremental consumption.
        if not self.persist_session and session_id is None and observation["usage_reports"]:
            metadata["token_usage"] = {"origin": "provider_reported", "reports": [
                {"origin": "provider_reported", "tokens": row["tokens"]} for row in observation["usage_reports"]]}


def _read_result(path):
    if is_windows():
        raw = read_private(path, MAX_RESULT_BYTES)
    else:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise AIAdapterError("ai_invalid_result")
            raw = stream.read(MAX_RESULT_BYTES + 1)
    if len(raw) > MAX_RESULT_BYTES:
        raise AIAdapterError("ai_output_limit")
    return raw
