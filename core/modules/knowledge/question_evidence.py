"""고정된 질문 근거에서 필요한 연속 구절·현재 주장·검토 사건만 읽는다.

전체 basis는 호출자가 보존한다. 여기의 짧은 ID는 그 basis 안에서만 유효하며
새 개체 동일성·승인·부재를 확정하거나 원문·검토 원장을 변경하지 않는다.
"""

from collections import OrderedDict
from copy import deepcopy
import math
import re
from threading import Lock

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.modules.personal.web_evidence import WEB_SOURCE_FIELDS
from .values import _authored_entities, _claim_origin, _normalized as _fold, _relation_creations


MAX_RESPONSE_BYTES = 24 * 1024
MAX_QUOTE_CHARACTERS = 10000
MAX_PASSAGE_CHARACTERS = 3000
MAX_RESULTS = 20
MAX_READ_LINES = 100
MAX_SKIPPED_NOTES = 20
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


def _scorer(query):
    """검색어를 한 번만 나눠 두고 값마다 점수를 낸다. 서버 안의 문자열 발견이며 동의어·의미 관계를 추정하지 않는다."""
    phrase, terms = _fold(query), _terms(query)

    def score(value):
        if not query:
            return 1
        folded = _fold(value if isinstance(value, str) else "\n".join(_strings(value)))
        return sum(term in folded for term in terms) + (len(terms) if phrase in folded else 0)
    return score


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
    """offset 글자가 놓인 1부터 센 줄 번호. offset 앞에 있는 줄바꿈 수에 1을 더한다.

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
    last, start, level = first + count - 1, first, 7
    for number, depth, _ in reversed(_headings(lines[:first])):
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


def _entity_context(entities, order, value):
    """값이 가리키는 개체만 자료에 실린 순서대로 준다. order는 개체 ID의 순서다."""
    wanted = {value[key] for key in ("subject", "object") if isinstance(value.get(key), str)}
    provenance = value.get("provenance") or {}
    wanted.update(v for v in provenance.values() if isinstance(v, str))
    return [{key: deepcopy(entity[key]) for key in ("id", "type", "label", "context", "identifiers") if key in entity}
            for entity in (entities[key] for key in sorted(wanted & entities.keys(), key=order.__getitem__))]


def _claim_items(identifier, material):
    knowledge, items = material["knowledge"], []
    entities = {e["id"]: e for e in knowledge.get("machine_graph", {}).get("entities", [])}
    entities.update({e["id"]: e for e in (knowledge.get("effective_graph") or {}).get("entities", [])})
    order = {key: at for at, key in enumerate(entities)}
    events = {event["id"]: index for index, event in enumerate(knowledge.get("history", []), 1)}
    for index, claim in enumerate(knowledge.get("claims", []), 1):
        value = claim.get("value", {})
        item = {"kind": "claim", "material_id": identifier, "item_id": f"c{identifier[1:]}:{index}",
            "claim_id": claim["claim_id"], "collection": claim.get("collection"),
            "decision": claim.get("decision", "unreviewed"), "needs_review": claim.get("needs_review", True),
            "source_value": deepcopy(value), "entities": _entity_context(entities, order, value),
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
                "value": deepcopy(relation), "entities": _entity_context(context, {key: at for at, key in enumerate(context)}, value),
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


def _judgment_items(identifier, material, history):
    """작성 전에 모두 전달할 사람의 판단. 되돌리거나 새 판단으로 바뀐 이벤트는 현재 판단이 아니어서 뺀다.
    history는 같은 자료의 _history_items 결과다.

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
    for item in history:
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


def _judgments(identifier, material):
    return _judgment_items(identifier, material, _history_items(identifier, material))


def judged_relations(basis):
    """문서마다 지금 쓸 수 있는 관계와 속성. 사람이 반려하거나 보류한 것은 빼고, 고친 것은 고친 값으로 준다."""
    for identifier, material in _selected_materials(basis, None):
        if not identifier.startswith("d"):
            continue
        for item in _claim_items(identifier, material):
            if item["kind"] != "claim" or item["decision"] in ("reject", "defer"):
                continue
            value = item.get("reviewed_value") or item["source_value"]
            evidence = value.get("evidence") or item["source_value"].get("evidence")
            labels = {entity["id"]: entity.get("label", "") for entity in item["entities"]}
            if isinstance(evidence, str) and evidence in material["content"]:
                # 줄 번호가 없던 이전 형식은 구절이 처음 나온 줄을 쓴다.
                start = material["content"].index(evidence)
                evidence = {"start_line": _line_number(material["content"], start),
                            "end_line": _line_number(material["content"], start + len(evidence) - 1)}
            subject, target = value.get("subject"), value.get("object")
            # 원문 구절만 가리키고 이름이 없는 쪽은 대상으로 쓰지 않는다.
            if not isinstance(evidence, dict) or not isinstance(subject, str) or subject not in labels:
                continue
            yield {"material": "s" + identifier[1:], "start_line": evidence["start_line"], "end_line": evidence["end_line"],
                   "subject": labels[subject], "predicate": value.get("predicate") or value.get("property") or "has_attribute",
                   "object": labels.get(target, "") if isinstance(target, str) else "",
                   "condition": (value.get("qualifiers") or {}).get("condition")}


