"""반복 표시(`{%tr for … %}`)가 있는 Word 양식을 docxtpl로 채운다.

표시가 없는 양식은 render.py의 기존 경로를 그대로 쓴다. 답변 형식도 같은 `{id, text}`이며
반복 표 하나를 Markdown 표 한 칸으로 받는다. 양식은 신뢰하지 않으므로 이름·반복·조건만 허용하고
필터·함수·계산은 거부한다. 바뀐 Word XML만 돌려주어 다른 ZIP 항목은 원본 바이트로 남긴다.
"""

from dataclasses import dataclass, field
from html import unescape
from io import BytesIO
import re
from types import SimpleNamespace
from typing import Any

PARTS = re.compile(r"word/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml")
MARKER = re.compile(r"\{%(?:tr|p) ")
# 작성 안내와 화면이 같은 글자로 반복 표를 알아본다. question_template_writer·templateSnapshot.ts와 함께 바꾼다.
TABLE_LOCATION = "반복 표"
CHOICE_LOCATION = "조건 · "
EMPTY_TABLE = "(없음)"
LOOP_VALUES = {"index", "first", "last", "length"}


class TaggedTemplateError(ValueError):
    """사용자에게 보여 줄 수 있는 설명만 담는다."""


@dataclass
class TagField:
    id: str
    name: str
    kind: str  # text | choice | table
    text: str
    location: str
    columns: list[str] = field(default_factory=list)


def _text(raw: bytes) -> str:
    return unescape(re.sub(r"<[^>]+>", "", raw.decode("utf-8", "replace")))


def is_tagged(parts: dict[str, bytes]) -> bool:
    """docxtpl 전용 표시가 있을 때만 새 경로를 고른다. `{{이름}}`만 있는 양식은 기존 경로다."""
    return any(PARTS.fullmatch(name) and MARKER.search(_text(raw)) for name, raw in parts.items())


def _tools() -> tuple[Any, Any]:
    try:
        from docxtpl import DocxTemplate
        from jinja2 import StrictUndefined
        from jinja2.sandbox import SandboxedEnvironment
    except ImportError as error:
        raise TaggedTemplateError("이 서버에는 반복 표 양식을 채우는 도구가 설치되지 않았습니다.") from error
    return DocxTemplate(BytesIO(b"")), SandboxedEnvironment(autoescape=True, undefined=StrictUndefined)


def _sources(parts: dict[str, bytes], tool: Any) -> dict[str, str]:
    """Word가 여러 조각으로 나눈 표시를 docxtpl로 합친 XML이다. 표시가 없는 파일은 뺀다."""
    names = sorted((name for name in parts if PARTS.fullmatch(name)), key=lambda name: (name != "word/document.xml", name))
    return {name: tool.patch_xml(parts[name].decode("utf-8")) for name in names if re.search(r"\{[{%]", _text(parts[name]))}


def _collect(tree: Any, nodes: Any, found: dict[str, tuple[str, list[str]]]) -> None:
    """허용한 문법만 지나가며 작성할 이름을 양식 순서대로 모은다."""

    def add(name: str, kind: str) -> list[str]:
        if name.startswith("_") or len(name) > 80:
            raise TaggedTemplateError(f"양식 표시의 이름 ‘{name[:80]}’을 사용할 수 없습니다.")
        previous = found.get(name)
        if previous is None or (previous[0] == "choice" and kind == "text"):
            found[name] = (kind, previous[1] if previous else [])
        elif "table" in {previous[0], kind} and previous[0] != kind:
            raise TaggedTemplateError(f"양식에서 ‘{name}’을 반복 표와 빈칸에 함께 사용했습니다.")
        return found[name][1]

    def value(node: Any, row: tuple[str, list[str]] | None, kind: str) -> None:
        if isinstance(node, nodes.Name) and (row is None or node.name not in {row[0], "loop"}):
            add(node.name, kind)
        elif isinstance(node, nodes.Getattr) and isinstance(node.node, nodes.Name) and row is not None:
            if node.node.name == "loop" and node.attr in LOOP_VALUES:
                return
            if node.node.name != row[0] or node.attr.startswith("_"):
                raise TaggedTemplateError(f"양식 표시 ‘{node.node.name}.{node.attr}’을 해석할 수 없습니다.")
            if node.attr not in row[1]:
                row[1].append(node.attr)
        else:
            raise TaggedTemplateError("양식 표시에는 이름, 반복, 조건만 쓸 수 있습니다. 계산이나 함수는 지워 주세요.")

    def visit(node: Any, row: tuple[str, list[str]] | None) -> None:
        if isinstance(node, nodes.Output):
            for item in node.nodes:
                if not isinstance(item, nodes.TemplateData):
                    value(item, row, "text")
        elif isinstance(node, nodes.If):
            value(node.test.node if isinstance(node.test, nodes.Not) else node.test, row, "choice")
            for child in [*node.body, *node.elif_, *node.else_]:
                visit(child, row)
        elif (isinstance(node, nodes.For) and row is None and isinstance(node.target, nodes.Name)
              and isinstance(node.iter, nodes.Name) and node.test is None and not node.else_ and not node.recursive):
            columns = add(node.iter.name, "table")
            for child in node.body:
                visit(child, (node.target.name, columns))
            if not columns:
                raise TaggedTemplateError(f"반복 표 ‘{node.iter.name}’에 채울 칸이 없습니다.")
        else:
            raise TaggedTemplateError("양식의 반복은 표 하나에 한 겹만 쓸 수 있습니다. 겹친 반복이나 다른 명령은 지워 주세요.")

    for child in tree.body:
        visit(child, None)


