"""변환 보고의 단위(슬라이드·쪽·시트·문단)를 위키용 Markdown으로 조립한다.

목적은 원본을 다시 열지 않고 이 글만으로 찾고 이해하는 것이다(D-200). 변환 보고는 바꾸지 않으므로
좌표·도형 번호·서식 같은 원자료는 그쪽에서 다시 볼 수 있다. 여기서는 읽은 글자를 고치거나 요약하지 않고
제목·표·코드 블록·줄 배치만 정한다. 코드 블록은 항상 연 곳에서 닫는다.
"""
from collections import Counter
from decimal import Decimal
from itertools import groupby
import json
import re

TOC_MIN_UNITS = 10
_TITLE_LIMIT = 80
_TOUCH = 19_050  # 1.5pt(EMU). 이만큼 벌어지거나 겹친 상자까지 맞댄 것으로 본다.
_CAPTION = 190_500  # 15pt(EMU)
_PANEL_TOP = 152_400  # 12pt(EMU). 위 변이 이 절반 안에서 어긋난 상자는 같은 높이에서 시작한 것으로 본다.

_SHAPE = re.compile(r'### (도형|그림|그래픽|연결선|그룹 시작|그룹 끝)(?:: (.*))?')
_NAME = re.compile(r'(?:^|, )name="((?:[^"\\]|\\.)*)"')
_LAYOUT = re.compile(r"원본 좌표·변환 \(좌표는 EMU, rot·flip은 원본 속성값, 슬라이드 또는 상위 그룹 기준\): (.*)")
_BOX = re.compile(r'\b(off|ext|chOff|chExt)\((?:x|cx)="(-?\d+)", (?:y|cy)="(-?\d+)"\)')
_KIND = re.compile(r'도형 종류: (?:prst="[A-Za-z0-9]*")?')
_RAW = re.compile(
    r"연결선 (?:시작|끝) 도형 참조: .*|선 끝 장식 (?:headEnd|tailEnd): .*"
    r"|사용자 정의 도형 직선 경로 \(경로 내부 좌표·원본 명령, 시각·업무 의미 미검증\)"
    r'|문자 영역 rect: l="-?\d+", t="-?\d+", r="-?\d+", b="-?\d+"|직선 경로 \d+: w="\d+", h="\d+".*'
    r'|(?:moveTo|lnTo): x="-?\d+", y="-?\d+"')
_SHARED = re.compile(r"### [^\n]* 공통 문자 \(표시 여부 미검증\)")
_SHARED_PICTURE = re.compile(r"### [^\n]* 그림 속 글자 \(표시 여부 미검증\)")
_PICTURE = re.compile(r"\[그림 속 글자(?: \d+)? · (?:[^\]\n]* · )?(OCR|AI 전사|AI 전사 후보)\]")
_CELL = re.compile(r"행 (\d+) · 열 (\d+)(?: \(((?:gridSpan|rowSpan|hMerge|vMerge)=[^)]*)\))?")
_RELATIONS = re.compile(r"### 도식 관계 \(연결 \d+개.*\)")
_INSIDE = "### 포함 관계 (위치로 추정)"
_PDF_RELATIONS = re.compile(r"\[도식 관계 · PDF에는 [^\]\n]*\]")
_PDF_TABLE = re.compile(r"\[표 (\d+) · 선으로 나눈 칸을 위치로 읽음\]")
_DETAIL = re.compile(r" · (?:선 모양 [A-Za-z]+|연결선 id=[^ ]+)")
_REFERENCE = re.compile(r"(?P<name>[^\[\]→←↔—:,]+?) \[id=(?P<id>[^\]]+)\]")
_FENCE = re.compile(r"\s*(`{3,}|~{3,})")
_HEADING = re.compile(r"\s{0,3}#{1,6}(?:\s|$)")
_BULLET = re.compile(r"\s*(?:[-*+•▪◦]|\d{1,3}[.)])\s+")
_CODE_LINE = re.compile(
    r"\s*(?:@[A-Za-z]\w*(?:\(.*)?$|//|/\*|\*/|\* @|</?[A-Za-z][\w.-]*[ >/]|(?:import|package|public|private|protected|"
    r"static|const|let|var|return|export|class|interface|enum|function|def|void)\b.*[\w;{(})\"'*]$"
    r'|"[^"]+"\s*:|[\]})]+[;,]?$)|.*[;{]\s*$|.*=>\s*\S?|.*\)\s*[;{]')


# ---- 공통: 글·코드·표 -------------------------------------------------------

def looks_like_code(text):
    """줄 모양을 지켜야 하는 글(코드·폴더 구조·다른 파일의 Markdown)인지 본다. 글자는 바꾸지 않는다."""
    lines = [line for line in text.split("\n") if line.strip()]
    if len(lines) < 3:
        return False
    if any(_FENCE.match(line) or _HEADING.match(line) for line in lines):
        return True
    if sum(any(mark in line for mark in "├└│") for line in lines) >= 2 or sum("\t" in line for line in lines) >= 3:
        return True
    code = sum(bool(_CODE_LINE.match(line)) for line in lines)
    if code >= max(2, len(lines) * .3):
        return True
    indented = sum(line[:2].strip() == "" for line in lines)
    return len(lines) >= 5 and indented >= len(lines) * .5


def fence(text, language=""):
    """본문 안의 백틱보다 긴 울타리로 감싸 반드시 닫는다.

    안쪽에 '## ' 줄이 있으면 전체를 한 칸 들여 쓴다. 화면에는 똑같이 보이고, 문서를 '## '로 나누는 단계가
    코드 안의 줄을 절 제목으로 보지 않는다.
    """
    text = text.strip("\n").replace("\u00a0", " ")
    mark = "`" * max(3, max((len(run) + 1 for run in re.findall(r"`+", text)), default=3))
    lines = [mark + language, *(line.rstrip() for line in text.split("\n")), mark]
    if any(line.startswith("#") for line in lines):
        lines = [" " + line if line else line for line in lines]
    return "\n".join(lines)


def _literal(line):
    """글 한 줄이 제목·코드 블록·구분선·들여쓴 코드로 바뀌지 않게 한다."""
    line = line.strip().replace("\u00a0", " ")
    if _HEADING.match(line) or _FENCE.match(line) or re.fullmatch(r"(?:-{3,}|={2,}|\*{3,}|_{3,})", line):
        return "\\" + line
    return line


