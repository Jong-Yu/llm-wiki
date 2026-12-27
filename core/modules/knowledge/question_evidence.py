"""고정된 질문 근거에서 필요한 연속 구절·현재 주장·검토 사건만 읽는다.

전체 basis는 호출자가 보존한다. 여기의 짧은 ID는 그 basis 안에서만 유효하며
새 개체 동일성·승인·부재를 확정하거나 원문·검토 원장을 변경하지 않는다.
"""

from collections import OrderedDict
from copy import deepcopy
import math
import re
from threading import Lock
import unicodedata

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.modules.personal.web_evidence import WEB_SOURCE_FIELDS
from .values import _authored_entities, _claim_origin, _relation_creations


MAX_RESPONSE_BYTES = 24 * 1024
MAX_QUOTE_CHARACTERS = 10000
MAX_PASSAGE_CHARACTERS = 3000
MAX_RESULTS = 20
MAX_READ_LINES = 100
RANKED_SEARCH_POLICY = "coverage-tiers-v1"
# 검색에 걸린 단락을 문서 순서가 아니라 드문 검색어·절 제목·원래 질문과의 가까움으로 늘어놓고, 한 번에 다
# 주지 못한 단락은 어느 절 몇 번째 줄에 있는지 알려 준다. 걸린 단락의 범위와 이어 읽기는 바꾸지 않는다.
QUESTION_SEARCH_POLICY = "question-ranked-v1"
MAX_UNSERVED_BYTES = 3 * 1024
# 검색어 점수 1에 대한 질문 가까움의 비중. 2026-12-27 실제 채팅 검색 563번을 다시 돌려 골랐다(D-233).
_QUESTION_WEIGHT = 3
# 요청한 원문 줄 창(최대 MAX_READ_LINES)을 단락 수가 아니라 응답 바이트 한도로만 나눠 한 번에 준다.
WHOLE_WINDOW_READ_POLICY = "whole-window-v1"
# 좁게 요청한 read도 그 줄이 속한 절의 제목부터 MIN_SECTION_LINES줄까지 넓혀 준다. 한두 줄씩 나눠 읽느라
# 정해진 조회 횟수를 다 쓰고 바로 옆 단락의 답을 놓치지 않게 한다.
SECTION_WINDOW_READ_POLICY = "section-window-v2"
MIN_SECTION_LINES = 60
_HEADING = re.compile(r" {0,3}(#{1,6})[ \t]")
_FENCE = re.compile(r" {0,3}(```|~~~)")
_MATERIAL = re.compile(r"([dow])([1-9][0-9]{0,2})\Z")
_SPAN = re.compile(r"([sow])([1-9][0-9]{0,2}):([1-9][0-9]{0,6}):([1-9][0-9]{0,6})\Z")
_RECORD = re.compile(r"([chp])([1-9][0-9]{0,2}):([1-9][0-9]{0,6})\Z")
_QUERY_KEYS = {"action", "query", "material_id", "start_line", "line_count", "offset", "limit"}


def _integer(value, name, default, minimum, maximum):
    """bool·실수를 위치나 개수로 조용히 변환하지 않는다."""
    value = default if value is None else value
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} is outside its allowed integer range")
    return value


def _fold(value):
    return unicodedata.normalize("NFKC", value).casefold()


def _terms(query):
    return list(dict.fromkeys(re.findall(r"[\w-]+", _fold(query))))


