"""앞에 장이 끼거나 빠져 제목의 번호와 목차만 달라진 묶음의 결과를 현재 번호와 줄로 옮긴다.

확실히 옮길 수 없는 표현이 하나라도 있으면 ValueError를 내고, 호출자는 그 묶음을 AI에 다시 맡긴다.
"""

import re

from core.common import numbered_sections

_BREAKS = re.compile(r"\r\n|[\n\r]")
_LABEL = r"(?:슬라이드|쪽|이미지|페이지|slides?|pages?|\bp\.?)"
_SPAN = r"[ \t]*[~\-–—][ \t]*"
_MENTION = re.compile(rf"(?P<lead>{_LABEL}[ \t]*)(?P<after>\d+(?:{_SPAN}\d+)?)"
                      rf"|(?<![\d.])(?P<before>\d+(?:{_SPAN}\d+)?)(?P<tail>[ \t]*(?:번째|번)?[ \t]*{_LABEL}(?![A-Za-z]))", re.I)
# '슬라이드 3, 5'나 '슬라이드 3개'처럼 번호 하나로 볼 수 없는 말
_AUTOMATIC = re.compile(r"^(?:## |- )(?:슬라이드|쪽|이미지) \d+(?= · |\r?$)", re.M)
_JOIN = r"(?:[~\-–—,/·&]|및|와|과|나|이나|또는|그리고|에서|부터)"
_UNCLEAR = re.compile(rf"\s*(?:{_JOIN}\s*(?:{_LABEL}\s*)?\d|\.\d|개|장|분량|번째)", re.I)
_UNCLEAR_BEFORE = re.compile(rf"(?:\d\s*{_JOIN}|총|전체|모두|약|최대|최소)\s*\Z")


def _numbers(match):
    return [int(number) for number in re.findall(r"\d+", match["after"] or match["before"])]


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
    """목차 줄의 옮길 자리. 같은 제목이 여러 번이면 순서대로 짝짓고, 없는 줄은 넣지 않는다."""
    def title(row):
        return re.sub(r"\A- (슬라이드|쪽|이미지) \d+(?= · )", r"- \1", row)
    places, free = {}, {}
    for at, row in enumerate(after):
        free.setdefault(title(row), []).append(at)
    for at, row in enumerate(before):
        same = free.get(title(row))
        if row.strip() and same:
            places[at] = same.pop(0)
    places[0] = 0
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
        self.toc, self.bounds, self.numbers, renamed = {}, {}, {}, False
        for index, (old, new) in enumerate(zip(self.old.sections, self.new.sections)):
            if numbered_sections.is_toc(old["text"]):
                self.toc[index], self.bounds[index] = _toc_rows(old["rows"], new["rows"])
                renamed = renamed or old["rows"] != new["rows"]
                continue
            first, second = (numbered_sections.number(side["text"]) for side in (old, new))
            if first is not None and self.numbers.setdefault(first, second) != second:
                raise ValueError("같은 번호의 제목이 둘이다.")
        self.moved = any(first != second for first, second in self.numbers.items())
        # 제목과 목차 줄의 맨 앞 번호만 빼고 본다. 제목의 'P3' 같은 이름도 장 번호로 잘못 바꿀 수 있다.
        mentions = [match for index, section in enumerate(self.old.sections)
                    for match in _MENTION.finditer(_AUTOMATIC.sub("", section["text"], count=0 if index in self.toc else 1))]
        # 본문이 다른 장을 번호로 부르면 AI가 적은 번호가 어느 쪽인지 가릴 수 없다.
        if self.moved and mentions:
            raise ValueError("본문에 장 번호가 있다.")
        # 이 묶음의 장은 그대로이고 목차의 다른 장만 밀렸으면, 본문에 있는 번호는 그대로 맞다.
        self.literal = {number for match in mentions for number in _numbers(match)}
        self.renamed = self.moved or renamed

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

    def _text(self, value):
        def replace(match):
            numbers = _numbers(match)
            if not self.moved and self.literal.issuperset(numbers):
                return match[0]
            moved = [self.numbers.get(number) for number in numbers]
            # 범위의 중간에 장이 끼거나 빠졌으면 양 끝만 옮길 수 없다.
            if (None in moved or moved[-1] - moved[0] != numbers[-1] - numbers[0] or _UNCLEAR.match(value, match.end())
                    or match["before"] and _UNCLEAR_BEFORE.search(value, 0, match.start())):
                raise ValueError("어느 장의 번호인지 가릴 수 없다.")
            new = re.sub(r"\d+", lambda number: str(self.numbers[int(number[0])]), match["after"] or match["before"])
            return match["lead"] + new if match["after"] else new + match["tail"]
        return _MENTION.sub(replace, value)

    def renumber(self, value):
        if not self.renamed:
            return value
        if isinstance(value, str):
            return self._text(value)
        if isinstance(value, dict):
            return {key: self.renumber(item) for key, item in value.items()}
        if isinstance(value, list):
            return [self.renumber(item) for item in value]
        return value