def picture_text(label, text):
    """그림에서 읽은 글은 줄 그대로 둔다. 글자·숫자가 한 개 이하인 줄은 선·아이콘을 잘못 읽은 것이라 뺀다."""
    lines = [line for line in text.split("\n") if sum(char.isalnum() for char in line) > 1]
    return [f"그림 속 글자 ({label}):", fence("\n".join(lines), "text")] if lines else []


def close_fences(text):
    """사용자가 쓴 Markdown은 그대로 두고, 열린 채 끝난 코드 블록만 닫는다."""
    opened = None
    for line in text.split("\n"):
        match = re.match(r" {0,3}(`{3,}|~{3,})(.*)$", line)
        if not match:
            continue
        mark, rest = match.groups()
        if opened is None:
            if mark[0] == "~" or "`" not in rest:
                opened = mark
        elif mark[0] == opened[0] and len(mark) >= len(opened) and not rest.strip():
            opened = None
    return text if opened is None else text.rstrip("\n") + "\n" + opened


# Office가 `-->` 등을 자동으로 바꿀 때 쓰는 Wingdings 화살표. 글꼴 정보가 없으면 글자가 아닌 빈 상자로 보이고
# AI도 근거 인용에 옮겨 적지 못한다. 다른 글꼴 전용 문자는 뜻을 확정할 수 없어 그대로 둔다.
_ARROWS = {"\uf0df": "←", "\uf0e0": "→", "\uf0e7": "⇐", "\uf0e8": "⇒", "\uf0f3": "⇔"}


def plain_arrows(text, *, bullets=False):
    """bullets면 줄 맨 앞의 것은 글머리표로 처리하도록 남긴다."""
    return re.sub(r"(?m)(^[ \t]*)?([\uf0df\uf0e0\uf0e7\uf0e8\uf0f3])",
                  lambda match: match[0] if bullets and match[1] is not None else (match[1] or "") + _ARROWS[match[2]], text)


def prose(text):
    """여러 줄 글은 줄마다 목록 한 항목으로, 한 줄 글은 그대로 둔다."""
    if looks_like_code(text):
        return fence(text)
    lines = [_literal(line) for line in text.split("\n") if line.strip()]
    if len(lines) < 2:
        return "\n".join(lines)
    return "\n".join(line if re.match(r"(?:-|\d{1,3}[.)])\s", line)
                     else "- " + re.sub(r"^[•▪◦]\s*", "", line) for line in lines)


def table(rows, *, header=True):
    """칸 문자열의 2차원 목록을 Markdown 표로 만든다. 칸 안의 코드는 표 뒤 코드 블록으로 옮긴다."""
    width = max((len(row) for row in rows), default=0)
    if not width:
        return ""
    after = []

    def cell(value):
        value = value or ""
        if value.count("\n") >= 2 and looks_like_code(value):
            after.append(value)
            return f"(아래 코드 {len(after)})"
        parts = [re.sub(r"\s+", " ", part.replace("\u00a0", " ")).strip() for part in value.split("\n")]
        return re.sub(r"(?<!\\)\|", r"\\|", " / ".join(part for part in parts if part))

    lines = [[cell(value) for value in row] + [""] * (width - len(row)) for row in rows]
    lines = [row for row in lines if any(row)]
    if not lines:
        return ""
    if not header:
        lines.insert(0, [""] * width)
    output = ["| " + " | ".join(row) + " |" for row in lines]
    output.insert(1, "|" + " --- |" * width)
    blocks = ["\n".join(output)]
    for index, value in enumerate(after, 1):
        blocks += [f"코드 {index}:", fence(value)]
    return "\n\n".join(blocks)


def _grid(cells):
    """{(행, 열): (글, 병합 속성)}을 채운 표로 바꾼다.

    세로로 합친 칸은 줄마다 값을 다시 적어 한 줄만 읽어도 뜻이 통하게 한다. 가로로 합친 칸은 첫 줄(머리글)에서만
    다시 적고, 표 전체 너비를 합친 제목은 한 번만 적는다.
    """
    if not cells:
        return []
    height, width = max(row for row, _ in cells), max(column for _, column in cells)
    grid = [["" for _ in range(width)] for _ in range(height)]
    for (row, column), (text, merge) in sorted(cells.items()):
        value = text
        if not text.strip() and merge.get("vMerge") in {"1", "true"} and row > 1:
            value = grid[row - 2][column - 1]
        elif not text.strip() and merge.get("hMerge") in {"1", "true"} and row == 1 and column > 1:
            first = next((int(cells[1, at][1].get("gridSpan", 1)) for at in range(column - 1, 0, -1)
                          if (1, at) in cells and "gridSpan" in cells[1, at][1]), width)
            value = grid[0][column - 2] if first < width else ""
        grid[row - 1][column - 1] = value
    return grid


# ---- 도식 관계 문장 ----------------------------------------------------------

def _relation_lines(lines):
    """원자료 번호를 걷어 낸다. 같은 이름의 상자가 둘 이상이면 구분할 번호를 남긴다."""
    ids = {}
    for line in lines:
        for match in _REFERENCE.finditer(line):
            ids.setdefault(match["name"].removeprefix("- ").strip(), set()).add(match["id"])

    def named(match):
        key = match["name"].removeprefix("- ").strip()
        return match["name"] if len(ids[key]) == 1 else match[0]
    output, repeated = [], Counter()
    for line in lines:
        ends = re.fullmatch(r"- ([^\[\]]+) \[id=[^\]]+\] ([→←↔—]) \1 \[id=[^\]]+\](.*)", _DETAIL.sub("", line))
        if ends and "라벨" not in ends[3]:
            repeated[f"- {ends[1]} {ends[2]} {ends[1]}"] += 1  # 이름이 같은 상자끼리의 연결은 번호로만 구분돼 읽을 뜻이 없다.
            continue
        line = _REFERENCE.sub(named, _DETAIL.sub("", line))
        inside = line.split(": ", 1)[1] if ": " in line else None
        if inside is not None and "→" not in line and "—" not in line and all(
                re.fullmatch(r"이름 없는 도형(?: \[id=[^\]]+\])?", part) for part in inside.split(", ")):
            continue  # 이름 없는 도형만 담은 상자는 읽을 내용이 없다.
        output.append(line)
    return output + [f"{line} (이름이 같은 상자 사이의 연결 {count}개)" for line, count in repeated.items()]


def _relation_block(title, lines):
    kept = _relation_lines(lines)
    return [title + "\n\n" + "\n".join(kept)] if kept else []


# ---- 발표자료 ----------------------------------------------------------------

