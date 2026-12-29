"""고른 구절과 질문의 대상에서 관계를 따라가, 이어진 조건·예외·담당·순서가 적힌 원문 줄을 준다.

온톨로지는 어디를 더 볼지 정하는 데만 쓴다. 답변은 관계가 아니라 그 관계가 적힌 원문 줄을 인용한다.
"""

from collections import Counter, defaultdict
import math
import re

from core.common.json_codec import canonical_json_bytes
from .question_evidence import _lines, _materials, _span_quote, resolve_evidence_ids
from .question_index import folded, terms

MAX_LINKED_BYTES = 24 * 1024
MAX_LINKED = 100
MAX_ANCHORS = 400
# 누가 참석했고 누가 썼는지 같은 문서 정보는 규칙의 조건이나 영향을 잇지 못하므로 뒤로 보낸다.
_ABOUT_DOCUMENT = {"participates_in", "authored_by", "has_source_metadata", "has_source_history", "view_of"}
_SPAN = re.compile(r"d?s([1-9][0-9]{0,2}):([1-9][0-9]{0,6}):([1-9][0-9]{0,6})\Z")


def _name(value):
    return re.sub(r"[\s`'\"‘’“”·\-_()]+", "", folded(value))


def _current(claim):
    """사람이 거절·보류한 관계는 잇는 데 쓰지 않고, 고친 관계는 고친 값을 쓴다."""
    if claim.get("decision") in {"reject", "defer"} or claim.get("pending"):
        return None
    value = claim.get("reviewed_value") or claim.get("value")
    return value if isinstance(value, dict) else None


def _narrow(lines, first, last, line):
    """여러 줄을 묶어 근거로 삼은 관계는 대상·조건의 낱말이 가장 많이 나오는 한 줄로 좁힌다."""
    if last - first < 2:
        return first, last
    wanted = terms(" ".join(str(line.get(key) or "") for key in ("from", "to", "condition", "scope", "time")))
    near = [len(wanted & terms(text)) for text in lines[first - 1:last]]
    best = max(near)
    return (first + near.index(best),) * 2 if best else (first, last)


def _claims(basis):
    found, split = [], {}
    for material_id, material in _materials(basis):
        if not material_id.startswith("d"):
            continue
        knowledge = material.get("knowledge") or {}
        entities = {item["id"]: item for graph in ("machine_graph", "effective_graph")
                    for item in (knowledge.get(graph) or {}).get("entities", [])}
        for claim in knowledge.get("claims", []):
            value = _current(claim)
            evidence = value and value.get("evidence")
            if not isinstance(evidence, dict) or type(evidence.get("start_line")) is not int:
                continue
            ends = {key: entities[value[key]] for key in ("subject", "object")
                    if isinstance(value.get(key), str) and value[key] in entities}
            names = {name for item in ends.values() for text in (item["label"], *(i["value"] for i in item.get("identifiers", [])))
                     if len(name := _name(text)) > 1}
            qualifiers = value.get("qualifiers") or {}
            line = {"from": ends.get("subject", {}).get("label"), "relation": value.get("predicate") or value.get("property"),
                    "to": ends["object"]["label"] if "object" in ends else value.get("value"),
                    **{key: qualifiers[key] for key in ("condition", "scope", "time") if qualifiers.get(key)}}
            if qualifiers.get("polarity") == "negative":
                line["negative"] = True
            if qualifiers.get("modality") not in (None, "asserted"):
                line["modality"] = qualifiers["modality"]
            if material_id not in split:
                split[material_id] = _lines(material["content"])
            first, last = _narrow(split[material_id], evidence["start_line"], evidence["end_line"], line)
            found.append({"material_id": material_id, "material": material, "first": first, "last": last, "names": names, "line": line,
                          "limits": sum(key in line for key in ("condition", "scope", "time", "negative")),
                          "terms": terms(" ".join(map(str, line.values())) + " " + str(evidence.get("quote", "")))})
    return found


