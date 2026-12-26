"""PDF 쪽에서 선으로 칸을 나눈 표를 찾아 Markdown 표로 바꾼다(D-200).

PDF에는 표 정보가 없어 쪽의 가로·세로 선이 만나는 칸에 글자를 나눠 담는다. 선이 없는 표는 추정하지 않는다.
글자를 만들거나 고치지 않으며, 쪽 본문의 표 글자를 모두 칸에서 다시 찾은 때만 그 자리를 표로 바꾼다.
"""
from bisect import bisect_right
from collections import Counter
import re

from . import source_conversion_relations as shapes

SNAP = 2.0          # pt. 이 안의 선은 같은 줄로 본다.
MIN_CELL = 6.0      # pt. 이보다 좁은 칸은 이중선 등으로 보고 합친다.
MAX_SEGMENTS = 4000
MAX_CELLS = 5000
MARK = "[표 {} · 선으로 나눈 칸을 위치로 읽음]"


def _segments(page, pdfium_c, ctypes):
    """가로선 (y, 왼쪽, 오른쪽)과 세로선 (x, 아래, 위)."""
    flat, upright = [], []
    width, height = page.get_size()
    for item in page.get_objects(filter=(pdfium_c.FPDF_PAGEOBJ_PATH,)):
        points, starts = shapes._pdf_points(item, pdfium_c, ctypes)
        if len(points) < 2 or len(points) > 200:
            continue
        for first, last in zip(starts, [*starts[1:], len(points)]):
            part = points[first:last]
            if not part:
                continue
            x0, x1 = min(x for x, _ in part), max(x for x, _ in part)
            y0, y1 = min(y for _, y in part), max(y for _, y in part)
            if x1 - x0 > width * .98 and y1 - y0 > height * .98:
                continue  # 쪽 배경
            if y1 - y0 <= SNAP and x1 - x0 > MIN_CELL:
                flat.append(((y0 + y1) / 2, x0, x1))
            elif x1 - x0 <= SNAP and y1 - y0 > MIN_CELL:
                upright.append(((x0 + x1) / 2, y0, y1))
            elif shapes._rectangle(part, [0]) is not None:
                flat += [(y0, x0, x1), (y1, x0, x1)]
                upright += [(x0, y0, y1), (x1, y0, y1)]
        if len(flat) + len(upright) > MAX_SEGMENTS:
            return [], []
    return flat, upright


