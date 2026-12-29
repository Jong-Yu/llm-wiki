"""앞에 장이 끼거나 빠져 제목의 번호와 목차만 달라진 묶음의 결과를 현재 번호와 줄로 옮긴다.

확실히 옮길 수 없는 표현이 하나라도 있으면 ValueError를 내고, 호출자는 그 묶음을 AI에 다시 맡긴다.
"""

import re

from core.common import numbered_sections

_BREAKS = re.compile(r"\r\n|[\n\r]")
_HEADED = re.compile(r"(슬라이드|쪽|이미지) (\d+)(?= · )")
_AUTOMATIC = re.compile(r"^((?:## |- )(?:슬라이드|쪽|이미지) )(\d+)(?= · |\r?$)", re.M)
_LABEL = r"(?:슬라이드|이미지|페이지|(?<![가-힣])쪽|slides?|pages?)"
_MENTION = re.compile(rf"{_LABEL}[ \t]*(\d+)|(?<![\d.])(\d+)[ \t]*(?:번째|번)?[ \t]*(?:슬라이드|이미지|페이지|쪽|slides?\b|pages?\b)", re.I)
_NUMBERED = re.compile(rf"\d[ \t]*(?:번째[ \t]*)?(?:행|줄)|\bL\d|{_MENTION.pattern}", re.I)
NOTE = " (줄과 장 번호는 이전 버전 기준)"
# 추출 결과 안에서 다른 항목을 가리키는 이름. 'p3' 같은 이름도 장 번호가 아니다.
_REFERENCES = {"id", "subject", "object", "source_entity"}
NOTES = {"question", "reason", "recommendation"}


def note(value):
    """AI가 풀어 쓴 안내문. 숫자가 줄 번호인지 행 수인지 확실히 가릴 수 없어 고치지 않고 옛 기준임을 덧붙인다."""
    return value + NOTE if _NUMBERED.search(value) and not value.endswith(NOTE) else value


class _Side:
    """묶음 글의 절마다 두 줄 좌표의 시작과 줄 수를 센다."""

    def __init__(self, text, lines):
        self.sections = []
        number, anchor = lines["number"], lines["anchor"]
        for start, end in numbered_sections.split(text):
            section = text[start:end]
            rows = section.splitlines()
            breaks = len(_BREAKS.findall(section))
            self.sections.append({"text": section, "rows": rows, "number": number, "anchor": anchor,
                                  "count": len(rows),
                                  # 줄바꿈 없이 끝난 마지막 줄도 근거가 될 수 있다.
                                  "breaks": breaks + (not section.endswith(("\n", "\r")))})
            number, anchor = number + len(rows), anchor + breaks


def _toc_rows(before, after):
    """목차 줄의 옮길 자리. 같은 제목의 수가 달라졌으면 어느 줄인지 알 수 없어 넣지 않는다."""
    def title(row):
        return re.sub(r"\A- (슬라이드|쪽|이미지) \d+(?= · )", r"- \1", row)
    old, new = {}, {}
    for rows, found in ((before, old), (after, new)):
        for at, row in enumerate(rows):
            if at and row.strip():
                found.setdefault(title(row), []).append(at)
    places = {0: 0}
    for key, rows in old.items():
        if len(rows) == len(new.get(key, ())):
            places.update(zip(rows, new[key]))
    # 읽은 범위의 양 끝은 목차의 양 끝으로 옮긴다. 근거가 가리키는 줄에는 쓰지 않는다.
    ends = [max(at for at, row in enumerate(rows) if row.strip()) for rows in (before, after)]
    bounds = {**places, ends[0]: ends[1]}
    for at in range(ends[0] + 1, len(before)):
        bounds[at] = min(ends[1] + at - ends[0], len(after) - 1)
    return places, bounds