def _header(columns: list[str]) -> str:
    return "| " + " | ".join(columns) + " |\n|" + " --- |" * len(columns)


def _parse(sources: dict[str, str], environment: Any) -> list[TagField]:
    from jinja2 import TemplateSyntaxError, nodes
    found: dict[str, tuple[str, list[str]]] = {}
    for source in sources.values():
        try:
            _collect(environment.parse(source), nodes, found)
        except TemplateSyntaxError as error:
            raise TaggedTemplateError(
                "양식 표시를 해석하지 못했습니다. 반복과 조건의 끝 표시가 있는지, 이름에 빈칸이 없는지 확인해 주세요.") from error
    result = []
    for index, (name, (kind, columns)) in enumerate(found.items(), 1):
        text, location = {
            "text": ("{{ " + name + " }}", f"빈칸 · {name}"),
            "choice": ("예 또는 아니오", f"{CHOICE_LOCATION}{name}"),
            "table": (_header(columns), f"{TABLE_LOCATION} · {name}"),
        }[kind]
        result.append(TagField(f"f{index:04d}", name, kind, text, location, columns))
    return result


def inspect(parts: dict[str, bytes]) -> list[TagField]:
    """빈칸·조건·반복 표를 각각 작성 영역 하나로 돌려준다."""
    tool, environment = _tools()
    return _parse(_sources(parts, tool), environment)


def _cells(line: str) -> list[str]:
    line = line.strip()
    if len(line) < 2 or not line.startswith("|") or not re.search(r"(?<!\\)\|$", line):
        raise ValueError()
    return [re.sub(r"<br\s*/?>", "\n", cell.strip().replace("\\|", "|")) for cell in re.split(r"(?<!\\)\|", line[1:-1])]


def _rows(item: TagField, text: str) -> list[SimpleNamespace]:
    """머리글·칸 수가 양식과 다르면 추측해서 맞추지 않고 어느 행인지 알린다."""
    if text.strip() == EMPTY_TABLE:
        return []
    lines = [line for line in text.splitlines() if line.strip()]
    try:
        header = _cells(lines[0])
        if sorted(header) != sorted(item.columns) or not all(re.fullmatch(r":?-+:?", cell) for cell in _cells(lines[1])):
            raise ValueError()
    except (ValueError, IndexError) as error:
        raise TaggedTemplateError(f"반복 표 ‘{item.name}’의 머리글이 양식과 다릅니다. 다시 작성을 요청해 주세요.") from error
    result = []
    for number, line in enumerate(lines[2:], 1):
        try:
            cells = _cells(line)
            if len(cells) != len(header):
                raise ValueError()
        except ValueError as error:
            raise TaggedTemplateError(f"반복 표 ‘{item.name}’의 {number}번째 행에서 칸 수가 맞지 않습니다. 다시 작성을 요청해 주세요.") from error
        result.append(SimpleNamespace(**dict(zip(header, cells))))
    if not result:
        raise TaggedTemplateError(f"반복 표 ‘{item.name}’에 작성된 행이 없습니다. 다시 작성을 요청해 주세요.")
    return result


def render(parts: dict[str, bytes], fields: list[TagField], replacements: dict[str, str]) -> dict[str, bytes]:
    """표시가 있던 Word XML만 새로 만들어 돌려준다."""
    from jinja2 import TemplateError
    context: dict[str, Any] = {}
    for item in fields:
        text = replacements.get(item.id, item.text)
        if item.kind == "text":
            context[item.name] = text
        elif item.kind == "table":
            context[item.name] = _rows(item, text)
        elif text.strip() in {"예", "아니오"}:
            context[item.name] = text.strip() == "예"
        else:
            raise TaggedTemplateError(f"조건 ‘{item.name}’에 예 또는 아니오가 필요합니다. 다시 작성을 요청해 주세요.")
    tool, environment = _tools()
    result = {}
    for name, source in _sources(parts, tool).items():
        try:
            xml = tool.render_xml_part(source, None, context, environment)
        except TemplateError as error:
            raise TaggedTemplateError("양식 표시를 채우지 못했습니다. 양식의 반복과 조건 표시를 확인해 주세요.") from error
        # 반복한 행의 그림이 같은 번호를 쓰지 않게 한다.
        if len(re.findall(r"<wp:docPr\b", xml)) > len(re.findall(r"<wp:docPr\b", source)):
            numbers = iter(range(1, xml.count("<wp:docPr") + 1))
            xml = re.sub(r"(<wp:docPr\b[^>]*?\sid=\")\d+", lambda match: match.group(1) + str(next(numbers)), xml)
        result[name] = xml.encode("utf-8")
    return result