def _slide_parts(text):
    """슬라이드 변환 본문을 도형·표·그림 글자·관계·노트로 나눈다. 도형 번호와 좌표는 배치에만 쓴다."""
    parts, notes, stack, serial = [], [], [], 0
    current = {"kind": "text", "name": "", "box": None, "lines": []}

    def start(kind, name="", **extra):
        nonlocal current, serial
        serial += 1
        current = {"kind": kind, "name": name, "box": None, "lines": [], "order": serial, **extra}
        (notes if in_notes else parts).append(current)
        return current

    in_notes = False
    start("text")
    for line in text.split("\n"):
        shape = _SHAPE.fullmatch(line)
        if shape:
            label, identity = shape.groups()
            name = _NAME.search(identity or "")
            name = json.loads('"' + name[1] + '"') if name else ""
            if label == "그룹 끝":
                if stack:
                    stack.pop()
                start("text")
            elif label == "그룹 시작":
                group = start("group", name)
                group["parent"] = list(stack)
                stack.append(group)
            else:
                start("connector" if label == "연결선" else "shape", name, parent=list(stack))
        elif _SHARED.fullmatch(line):
            start("shared")
        elif _SHARED_PICTURE.fullmatch(line):
            start("text")
        elif line == "### 발표자 노트":
            in_notes = True
            start("text")
        elif re.fullmatch(r"### 표 \d+", line):
            start("table", cells={})
        elif _RELATIONS.fullmatch(line):
            start("relations")
        elif line == _INSIDE:
            start("inside")
        elif line.startswith("### SmartArt 데이터 ("):
            start("smartart")
        elif _PICTURE.fullmatch(line):
            start("picture", label=_PICTURE.fullmatch(line)[1])
        elif current["kind"] == "table" and (cell := _CELL.fullmatch(line)):
            merge = dict(item.split("=", 1) for item in (cell[3] or "").split(", ") if item)
            current["cells"][int(cell[1]), int(cell[2])] = ([], merge)
            current["lines"] = current["cells"][int(cell[1]), int(cell[2])][0]
        elif _LAYOUT.fullmatch(line) and current["kind"] in {"shape", "group", "connector"}:
            current["box"] = {name: (int(x), int(y)) for name, x, y in _BOX.findall(line)}
        elif _KIND.fullmatch(line) or _RAW.fullmatch(line):
            continue
        else:
            current["lines"].append(line)
    return parts, notes


def _placed(part):
    """그룹 안 좌표를 슬라이드 좌표로 옮긴 (왼쪽, 위, 너비, 높이). 좌표가 없으면 None."""
    box = part["box"]
    if not box or "off" not in box or "ext" not in box:
        return None
    (x, y), (w, h) = box["off"], box["ext"]
    for group in reversed(part.get("parent", [])):
        outer = group["box"] or {}
        if not {"off", "ext", "chOff", "chExt"} <= set(outer):
            continue
        sx = outer["ext"][0] / outer["chExt"][0] if outer["chExt"][0] else 1
        sy = outer["ext"][1] / outer["chExt"][1] if outer["chExt"][1] else 1
        x, y = outer["off"][0] + (x - outer["chOff"][0]) * sx, outer["off"][1] + (y - outer["chOff"][1]) * sy
        w, h = w * sx, h * sy
    return x, y, w, h


def _rows(items):
    """상자를 위에서 아래로, 높이가 겹치면 왼쪽에서 오른쪽으로 묶는다."""
    rows = []
    for item in sorted(items, key=lambda item: (item[0][1] + item[0][3] / 2, item[0][0])):
        middle = item[0][1] + item[0][3] / 2
        if rows and abs(middle - rows[-1][0]) <= min(rows[-1][1], item[0][3]) / 2:
            rows[-1][2].append(item)
        else:
            rows.append((middle, item[0][3], [item]))
    return [sorted(row, key=lambda item: item[0][0]) for _, _, row in rows]


def _stacked(items):
    """폭이 같고 위아래로 맞닿은 두 상자(제목 칸과 내용 칸)는 한 상자의 글로 잇는다.

    셋 이상 이어지거나 높이까지 같은 상자는 도형으로 그린 표의 칸일 수 있어 잇지 않는다. 이으면 옆 칸과의 짝을 잃는다.
    """
    chains = []
    for item in sorted(items, key=lambda item: (item[0][1], item[0][0])):
        x, y, w, h = item[0]
        for chain in chains:
            left, top, width, height = chain[-1][0]
            if (width and abs(left - x) <= width * .03 and abs(width - w) <= width * .03
                    and abs(top + height - y) <= min(height, h) * .15):
                chain.append(item)
                break
        else:
            chains.append([item])
    output = []
    for chain in chains:
        if len(chain) == 2:
            ((x, y, w, h), first), ((_, top, _, height), second) = chain
            if abs(h - height) > min(h, height) * .1 and not looks_like_code(first) and not looks_like_code(second):
                output.append(((x, y, w, top + height - y), first.rstrip("\n") + "\n" + second))
                continue
        output += chain
    return output


def _touching(items):
    """변을 맞댄 상자끼리 묶은 번호 목록."""
    group = list(range(len(items)))

    def root(index):
        while group[index] != index:
            index = group[index]
        return index
    for index, ((x, y, w, h), _) in enumerate(items):
        for other in range(index):
            left, top, width, height = items[other][0]
            across = min(x + w, left + width) - max(x, left)
            down = min(y + h, top + height) - max(y, top)
            if (abs(across) <= _TOUCH and down > min(h, height) * .8) or (abs(down) <= _TOUCH and across > min(w, width) * .8):
                group[root(index)] = root(other)
    found = {}
    for index in range(len(items)):
        found.setdefault(root(index), []).append(index)
    return list(found.values())


def _lines_of(values):
    """거의 같은 좌표를 하나로 모은 격자선."""
    lines = []
    for value in sorted(values):
        if lines and value - lines[-1][-1] <= 2 * _TOUCH:
            lines[-1].append(value)
        else:
            lines.append([value])
    return [sum(line) / len(line) for line in lines]