def judgment_groups(basis):
    """현재 판단과 그 판단이 붙은 주장을 한 묶음씩 준다."""
    groups = {}
    for identifier, material in _selected_materials(basis, None):
        if identifier.startswith("d"):
            for item in _judgments(identifier, material):
                groups.setdefault(item.get("review_evidence_id", item.get("evidence_id", item["item_id"])), []).append(item)
    return groups


def judgment_counts(basis):
    """접수 때 고정할 판단 수. 읽는 쪽이 이 수와 대조해 빠진 판단이 있으면 멈춘다."""
    included = superseded = 0
    for identifier, material in _selected_materials(basis, None):
        if identifier.startswith("d"):
            history = _history_items(identifier, material)
            included += len(_judgment_items(identifier, material, history))
            superseded += sum(not (item["is_current_judgment"] or item["pending"]) for item in history)
    return {"records": included, "superseded_events": superseded}


def read_evidence(basis, query, *, whole_window=False, section_window=False,
                  question=None, served=()):
    """_read_evidence와 같다. 넓힌 read가 응답 한도에 걸려 요청한 줄을 다 담지 못하면 요청한 창 그대로 읽는다."""
    def run(value, widen):
        return _read_evidence(basis, value, whole_window=whole_window, section_window=widen,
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


def _read_evidence(basis, query, *, whole_window=False, section_window=False,
                   question=None, served=()):
    """검색·원문 범위·현재 주장·검토 이력을 고정 근거 안에서만 제한해 제공한다.

    whole_window는 read의 요청 줄 창을 limit 단락에서 끊지 않는다. 응답 바이트 한도와
    next_offset 이어읽기는 그대로라서, 짧은 단락이 많은 원문을 여러 모델 왕복으로 나눠 받지 않는다.
    section_window는 좁은 read 창을 그 절의 제목부터 넓힌다. 실제 범위는 read_window에 그대로 밝힌다.
    question(이 실행이 답할 질문)을 주면 search를 _question_ranked 순서로 준다. served는 이 실행에 이미 준
    근거 ID이며, 그 단락은 결과에서 빼지 않고 맨 뒤로 보낸다.
    """
    if question is not None and not isinstance(question, str):
        raise ValueError("question must be text")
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
    score = _scorer(text)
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
            # 검색은 인용할 수 없는 긴 줄을 몇 개만 알린다. 모두 적으면 안내만으로 응답 한도를 넘어 검색이 실패한다.
            skipped.extend(omissions[:max(0, MAX_SKIPPED_NOTES - len(skipped))] if action == "search" else omissions)
            candidates.extend(item for item in passages if action == "read" or score(item["text"]))
        else:
            values = {"claims": _claim_items, "history": _history_items,
                      "judgments": _judgments}[action](material_id, material)
            candidates.extend(item for item in values if score(item))
    places = None
    if action == "search" and text and question is not None:
        candidates, places = _question_ranked(candidates, text, question, selected, served)
    elif action == "search" and text:
        candidates.sort(key=lambda item: -score(item["text"]))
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
    if whole_window and action == "read" or action == "judgments":
        limit = max(limit, len(candidates))
    while cursor < len(candidates) and len(result["items"]) < limit:
        evidence_id, item, citation = _cited_copy(basis, candidates[cursor])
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
            if action == "read" or len(skipped) < MAX_SKIPPED_NOTES:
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


def _cited_copy(basis, item):
    """항목 사본에 고정 근거의 인용을 찾아 (근거 ID, 사본, 인용)으로 준다. 정확한 인용이 없으면 상태를 남긴다."""
    item = deepcopy(item)
    identifier = item.get("evidence_id", item.get("item_id"))
    try:
        return identifier, item, resolve_evidence_ids(basis, [identifier])[0]
    except ValueError:
        item["citation_status"] = "no_exact_source_or_applicable_event"
        return identifier, item, None


def _append_initial_group(basis, result, group, seen):
    candidate = deepcopy(result)
    pending = set()
    for item in group["items"]:
        item_key = item.get("item_id", item.get("evidence_id"))
        if item_key in seen or item_key in pending:
            continue
        pending.add(item_key)
        identifier, item, citation = _cited_copy(basis, item)
        if citation is not None and identifier not in candidate["evidence_ids"]:
            item["evidence_id"] = identifier
            candidate["evidence_ids"].append(identifier)
            candidate["citations"].append({"evidence_id": identifier, "citation": citation})
        candidate["items"].append(item)
    return candidate, seen | pending


class _GroupCollector:
    """고정 근거에서 질문과 겹치는 관계·판단·원문 단락을 묶음으로 모은다."""

    # 고정 근거의 문서 수·크기와 별개로 초기 조립 항목 수를 제한한다.
    MAX_RECORDS = 10000

    def __init__(self, question, review_item):
        from .question_index import overlap_counter, terms

        self.question, self.review_item = question, review_item
        self.overlap = overlap_counter(terms(question))
        self.groups, self.omissions, self.scanned = {}, [], 0

    def _omit(self, material_id, code):
        self.omissions.append({"material_id": material_id, "code": code})

    def _matching(self, entities):
        from .question_index import mentions

        return {key for key, entity in entities.items() if mentions(entity["label"], self.question)
                or any(mentions(i["value"], self.question) for i in entity.get("identifiers", []))}

    def knowledge(self, material_id, material) -> bool:
        """문서 한 개의 관계·속성을 대상 이름별로 묶는다. 항목 한도에 닿으면 False다."""
        records = _claim_items(material_id, material)
        local = self._scored(records, material["knowledge"])
        by_claim, by_event = {}, {}
        for row in _history_items(material_id, material):
            by_claim.setdefault(row["event"].get("claim_id"), []).append(row)
            by_event[row["event"]["id"]] = row
        creations = _relation_creations(material["knowledge"])
        for key, (score, items) in local.items():
            if not score:
                continue
            group = self.groups.setdefault(key, {"items": [], "score": 0})
            group["score"] = max(group["score"], score)
            for raw in items:
                self._add_record(group["items"], raw, material_id, material, creations)
                self._add_history(group["items"], raw, by_claim, by_event)
        if self.scanned > self.MAX_RECORDS:
            self._omit(material_id, "initial_record_limit")
            return False
        return True

    def _scored(self, records, knowledge) -> dict:
        """같은 대상을 다루는 항목을 모으고 질문과 가장 많이 겹친 항목의 점수를 붙인다."""
        from .question_index import searchable

        entities = {e["id"]: e for e in knowledge.get("machine_graph", {}).get("entities", [])}
        entities.update({e["id"]: e for e in (knowledge.get("effective_graph") or {}).get("entities", [])})
        matched = self._matching(entities)
        claim_values = {i["claim_id"]: i["source_value"] for i in records if i["kind"] == "claim"}
        local = {}
        for item in records:
            self.scanned += 1
            if self.scanned > self.MAX_RECORDS:
                break
            value = item.get("source_value", item.get("value", {}).get("value", {}))
            if value is None and item["kind"] == "policy":
                # 철회 정책에는 현재 값이 없지만 대상 주장에 연결된 inactive 상태를 보존한다.
                value = claim_values.get(item["value"]["claim_id"], {})
            if not isinstance(value, dict):
                continue
            reviewed = item.get("reviewed_value") or value
            endpoints = {v for v in (value.get("subject"), value.get("object"), reviewed.get("subject"), reviewed.get("object"))
                         if isinstance(v, str)}
            if not endpoints:
                continue
            context, matches = entities, matched
            historical = item["kind"] == "authored_relation" and item["value"].get("status") != "active"
            if historical:
                context = {e["id"]: e for e in item["entities"]}
                matches = self._matching(context)
            # 옛 그래프 안에서만 유효한 ID 자체는 질문의 개체명으로 세지 않는다.
            text = searchable(item, exclude=("id", "subject", "object") if historical else ())
            score = 10 * len(endpoints & matches) + self.overlap(text)
            row = local.setdefault(self._key(item, value, endpoints, context, historical), [0, []])
            row[0] = max(row[0], score)
            row[1].append(item)
        return local

    @staticmethod
    def _key(item, value, endpoints, context, historical):
        # 동일 표면 이름은 함께 포장하되 문서별 ID/맥락은 유지하며 동일성으로 승격하지 않는다.
        from .question_index import folded

        if historical and not endpoints.issubset(context):
            return "unresolved", item["item_id"]
        labels = tuple(sorted(folded(context[e]["label"]) if e in context else e for e in endpoints))
        return ("relation", labels) if "object" in value else ("attribute", labels, value.get("property"))

    def _add_record(self, target, raw, material_id, material, creations):
        """판단 항목 앞에 그 근거 원문을 놓는다. 원문을 확인하지 못하면 이유를 남긴다."""
        from .question_index import without_evidence

        knowledge = material["knowledge"]
        item = without_evidence(raw)
        claim_id = _claim_id(raw)
        if claim_id in knowledge.get("cleanup", {}).get("archived_claim_ids", []):
            item["archived"] = True
        item["source_evidence_ids"] = []
        revision = knowledge.get("machine_graph", {}).get("source_revision", knowledge.get("source_revision"))
        if raw["kind"] == "authored_relation":
            revision = creations.get((raw["value"].get("event_id"), claim_id), {}).get("source_revision")
        for value in (raw.get("source_value"), raw.get("reviewed_value"), raw.get("value", {}).get("value")):
            evidence = value.get("evidence") if isinstance(value, dict) else None
            if isinstance(evidence, dict) and evidence.get("quote"):
                passage = self._quoted_passage(material_id, material, evidence, revision)
                if passage is not None:
                    target.append(passage)
                    item["source_evidence_ids"].append(passage["evidence_id"])
        target.append(item)

    def _quoted_passage(self, material_id, material, evidence, revision):
        # 본문과 옛 전체 파일 근거 모두 검증 당시의 전체 파일 줄 번호를 쓴다.
        first, last = evidence.get("start_line"), evidence.get("end_line")
        if revision != material["source_revision"] or type(first) is not int or type(last) is not int:
            return self._omit(material_id, "initial_quote_unavailable")
        try:
            _span_quote(material, first, last)
        except ValueError:
            return self._omit(material_id, "initial_quote_limit")
        lines = _lines(material["content"])
        if evidence["quote"] not in "".join(lines[first - 1:last]):
            return self._omit(material_id, "initial_quote_unavailable")
        return _span_item(material_id, material, first, last, lines=lines)

    def _add_history(self, target, raw, by_claim, by_event):
        """이 항목의 현재 판단·보류·취소 기록과, 적용 정책을 만든 실제 기록을 붙인다."""
        from .question_index import without_evidence

        value = raw.get("value", {})
        for row in by_claim.get(_claim_id(raw), ()):
            event = row["event"]
            if (event["id"] == value.get("event_id") or row["item_id"] == raw.get("review_evidence_id")
                    or row["is_current_judgment"] or row["pending"]
                    or event.get("action") in {"policy_undo", "relation_undo"}):
                target.append(self.review_item(without_evidence(row)))
        for event_id in (value.get("event_id"), value.get("decision_event_id")):
            if event_id in by_event:
                target.append(self.review_item(without_evidence(by_event[event_id])))

    def passages(self, material_id, material):
        """추출되지 않은 자료와 정의/설명도 원문 단락에서 찾는다. 의미상 완전성을 증명하지 않는다."""
        passages, skipped = _passages(material_id, material, 1, len(_lines(material["content"])))
        self.omissions.extend({"material_id": material_id, **s} for s in skipped[:4])
        ranked = sorted(((self.overlap(p["text"]), p) for p in passages), key=lambda row: -row[0])
        for score, passage in ranked[:2]:
            if score:
                self.groups[("passage", material_id, passage["start_line"])] = {"items": [passage], "score": score}


def _claim_id(record):
    return record.get("claim_id", record.get("value", {}).get("claim_id"))


def _fit_groups(basis, empty, ordered, limit, omissions):
    """점수가 높은 묶음부터 한도 안에 통째로 담는다. 못 담은 묶음은 순서 번호로 돌려준다."""
    result, seen, selected, omitted = empty, set(), set(), {}
    for number, (key, group) in enumerate(ordered):
        if number >= 64:
            omissions.append({"code": "initial_group_count_limit"})
            break
        candidate, candidate_seen = _append_initial_group(basis, result, group, seen)
        if len(canonical_json_bytes(candidate)) > limit:
            omitted[number] = {"code": "initial_group_byte_limit", "group": canonical_json_hash(key),
                               "material_ids": sorted({i["material_id"] for i in group["items"]})}
            omissions.append(omitted[number])
            continue
        result, seen = candidate, candidate_seen
        selected.add(number)
    return result, selected, omitted


def _refit_compacted(basis, empty, ordered, limit, omissions, result, selected, omitted):
    """인용을 줄여 생긴 자리에 빠졌던 묶음을 다시 담는다. 이미 담은 묶음은 밀어내지 않는다."""
    from core.common.evidence_transport import compact_initial_citations

    kept_items = {item.get("item_id", item.get("evidence_id")): deepcopy(item) for item in result["items"]}
    kept_citations = {row["evidence_id"]: deepcopy(row) for row in result["citations"]}
    result = compact_initial_citations(result)
    for number, omission in omitted.items():
        candidate, seen = deepcopy(empty), set()
        for index in sorted(selected | {number}):
            candidate, seen = _append_initial_group(basis, candidate, ordered[index][1], seen)
        # One source ID may first occur in a new claim group rather than
        # its old passage group. Keep the entire retained item, including
        # context_limited, instead of inheriting the new group's metadata.
        candidate["items"] = [deepcopy(kept_items.get(item.get("item_id", item.get("evidence_id")), item))
                              for item in candidate["items"]]
        candidate["citations"] = [deepcopy(kept_citations.get(row["evidence_id"], row))
                                  for row in candidate["citations"]]
        candidate = compact_initial_citations(candidate)
        if len(canonical_json_bytes(candidate)) <= limit:
            result = candidate
            selected.add(number)
            omissions.remove(omission)
    return result


def initial_evidence(basis, question, *, compact_citations=False, max_bytes=None, body_passages=True,
                     compact_reviews=False):
    """고정 근거의 관계·판단·원문을 묶어 첫 호출에 제공한다. 모델은 호출하지 않는다.

    max_bytes(None이면 응답 한도)·body_passages·compact_reviews의 기본값은 앱 첫 근거와 같다. MCP 질문 조회는
    원문 단락을 따로 고르므로 본문 단락 없이 더 작은 한도로 지식 묶음만 받고, 검토 이벤트는 판단 식별·이유만
    남긴 축약형(_compact_review)으로 받아 같은 한도에 더 많은 판단을 담는다.
    """
    if type(compact_citations) is not bool or type(body_passages) is not bool or type(compact_reviews) is not bool:
        raise ValueError("compact_citations, body_passages and compact_reviews must be booleans")
    if max_bytes is None:
        max_bytes = MAX_RESPONSE_BYTES
    elif type(max_bytes) is not int or not 8 * 1024 <= max_bytes <= MAX_RESPONSE_BYTES:
        raise ValueError("max_bytes must be from 8 KiB to the response limit")

    found = _GroupCollector(question, _compact_review if compact_reviews else (lambda item: item))
    materials = list(_materials(basis))
    for material_id, material in materials:
        if material_id.startswith("d") and not found.knowledge(material_id, material):
            break
    for material_id, material in materials if body_passages else ():
        found.passages(material_id, material)

    retrieval = basis.get("retrieval", {"coverage": "explicit_selection_only"})
    empty = {"kind": "question_evidence", "action": "initial", "items": [], "evidence_ids": [], "citations": [],
        "scope": {"coverage": "matching_groups_in_frozen_basis", "absence_proven": False,
                  "basis_snapshot_revision": basis["snapshot_revision"],
                  "retrieval": {k: v[:8] if k == "not_prepared_over_budget" else deepcopy(v)
                                for k, v in retrieval.items() if k != "selected_documents"},
                  "identity": "document_local_no_automatic_merge", "semantic_completeness": "not_proven"},
        "total_matches": len(found.groups), "complete": False, "truncated": False, "skipped": [],
        "next_offset": None, "scanned_records": min(found.scanned, found.MAX_RECORDS)}
    ordered = sorted(found.groups.items(), key=lambda entry: (-entry[1]["score"], str(entry[0])))
    omissions, budget = found.omissions, max_bytes - 4096
    result, selected, omitted = _fit_groups(basis, deepcopy(empty), ordered, budget, omissions)
    if compact_citations:
        result = _refit_compacted(basis, empty, ordered, budget, omissions, result, selected, omitted)
    # 결과를 작게 유지하되 누락 건수와 추가 조회 경로를 숨기지 않는다.
    limited = bool(omissions) or not basis.get("retrieval", {}).get("complete", True)
    result.update(skipped=omissions[:12], omitted_count=len(omissions), truncated=limited,
                  complete=not limited and bool(basis.get("complete")))
    result["scope"]["follow_up"] = "Use claims/history/read on the frozen materials; prepare a new scope for outside documents."
    # 문서가 많으면 못 담은 묶음의 안내도 길다. 안내 때문에 질문이 실패하지 않게 줄이고, 전체 개수는 omitted_count에 남긴다.
    while result["skipped"] and len(canonical_json_bytes(result)) > max_bytes:
        result["skipped"].pop()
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
    for position, (material_id, material) in enumerate(_materials(basis)):
        if not material_id.startswith("d"):
            continue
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