class Shift:
    def __init__(self, before, after, *, before_lines, after_lines):
        self.old, self.new = _Side(before, before_lines), _Side(after, after_lines)
        if len(self.old.sections) != len(self.new.sections):
            raise ValueError("절의 수가 다르다.")
        self.before, self.after = before, after
        self.toc, self.bounds, self.numbers, self.titles, self.listed = {}, {}, {}, {}, False
        # 옛 글에서 번호가 바뀐 자리: (시작, 끝, 새 번호). 없어진 목차 줄은 새 번호가 None이다.
        self.edits, at = [], 0
        for index, (old, new) in enumerate(zip(self.old.sections, self.new.sections)):
            if numbered_sections.is_toc(old["text"]):
                self.toc[index], self.bounds[index] = _toc_rows(old["rows"], new["rows"])
                self.listed = self.listed or old["rows"] != new["rows"]
                start = at
                for number, row in enumerate(old["text"].splitlines(keepends=True)):
                    if match := _AUTOMATIC.match(row):
                        place = self.toc[index].get(number)
                        self.edits.append((start + match.start(2), start + match.end(2),
                                           None if place is None else _AUTOMATIC.match(new["rows"][place])[2]))
                    start += len(row)
            else:
                first, second = (numbered_sections.number(side["text"]) for side in (old, new))
                if first is not None:
                    if self.numbers.setdefault(first, second) != second:
                        raise ValueError("같은 번호의 제목이 둘이다.")
                    match = _AUTOMATIC.match(old["text"])
                    self.edits.append((at + match.start(2), at + match.end(2), str(second)))
                    self.titles[first] = old["rows"][0][match.end(2):].rstrip()
            at += len(old["text"])
        self.renamed = self.listed or any(first != second for first, second in self.numbers.items())
        self.plain = _AUTOMATIC.sub(r"\1", after)

    def _place(self, value, key, size, rows):
        for index, (old, new) in enumerate(zip(self.old.sections, self.new.sections)):
            at = value - old[key]
            if 0 <= at < old[size]:
                if index in self.toc:
                    if at not in rows[index]:
                        raise ValueError("없어진 목차 줄을 가리킨다.")
                    at = rows[index][at]
                return new[key] + at
        raise ValueError("묶음 밖의 줄을 가리킨다.")

    def line(self, value):
        return self._place(value, "number", "count", self.toc)

    def bound(self, value):
        """읽었다고 알린 범위의 끝. 목차가 길어졌으면 지금 목차 전체를 가리킨다."""
        return self._place(value, "number", "count", self.bounds)

    def anchor(self, value):
        return self._place(value, "anchor", "breaks", self.toc)

    def quote(self, value):
        """원문을 그대로 옮긴 근거. 옛 글에서 찾은 자리의 제목 번호만 바꾸고 지금 글에 있는지 확인한다."""
        results, at = set(), self.before.find(value) if value else -1
        while at >= 0:
            end, pieces, last = at + len(value), [], at
            for start, stop, number in self.edits:
                if stop <= at or start >= end:
                    continue
                if start < at or stop > end or number is None:
                    raise ValueError("옮길 수 없는 제목을 인용했다.")
                pieces += [self.before[last:start], number]
                last = stop
            results.add("".join([*pieces, self.before[last:end]]))
            at = self.before.find(value, at + 1)
        if not results:
            results = {self._text(value)}
        if len(results) != 1:
            raise ValueError("인용한 곳이 여럿이다.")
        result = results.pop()
        if value in self.before and result not in self.after:
            raise ValueError("인용한 글이 지금 묶음에 없다.")
        return result

    def _text(self, value):
        """이름과 값. 바뀐 제목을 통째로 적은 것만 옮기고, 번호만 적었으면 어느 장인지 가릴 수 없다."""
        if value in self.plain:
            return value

        def heading(match):
            number = int(match[2])
            title = self.titles.get(number)
            return (f"{match[1]} {self.numbers[number]}"
                    if title and value.startswith(title, match.end()) else match[0])
        result, checked = _HEADED.sub(heading, value), _HEADED.sub(
            lambda match: "" if heading(match) != match[0] else match[0], value)
        for match in _MENTION.finditer(checked):
            number = int(match[1] or match[2])
            if self.numbers.get(number, None if self.listed else number) != number:
                raise ValueError("어느 장의 번호인지 가릴 수 없다.")
        return result

    def renumber(self, value, key=None):
        if not self.renamed or isinstance(value, str) and key in _REFERENCES:
            return value
        if isinstance(value, str):
            return note(value) if key in NOTES else self.quote(value) if key in {"evidence", "quote"} else self._text(value)
        if isinstance(value, dict):
            return {name: self.renumber(item, name) for name, item in value.items()}
        if isinstance(value, list):
            return [self.renumber(item, key) for item in value]
        return value