def _tiled(cells):
    """맞댄 상자가 빈틈·겹침 없이 격자를 채우면 (앞 글, 표의 행, 뒤 글)을, 아니면 None을 돌려준다.

    여러 줄에 걸친 칸은 줄마다 값을 다시 적는다. 옆으로 합친 칸은 머리글에서만 다시 적는다. 표 위아래의 전체 너비 칸은
    제목이나 설명이므로 표 밖으로 뺀다. 왼쪽 위 모서리 한 칸은 비어 있어도 된다.
    """
    across = _lines_of(value for (x, _, w, _), _ in cells for value in (x, x + w))
    down = _lines_of(value for (_, y, _, h), _ in cells for value in (y, y + h))

    def at(lines, value):
        return min(range(len(lines)), key=lambda index: abs(lines[index] - value))
    width, height, owner = len(across) - 1, len(down) - 1, {}
    for index, ((x, y, w, h), _) in enumerate(cells):
        for row in range(at(down, y), at(down, y + h)):
            for column in range(at(across, x), at(across, x + w)):
                if (row, column) in owner:
                    return None
                owner[row, column] = index
    missing = {(row, column) for row in range(height) for column in range(width)} - set(owner)
    if missing - {(0, 0)}:
        return None
    whole = [len({owner.get((row, column)) for column in range(width)}) == 1 for row in range(height)]
    first = next((row for row in range(height) if not whole[row]), height)
    last = next((row for row in range(height, first, -1) if not whole[row - 1]), first)
    if width < 2 or last - first < 2 or width * (last - first) < 6:
        return None

    def value(row, column):
        cell = owner.get((row, column))
        joined = row > first and column > 0 and owner.get((row, column - 1)) == cell
        return "" if cell is None or joined else cells[cell][1]
    rows = [[value(row, column) for column in range(width)] for row in range(first, last)]
    outside = [list(dict.fromkeys(cells[owner[row, 0]][1] for row in area)) for area in (range(first), range(last, height))]
    return outside[0], rows, outside[1]


def _drawn_tables(items, empty):
    """상자를 맞대어 그린 표를 찾아 (표 목록, 남은 상자)로 나눈다. 확실하지 않은 상자는 그대로 남긴다.

    empty는 글이 없는 상자의 위치다. 다른 상자를 담은 바탕은 빼고 빈칸으로만 쓴다.
    """
    def center_in(box, place):
        x, y = box[0] + box[2] / 2, box[1] + box[3] / 2
        return place[0] <= x <= place[0] + place[2] and place[1] <= y <= place[1] + place[3]
    items = list(items)
    every = items + [(place, "") for place in empty if min(place[2:]) > 4 * _TOUCH
                     and not any(center_in(box, place) for box, _ in items)]
    tables, used = [], set()
    for group in _touching(every):
        cells = [every[index] for index in group]
        found = _tiled(cells) if sum(bool(text) for _, text in cells) >= 4 else None
        if found is None:
            continue
        before, rows, after = found
        left, top = min(box[0] for box, _ in cells), min(box[1] for box, _ in cells)
        right, bottom = max(box[0] + box[2] for box, _ in cells), max(box[1] + box[3] for box, _ in cells)
        used |= set(group)
        # 표 바로 위에 놓인 한 줄 글은 그 표의 제목이다. 나란한 표의 제목과 섞이지 않게 표와 함께 둔다.
        captions = [index for index, ((x, y, w, h), text) in enumerate(items) if index not in used and "\n" not in text.strip()
                    and 0 <= top - y - h <= _CAPTION and x >= left - _CAPTION and x + w <= right + _CAPTION]
        if len(captions) == 1:
            used |= set(captions)
            before = [items[captions[0]][1], *before]
        blocks = [*map(prose, before), table(rows), *map(prose, after)]
        tables.append(((left, top, right - left, bottom - top), "\n\n".join(blocks)))
    return tables, [item for index, item in enumerate(items) if index not in used]


def _inside(box, frame):
    """box가 더 큰 frame 안에 있는지. 글 상자가 바깥 선을 조금 넘은 것은 안으로 본다."""
    x, y, w, h = box
    left, top, width, height = frame
    return (min(x + w, left + width) - max(x, left) >= w * .9 and min(y + h, top + height) - max(y, top) >= h * .9
            and w * h < width * height * .95)


def _panel_title(boxes, frame):
    """바깥 상자의 제목과 나머지 글. 제목은 상자에 직접 쓴 글이거나, 위 변 가까이에 혼자 놓였고
    아래 상자와 크기가 다른 짧은 글이다.
    """
    members = [box for box in boxes if _inside(box[0], frame)]
    own = [box for box in boxes if box[0] == frame]
    if len(members) < 2 or own:
        return (own[0], members) if len(own) == 1 and members and not own[0][2] else None
    first, *others = _rows(members)
    if len(first) > 1 or first[0][2] or not others or first[0][0][1] - frame[1] > _CAPTION or any(
            abs(box[0][2] - first[0][0][2]) <= box[0][2] * .1 and abs(box[0][3] - first[0][0][3]) <= box[0][3] * .1
            for box in others[0]):
        return None
    return first[0], [box for box in members if box is not first[0]]


def _panels(boxes, frames):
    """제목이 있고 옆에도 그런 상자가 나란한 바깥 상자. 나란하지 않은 상자는 건너뛰고 그 안에서 다시 찾는다.

    제목이 없는 상자는 묶어도 어디까지가 한 상자인지 글로 보이지 않으므로 줄 배치를 그대로 둔다.
    """
    frames = [frame for frame in dict.fromkeys(frames) if _panel_title(boxes, frame)]

    def outermost(among):
        return [frame for frame in among if not any(_inside(frame, other) for other in among)]

    def beside(one, other):
        return (min(one[0] + one[2], other[0] + other[2]) - max(one[0], other[0]) <= _TOUCH
                and min(one[1] + one[3], other[1] + other[3]) - max(one[1], other[1]) > min(one[3], other[3]) * .2)
    level = outermost(frames)
    while True:
        alone = [frame for frame in level if not any(beside(frame, other) for other in level)]
        if not alone:
            return level
        level = [frame for frame in level if frame not in alone]
        for frame in alone:
            level += outermost([inner for inner in frames if _inside(inner, frame)])


