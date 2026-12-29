"""SDK 호출 방어와 역할 묶음 적용. 도구와 저장소 연결은 tenant.py가 맡는다."""

# MCP는 AI 클라이언트가 함수를 도구처럼 호출하는 통신 방식이다.
# 이 파일은 입력 방어와 역할 제한만 맡고, 인증된 사용자/tenant별 입구와 도구 등록은 tenant.py가 맡는다.
# 실제 문서·그래프 저장은 tools/ 어댑터를 거쳐 modules/의 Store가 수행한다.

from mcp.server import MCPServer
from mcp.shared.exceptions import MCPError
from mcp.types import INVALID_PARAMS
from pydantic import ValidationError

from core.mcp.validation import _invalid_argument, validate_raw_arguments, validation_error_message
from core.mcp.guidance import GUIDANCE_TOOL, guidance, valid_tool_arguments, validate_prompt_arguments
from core.mcp import toolsets
from core.mcp.results import _result
from core.mcp.presentation import TOOL_TITLES, without_schema_titles


class WikiMCPServer(MCPServer):
    """SDK의 입력 변환 전에 JSON 타입과 revision 원문을 검사한다."""

    # 시작 시 고정한 역할 묶음. all이면 HTTP 요청의 ?toolset=으로 좁힐 수 있다.
    toolset = toolsets.ALL

    def use_toolset(self, name: str) -> None:
        self.toolset = toolsets.validate(name)
        self.middleware.append(toolsets.ToolsetMiddleware(self))

    def toolset_check(self, name: str, arguments, context):
        """묶음 밖의 기존 도구는 거부하고 읽기 전용 묶음의 wiki_read 기본 보기를 채운다.

        (인자, 오류 결과 또는 None)을 반환한다. 권한 검사를 대신하거나 넓히지 않는다.
        """
        try:
            selected = toolsets.selected(self.toolset, toolsets.context_request(context))
        except toolsets.ToolsetError as error:
            return arguments, _invalid_argument(str(error))
        if selected == toolsets.ALL:
            return arguments, None
        exists = name == "access_context" or self._tool_manager.get_tool(name) is not None
        if exists and name not in toolsets.tool_names(selected):
            return arguments, _invalid_argument(toolsets.blocked_message(selected, name))
        if name == GUIDANCE_TOOL and isinstance(arguments, dict):
            task = arguments.get("task", "catalog")
            known = isinstance(task, str) and task in toolsets.tasks(toolsets.ALL)
            if known and task not in toolsets.tasks(selected):
                return arguments, _invalid_argument(toolsets.blocked_message(selected, f"wiki_guidance task {task}"))
        view = toolsets.TOOLSETS[selected].read_view
        if name == "wiki_read" and isinstance(arguments, dict) and "view" not in arguments:
            # 줄 번호만 준 읽기는 줄 범위 보기로 본다. 그 밖에는 묶음의 기본 보기를 채운다.
            if "start_line" in arguments or "end_line" in arguments:
                arguments = {**arguments, "view": "lines"}
            elif view != "full":
                arguments = {**arguments, "view": view}
        return arguments, None

    async def list_tools(self):
        # 자동 생성된 스키마 title은 정보 없이 분량만 늘리므로 빼고, 사람이 읽을 도구 이름을 붙인다.
        definitions = await super().list_tools()
        for tool in definitions:
            tool.input_schema = without_schema_titles(tool.input_schema)
            tool.title = TOOL_TITLES.get(tool.name, tool.title)
        return definitions

    def argument_validator(self, name: str, arguments: dict):
        """SDK가 도구 실행 전에 쓰는 같은 인자 모델 검사를 돌려준다. 도구가 없으면 None이다."""
        tool = self._tool_manager.get_tool(name)
        if tool is None:
            return None
        return lambda: tool.fn_metadata.validate_arguments(arguments)

    async def call_tool(self, name: str, arguments: dict, context=None):
        # async/await는 다른 요청을 처리할 수 있도록 제어를 양보하는 호출 방식이다.
        arguments, blocked = self.toolset_check(name, arguments, context)
        return blocked if blocked is not None else await self._call_checked(name, arguments, context)

    async def _call_checked(self, name: str, arguments: dict, context):
        """toolset_check를 통과한 호출만 받는다. SDK 변환 전에 원래 JSON 값을 검사하고 실행한다."""
        if name == GUIDANCE_TOOL and not valid_tool_arguments(arguments):
            return _invalid_argument("task must be 'catalog' or a workflow name listed by task=catalog.")
        if name == GUIDANCE_TOOL and arguments.get("task", "catalog") == "catalog":
            selected = toolsets.selected(self.toolset, toolsets.context_request(context))
            if selected != toolsets.ALL:
                # 이 연결에서 실행할 수 있는 업무만 목록에 둔다.
                listed = guidance("catalog")
                allowed = toolsets.tasks(selected)
                return _result({**listed, "toolset": selected,
                                "tasks": [row for row in listed["tasks"] if row["task"] in allowed]})
        error = validate_raw_arguments(name, arguments)
        if error is not None:
            return error
        # SDK의 인자 모델 오류는 비구조화 원문(입력 값 포함)으로 나가므로 같은 검사를 먼저 해
        # {ok:false, error} 형식으로 돌려준다. 받아들이는 입력 범위는 SDK와 같다.
        validate = self.argument_validator(name, arguments) if isinstance(arguments, dict) else None
        if validate is not None:
            try:
                validate()
            except ValidationError as error:
                return _invalid_argument(validation_error_message(error))
            except Exception:
                pass  # 사용자 지정 검사기의 예외는 기존처럼 SDK가 처리한다.
        return await super().call_tool(name, arguments, context)

    async def get_prompt(self, name, arguments=None, context=None):
        try:
            validate_prompt_arguments(name, arguments)
            selected = toolsets.selected(self.toolset, toolsets.context_request(context))
        except ValueError as error:
            raise MCPError(INVALID_PARAMS, str(error)) from error
        if selected != toolsets.ALL and name not in {"wiki_" + task for task in toolsets.tasks(selected)}:
            raise MCPError(INVALID_PARAMS, toolsets.blocked_message(selected, name))
        return await super().get_prompt(name, arguments, context)