def linked_claims(basis, question, anchors):
    """anchors는 이미 고른 원문 줄의 근거 ID다. 그 줄은 다시 주지 않고 거기서 이어지는 관계의 줄을 준다."""
    claims, seen = _claims(basis), defaultdict(set)
    for identifier in anchors[:MAX_ANCHORS]:
        if match := _SPAN.fullmatch(identifier):
            seen["d" + match[1]].update(range(int(match[2]), int(match[3]) + 1))
    spread = Counter(name for claim in claims for name in claim["names"])
    weight, asked = Counter(), _name(question)
    for claim in claims:
        if not seen[claim["material_id"]].isdisjoint(range(claim["first"], claim["last"] + 1)):
            for name in claim["names"]:
                weight[name] += 1 / math.sqrt(spread[name])
    for name in spread:
        if name in asked:
            weight[name] += 3 / math.sqrt(spread[name])
    wanted, common = terms(question), Counter(word for claim in claims for word in claim["terms"])

    def score(claim):
        linked = sum(min(weight[name], 2) for name in claim["names"])
        if not linked:
            return 0
        near = sum(math.log(1 + len(claims) / common[word]) for word in claim["terms"] & wanted)
        about = 0.1 if claim["line"]["relation"] in _ABOUT_DOCUMENT else 1
        return about * linked * (2 + near) * (1 + 0.15 * claim["limits"])

    spans, order = {}, []
    for claim in sorted(claims, key=lambda claim: -score(claim)):
        if not score(claim):
            break
        key = (claim["material_id"], claim["first"], claim["last"])
        if seen[key[0]].issuperset(range(key[1], key[2] + 1)):
            continue
        if key not in spans:
            spans[key] = {"material": claim["material"], "relations": []}
            order.append(key)
        if claim["line"] not in spans[key]["relations"]:
            spans[key]["relations"].append(claim["line"])
    items, size, omitted = [], 0, 0
    for material_id, first, last in order:
        material = spans[material_id, first, last]["material"]
        try:
            text = _span_quote(material, first, last)
        except ValueError:
            continue
        item = {"kind": "source", "material_id": material_id, "evidence_id": f"s{material_id[1:]}:{first}:{last}",
                "start_line": first, "end_line": last, "text": text, "relations": spans[material_id, first, last]["relations"][:6]}
        length = len(canonical_json_bytes(item))
        if len(items) == MAX_LINKED or size + length > MAX_LINKED_BYTES:
            omitted += 1
            continue
        size += length
        items.append(item)
    identifiers = [item["evidence_id"] for item in items]
    return {"kind": "question_evidence", "action": "linked_claims", "items": items, "evidence_ids": identifiers,
            "citations": [{"evidence_id": key, "citation": value}
                          for key, value in zip(identifiers, resolve_evidence_ids(basis, identifiers) if identifiers else [])],
            "omitted": omitted, "next_offset": None}


def _control(basis, question, anchors):
    """비교 시험용. 관계 없이 질문과 낱말이 가까운, 아직 고르지 않은 원문 단락을 같은 분량만큼 준다."""
    from .question_evidence import _passages
    seen = defaultdict(set)
    for identifier in anchors[:MAX_ANCHORS]:
        if match := _SPAN.fullmatch(identifier):
            seen["d" + match[1]].update(range(int(match[2]), int(match[3]) + 1))
    rows = [(key, item) for key, material in _materials(basis) if key.startswith("d")
            for item in _passages(key, material, 1, len(_lines(material["content"])))[0]]
    words = [terms(item["text"]) for _, item in rows]
    common, wanted = Counter(word for group in words for word in group), terms(question)
    average = sum(map(len, words)) / len(words)
    value = [sum(math.log(1 + len(rows) / common[word]) for word in group & wanted) / (1 + 1.2 * (0.7 + 0.3 * len(group) / average))
             for group in words]
    items, size = [], 0
    for index in sorted(range(len(rows)), key=lambda index: -value[index]):
        key, row = rows[index]
        if not value[index] or seen[key].issuperset(range(row["start_line"], row["end_line"] + 1)):
            continue
        item = {name: row[name] for name in ("kind", "material_id", "evidence_id", "start_line", "end_line", "text")}
        length = len(canonical_json_bytes(item))
        if len(items) == MAX_LINKED or size + length > MAX_LINKED_BYTES:
            continue
        size += length
        items.append(item)
    identifiers = [item["evidence_id"] for item in items]
    return {"kind": "question_evidence", "action": "linked_claims", "items": items, "evidence_ids": identifiers,
            "citations": [{"evidence_id": key, "citation": value}
                          for key, value in zip(identifiers, resolve_evidence_ids(basis, identifiers) if identifiers else [])],
            "omitted": 0, "next_offset": None}