def _arranged(boxes, frames, depth=0):
    """상자를 읽는 순서대로 ("line", 목록 한 줄)이나 ("block", 긴 글·표)로 늘어놓는다.

    나란한 바깥 상자는 하나씩 끝까지 적어 제목 아래에 안의 글을 들여 써서, 옆 상자의 글과 한 줄에 섞이지 않게 한다.
    """
    panels, rest = [], list(boxes)
    for frame in sorted(_panels(boxes, frames), key=lambda frame: frame[2] * frame[3]):
        found = _panel_title(rest, frame)
        if found:
            title, members = found
            rest = [box for box in rest if box is not title and box not in members]
            panels.append(((frame[0], frame[1], frame[2], _PANEL_TOP), (frame, title, members), "panel"))
    output, indent = [], "  " * depth
    for row in _rows(rest + panels):
        short = []
        for value, same in groupby(_one_line(value) for _, value, long in row if not long):
            count = len(list(same))
            short += [f"{value} ×{count}"] if count > 2 else [value] * count
        if short:
            output.append(("line", indent + "- " + " | ".join(short)))
        for _, value, long in row:
            if long == "table":
                output.append(("block", value))
            elif long == "panel":
                frame, title, members = value
                output.append(("line", f"{indent}- {_one_line(title[1])}"))
                output += _arranged(members, [inner for inner in frames if _inside(inner, frame)], depth + 1)
            elif long:
                output.append(("block", prose(value)))
    return output


def _one_line(text):
    return " / ".join(_literal(re.sub(r"^\s*[-•▪◦]\s+", "", line)) for line in text.split("\n") if line.strip())


def _title(value):
    value = re.sub(r"\s+", " ", value.replace("\u00a0", " ")).strip().strip("#").strip()
    return value if len(value) <= _TITLE_LIMIT else value[:_TITLE_LIMIT - 1].rstrip() + "…"


def _slide(number, text, version):
    parts, notes = _slide_parts(text)
    texts = []
    for part in parts:
        if part["kind"] in {"shape", "text", "group"}:
            value = "\n".join(part["lines"]).strip("\n")
            if value.strip() and not re.fullmatch(r"## 슬라이드 \d+", value.strip()):
                if part["kind"] == "text":
                    value = re.sub(r"\A## 슬라이드 \d+\n+", "", value)
                texts.append((part, value))
    heading = next((item for item in texts if re.match(r"(?:제목|Title)", item[0]["name"])), None)
    if heading is None:
        # 제목 틀이 없으면 가장 위에 있는 글을 제목으로 쓴다. 장 번호처럼 짧은 글은 건너뛴다.
        placed = [(place[1], place[0], index) for index, (part, value) in enumerate(texts)
                  if (place := _placed(part)) and not re.fullmatch(r"[IVX\d.\-\s]{1,5}", value) and not looks_like_code(value)]
        if placed:
            heading = texts[min(placed)[2]]
        elif texts and "\n" not in texts[0][1] and len(texts[0][1]) <= _TITLE_LIMIT:
            heading = texts[0]
    if version >= 4 and heading and len(texts) > 1 and all(
            item is heading or re.fullmatch(r"\s*[Il|│ㅣ]\s*", item[1]) for item in texts):
        texts = [heading]  # 장 구분 슬라이드에서 제목 옆 세로 막대를 글자로 그린 것이다.
    name = _title(heading[1]) if heading else ""
    output = [f"## 슬라이드 {number}" + (f" · {name}" if name else "")]
    body, small = [], []
    for item in texts:
        part, value = item
        # 잘리지 않고 제목 줄에 그대로 들어간 글만 다시 적지 않는다.
        if item is heading and re.sub(r"\s+", " ", value).strip() == name:
            continue
        place = _placed(part)
        if place is None:
            body.append(prose(value))
        else:
            small.append((place, value))
    output += body
    boxes, drawn = [], []
    if version >= 4:
        empty = [place for part in parts if part["kind"] == "shape" and not "".join(part["lines"]).strip()
                 and (place := _placed(part))]
        drawn, small = _drawn_tables(small, empty)
    for place, value in _stacked(small):
        lines = [line for line in value.split("\n") if line.strip()]
        boxes.append((place, value, looks_like_code(value) or len(lines) > 6 or sum(map(len, lines)) > 200))
    # 표는 아래 변을 기준으로 놓아, 옆에 나란한 글 사이에 끼어 그 글을 끊지 않게 한다.
    boxes += [((x, y + h, w, 0), value, "table") for (x, y, w, h), value in drawn]
    frames = [place for part in parts if part["kind"] == "shape" and (place := _placed(part))] if version >= 4 else []
    run = []
    for kind, value in _arranged(boxes, frames):
        if kind == "line":
            run.append(value)
            continue
        if run:
            output.append("\n".join(run))
            run = []
        output.append(value)
    if run:
        output.append("\n".join(run) if len(run) > 1 else run[0].removeprefix("- "))
    output += _blocks(parts)
    note = [prose(value) for part in notes if part["kind"] in {"shape", "text", "group"}
            if (value := "\n".join(part["lines"]).strip("\n")).strip()]
    note += _blocks(notes)
    if note:
        output += ["### 발표자 노트", *note]
    return output, name


def _blocks(parts):
    output, tables = [], [part for part in parts if part["kind"] == "table"]
    for part in parts:
        value = "\n".join(part["lines"]).strip("\n") if part["kind"] != "table" else ""
        if part["kind"] == "table":
            rows = _grid({key: ("\n".join(lines).strip("\n"), merge) for key, (lines, merge) in part["cells"].items()})
            view = table(rows)
            if view:
                output += ([f"### 표 {tables.index(part) + 1}"] if len(tables) > 1 else []) + [view]
        elif part["kind"] == "picture" and value.strip():
            output += picture_text(part["label"], value)
        elif part["kind"] in {"relations", "inside"} and value.strip():
            title = "### 도식 관계" if part["kind"] == "relations" else "### 포함 관계 (위치로 추정)"
            output += _relation_block(title, [line for line in value.split("\n") if line.strip()])
        elif part["kind"] == "smartart":
            entries = [line for line in value.split("\n") if line.strip()
                       and not re.match(r"SmartArt (?:항목|원본 관계)[ :(]", line)]
            if entries:
                output.append("\n".join("- " + _literal(line) for line in entries))
    return output


# ---- PDF·이미지 ---------------------------------------------------------------

def _page_lines(text, version):
    """5판부터 표 시작 표시와 이어지는 모든 행을 머리글 정리에서 보호한다."""
    in_table = False
    for line in text.split("\n"):
        if version >= 5:
            in_table = (in_table and line.startswith("|")) or bool(_PDF_TABLE.fullmatch(line))
        yield line, in_table


def _running_lines(texts, version):
    """쪽 위아래에 되풀이되는 머리글·바닥글. (제목으로 쓰지 않을 줄, 본문에서 한 번만 남길 줄)을 돌려준다."""
    counts = Counter()
    for text in texts:
        lines = [(line, table) for line, table in _page_lines(text, version) if line.strip()]
        counts.update({_page_number(line) for line, table in [*lines[:2], *lines[-2:]] if not table})
    enough = max(5, len(texts) * .1)
    titles = {line for line, count in counts.items() if count >= enough}
    return titles, {line for line in titles if counts[line] >= len(texts) * .4 and not line.endswith("#")}


