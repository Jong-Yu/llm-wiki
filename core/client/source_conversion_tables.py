"""PDF 쪽에서 선으로 칸을 나눈 표를 찾아 Markdown 표로 바꾼다(D-199).

PDF에는 표 정보가 없어 쪽의 가로·세로 선이 만나는 칸에 글자를 나눠 담는다. 선이 없는 표는 추정하지 않는다.
글자를 만들거나 고치지 않으며, 쪽 본문의 표 글자를 모두 칸에서 다시 찾은 때만 그 자리를 표로 바꾼다.
"""
from bisect import bisect_right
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
    """저장된 순서의 (문자, 가운데 x, 가운데 y, 왼쪽, 오른쪽). 위치 없는 공백·줄바꿈은 앞 글자를 따른다."""
    output, place = [], None
    values = [ctypes.c_double() for _ in range(4)]
    for index in range(textpage.count_chars()):
        char = chr(pdfium_c.FPDFText_GetUnicode(textpage, index))
        if not char.isspace() and pdfium_c.FPDFText_GetCharBox(textpage, index, *(ctypes.byref(value) for value in values)):
            left, right, bottom, top = (value.value for value in values)
            place = (left + right) / 2, (bottom + top) / 2, left, right
        if place is not None and char != "\x00":
            output.append((char, *place))
    return output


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
    for index, (char, x, y, _, _) in enumerate(characters):
        if index not in crossing and (key := cell_at(x, y)) is not None:
            found[key].append(char)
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
    return {"box": (xs[0], ys[-1], xs[-1], ys[0]), "grid": grid, "texts": list(texts.values())}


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


def _plain(text):
    return "".join(char for char in text if char.isalnum())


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
    """쪽 본문에서 표 글자 줄을 표로 바꾼 글과 바꾼 표 수. 칸에서 찾지 못한 줄은 그대로 남긴다."""
    lines, count = text.split("\n"), 0
    for table in tables:
        cells = [value for value in map(_plain, table["texts"]) if value]
        rows = ["".join(map(_plain, row)) for row in table["grid"]]
        used = [index for index, line in enumerate(lines) if (value := _plain(line)) and (
            any(value in cell for cell in cells) or any(value in row for row in rows))]
        # 같은 짧은 글이 표 밖에도 있을 수 있어 가장 길게 이어진 묶음만 표 자리로 본다.
        runs = []
        for index in used:
            if runs and index - runs[-1][-1] <= 2:
                runs[-1].append(index)
            else:
                runs.append([index])
        if not runs:
            continue
        run = max(runs, key=lambda run: sum(len(_plain(lines[index])) for index in run))
        if sum(len(_plain(lines[index])) for index in run) < sum(map(len, cells)) * .95:
            continue
        count += 1
        kept = [lines[index] for index in range(run[0], run[-1] + 1) if index not in run and lines[index].strip()]
        lines[run[0]:run[-1] + 1] = ["", MARK.format(count), _view(table["grid"]), "", *kept]
    return "\n".join(lines), count