def _groups(flat, upright):
    """서로 만나는 선끼리 묶는다."""
    parent = list(range(len(flat) + len(upright)))

    def find(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index
    for i, (y, x0, x1) in enumerate(flat):
        for j, (x, y0, y1) in enumerate(upright, len(flat)):
            if x0 - SNAP <= x <= x1 + SNAP and y0 - SNAP <= y <= y1 + SNAP:
                parent[find(i)] = find(j)
    groups = {}
    for index in range(len(parent)):
        rows, columns = groups.setdefault(find(index), ([], []))
        (rows if index < len(flat) else columns).append(flat[index] if index < len(flat) else upright[index - len(flat)])
    return groups.values()


def _positions(values):
    """가까운 좌표를 하나로 모은 오름차순 목록."""
    output = []
    for value in sorted(values):
        if not output or value - output[-1] > MIN_CELL:
            output.append(value)
    return output


def _covered(lines, at, start, end):
    """좌표 at에 있는 선들이 start~end의 대부분을 지나면 칸 경계다."""
    reach = 0.0
    for place, first, last in lines:
        if abs(place - at) <= MIN_CELL:
            reach += max(0.0, min(last, end) - max(first, start))
    return reach >= (end - start) * .6


def _characters(textpage, pdfium_c, ctypes):
    """읽는 순서의 (문자, 가운데 x, 가운데 y, 왼쪽, 오른쪽, 폭 시작, 폭 끝, 높이). 위치 없는 공백·줄바꿈은 앞 글자를 따른다."""
    output, place, half = [], None, 0
    values = [ctypes.c_double() for _ in range(4)]
    loose = pdfium_c.FS_RECTF()
    for index in range(textpage.count_chars()):
        code = pdfium_c.FPDFText_GetUnicode(textpage, index)
        if 0xD800 <= code < 0xDC00:
            half = code
            continue
        if 0xDC00 <= code < 0xE000:
            # 둘로 나뉜 글자는 합치고, 짝이 없으면 읽지 못한 글자로 적는다.
            code = 0x10000 + (half - 0xD800 << 10) + code - 0xDC00 if half else 0xFFFD
        half = 0
        # U+0002·U+FFFE는 PDFium이 줄 끝 붙임표 자리에 넣는 내부 표시다.
        char = "-" if code in (2, 0xFFFE) else chr(code)
        if not char.isspace() and pdfium_c.FPDFText_GetCharBox(textpage, index, *(ctypes.byref(value) for value in values)):
            left, right, bottom, top = (value.value for value in values)
            if pdfium_c.FPDFText_GetLooseCharBox(textpage, index, ctypes.byref(loose)):
                # 글자 폭에는 앞뒤 여백이 들어 있어 '1'처럼 좁은 글자 옆을 띄어쓰기로 보지 않는다.
                place = (left + right) / 2, (bottom + top) / 2, left, right, loose.left, loose.right, loose.top - loose.bottom
            else:
                place = (left + right) / 2, (bottom + top) / 2, left, right, left, right, top - bottom
        if place is not None and char != "\x00":
            output.append((char, *place))
    return _in_reading_order(output)


def _in_reading_order(characters):
    """한 줄 안에서 문장부호 등이 늦게 저장된 경우만 왼쪽부터 다시 세우고, 벌어진 곳에 띄어쓰기를 둔다."""
    output, line = [], []

    def flush():
        shown = [item for item in line if not item[0].isspace()]
        back = sum(after[1] < before[1] - 1 for before, after in zip(shown, shown[1:]))
        tall = max((item[2] for item in shown), default=0) - min((item[2] for item in shown), default=0)
        wide = sorted(item[4] - item[3] for item in shown)
        # 뒤로 가는 곳이 많으면 뒤집힌 글, 높이가 다르면 여러 줄이 섞인 것이므로 저장 순서를 따른다.
        if not back or back > len(shown) * .3 or tall > wide[len(wide) // 2] * 1.2:
            output.extend(line)
        else:
            shown.sort(key=lambda item: item[1])
            for before, item in zip([None, *shown], shown):
                if before and item[5] - before[6] > wide[len(wide) // 2] * .25:
                    output.append((" ", *before[1:]))
                output.append(item)
        line.clear()
    for item in characters:
        if item[0] in "\r\n":
            flush()
            output.append(item)
        else:
            last = next((before for before in reversed(line) if not before[0].isspace()), None)
            if last and not item[0].isspace() and item[1] < last[1] and last[2] - item[2] > .8 * min(last[7], item[7]):
                # 줄바꿈 없이 저장된 다음 줄. 아래 줄의 왼쪽으로 돌아간 곳에서 나눈다.
                flush()
                output.append(("\n", *last[1:]))
            line.append(item)
    flush()
    return output


def page_text(document, index):
    """쪽에 저장된 글자를 줄 순서대로 읽는다. 표의 칸도 같은 글자에서 나누므로 서로 어긋나지 않는다."""
    import ctypes
    import pypdfium2.raw as pdfium_c
    page = document[index]
    try:
        textpage = page.get_textpage()
        try:
            text = "".join(char for char, *_ in _characters(textpage, pdfium_c, ctypes))
        finally:
            textpage.close()
    finally:
        page.close()
    return "\n".join(_page_lines(text))


def _page_lines(text):
    return [line.rstrip() for line in re.split(r"\r\n|\r|\n", text)]


def _crossing_lines(characters, cell_at):
    """띄어쓰기보다 좁은 간격으로 칸 경계를 가로지르는 줄의 글자 번호. 표와 겹쳐 놓인 바깥 글이다."""
    output, line = set(), []
    for index, (char, *_) in enumerate([*characters, ("\n",)]):
        if char in "\r\n":
            if any(-3 < characters[b][3] - characters[a][4] < 4
                   and cell_at(*characters[a][1:3]) != cell_at(*characters[b][1:3]) for a, b in zip(line, line[1:])):
                output.update(line)
            line = []
        elif not char.isspace():
            line.append(index)
    return output


def _table(rows, columns, characters):
    xs = _positions([x for x, _, _ in columns] + [value for _, x0, x1 in rows for value in (x0, x1)])
    ys = _positions([y for y, _, _ in rows] + [value for _, y0, y1 in columns for value in (y0, y1)])[::-1]
    if len(xs) < 3 or len(ys) < 3 or (len(xs) - 1) * (len(ys) - 1) > MAX_CELLS:
        return None
    height, width = len(ys) - 1, len(xs) - 1
    owner = {}
    for row in range(height):
        for column in range(width):
            if (row, column) in owner:
                continue
            right, bottom = column, row
            while right + 1 < width and (row, right + 1) not in owner and not _covered(
                    columns, xs[right + 1], ys[row + 1], ys[row]):
                right += 1
            while bottom + 1 < height and not any(_covered(rows, ys[bottom + 1], xs[at], xs[at + 1])
                                                  for at in range(column, right + 1)):
                bottom += 1
            for r in range(row, bottom + 1):
                for c in range(column, right + 1):
                    owner[r, c] = (row, column, bottom, right)
    found = {(row, column): [] for row, column, _, _ in owner.values()}

    def cell_at(x, y):
        if not (xs[0] <= x < xs[-1] and ys[-1] < y <= ys[0]):
            return None
        row = next(index for index in range(height) if y > ys[index + 1])
        return owner[row, bisect_right(xs, x) - 1][:2]
    crossing = _crossing_lines(characters, cell_at)
    # 같은 값이 표 밖에 반복돼도 칸에 실제로 넣은 글자의 줄만 교체한다.
    inside, outside, line_number = set(), set(), 0
    for index, (char, x, y, *_) in enumerate(characters):
        if char == "\r" or (char == "\n" and (not index or characters[index - 1][0] != "\r")):
            line_number += 1
        if index not in crossing and (key := cell_at(x, y)) is not None:
            found[key].append(char)
            if not char.isspace():
                inside.add(line_number)
        elif not char.isspace():
            outside.add(line_number)
    if inside & outside:
        return None  # 한 줄에 바깥 글이 섞이면 줄 단위로 바꾸지 않는다.
    texts = {key: "\n".join(line.strip() for line in re.split(r"[\r\n]+", "".join(chars)) if line.strip())
             for key, chars in found.items()}
    filled = sum(bool(value) for value in texts.values())
    if len(texts) < 4 or filled < max(4, len(texts) * .5):
        return None  # 빈 상자가 대부분이면 표가 아니라 도식·장식이다.
    grid = []
    for row in range(height):
        line = []
        for column in range(width):
            top, left, _, right = owner[row, column]
            # 세로로 합친 칸은 줄마다 다시 적고, 가로로 합친 칸은 첫 칸에만 적는다.
            line.append(texts[top, left] if column == left else "")
        grid.append(line)
    keep = [column for column in range(width) if any(line[column] for line in grid)]
    grid = [[line[column] for column in keep] for line in grid if any(line)]
    if len(grid) < 2 or len(keep) < 2:
        return None
    lines = _page_lines("".join(item[0] for item in characters))
    return {"box": (xs[0], ys[-1], xs[-1], ys[0]), "grid": grid, "texts": list(texts.values()),
            "source_lines": {number: lines[number] for number in sorted(inside)}}


def page_tables(document, index):
    """쪽의 표를 위에서 아래 순서로 돌려준다."""
    import ctypes
    import pypdfium2.raw as pdfium_c
    page = document[index]
    try:
        flat, upright = _segments(page, pdfium_c, ctypes)
        if len(flat) < 2 or len(upright) < 1:
            return []
        textpage = page.get_textpage()
        try:
            groups = [group for group in _groups(flat, upright) if len(group[0]) > 1 and group[1]]
            characters = _characters(textpage, pdfium_c, ctypes) if groups else []
            found = [table for rows, columns in groups if (table := _table(rows, columns, characters))]
        finally:
            textpage.close()
    finally:
        page.close()
    found.sort(key=lambda table: (-table["box"][3], table["box"][0]))
    # 표 안의 작은 격자는 바깥 표에 이미 들어 있다.
    return [table for table in found if not any(other is not table and shapes._within(table["box"], other["box"], SNAP)
                                                and other["box"] != table["box"] for other in found)]


def _view(grid):
    def cell(value):
        # 칸 너비 때문에 나뉜 줄은 잇고, 글머리표로 시작하는 줄만 새 항목으로 나눈다.
        output = ""
        for line in value.split("\n"):
            item = re.match(r"[\ue000-\uf8ff•▪◦]\s*", line)
            line = re.sub(r"\s+", " ", line[item.end():] if item else line).strip()
            output += (" / " if item else " ") + line if output else line
        return output.replace("|", "\\|")
    lines = ["| " + " | ".join(map(cell, row)) + " |" for row in grid]
    return "\n".join([lines[0], "|" + " --- |" * len(grid[0]), *lines[1:]])


def replace_tables(text, tables):
    """쪽 본문과 표에서 함께 확인한 줄을 한 번씩만 교체한다."""
    lines, candidates, claims = text.split("\n"), [], Counter()
    for table in tables:
        source = table.get("source_lines")
        if source is None:
            # 위치 기록이 없는 표는 모든 행이 순서대로 한 번만 나타나야 한다.
            rows = [" ".join(row) for row in table["grid"]]
            starts = [i for i in range(len(lines)) if lines[i:i + len(rows)] == rows]
            if len(starts) != 1:
                continue
            source = dict(enumerate(rows, starts[0]))
        if not source or any(i >= len(lines) or lines[i] != line for i, line in source.items()):
            continue
        claims.update(source.keys())
        candidates.append((source, table))
    count = 0
    for source, table in candidates:
        if any(claims[i] != 1 for i in source):
            continue  # 두 표가 같은 줄을 차지하면 어느 쪽으로도 바꾸지 않는다.
        count += 1
        for i in source:
            lines[i] = None  # 여러 표를 처리하는 동안 원래 줄 번호를 유지한다.
        lines[min(source)] = "\n" + MARK.format(count) + "\n" + _view(table["grid"]) + "\n"
    return "\n".join(line for line in lines if line is not None), count