def _page_number(line):
    """쪽마다 숫자만 다른 쪽 번호를 같은 줄로 본다. 다른 번호는 내용일 수 있어 건드리지 않는다."""
    return re.sub(r"[-–—]\s*\d+\s*[-–—]$|^\d+(?:\s*/\s*\d+)?$", "#", line.strip())


def _page_text(lines):
    """쪽 글에서 코드가 이어진 곳만 코드 블록으로 감싼다. 나머지는 글머리표만 Markdown 목록으로 바꾼다."""
    marks = [bool(_CODE_LINE.match(line) or re.match(r"(?: {2,}|\t)\S", line) or any(mark in line for mark in "├└│"))
             for line in lines]
    output, plain, index = [], [], 0

    def flush():
        view = [re.sub(r"^\s*[\ue000-\uf8ff•▪◦]\s*", "- ", line) for line in plain]
        text = "\n".join(_literal(line) for line in view)
        output.extend(part.strip("\n") for part in re.split(r"\n\s*\n", text) if part.strip())
        plain.clear()
    while index < len(lines):
        end = index
        if marks[index]:
            # 코드 안의 설명·이름 줄 두 줄까지는 이어진 코드로 본다.
            last = index
            for at in range(index, len(lines)):
                if marks[at]:
                    last = at
                elif at - last > 2:
                    break
            end = last + 1
        if sum(marks[index:end]) >= 3:
            flush()
            output.append(fence("\n".join(lines[index:end])))
            index = end
        else:
            plain.append(lines[index])
            index += 1
    flush()
    return output


def _page(label, number, text, running, version):
    """쪽 본문은 줄 순서를 지키고, 뒤에 덧붙은 표·그림 글자·도식 관계만 따로 나눈다.

    running은 _running_lines의 결과에 이미 적은 줄의 집합을 더한 값이며 4판부터 쓴다.
    """
    if running is not None:
        titles, repeated, written = running
        lines = []
        for line, in_table in _page_lines(text, version):
            if in_table:
                lines.append(line)
                continue
            if line.strip() in repeated:
                if line.strip() in written:
                    continue
                written.add(line.strip())
            # 목차의 점선과, 읽지 못한 글머리 기호
            line = re.sub(r"(?:[·.…‥]\s?){6,}", " … ", line)
            lines.append(re.sub(r"^\s*[\ufffd\U000f0000-\U0010ffff]\s*", "- ", line))
        text = "\n".join(lines)
    chunks = [("text", "", [])]
    for line in text.split("\n"):
        picture = _PICTURE.fullmatch(line)
        if picture:
            chunks.append(("picture", picture[1], []))
        elif _PDF_RELATIONS.fullmatch(line):
            chunks.append(("skip", "", []))
        elif _RELATIONS.fullmatch(line):
            chunks.append(("relations", "### 도식 관계", []))
        elif line == _INSIDE:
            chunks.append(("relations", _INSIDE, []))
        elif _PDF_TABLE.fullmatch(line):
            chunks.append(("table", "", []))
        elif chunks[-1][0] == "table" and not line.startswith("|"):
            chunks.append(("text", "", [line]))
        else:
            chunks[-1][2].append(line)
    if chunks[0][2] and chunks[0][2][0].strip() == str(number):
        del chunks[0][2][0]  # 본문 첫 줄에 찍힌 쪽 번호
    skipped = running[0] if running is not None else ()
    first = next((line.strip() for line in chunks[0][2] if len(line.strip()) > 3
                  and _page_number(line) not in skipped), "")
    name = _title(first) if len(first) <= _TITLE_LIMIT and not _FENCE.match(first) else ""
    output = [f"## {label} {number}" + (f" · {name}" if name else "")]
    for kind, title, lines in chunks:
        value = "\n".join(lines).strip("\n")
        if not value.strip():
            continue
        if kind == "text":
            output += _page_text(value.split("\n"))
        elif kind == "picture":
            output += picture_text(title, value)
        elif kind == "relations":
            output += _relation_block(title, [line for line in lines if line.strip()])
        else:
            output.append(value)
    return output, name


# ---- Word --------------------------------------------------------------------

def _code_run(lines, start):
    """start에서 시작하는 코드 문단 묶음의 끝. 짝이 맞는 울타리는 그 안을 모두, 아니면 코드 모양이 이어지는 데까지."""
    opened = _FENCE.match(lines[start])
    if opened:
        for end in range(start + 1, len(lines)):
            if re.fullmatch(re.escape(opened[1]) + r"\s*", lines[end].strip()):
                return end + 1
    end = start + bool(opened)
    while end < len(lines) and "\n" not in lines[end] and not re.match(r"\s*- ", lines[end]) and (
            _CODE_LINE.match(lines[end]) or re.match(r"(?: {2,}|\t)\S", lines[end])
            or any(mark in lines[end] for mark in "├└│") or re.fullmatch(r"[\w.-]+:(?: \S.{0,60})?", lines[end], re.A)):
        end += 1
    return end


def _word_extras(text):
    """문단·표에 놓인 글상자와 그림 속 글자."""
    chunks = []
    for line in text.split("\n"):
        picture = _PICTURE.fullmatch(line)
        if picture or line == "[글상자]":
            chunks.append((picture[1] if picture else None, []))
        elif chunks:
            chunks[-1][1].append(line)
        else:
            chunks.append((None, [line]))
    output = []
    for label, lines in chunks:
        value = "\n".join(lines).strip("\n")
        output += picture_text(label, value) if label else [prose(value)]
    return output


