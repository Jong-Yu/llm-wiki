"""등록 본문을 `## ` 제목으로 나누고, 앞에 장이 끼어 번호만 밀린 절을 같은 절로 알아본다.

비교 화면(서버)과 묶음 재사용(개인 PC)이 같은 기준을 쓴다. 제목 줄의 번호와 자동으로 만든 목차만 무시하며
본문의 글자는 하나도 무시하지 않는다.
"""

import re

_HEADING = re.compile(r"^## ", re.M)
_NUMBER = re.compile(r"\A(## (?:슬라이드|쪽|이미지)) (\d+)(?= · |\r?\n|\Z)")
_FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})[^\n]*", re.M)
TOC = "## 목차\n"
_TOC_ROW = re.compile(r"- (?:슬라이드|쪽|이미지) \d+(?: · .*)?")


def heading_starts(text):
    """코드 울타리 밖에 있는 `## ` 제목의 시작 위치."""
    fences, opened = [], None
    for match in _FENCE.finditer(text):
        mark = match[1]
        if opened is None:
            opened = (mark, match.start())
        elif mark[0] == opened[0][0] and len(mark) >= len(opened[0]) and match[0].strip() == mark:
            fences.append((opened[1], match.end()))
            opened = None
    if opened is not None:
        fences.append((opened[1], len(text)))
    result, at = [], 0
    for match in _HEADING.finditer(text):
        while at < len(fences) and fences[at][1] <= match.start():
            at += 1
        if at == len(fences) or match.start() < fences[at][0]:
            result.append(match.start())
    return result


def split(text):
    """겹침 없이 빠짐없이 덮는 (시작, 끝) 목록. 첫 제목 앞의 글은 따로 둔다."""
    points = heading_starts(text)
    if not points or points[0]:
        points = [0, *points]
    return [(start, end) for start, end in zip(points, [*points[1:], len(text)]) if start < end]


def is_toc(section):
    """자동으로 만든 목차인지 본다. 사람이 쓴 `## 목차` 절에는 다른 내용이 있을 수 있어 보통 절로 다룬다."""
    rows = [row.rstrip() for row in section.splitlines()[1:] if row.strip()]
    return section.startswith(TOC) and bool(rows) and all(_TOC_ROW.fullmatch(row) for row in rows)


def number(section):
    """제목 줄에 자동으로 붙은 번호. 없으면 None."""
    match = _NUMBER.match(section)
    return int(match[2]) if match else None


def copied_toc(text):
    """목차가 이 글의 번호 있는 제목을 빠짐없이 차례대로 옮긴 것인지 본다. 한 줄이라도 다르면 사람이 고친 목차다."""
    sections = [text[start:end] for start, end in split(text)]
    titles = ["- " + section.split("\n", 1)[0][3:].strip() for section in sections if number(section) is not None]
    tocs = [section for section in sections if is_toc(section)]
    return len(tocs) == 1 and ([row.strip() for row in tocs[0].splitlines()[1:] if row.strip()]
                               == [title for title in titles if " · " in title])


def shape(section, *, copied):
    """제목의 번호만 자리표로 바꾼 절. 제목을 그대로 옮긴 목차(copied)는 내용을 보지 않는다."""
    return TOC if copied and is_toc(section) else _NUMBER.sub("\\1 \0", section, count=1)