def _strings(value):
    """JSON 필드 이름이 아니라 실제 값에서 검색어를 발견한다."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)


def _score(value, query):
    """서버 안의 문자열 발견이며 동의어·의미 관계를 추정하지 않는다."""
    if not query:
        return 1
    folded = _fold(value if isinstance(value, str) else "\n".join(_strings(value)))
    terms = _terms(query)
    return sum(1 for term in terms if term in folded) + (len(terms) if _fold(query) in folded else 0)


def _search_tiers(candidates, query, selected):
    """강한 일치·검색어별 첫 근거·바로 인접한 일치를 먼저 주고 나머지도 보존한다.

    원문을 요약하거나 AND로 거르지 않는다. 두 번째 군은 같은 검색의
    next_offset으로 전부 읽을 수 있고, 군 안의 기존 정렬은 유지한다.
    """
    terms = _terms(query)
    if len(terms) < 2 or not candidates:
        return candidates, None
    folded = [_fold(item["text"]) for item in candidates]
    matches = [{term for term in terms if term in text} for text in folded]
    maximum = max(map(len, matches))
    if maximum < 2:
        return candidates, None
    primary = {index for index, found in enumerate(matches) if len(found) == maximum}
    covered = set().union(*(matches[index] for index in primary))
    for term in terms:
        if term not in covered:
            first = next((index for index, found in enumerate(matches) if term in found), None)
            if first is not None:
                primary.add(first)
                covered.update(matches[first])
    # 최초 1군에서 한 단계만 넓힌다. 연쇄 확장으로 문서 전체를 붙이지 않는다.
    anchors = frozenset(primary)
    for identifier, material in selected:
        lines = _lines(material["content"])
        indices = sorted((index for index, item in enumerate(candidates)
                          if item["material_id"] == identifier), key=lambda index: candidates[index]["start_line"])
        for before, after in zip(indices, indices[1:]):
            if before not in anchors and after not in anchors:
                continue
            gap = lines[candidates[before]["end_line"]:candidates[after]["start_line"] - 1]
            if not any(line.strip() for line in gap):
                primary.update((before, after))
    if len(primary) == len(candidates):
        return candidates, None
    return ([item for index, item in enumerate(candidates) if index in primary]
            + [item for index, item in enumerate(candidates) if index not in primary], len(primary))


def _headings(lines):
    """코드 블록 밖 제목의 (줄 번호, 깊이, 제목 글). """
    found, fenced = [], False
    for number, line in enumerate(lines, 1):
        if _FENCE.match(line):
            fenced = not fenced
        heading = None if fenced else _HEADING.match(line)
        if heading:
            found.append((number, len(heading[1]), line[heading.end():].strip().rstrip("#").strip()))
    return found


def _section_names(headings):
    """제목마다 상위 제목을 붙인 이름. '예외'처럼 여러 절에 되풀이되는 소제목도 어느 절인지 알 수 있다."""
    names, parents = [], []
    for _, depth, title in headings:
        parents = [value for value in parents if value[0] < depth] + [(depth, title)]
        names.append(" > ".join(value for _, value in parents[-2:]))
    return names


def _is_contents(text, titles):
    """줄 대부분이 같은 문서의 제목을 되풀이하는 목차인지 본다."""
    lines = [re.sub(r"^\s*(?:[-*+]|\d+[.)])\s+", "", line).strip() for line in text.splitlines()]
    lines = [re.sub(r"^\[(.*)\]\([^)]*\)$", r"\1", line) for line in lines if line]
    return len(lines) >= 5 and sum(line in titles for line in lines) >= 0.8 * len(lines)


def _served_lines(identifiers):
    """이미 이 실행에 준 원문 줄 범위를 자료별로 모은다. 주장·검토 ID는 원문 줄이 아니어서 뺀다."""
    served = {}
    for identifier in identifiers:
        match = _SPAN.fullmatch(identifier)
        if match:
            prefix, index, first, last = match.groups()
            served.setdefault(("d" if prefix == "s" else prefix) + index, []).append((int(first), int(last)))
    return served


def _question_ranked(candidates, query, question, selected, served):
    """걸린 단락을 버리지 않고 순서만 바꾼다. 단락마다 (절 제목 줄, 절 이름, 안내에서 뺄지)를 함께 돌려준다."""
    from .question_index import terms as words

    wanted = _terms(query)
    asked = words(question) - set(wanted)
    outline = {}
    for identifier, material in selected:
        headings = _headings(_lines(material["content"]))
        outline[identifier] = (headings, _section_names(headings), {title for _, _, title in headings})
    texts, places, last = [], [], []
    position = {}
    for item in candidates:
        headings, sections, names = outline[item["material_id"]]
        index = position.get(item["material_id"], 0)
        while index < len(headings) and headings[index][0] <= item["start_line"]:
            index += 1
        position[item["material_id"]] = index
        places.append((headings[index - 1][0], sections[index - 1]) if index else (0, ""))
        texts.append(_fold(item["text"]))
        # 제목 한 줄이나 목차는 답이 되는 내용이 아니므로 뒤로 보낸다.
        last.append(_is_contents(item["text"], names)
                    or all(_HEADING.match(line) for line in item["text"].splitlines()))
    heads = [_fold(name) for _, name in places]
    total = len(candidates)
    average = sum(map(len, texts)) / total if total else 1

    def rarity(term):
        return math.log(1 + total / (1 + sum(term in text for text in texts)))

    weights = {term: rarity(term) for term in wanted}
    context = {term: rarity(term) for term in asked}
    phrase = _fold(query)

    def value(index):
        text, head = texts[index], heads[index]
        length = 0.7 + 0.3 * len(text) / average
        score = sum(weight * ((count := text.count(term)) * 2.2 / (count + 1.2 * length) + (term in head))
                    for term, weight in weights.items())
        if len(wanted) > 1 and phrase in text:
            score += sum(weights.values())
        near = sum(weight * ((term in text) + 0.5 * (term in head)) for term, weight in context.items())
        return score / (sum(weights.values()) or 1) + near / (sum(context.values()) or 1) * _QUESTION_WEIGHT

    ranges = _served_lines(served)
    seen = [any(first <= item["start_line"] and item["end_line"] <= end
                for first, end in ranges.get(item["material_id"], ())) for item in candidates]
    values = [value(index) for index in range(total)]
    order = sorted(range(total), key=lambda index: (seen[index], last[index], -values[index]))
    return [candidates[index] for index in order], [(*places[index], seen[index] or last[index]) for index in order]


def _unserved_sections(candidates, places):
    """이번에 주지 못한 단락의 '첫 줄-끝 줄 절 이름'. 순서는 검색 순서이며 다 싣지 못하면 남은 절 수를 밝힌다."""
    sections = OrderedDict()
    for item, (heading, name, omitted) in zip(candidates, places):
        if not omitted:
            sections.setdefault((item["material_id"], heading, name), []).append((item["start_line"], item["end_line"]))
    listed, used, count = {}, 0, 0
    for (identifier, _, name), ranges in sections.items():
        entry = f"{min(first for first, _ in ranges)}-{max(end for _, end in ranges)} {name[:160]}".rstrip()
        used += len(canonical_json_bytes(entry)) + 1 + (0 if identifier in listed else 16)
        if used > MAX_UNSERVED_BYTES:
            break
        listed.setdefault(identifier, []).append(entry)
        count += 1
    return {"line_ranges": listed, "omitted_sections": len(sections) - count}


# 같은 조회에서 한 문서 본문을 수백 번 줄로 나누므로 최근 본문의 결과를 재사용한다(2026-11-22 측정).
# 본문 문자열 자체가 키라 판본이 바뀌면 새 항목이 된다. 가장 최근 항목은 한도를 넘어도 남긴다.
_LINE_CACHE = OrderedDict()
_LINE_CACHE_LOCK = Lock()
_LINE_CACHE_ENTRIES = 16
_LINE_CACHE_CHARACTERS = 64 * 1024 * 1024


def _split_lines(content):
    """CR/LF만 줄 경계로 사용해 원문의 Unicode 구분자를 새 줄로 만들지 않는다."""
    if not isinstance(content, str):
        raise ValueError("Frozen material content must be text")
    starts = [0] + [match.end() for match in re.finditer(r"\r\n|\r|\n", content)]
    if starts[-1] == len(content):
        starts.pop()
    return [content[start:end] for start, end in zip(starts, [*starts[1:], len(content)])]


def _line_number(content, offset):
    """offset 글자가 놓인 1부터 센 줄 번호. content[:offset]를 _split_lines로 나눈 결과와 같다.

    앞부분을 복사해 나누지 않고 줄바꿈(\r\n·\r·\n) 수만 센다. offset 바로 앞이 \r이고 그 자리가 \n이면
    잘린 앞부분에서처럼 \r 하나를 줄바꿈으로 센다.
    """
    return (content.count("\n", 0, offset) + content.count("\r", 0, offset)
            - content.count("\r\n", 0, offset) + 1)


def _lines(content):
    """_split_lines와 같은 줄을 바꿀 수 없는 tuple로 돌려준다. 같은 본문은 다시 나누지 않는다."""
    if not isinstance(content, str):
        raise ValueError("Frozen material content must be text")
    with _LINE_CACHE_LOCK:
        cached = _LINE_CACHE.get(content)
        if cached is not None:
            _LINE_CACHE.move_to_end(content)
            return cached
    lines = tuple(_split_lines(content))
    with _LINE_CACHE_LOCK:
        _LINE_CACHE[content] = lines
        _LINE_CACHE.move_to_end(content)
        total = sum(len(key) for key in _LINE_CACHE)
        while len(_LINE_CACHE) > 1 and (len(_LINE_CACHE) > _LINE_CACHE_ENTRIES or total > _LINE_CACHE_CHARACTERS):
            removed, _ = _LINE_CACHE.popitem(last=False)
            total -= len(removed)
    return lines


def _materials(basis):
    if not isinstance(basis, dict):
        raise ValueError("Select one frozen question basis")
    values = []
    for prefix, collection in (("d", basis.get("documents", [])), ("o", basis.get("originals", [])),
                               ("w", basis.get("web", {}).get("sources", []))):
        if not isinstance(collection, list):
            raise ValueError("Frozen material collections must be arrays")
        for index, value in enumerate(collection, 1):
            if not isinstance(value, dict) or not isinstance(value.get("content"), str):
                raise ValueError("A frozen material needs exact text")
            values.append((f"{prefix}{index}", value))
    return values


def _material(basis, identifier):
    if not isinstance(identifier, str) or _MATERIAL.fullmatch(identifier) is None:
        raise ValueError("Select a material ID from this frozen question")
    return next((value for key, value in _materials(basis) if key == identifier), None)


def _selected_materials(basis, identifier):
    values = _materials(basis)
    if identifier is None:
        return values
    if _MATERIAL.fullmatch(identifier) is None:
        raise ValueError("Invalid material ID")
    selected = [(key, value) for key, value in values if key == identifier]
    if not selected:
        raise ValueError("Material is outside this frozen question")
    return selected


def _span_quote(material, first, last):
    lines = _lines(material["content"])
    if not 1 <= first <= last <= len(lines) or last - first + 1 > MAX_READ_LINES:
        raise ValueError("Source line span is outside the frozen material")
    quote = "".join(lines[first - 1:last]).rstrip("\r\n")
    if not 1 <= len(quote) <= MAX_QUOTE_CHARACTERS:
        raise ValueError("Source quote is empty or exceeds the citation limit")
    return quote


def _span_citation(basis, prefix, index, first, last):
    material = _material(basis, ("d" if prefix == "s" else prefix) + str(index))
    if material is None:
        raise ValueError("Citation material is outside the frozen question")
    quote = _span_quote(material, first, last)
    if prefix == "s":
        return {"kind": "document", "document": material["document"],
                "source_revision": material["source_revision"], "quote": quote}
    if prefix == "o":
        return {"kind": "source", **{key: material["source_ref"][key]
                for key in ("source_id", "source_version", "source_sha256")}, "quote": quote}
    return {"kind": "web", **{key: material[key] for key in WEB_SOURCE_FIELDS}, "quote": quote}


def _record_citation(basis, prefix, document_index, record_index):
    source = _material(basis, "d" + str(document_index))
    if source is None:
        raise ValueError("Citation document is outside the frozen question")
    knowledge = source["knowledge"]
    collection = {"c": "claims", "h": "history", "p": "policies"}[prefix]
    values = _events(knowledge) if prefix == "h" else knowledge.get(collection, [])
    if not 1 <= record_index <= len(values):
        raise ValueError("Citation record is outside the frozen question")
    record = values[record_index - 1]
    common = {"document": source["document"], "state_revision": knowledge["state_revision"]}
    if prefix == "h":
        ledger, record = record
        if not isinstance(record.get("id"), str) or not record["id"]:
            raise ValueError("Review event has no retained identifier")
        return {"kind": "review", **common, "ledger": ledger, "event_id": record["id"]}
    if prefix == "p":
        events = {event["id"] for event in knowledge.get("history", [])
                  if event.get("action") in {"policy", "policy_undo"}}
        event_id = next((event for event in (record.get("decision_event_id"), record.get("event_id"))
                         if event in events), None)
        if record.get("status") != "active" or event_id not in events:
            raise ValueError("Policy has no active frozen Action log basis")
        return {"kind": "policy", **common, "event_id": event_id}
    evidence = record.get("value", {}).get("evidence")
    quote = evidence.get("quote") if isinstance(evidence, dict) else None
    if (not isinstance(quote, str) or not 1 <= len(quote) <= MAX_QUOTE_CHARACTERS
            or quote not in source["content"]):
        raise ValueError("Claim has no exact frozen source quote")
    return {"kind": "claim", **common, "source_revision": source["source_revision"],
            "graph_revision": knowledge["graph_revision"], "claim_id": record["claim_id"], "quote": quote}


def resolve_evidence_ids(basis, identifiers):
    """실제로 제공한 ID인지의 검사는 호출자가 하고 여기서는 정확한 고정 참조를 복원한다."""
    if (not isinstance(identifiers, list) or len(identifiers) > 100
            or any(not isinstance(item, str) or len(item) > 64 for item in identifiers)
            or len(set(identifiers)) != len(identifiers)):
        raise ValueError("Select at most 100 unique evidence IDs")
    citations = []
    for identifier in identifiers:
        match = _SPAN.fullmatch(identifier)
        if match:
            prefix, index, first, last = match.groups()
            citation = _span_citation(basis, prefix, int(index), int(first), int(last))
        else:
            match = _RECORD.fullmatch(identifier)
            if match is None:
                raise ValueError("Invalid evidence ID")
            prefix, index, record = match.groups()
            citation = _record_citation(basis, prefix, int(index), int(record))
        citations.append(citation)
    return citations


def _span_item(identifier, material, first, last, *, context_limited=False, lines=None):
    lines = _lines(material["content"]) if lines is None else lines
    prefix = "s" if identifier.startswith("d") else identifier[0]
    evidence_id = f"{prefix}{identifier[1:]}:{first}:{last}"
    item = {"kind": "source", "material_id": identifier, "evidence_id": evidence_id,
            "start_line": first, "end_line": last, "text": "".join(lines[first - 1:last]).rstrip("\r\n"),
            "context_limited": context_limited, "material_line_count": len(lines)}
    if identifier.startswith("d"):
        item.update(document=material["document"], source_revision=material["source_revision"])
    elif identifier.startswith("w"):
        item.update(title=material["title"], url=material["url"], origin="client_reported",
                    retrieval_verification="not_independently_verified")
    else:
        item.update(source_ref=deepcopy(material["source_ref"]))
        if material.get("conversion"):
            conversion = material["conversion"]
            item.update(origin="client_reported", original_coverage="not_verified",
                        conversion_ref=deepcopy(conversion["conversion_ref"]),
                        conversion_method=conversion["manifest"]["method"])
    return item


def _passages(identifier, material, first, last):
    """선택 범위를 온전한 줄 단위로 나눈다. 긴 줄은 줄이지 않고 한계를 남긴다."""
    lines = _lines(material["content"])
    items, skipped = [], []
    cursor = first
    while cursor <= last:
        if not lines[cursor - 1].strip():
            cursor += 1
            continue
        if len(lines[cursor - 1].rstrip("\r\n")) > MAX_QUOTE_CHARACTERS:
            skipped.append({"material_id": identifier, "start_line": cursor, "end_line": cursor,
                            "code": "source_line_quote_limit"})
            cursor += 1
            continue
        end = cursor
        length = len(lines[cursor - 1])
        while end < last and end - cursor + 1 < MAX_READ_LINES:
            following = lines[end]
            if not following.strip() or length + len(following) > MAX_PASSAGE_CHARACTERS:
                break
            length += len(following)
            end += 1
        limited = ((cursor > 1 and bool(lines[cursor - 2].strip()))
                   or (end < len(lines) and bool(lines[end].strip())))
        items.append(_span_item(identifier, material, cursor, end, context_limited=limited, lines=lines))
        cursor = end + 1
    return items, skipped


def _section_window(lines, first, count):
    """요청한 줄을 모두 담은 채로, 가까운 상위 제목부터 시작하고 MIN_SECTION_LINES줄까지 넓힌 창을 돌려준다."""
    if count >= MIN_SECTION_LINES or first > len(lines):
        return first, count
    last, start, level, fenced = first + count - 1, first, 7, False
    headings = []
    for number, line in enumerate(lines[:first], 1):
        if _FENCE.match(line):
            fenced = not fenced
        heading = None if fenced else _HEADING.match(line)
        if heading:
            headings.append((number, len(heading[1])))
    for number, depth in reversed(headings):
        if last - number + 1 > MIN_SECTION_LINES:
            break
        if depth < level:
            start, level = number, depth
    return start, MIN_SECTION_LINES


def _source_ranges(items):
    """이미 제공되었거나 남은 단락의 실제 줄 구간만 인접할 때 합친다."""
    ranges = []
    for item in sorted(items, key=lambda value: (value["start_line"], value["end_line"])):
        first, last = item["start_line"], item["end_line"]
        if ranges and first <= ranges[-1][1] + 1:
            ranges[-1][1] = max(ranges[-1][1], last)
        else:
            ranges.append([first, last])
    return ranges


def _read_window(identifier, first, count, total_lines, candidates, cursor, items, skipped):
    """단락 offset과 원문 줄 좌표를 구분하고 미독 다음 줄을 추측하지 않게 한다.

    remaining_ranges는 이번 페이지 뒤의 후보만 뜻한다. 요청 offset 앞의
    단락을 읽었다고 추정하거나 remaining에 다시 넣지 않는다. next_offset은
    같은 요청 창의 단락 번호이고 next_start_line은 새 read에 쓸 원문 줄이다.
    """
    last = min(total_lines, first + count - 1)
    remaining = candidates[cursor:]
    unavailable = [item for item in skipped if item.get("material_id") == identifier
                   and "start_line" in item and "end_line" in item]
    return {"material_id": identifier, "requested_range": [first, first + count - 1],
            "available_range": [first, last] if first <= last else None, "total_lines": total_lines,
            "returned_ranges": _source_ranges(items), "remaining_ranges": _source_ranges(remaining),
            "unavailable_ranges": _source_ranges(unavailable),
            "next_start_line": (remaining[0]["start_line"] if remaining else
                                last + 1 if last < total_lines else None)}


def _entity_context(entities, value):
    wanted = {value[key] for key in ("subject", "object") if isinstance(value.get(key), str)}
    provenance = value.get("provenance") or {}
    wanted.update(v for v in provenance.values() if isinstance(v, str))
    return [{key: deepcopy(entity[key]) for key in ("id", "type", "label", "context", "identifiers") if key in entity}
            for key, entity in entities.items() if key in wanted]


def _claim_items(identifier, material):
    knowledge, items = material["knowledge"], []
    entities = {e["id"]: e for e in knowledge.get("machine_graph", {}).get("entities", [])}
    entities.update({e["id"]: e for e in (knowledge.get("effective_graph") or {}).get("entities", [])})
    events = {event["id"]: index for index, event in enumerate(knowledge.get("history", []), 1)}
    for index, claim in enumerate(knowledge.get("claims", []), 1):
        value = claim.get("value", {})
        item = {"kind": "claim", "material_id": identifier, "item_id": f"c{identifier[1:]}:{index}",
            "claim_id": claim["claim_id"], "collection": claim.get("collection"),
            "decision": claim.get("decision", "unreviewed"), "needs_review": claim.get("needs_review", True),
            "source_value": deepcopy(value), "entities": _entity_context(entities, value),
            "source_revision": material["source_revision"], "state_revision": knowledge["state_revision"]}
        if claim.get("reviewed_value") != value:
            item["reviewed_value"] = deepcopy(claim.get("reviewed_value"))
        for key in ("source_decision", "source_reviewed_value"):
            if key in claim:
                item[key] = deepcopy(claim[key])
        if claim.get("review_event_id") in events:
            item["review_evidence_id"] = f"h{identifier[1:]}:{events[claim['review_event_id']]}"
        item["origin"] = {"policy": "expert_policy", "independent": "independent_relation",
                          "reviewed": "source_review", "machine": "machine"}[_claim_origin(claim)]
        items.append(item)
    for index, policy in enumerate(knowledge.get("policies", []), 1):
        items.append({"kind": "policy", "material_id": identifier, "item_id": f"p{identifier[1:]}:{index}",
                      "value": deepcopy(policy), "state_revision": knowledge["state_revision"],
                      "applicability_not_automatically_proven": True})
    relation_events = {event["id"]: index for index, event in enumerate(knowledge.get("relation_history", []), 1)}
    creations = _relation_creations(knowledge)
    history_length = len(knowledge.get("history", []))
    for index, relation in enumerate(knowledge.get("authored_relations", []), 1):
        value = relation.get("value", {})
        context = _authored_entities(relation, creations, entities)
        item = {"kind": "authored_relation", "material_id": identifier, "item_id": f"a{identifier[1:]}:{index}",
                "value": deepcopy(relation), "entities": _entity_context(context, value),
                "origin": "independent_relation", "state_revision": knowledge["state_revision"],
                "applicability_not_automatically_proven": relation.get("kind") == "policy"}
        if relation.get("event_id") in relation_events:
            item["evidence_id"] = f"h{identifier[1:]}:{history_length + relation_events[relation['event_id']]}"
        items.append(item)
    return items


def _events(knowledge):
    """이벤트 ID가 우연히 같아도 검토 원장과 독립 관계 원장을 섞지 않는다."""
    return [("review", event) for event in knowledge.get("history", [])] + [
            ("relation", event) for event in knowledge.get("relation_history", [])]


def _history_items(identifier, material):
    knowledge = material["knowledge"]
    current = {("review", claim.get("review_event_id")) for claim in knowledge.get("claims", [])}
    current.update(("review", event) for policy in knowledge.get("policies", []) if policy.get("status") == "active"
                   for event in (policy.get("event_id"), policy.get("decision_event_id")))
    current.update(("relation", relation.get("event_id")) for relation in knowledge.get("authored_relations", [])
                   if relation.get("status") == "active")
    pending = {("review", event) for event in knowledge.get("current_pending_history", knowledge.get("pending_history", []))}
    pending.update(("relation", relation.get("event_id")) for relation in knowledge.get("authored_relations", [])
                   if relation.get("status") == "pending")
    inactive = {relation.get("event_id") for relation in knowledge.get("authored_relations", [])
                if relation.get("status") == "inactive"}
    current.update(("relation", event["id"]) for event in knowledge.get("relation_history", [])
                   if event.get("action") == "relation_undo" and event.get("undo_of") in inactive)
    return [{"kind": "review", "material_id": identifier, "item_id": f"h{identifier[1:]}:{index}",
             "ledger": ledger,
             "event": {key: deepcopy(event[key]) for key in ("id", "action", "collection", "claim_id", "timestamp",
                 "reason", "actor", "before", "after", "source_revision", "graph_revision", "undo_of", "kind", "scope", "value") if key in event},
             "is_current_judgment": (ledger, event["id"]) in current, "pending": (ledger, event["id"]) in pending,
             "state_revision": knowledge["state_revision"]}
            for index, (ledger, event) in enumerate(_events(knowledge), 1)]


# 축약 검토 이벤트에 남기는 필드. 판단 전후 값은 같은 묶음의 claim 항목(source_value)과 겹치므로 뺀다.
_COMPACT_EVENT_KEYS = ("id", "action", "collection", "claim_id", "timestamp", "reason", "undo_of", "kind", "scope", "value")


def _compact_review(item):
    """검토 이벤트를 판단 ID·종류·이유·시각·상태 번호로 줄인다.

    수용·반려·보류는 판단 뒤 값이 claim의 원래 값과 같으므로 전후 값을 뺀다. 정정·되돌림 등 다른
    종류는 바뀐 값(after)을 남긴다. 판단 주체는 user_id·profile_id만 남기며, 전체 이벤트는
    ontology_review_query가 그대로 제공한다.
    """
    event = item["event"]
    compact = {key: deepcopy(event[key]) for key in _COMPACT_EVENT_KEYS if key in event}
    if event.get("action") not in {"accept", "reject", "defer"} and "after" in event:
        compact["after"] = deepcopy(event["after"])
    actor = event.get("actor")
    if isinstance(actor, dict):
        compact["actor"] = {key: actor[key] for key in ("user_id", "profile_id") if key in actor}
    return {**item, "event": compact, "event_detail": "compact"}


def _is_judged(item):
    """기계 추출 그대로인 주장만 뺀다. 정책과 사람이 더한 관계는 모두 판단이다."""
    return item["kind"] != "claim" or item["decision"] != "unreviewed" or item["origin"] != "machine"


def _without_unset(value):
    """정하지 않은(null) 항목만 뺀다. false·0·빈 목록은 뜻이 있어 남긴다."""
    if isinstance(value, dict):
        return {key: _without_unset(item) for key, item in value.items() if item is not None}
    return [_without_unset(item) for item in value] if isinstance(value, list) else value


def _judgment_items(identifier, material):
    """작성 전에 모두 전달할 사람의 판단. 되돌리거나 새 판단으로 바뀐 이벤트는 현재 판단이 아니어서 뺀다.

    판단이 많아도 원문과 함께 한 번에 전달하도록 서버 내부 식별자와 겹치는 값은 뺀다. 관계의 주어·목적어·
    한정어, 고친 값, 이유는 그대로 두며 전체 기록은 claims·history 조회가 제공한다.
    """
    items = []
    for item in _claim_items(identifier, material):
        if not _is_judged(item):
            continue
        for key in ("claim_id", "collection", "needs_review", "source_revision"):
            item.pop(key, None)
        # 인용 원문은 앞서 읽은 원문 단락과 인용표에 있다.
        if isinstance(item.get("source_value"), dict):
            item["source_value"].pop("evidence", None)
        item["entities"] = [{key: entity[key] for key in ("id", "type", "label") if key in entity}
                            for entity in item.get("entities", [])]
        items.append(item)
    linked = {item.get("review_evidence_id") for item in items}
    for item in _history_items(identifier, material):
        if not (item["is_current_judgment"] or item["pending"]):
            continue
        item = _compact_review(item)
        del item["event_detail"]
        if item["item_id"] in linked:
            # 같은 묶음의 주장 항목이 review_evidence_id로 이 판단을 가리킨다.
            for key in ("claim_id", "collection"):
                item["event"].pop(key, None)
        items.append(item)
    for item in items:
        item.pop("state_revision", None)
    return [_without_unset(item) for item in items]


def judgment_groups(basis):
    """현재 판단과 그 판단이 붙은 주장을 한 묶음씩 준다."""
    groups = {}
    for identifier, material in _selected_materials(basis, None):
        if identifier.startswith("d"):
            for item in _judgment_items(identifier, material):
                groups.setdefault(item.get("review_evidence_id", item.get("evidence_id", item["item_id"])), []).append(item)
    return groups


def judgment_counts(basis):
    """접수 때 고정할 판단 수. 읽는 쪽이 이 수와 대조해 빠진 판단이 있으면 멈춘다."""
    materials = [(key, value) for key, value in _selected_materials(basis, None) if key.startswith("d")]
    included = sum(len(_judgment_items(key, value)) for key, value in materials)
    superseded = sum(not (item["is_current_judgment"] or item["pending"])
                     for key, value in materials for item in _history_items(key, value))
    return {"records": included, "superseded_events": superseded}


def read_evidence(basis, query, *, ranked_search=False, whole_window=False, section_window=False,
                  question=None, served=()):
    """_read_evidence와 같다. 넓힌 read가 응답 한도에 걸려 요청한 줄을 다 담지 못하면 요청한 창 그대로 읽는다."""
    def run(value, widen):
        return _read_evidence(basis, value, ranked_search=ranked_search, whole_window=whole_window, section_window=widen,
                              question=question, served=served)

    result = run(query, section_window)
    if section_window is True and query.get("action") == "read" and query.get("line_count") is not None:
        # 넓힐지는 첫 쪽으로 정한다. offset으로 이어 읽는 쪽도 같은 창의 단락 번호를 쓰게 된다.
        page = run({**query, "offset": 0}, True) if query.get("offset") else result
        window = page["read_window"]
        first = query.get("start_line") or 1
        wanted = [first, first + query["line_count"] - 1]
        remaining = window["remaining_ranges"]
        if window["requested_range"] != wanted and remaining and remaining[0][0] <= wanted[1]:
            # 넓힌 앞부분만 되풀이해 받아 이어 읽기가 멈추지 않게 한다.
            return run(query, False)
    return result


def _read_evidence(basis, query, *, ranked_search=False, whole_window=False, section_window=False,
                   question=None, served=()):
    """검색·원문 범위·현재 주장·검토 이력을 고정 근거 안에서만 제한해 제공한다.

    whole_window는 read의 요청 줄 창을 limit 단락에서 끊지 않는다. 응답 바이트 한도와
    next_offset 이어읽기는 그대로라서, 짧은 단락이 많은 원문을 여러 모델 왕복으로 나눠 받지 않는다.
    section_window는 좁은 read 창을 그 절의 제목부터 넓힌다. 실제 범위는 read_window에 그대로 밝힌다.
    question(이 실행이 답할 질문)을 주면 search를 _question_ranked 순서로 준다. served는 이 실행에 이미 준
    근거 ID이며, 그 단락은 결과에서 빼지 않고 맨 뒤로 보낸다.
    """
    if question is not None and (not isinstance(question, str) or ranked_search is True):
        raise ValueError("question must be text and cannot be combined with ranked_search")
    if type(ranked_search) is not bool:
        raise ValueError("ranked_search must be a boolean")
    if type(whole_window) is not bool:
        raise ValueError("whole_window must be a boolean")
    if type(section_window) is not bool:
        raise ValueError("section_window must be a boolean")
    if not isinstance(query, dict) or set(query) - _QUERY_KEYS:
        raise ValueError("Invalid evidence query fields")
    action = query.get("action")
    if not isinstance(action, str) or action not in {"search", "read", "claims", "history", "judgments"}:
        raise ValueError("Unknown evidence action")
    text = "" if query.get("query") is None else query["query"]
    if not isinstance(text, str) or len(text) > 200:
        raise ValueError("Evidence query must be at most 200 characters")
    identifier = query.get("material_id")
    if identifier is not None and not isinstance(identifier, str):
        raise ValueError("Invalid material ID")
    if action == "read" and identifier is None:
        raise ValueError("This evidence action needs a material ID")
    selected = _selected_materials(basis, identifier)
    if action in {"claims", "history", "judgments"}:
        if identifier is not None and not identifier.startswith("d"):
            raise ValueError("Claims and history belong to Wiki documents")
        # null은 현재 질문에 고정된 Wiki 문서 전체다. 원래 dN/인용 번호와
        # 단일 전역 offset을 유지하며 원본·웹 자료를 판단 원장으로 읽지 않는다.
        selected = [(key, value) for key, value in selected if key.startswith("d")]
    offset = _integer(query.get("offset"), "offset", 0, 0, 1000000)
    limit = _integer(query.get("limit"), "limit", 5, 1, MAX_RESULTS)
    candidates, skipped, window = [], [], None
    for material_id, material in selected:
        if action in {"search", "read"}:
            lines = _lines(material["content"])
            first = _integer(query.get("start_line"), "start_line", 1, 1, max(1, len(lines))) if action == "read" else 1
            count = _integer(query.get("line_count"), "line_count", 60, 1, MAX_READ_LINES) if action == "read" else len(lines)
            if action == "read":
                if section_window:
                    first, count = _section_window(lines, first, count)
                window = (material_id, first, count, len(lines))
            passages, omissions = _passages(material_id, material, first, min(len(lines), first + count - 1))
            skipped.extend(omissions)
            candidates.extend(item for item in passages if action == "read" or _score(item["text"], text))
        else:
            values = {"claims": _claim_items, "history": _history_items,
                      "judgments": _judgment_items}[action](material_id, material)
            candidates.extend(item for item in values if _score(item, text))
    tier_boundary = places = None
    if action == "search" and text and question is not None:
        candidates, places = _question_ranked(candidates, text, question, selected, served)
    elif action == "search" and text:
        candidates.sort(key=lambda item: -_score(item["text"], text))
        if ranked_search:
            candidates, tier_boundary = _search_tiers(candidates, text, selected)
    if offset > len(candidates):
        raise ValueError("Evidence page offset is outside the query result")
    result = {"kind": "question_evidence", "action": action, "items": [], "evidence_ids": [], "citations": [],
        "scope": {"coverage": "query_result_only", "material_ids": [key for key, _ in selected],
                  "completion_scope": ("matching_passages" if action == "search" else
                                       "requested_source_window" if action == "read" else "matching_records"),
                  "basis_snapshot_revision": basis.get("snapshot_revision"), "query": text,
                  "basis_complete": bool(basis.get("complete", False)), "absence_proven": False,
                  "knowledge_status": {key: value["knowledge"].get("status", "unavailable")
                                       for key, value in selected if key.startswith("d")}},
        "total_matches": len(candidates), "complete": False, "truncated": False,
        "skipped": skipped, "next_offset": None}
    cursor = offset
    # 남은 절 안내가 들어갈 자리를 비워 둔다. 단락을 더 담는 것보다 뒤쪽 위치를 알리는 편이 낫다.
    budget = MAX_RESPONSE_BYTES - 512 - (MAX_UNSERVED_BYTES + 128 if places else 0)
    if window is not None:
        result["read_window"] = _read_window(*window, candidates, cursor, result["items"], skipped)
    if whole_window and action == "read" or action == "judgments":
        limit = max(limit, len(candidates))
    while cursor < len(candidates) and len(result["items"]) < limit:
        if cursor == tier_boundary and result["items"]:
            break
        item = deepcopy(candidates[cursor])
        evidence_id = item.get("evidence_id", item.get("item_id"))
        try:
            citation = resolve_evidence_ids(basis, [evidence_id])[0]
        except ValueError:
            citation = None
            item["citation_status"] = "no_exact_source_or_applicable_event"
        if citation is not None:
            item["evidence_id"] = evidence_id
        candidate = deepcopy(result)
        candidate["items"].append(item)
        if citation is not None:
            candidate["evidence_ids"].append(evidence_id)
            candidate["citations"].append({"evidence_id": evidence_id, "citation": citation})
        if window is not None:
            candidate["read_window"] = _read_window(*window, candidates, cursor + 1, candidate["items"], skipped)
        if len(canonical_json_bytes(candidate)) > budget:
            if result["items"]:
                break
            omission = {"item_id": evidence_id, "code": "evidence_item_limit"}
            if item["kind"] == "source":
                omission.update({key: item[key] for key in ("material_id", "start_line", "end_line")})
            skipped.append(omission)
            cursor += 1
            continue
        result = candidate
        cursor += 1
    result["skipped"] = skipped
    more = cursor < len(candidates)
    if more and places:
        result["unserved_matches"] = _unserved_sections(candidates[cursor:], places[cursor:])
    result.update(next_offset=cursor if more else None, truncated=more or bool(skipped),
                  complete=not more and not skipped and bool(basis.get("complete", False)))
    if window is not None:
        result["read_window"] = _read_window(*window, candidates, cursor, result["items"], skipped)
    if len(canonical_json_bytes(result)) > MAX_RESPONSE_BYTES:
        raise ValueError("Evidence result metadata exceeds its byte limit")
    return result


def _append_initial_group(basis, result, group, seen):
    candidate = deepcopy(result)
    pending = set()
    for item in group["items"]:
        identifier = item.get("evidence_id", item.get("item_id"))
        item_key = item.get("item_id", identifier)
        if item_key in seen or item_key in pending:
            continue
        pending.add(item_key)
        item = deepcopy(item)
        try:
            citation = resolve_evidence_ids(basis, [identifier])[0]
        except ValueError:
            citation = None
            item["citation_status"] = "no_exact_source_or_applicable_event"
        if citation is not None and identifier not in candidate["evidence_ids"]:
            item["evidence_id"] = identifier
            candidate["evidence_ids"].append(identifier)
            candidate["citations"].append({"evidence_id": identifier, "citation": citation})
        candidate["items"].append(item)
    return candidate, seen | pending


def initial_evidence(basis, question, *, compact_citations=False, max_bytes=None, body_passages=True,
                     compact_reviews=False):
    """고정 근거의 관계·판단·원문을 묶어 첫 호출에 제공한다. 모델은 호출하지 않는다.

    max_bytes(None이면 응답 한도)·body_passages·compact_reviews의 기본값은 앱 첫 근거와 같다. MCP 질문 조회는
    원문 단락을 따로 고르므로 본문 단락 없이 더 작은 한도로 지식 묶음만 받고, 검토 이벤트는 판단 식별·이유만
    남긴 축약형(_compact_review)으로 받아 같은 한도에 더 많은 판단을 담는다.
    """
    from .question_index import folded, mentions, overlap_counter, terms, searchable, without_evidence
    from collections import defaultdict

    if type(compact_citations) is not bool or type(body_passages) is not bool or type(compact_reviews) is not bool:
        raise ValueError("compact_citations, body_passages and compact_reviews must be booleans")
    review_item = _compact_review if compact_reviews else (lambda item: item)
    if max_bytes is None:
        max_bytes = MAX_RESPONSE_BYTES
    elif type(max_bytes) is not int or not 8 * 1024 <= max_bytes <= MAX_RESPONSE_BYTES:
        raise ValueError("max_bytes must be from 8 KiB to the response limit")

    def matching(context):
        return {key for key, entity in context.items() if mentions(entity["label"], question)
                or any(mentions(i["value"], question) for i in entity.get("identifiers", []))}

    wanted = terms(question)
    overlap = overlap_counter(wanted)
    groups = {}
    omissions = []
    scanned = 0
    # 문서8개/고정 근거 크기 외에도 초기 조립 항목 수를 제한한다.
    max_records = 10000
    for material_id, material in _materials(basis):
        if not material_id.startswith("d"):
            continue
        knowledge = material["knowledge"]
        entities = {e["id"]: e for e in knowledge.get("machine_graph", {}).get("entities", [])}
        entities.update({e["id"]: e for e in (knowledge.get("effective_graph") or {}).get("entities", [])})
        matched = matching(entities)
        history = _history_items(material_id, material)
        histories = {h["event"]["id"]: h for h in history}
        creations = _relation_creations(knowledge)
        records = _claim_items(material_id, material)
        claim_values = {i["claim_id"]: i["source_value"] for i in records if i["kind"] == "claim"}
        local = defaultdict(list)
        local_scores = defaultdict(int)
        for item in records:
            scanned += 1
            if scanned > max_records:
                break
            value = item.get("source_value", item.get("value", {}).get("value", {}))
            if value is None and item["kind"] == "policy":
                # 철회 정책에는 현재 값이 없지만 대상 주장에 연결된 inactive 상태를 보존한다.
                value = claim_values.get(item["value"]["claim_id"], {})
            reviewed = item.get("reviewed_value") or value
            if not isinstance(value, dict):
                continue
            endpoints = {v for v in (value.get("subject"), value.get("object"), reviewed.get("subject"), reviewed.get("object"))
                         if isinstance(v, str)}
            if not endpoints:
                continue
            context, matches = entities, matched
            historical = item["kind"] == "authored_relation" and item["value"].get("status") != "active"
            if historical:
                context = {e["id"]: e for e in item["entities"]}
                matches = matching(context)
            labels = tuple(sorted(folded(context[e]["label"]) if e in context else e for e in endpoints))
            # 동일 표면 이름은 함께 포장하되 문서별 ID/맥락은 유지하며 동일성으로 승격하지 않는다.
            key = ("relation", labels) if "object" in value else ("attribute", labels, value.get("property"))
            if historical and not endpoints.issubset(context):
                key = ("unresolved", item["item_id"])
            local[key].append(item)
            # 옛 그래프 안에서만 유효한 ID 자체는 질문의 개체명으로 세지 않는다.
            text = searchable(item, exclude=("id", "subject", "object") if historical else ())
            score = 10 * len(endpoints & matches) + overlap(text)
            local_scores[key] = max(local_scores[key], score)
        for key, items in local.items():
            if not local_scores[key]:
                continue
            group = groups.setdefault(key, {"items": [], "score": 0})
            group["score"] = max(group["score"], local_scores[key])
            for raw in items:
                item = without_evidence(raw)
                claim_id = raw.get("claim_id", raw.get("value", {}).get("claim_id"))
                if claim_id in knowledge.get("cleanup", {}).get("archived_claim_ids", []):
                    item["archived"] = True
                item["source_evidence_ids"] = []
                revision = knowledge.get("machine_graph", {}).get("source_revision", knowledge.get("source_revision"))
                if raw["kind"] == "authored_relation":
                    event = creations.get((raw["value"].get("event_id"), claim_id), {})
                    revision = event.get("source_revision")
                values = [raw.get("source_value"), raw.get("reviewed_value"), raw.get("value", {}).get("value")]
                for value in values:
                    evidence = value.get("evidence") if isinstance(value, dict) else None
                    quote = evidence.get("quote") if isinstance(evidence, dict) else None
                    if not quote:
                        continue
                    # 본문과 옛 전체 파일 근거 모두 검증 당시의 전체 파일 줄 번호를 쓴다.
                    first, last = evidence.get("start_line"), evidence.get("end_line")
                    if revision != material["source_revision"] or type(first) is not int or type(last) is not int:
                        omissions.append({"material_id": material_id, "code": "initial_quote_unavailable"})
                        continue
                    try:
                        _span_quote(material, first, last)
                    except ValueError:
                        omissions.append({"material_id": material_id, "code": "initial_quote_limit"})
                        continue
                    lines = _lines(material["content"])
                    if quote not in "".join(lines[first - 1:last]):
                        omissions.append({"material_id": material_id, "code": "initial_quote_unavailable"})
                        continue
                    passage = _span_item(material_id, material, first, last, lines=lines)
                    group["items"].append(passage)
                    item["source_evidence_ids"].append(passage["evidence_id"])
                group["items"].append(item)
                for h in history:
                    if h["event"].get("claim_id") != claim_id:
                        continue
                    event_id = h["event"]["id"]
                    relevant = (event_id == raw.get("value", {}).get("event_id")
                                or h["item_id"] == raw.get("review_evidence_id")
                                or h["is_current_judgment"] or h["pending"]
                                or h["event"].get("action") in {"policy_undo", "relation_undo"})
                    if relevant:
                        group["items"].append(review_item(without_evidence(h)))
                # 적용 정책의 실제 Action log도 함께 제공한다.
                for event_id in (raw.get("value", {}).get("event_id"), raw.get("value", {}).get("decision_event_id")):
                    if event_id in histories:
                        group["items"].append(review_item(without_evidence(histories[event_id])))
        if scanned > max_records:
            omissions.append({"material_id": material_id, "code": "initial_record_limit"})
            break

    # 추출되지 않은 자료와 정의/설명도 원문 단락에서 찾는다. 이 검색은 의미상 완전성을 증명하지 않는다.
    for material_id, material in (_materials(basis) if body_passages else []):
        lines = _lines(material["content"])
        passages, skipped = _passages(material_id, material, 1, len(lines))
        omissions.extend({"material_id": material_id, **s} for s in skipped[:4])
        ranked = sorted(((overlap(p["text"]), p) for p in passages), key=lambda row: -row[0])
        for score, passage in ranked[:2]:
            if score:
                groups[("passage", material_id, passage["start_line"])] = {"items": [passage], "score": score}

    result = {"kind": "question_evidence", "action": "initial", "items": [], "evidence_ids": [], "citations": [],
        "scope": {"coverage": "matching_groups_in_frozen_basis", "absence_proven": False,
                  "basis_snapshot_revision": basis["snapshot_revision"],
                  "retrieval": {k: deepcopy(v) for k, v in basis.get("retrieval", {"coverage": "explicit_selection_only"}).items()
                                if k != "selected_documents"},
                  "identity": "document_local_no_automatic_merge", "semantic_completeness": "not_proven"},
        "total_matches": len(groups), "complete": False, "truncated": False, "skipped": [],
        "next_offset": None, "scanned_records": min(scanned, max_records)}
    empty = deepcopy(result)
    seen, selected, omitted_groups = set(), set(), {}
    ordered = sorted(groups.items(), key=lambda entry: (-entry[1]["score"], str(entry[0])))
    for number, (key, group) in enumerate(ordered):
        if number >= 64:
            omissions.append({"code": "initial_group_count_limit"})
            break
        candidate, candidate_seen = _append_initial_group(basis, result, group, seen)
        if len(canonical_json_bytes(candidate)) > max_bytes - 4096:
            omission = {"code": "initial_group_byte_limit", "group": canonical_json_hash(key),
                        "material_ids": sorted({i["material_id"] for i in group["items"]})}
            omissions.append(omission)
            omitted_groups[number] = omission
            continue
        result, seen = candidate, candidate_seen
        selected.add(number)
    if compact_citations:
        from core.common.evidence_transport import compact_initial_citations
        # Preserve every group the legacy budget admitted. A new earlier group
        # must not displace an existing later group merely because it now fits.
        retained_items = {item.get("item_id", item.get("evidence_id")): deepcopy(item) for item in result["items"]}
        retained_citations = {row["evidence_id"]: deepcopy(row) for row in result["citations"]}
        result = compact_initial_citations(result)
        for number, omission in omitted_groups.items():
            candidate, candidate_seen = deepcopy(empty), set()
            for index in sorted(selected | {number}):
                candidate, candidate_seen = _append_initial_group(basis, candidate, ordered[index][1], candidate_seen)
            # One source ID may first occur in a new claim group rather than
            # its old passage group. Keep the entire retained item, including
            # context_limited, instead of inheriting the new group's metadata.
            candidate["items"] = [deepcopy(retained_items.get(item.get("item_id", item.get("evidence_id")), item))
                                  for item in candidate["items"]]
            candidate["citations"] = [deepcopy(retained_citations.get(row["evidence_id"], row))
                                      for row in candidate["citations"]]
            candidate = compact_initial_citations(candidate)
            if len(canonical_json_bytes(candidate)) <= max_bytes - 4096:
                result = candidate
                selected.add(number)
                omissions.remove(omission)
    # 결과를 작게 유지하되 누락 건수와 추가 조회 경로를 숨기지 않는다.
    result["skipped"] = omissions[:12]
    result["omitted_count"] = len(omissions)
    retrieval = basis.get("retrieval", {})
    limited = bool(omissions) or not retrieval.get("complete", True)
    result.update(truncated=limited, complete=not limited and bool(basis.get("complete")))
    result["scope"]["follow_up"] = "Use claims/history/read on the frozen materials; prepare a new scope for outside documents."
    if len(canonical_json_bytes(result)) > max_bytes:
        raise ValueError("Initial evidence metadata exceeds its byte limit")
    return result


LOOKUP_EVIDENCE_POLICY = "passages-first-v2"
LOOKUP_PASSAGE_BYTES = 20 * 1024
LOOKUP_KNOWLEDGE_BYTES = 12 * 1024


def lookup_evidence(basis, question):
    """MCP 질문 한 번 조회의 근거: 질문과 겹치는 원문 단락을 먼저, 맞는 현재 지식은 작은 별도 한도로 담는다.

    단락 경계는 read와 같다(최대 100줄·3,000자). 질문 단어가 더 많이 겹치는 단락부터 고르고, 같은 점수는
    문서 순위·줄 순서를 따른다. 결과는 문서 순서·줄 순서로 보여 준다. 고르지 않은 단락 수와 줄이
    너무 길어 뺀 단락을 남기며, 부분 결과는 부재나 의미상 완전성을 증명하지 않는다.
    """
    from .question_index import overlap_counter, terms

    wanted = terms(question)
    overlap = overlap_counter(wanted)
    ranked, skipped, unmatched = [], [], 0
    order = {}
    for position, (material_id, material) in enumerate(_materials(basis)):
        if not material_id.startswith("d"):
            continue
        order[material_id] = position
        passages, limited = _passages(material_id, material, 1, len(_lines(material["content"])))
        skipped.extend({"document": material["document"], "start_line": item["start_line"],
                        "end_line": item["end_line"], "code": item["code"]} for item in limited)
        for passage in passages:
            score = overlap(passage["text"])
            if not score:
                unmatched += 1
                continue
            ranked.append((-score, position, passage["start_line"], passage))
    ranked.sort(key=lambda row: row[:3])
    chosen, used, omitted = [], 0, 0
    for _, position, _, passage in ranked:
        item = {"document": passage["document"], "start_line": passage["start_line"],
                "end_line": passage["end_line"], "text": passage["text"],
                "context_limited": passage["context_limited"]}
        size = len(canonical_json_bytes(item))
        if used + size > LOOKUP_PASSAGE_BYTES:
            omitted += 1
            continue
        used += size
        chosen.append((position, item))
    chosen.sort(key=lambda row: (row[0], row[1]["start_line"]))
    knowledge = initial_evidence(basis, question, compact_citations=True, max_bytes=LOOKUP_KNOWLEDGE_BYTES,
                                 body_passages=False, compact_reviews=True)
    # 조회 결과의 retrieval과 같은 값이라 지식 묶음 안에서는 반복하지 않는다.
    knowledge["scope"].pop("retrieval", None)
    knowledge["scope"]["follow_up"] = ("Read nearby lines with wiki_read(document, view='lines', start_line, end_line); "
                                       "call knowledge_lookup again with documents pinned and more specific wording; "
                                       "use ontology_review_query for full review events and knowledge_context_prepare "
                                       "for full current knowledge.")
    knowledge["scope"]["review_events"] = "compact: before/after values omitted for accept/reject/defer (same as the claim), actor reduced; other actions keep after"
    partial = bool(omitted or unmatched or skipped)
    return {"kind": "lookup_evidence", "policy": LOOKUP_EVIDENCE_POLICY,
            "passages": [item for _, item in chosen],
            "passage_scope": {"selection": "question_term_overlap", "passage_bytes_limit": LOOKUP_PASSAGE_BYTES,
                              "omitted_matching_passages": omitted, "unmatched_passages": unmatched,
                              "skipped": skipped[:8], "skipped_count": len(skipped),
                              "absence_proven": False, "semantic_completeness": "not_proven"},
            "knowledge": knowledge,
            "complete": not partial and knowledge["complete"], "truncated": partial or knowledge["truncated"]}