def _document(units, parts, marked):
    """문단은 순서대로 잇고 표 칸은 표로 모은다. marked면 변환기가 제목·목록 표시를 붙인 보고다."""
    output, cells, current, code = [], {}, None, []

    def flush_table():
        nonlocal cells, current
        if cells:
            # 보고에 없는 칸은 합쳐진 칸이다. 줄 앞쪽이 비면 세로로 합친 것이므로 윗줄 값을 다시 적는다.
            rows = _grid(cells)
            for row in range(2, len(rows) + 1):
                for column in range(1, len(rows[0]) + 1):
                    if (row, column) in cells:
                        break
                    rows[row - 1][column - 1] = rows[row - 2][column - 1]
            view = table(rows)
            if view:
                output.append(view)
        cells, current = {}, None

    def flush_code():
        # 문단마다 나뉜 코드·폴더 구조는 이어진 줄을 한꺼번에 보고 판단한다.
        nonlocal code
        index = 0
        while index < len(code):
            end = _code_run(code, index)
            if end - index >= 3:
                output.append(fence("\n".join(code[index:end])))
                index = end
                continue
            line = code[index]
            index += 1
            view = line.rstrip() if marked and re.match(r"\s*- ", line) and "\n" not in line else prose(line)
            item = r"\s*(?:-|\d{1,3}[.)])\s"
            if output and re.match(item, view) and re.match(item, output[-1].rsplit("\n", 1)[-1]):
                output[-1] += "\n" + view
            elif view:
                output.append(view)
        code = []

    for unit in units:
        where, text = unit["location"], parts[unit["unit_id"]]
        if where["kind"] == "table_cells":
            flush_code()
            if current != where["table"]:
                flush_table()
                current = where["table"]
            cells[where["row"], where["column"]] = (text, {})
            continue
        flush_table()
        if where["kind"] == "blocks":
            flush_code()
            output += _word_extras(text)
            continue
        if where["kind"] == "whole":
            flush_code()
            output += ["## 머리글·바닥글·각주", close_fences(text).strip("\n")]
            continue
        if marked and re.match(r"#{1,6} \S", text) and "\n" not in text:
            flush_code()
            output.append(text)
        elif text.strip():
            code.append(text)
    flush_code()
    flush_table()
    return output


# ---- Excel -------------------------------------------------------------------

_LITERAL_CELL = re.compile(r"(`{3,})text\n[^\n]*\n(.*)\n\1", re.S)


def _column(label):
    value = 0
    for char in label:
        value = value * 26 + ord(char) - 64
    return value


def _letters(value):
    label = ""
    while value:
        value, rest = divmod(value - 1, 26)
        label = chr(65 + rest) + label
    return label


def _address(value):
    match = re.fullmatch(r"([A-Z]{1,3})(\d+)", value)
    return int(match[2]), _column(match[1])


def _formula(text):
    """변환기가 적은 수식 기록에서 (보이는 값, 수식)을 꺼낸다."""
    match = re.match(r"formula: (.*?)\ncached_value: (.*?)(?=\ncached_raw: |\Z)", text, re.S)
    if match is None:
        return text, None
    value = "" if match[2] == '""' else "(값 없음)" if match[2] == "[unavailable]" else match[2]
    return value, match[1]


def _relative(formula, row, column):
    """끌어서 채운 수식을 한 번만 적도록 상대 위치로 바꾼 비교용 값."""
    def moved(match):
        col = match[2] if match[1] else f"C{_column(match[2]) - column}"
        line = match[4] if match[3] else f"R{int(match[4]) - row}"
        return f"[{match[1]}{col}{match[3]}{line}]"
    return re.sub(r"(?<![A-Za-z_])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(])", moved, formula)


def _number(value, version):
    """계산 오차로 붙은 끝자리만 뗀다(0.01999999999999602 → 0.02). 원래 자릿수가 긴 값은 그대로 둔다."""
    if not re.fullmatch(r"-?\d+\.\d{10,}(?:[eE][-+]?\d+)?", value):
        return value
    short = f"{float(value):.12g}"
    if version >= 5:
        # 유효 숫자 개수만으로 반올림하면 큰 금액의 소수 부분까지 사라진다.
        if ("e" in value.lower() or short in {"0", "-0", "inf", "-inf"}
                or abs(Decimal(value) - Decimal(short)) > Decimal("1e-14")):
            return value
    return short if len(short) + 6 <= len(value) and "e" not in short else value


def _sheet(name, cells, info, version):
    """값이 있는 칸을 빈 줄로 나뉜 덩어리마다 표 하나로 만들고 원본의 칸 범위를 적는다."""
    state = {"hidden": "숨긴 시트", "veryHidden": "숨긴 시트"}.get(info.get("state"))
    output = [f"## 시트 · {_title(name)}" + (f" ({state})" if state else "")]
    shown = {key: _formula(text) for key, text in cells.items()}
    grid = {key: value for key, (value, _) in shown.items()}
    if version >= 4:
        # 공백만 든 칸은 간격용이다. 그런 칸만 있는 줄·열은 표에 넣지 않는다.
        grid = {key: value for key, value in grid.items() if value.replace("\u00a0", " ").strip()}
        for key, value in grid.items():
            if version == 4 or (shown[key][1] is not None and re.search(r"(?m)^cached_type: n$", cells[key])):
                grid[key] = _number(value, version)
    used = {row for row, _ in grid}
    for merged in info.get("merged_ranges", []):
        start, _, end = merged["range"].partition(":")
        (top, left), (bottom, _) = _address(start), _address(end or start)
        # 세로로 합친 칸은 줄마다 값을 다시 적는다. 큰 병합은 실제로 쓰인 줄까지만 채운다.
        if (top, left) in grid:
            for row in range(top + 1, bottom + 1) if bottom - top < 1000 else ():
                if row in used:
                    grid.setdefault((row, left), grid[top, left])
    blocks = []
    for row in sorted(used):
        if blocks and row == blocks[-1][-1] + 1:
            blocks[-1].append(row)
        else:
            blocks.append([row])
    by_row = {}
    for (row, column), value in grid.items():
        by_row.setdefault(row, {})[column] = value
    for rows in blocks:
        columns = sorted({column for row in rows for column in by_row[row]})
        area = f"{_letters(columns[0])}{rows[0]}:{_letters(columns[-1])}{rows[-1]}"
        if len(rows) == 1 or len(columns) == 1:
            view = "\n\n".join(prose(" | ".join(value for column in columns if (value := by_row[row].get(column, "")).strip()))
                               if len(columns) > 1 else prose(by_row[row][columns[0]]) for row in rows)
            output.append(f"{view}")
            continue
        output += [f"{area}:", table([[by_row[row].get(column, "") for column in columns] for row in rows])]
    formulas = {}
    for (row, column), (_, formula) in sorted(shown.items(), key=lambda item: (item[0][1], item[0][0])):
        if formula is not None:
            formulas.setdefault((column, _relative(formula, row, column)), []).append((row, formula))
    if formulas:
        lines = []
        for (column, _), found in formulas.items():
            letter = _letters(column)
            place = f"{letter}{found[0][0]}" + (f"~{letter}{found[-1][0]} ({len(found)}칸)" if len(found) > 1 else "")
            formula = found[0][1].replace("\n", " ")
            mark = "`" * (max((len(run) for run in re.findall(r"`+", formula)), default=0) + 1)
            lines.append(f"- {place}: {mark}{formula}{mark}")
        output += ["### 수식", "\n".join(lines)]
    hidden = ["행 " + ", ".join(map(str, info["hidden_rows"][:50]))] if info.get("hidden_rows") else []
    hidden += ["열 " + ", ".join(_letters(item["start"]) + ("" if item["start"] == item["end"] else "~" + _letters(item["end"]))
                                for item in info["hidden_columns"][:50])] if info.get("hidden_columns") else []
    if hidden:
        output.append("원본에서 숨긴 부분: " + " · ".join(hidden))
    return output, _title(name)


