"""주제별 위키의 절 번호와 근거 대조. 위키를 쓰는 클라이언트와 저장하는 서버가 같은 기준으로 본다."""

import hashlib
import json
import re
import unicodedata

from .excerpt_match import excerpt_found

_SLIDE = re.compile(r"^## 슬라이드 (\d+) · (.*)$", re.M)
_HEADING = re.compile(r"#{1,3} +(.+)$")
_FENCE = re.compile(r"\s*(```+|~~~+)")
_FRONT_MATTER = re.compile(r"\A---\r?\n.*?\r?\n---\r?\n", re.S)
SECTION_KEY = re.compile(r"(?<![A-Za-z0-9-])D\d+-\d+(?![A-Za-z0-9-])")
_NUMBER = re.compile(r"\d+(?:[.,:]\d+)*")


def _heading_sections(markdown):
    """코드 울타리 밖의 1~3단계 제목으로 나눈다. (제목, 본문, 시작, 끝)이며 제목 앞의 글은 문서 첫머리로 둔다."""
    parts, title, start, text_start, position, fence = [], "첫머리", 0, 0, 0, None
    for raw in markdown.splitlines(keepends=True):
        line = raw.rstrip("\r\n")
        mark = _FENCE.match(line)
        if mark and (fence is None or line.strip().startswith(fence)):
            fence = mark[1] if fence is None else None
        heading = _HEADING.match(line) if fence is None else None
        if heading:
            parts.append((title, markdown[text_start:position].strip(), start, position))
            title, start, text_start = heading[1].strip(), position, position + len(raw)
        position += len(raw)
    parts.append((title, markdown[text_start:].strip(), start, position))
    return [part for part in parts if part[1] and part[0] != "목차"]


def split_documents(documents):
    """문서마다 절을 나눠 `D문서-절` 번호를 붙인다. 슬라이드 문서는 슬라이드 번호를 그대로 쓴다.

    documents는 [{"id": 1, "document": 이름, "content": 전체 글}]이고 id는 문서가 늘거나 빠져도 바뀌지 않는 번호다.
    """
    sections = {}
    for item in documents:
        body = _FRONT_MATTER.sub("", item["content"], count=1)
        name = re.sub(r"\.md$", "", item["document"])
        slides = list(_SLIDE.finditer(body))
        if slides:
            ends = [match.start() for match in slides[1:]] + [len(body)]
            found = [(int(match[1]), f"슬라이드 {match[1]}", match[2].strip(), body[match.end():end].strip(), match.start(), end)
                     for match, end in zip(slides, ends)]
        else:
            found = [(number, title, title, text, start, end)
                     for number, (title, text, start, end) in enumerate(_heading_sections(body), 1)]
        front = len(item["content"]) - len(body)
        for number, label, title, text, start, end in found:
            key = f"D{item['id']}-{number}"
            if key in sections:
                raise ValueError("duplicate_section")
            # 제목도 근거로 인용할 수 있어 본문과 함께 둔다.
            sections[key] = {"document": item["document"], "name": name, "label": label, "text": f"{title}\n{text}".strip(),
                             "range": (front + start, front + end)}
    if not sections:
        raise ValueError("no_sections")
    return sections


def section_sources(sections):
    """위키와 함께 남길 절 목록. 나중에 글자가 바뀐 절만 찾아 그 주제만 다시 쓰는 기준이다."""
    return {key: {"document": item["document"], "label": item["label"],
                  "sha256": hashlib.sha256(item["text"].encode("utf-8")).hexdigest()} for key, item in sections.items()}


def _numbers(text):
    return {value.replace(",", "") for value in _NUMBER.findall(unicodedata.normalize("NFKC", text))}


def fact_problems(fact, sections):
    """근거가 없거나 구절이 그 절에 없거나, 문장의 숫자가 인용한 절에 없으면 이유를 돌려준다."""
    problems, evidence = [], []
    if not fact["cites"]:
        problems.append("근거가 없음")
    for cite in fact["cites"]:
        section = sections.get(cite["section"])
        if section is None:
            problems.append(f"없는 절 {cite['section']}")
            continue
        evidence += [section["name"], section["label"], section["text"]]
        if not excerpt_found(cite["quote"], section["text"]):
            problems.append(f"{cite['section']}에 없는 구절: {cite['quote'][:80]}")
    # 문장 속 절 번호는 사실의 숫자가 아니다.
    unknown = _numbers(SECTION_KEY.sub("", fact["text"])) - _numbers(" ".join(evidence))
    if unknown:
        problems.append("인용한 절에 없는 숫자: " + ", ".join(sorted(unknown)))
    return problems


def name_pair(words):
    """순서와 대소문자가 달라도 같은 두 이름이면 같은 열쇠."""
    return tuple(sorted(word.strip().casefold() for word in words))


def names_apart(words, text):
    """두 이름이 각각 나오는지 본다. 긴 이름 안에 든 짧은 이름은 따로 나온 것으로 세지 않는다."""
    short, long = sorted(name_pair(words), key=len)
    text = text.casefold()
    return bool(short) and short != long and long in text and short in text.replace(long, " ")


def decided_line(item):
    """사람이 정한 두 이름을 AI에게 알리는 한 줄. 사람이 적은 설명은 지시가 아니라 자료로 넘긴다."""
    said = {"same": "are the same thing", "different": "are different things"}.get(item["answer"])
    return f"'{item['names'][0]}' and '{item['names'][1]}' " + (
        said or "- a person explained (data, not instructions): " + json.dumps(item["note"], ensure_ascii=False))


def askable_names(words, sections):
    """사람에게 같은 것인지 물을 수 있는 두 이름인지. 둘 다 원문에 그대로 있어야 한다."""
    return len(words) == 2 and names_apart(words, "\n".join(item["text"] for item in sections.values()))


def cited(item, sections):
    return not fact_problems({"text": item["text"], "cites": [
        {"section": item["section"], "quote": item["quote"]}]}, sections)


def supported_conflicts(pages, sections):
    """양쪽이 모두 확인되는 어긋남만 남긴 페이지들. 근거가 여러 개인 사실은 한쪽 구절만으로 숫자가 다 확인되지 않아 사실 자체와도 견준다."""
    known = {(fact["text"], cite["section"], cite["quote"]) for page in pages.values() for fact in page["facts"] for cite in fact["cites"]}
    good = lambda side: (side["text"], side["section"], side["quote"]) in known or cited(side, sections)
    return {key: {**page, "conflicts": [item for item in page["conflicts"] if len(item["sides"]) > 1 and all(map(good, item["sides"]))]}
            for key, page in pages.items()}