def _workbook(units, parts, version):
    structure, sheets, ranges, order, extras = {}, {}, {}, [], []
    for unit in units:
        where, text = unit["location"], parts[unit["unit_id"]]
        if version >= 4 and unit["unit_id"] == "workbook-notes":
            extras = _workbook_notes(text)
            continue
        if where["kind"] != "cells":
            combined = version >= 4 and unit["unit_id"] == "workbook-structure"
            match = re.search(r"```json\n(.*?)\n```" if combined else r"```json\n(.*)\n```", text, re.S)
            if combined:
                # 구조 뒤에 함께 보관한 그림·메모도 셀 본문 다음에 표시한다.
                notes = text[match.end():] if match else text
                extras.extend(_workbook_notes(notes.strip("\n")))
            try:
                structure = json.loads(match[1]) if match else {}
            except ValueError:
                structure = {}  # 사용자가 구조 설명을 고친 경우에도 칸 내용은 그대로 조립한다.
            continue
        if where["sheet"] not in sheets:
            order.append(where["sheet"])
        cells = sheets.setdefault(where["sheet"], {})
        if ":" in where["cells"]:
            # 범위 전체의 글을 개별 칸에 배분하거나 겹치는 칸의 값으로 덮어쓰지 않는다.
            ranges.setdefault(where["sheet"], []).extend([f"### 범위 · {where['cells']}", close_fences(text)])
            continue
        literal = _LITERAL_CELL.fullmatch(text)
        cells[_address(where["cells"])] = literal[2] if literal else text
    info = {sheet["name"]: sheet for sheet in structure.get("sheets", [])}
    output = []
    for name in order:
        blocks, title = _sheet(name, sheets[name], info.get(name, {}), version)
        blocks.extend(ranges.get(name, []))
        output.append((blocks, title))
    empty = [name for name in info if name not in sheets]
    if empty:
        output.append((["내용이 없는 시트: " + ", ".join(empty)], ""))
    names = [f"- {item['attributes'].get('name', '')}: `{item['text']}`" for item in structure.get("defined_names", [])
             if item["text"] and "#REF!" not in item["text"] and not item["attributes"].get("name", "").startswith("_xlnm.")]
    if names:
        output.append((["## 이름을 붙인 범위", "\n".join(names)], ""))
    if extras:
        output.append((["## 글상자·그림·메모", *extras], ""))
    return output


def _workbook_notes(text):
    """시트 위에 놓인 글상자·그림·메모. 놓인 자리가 제목이다."""
    output = []
    for part in re.split(r"(?m)^(?=### )", text):
        heading, _, body = part.partition("\n")
        if part.strip():
            output += [heading, *([close_fences(body).strip("\n")] if heading == "### 메모" else _word_extras(body.strip("\n")))]
    return output


# ---- 조립 --------------------------------------------------------------------

def render(units, parts, *, method, warnings=(), corrected=(), recovered=(), version=6):
    """단위를 순서대로 조립한 본문. corrected 중 recovered로 표시한 그림 문자 복구만 도형을 해석한다.

    version은 위키 정리 판본이다. 이미 접수한 3판 작업은 같은 본문으로 복원해야 하므로 결과가 달라지는 변경은 판본으로 나눈다.
    """
    kinds = Counter(unit["location"]["kind"] for unit in units)
    if version >= 4:
        parts = {**parts, **{unit["unit_id"]: plain_arrows(parts[unit["unit_id"]], bullets=unit["location"]["kind"] == "pages")
                             for unit in units if unit["unit_id"] not in corrected}}
    if kinds["cells"] and set(kinds) <= {"cells", "whole"}:
        sections = _workbook(units, parts, version)
    elif method == "docx_text" and (set(kinds) <= {"paragraphs", "table_cells"} or version >= 4
            and (kinds["paragraphs"] or kinds["table_cells"])
            and set(kinds) <= {"paragraphs", "table_cells", "blocks", "whole"}):
        marked = any("docx_heading_and_list_marks_from_paragraph_styles" in item for item in warnings)
        return "\n\n".join(_document(units, parts, marked)) + "\n"
    else:
        sections, running = [], None
        if version >= 4:
            running = (*_running_lines([parts[unit["unit_id"]] for unit in units if unit["location"]["kind"] == "pages"
                                        and unit["unit_id"] not in corrected], version), set())
        for unit in units:
            where, text = unit["location"], parts[unit["unit_id"]]
            if (version >= 6 and where["kind"] == "slides" and unit["unit_id"] in corrected
                    and unit["unit_id"] not in recovered):
                sections.append(([close_fences(text)], ""))
            elif where["kind"] == "slides" and (unit["unit_id"] not in corrected or re.search(r"^### 도형: ", text, re.M)):
                sections.append(_slide(where["start"], text, version))
            elif where["kind"] == "pages" and unit["unit_id"] not in corrected and len(units) > 1:
                sections.append(_page("쪽" if method == "pdf_text" or unit["unit_id"].startswith("page-") else "이미지",
                                      where["start"], text, running, version))
            elif where["kind"] in {"slides", "pages"}:
                label = "슬라이드" if where["kind"] == "slides" else "쪽"
                text = close_fences(text).strip("\n")
                lead = [] if re.match(r"## ", text) or len(units) == 1 else [f"## {label} {where['start']}"]
                sections.append(([*lead, text], ""))
            else:
                sections.append(([close_fences(text)], ""))
    titled = [(blocks[0].removeprefix("## "), name) for blocks, name in sections if name]
    output = [block for blocks, _ in sections for block in blocks if block.strip()]
    if len(titled) >= TOC_MIN_UNITS:
        output.insert(0, "## 목차\n\n" + "\n".join("- " + heading for heading, _ in titled))
    return "\n\n".join(output) + "\n"
