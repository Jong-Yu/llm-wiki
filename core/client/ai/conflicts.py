"""문서가 서로 다르게 적은 관계를 확정하지 않고 사람의 승인으로 넘긴다(D-210).

묶음은 서로를 보지 못해 양쪽 모두 원문 인용이 있으면 어긋나도 그대로 확정된다. 문서 전체와 확정될 관계를 한 번에 주고
어긋나는 쌍만 찾는다. 앱은 어느 쪽이 맞는지 정하지 않는다. 해당 관계를 모두 양쪽 구절과 함께 후보로 옮긴다.
조건·예외가 빠졌거나 한쪽이 더 자세한 것은 어긋남으로 보지 않는다. AI 실패는 추출 결과를 막지 않고 경고로 남긴다.
나누지 않고 한 번에 추출한 문서는 AI가 이미 문서 전체를 봤으므로, 진단이나 관계에 어긋남의 흔적이 있을 때만 같은 일을 한다.
"""

import json
import re

from core.client.transport import AnalysisClientError
from core.modules.ontology import constants
from .candidate_recheck import MAX_SOURCE_CHARACTERS, retarget
from .part_links import _DATA, _REASON, _TEXT, _object

POLICY = "whole_document_conflicts_v1"
NOT_MOVED = "문서에 서로 다르게 적힌 관계를 찾았지만 저장 전 검사나 개수 한도 때문에 승인 목록으로 옮기지 못했다."
SCHEMA = _object(conflicts={"type": "array", "items": _object(
    relations={"type": "array", "minItems": 1, "items": {"type": "integer", "minimum": 0}},
    quotes={"type": "array", "minItems": 2, "maxItems": 2, "items": _TEXT}, why=_REASON)})


def prompt(graph, source):
    labels = {item["id"]: item["label"] for item in graph["entities"]}

    def name(value):
        return labels.get(value, value) if isinstance(value, str) else value

    rows = "\n".join(json.dumps([at, name(item["subject"]), item["predicate"], name(item["object"]), item["evidence"]],
                                ensure_ascii=False) for at, item in enumerate(graph["relations"]))
    return (
        _DATA + "문서 하나와 거기서 뽑은 관계 목록이다. 문서의 두 곳이 서로 어긋나서 둘 다 맞을 수는 없는 관계만 찾아라. "
        "어느 쪽이 맞는지는 정하지 마라.\n"
        "어긋남은 같은 대상·범위·조건·시점을 두고 한쪽이 맞으면 다른 쪽이 틀리는 경우다. 예: 같은 일의 하나뿐인 담당을 서로 다르게 적음, "
        "같은 두 단계의 앞뒤를 반대로 적음, 한 곳은 쓴다고 하고 다른 곳은 쓰지 않는다고 함.\n"
        "다음은 어긋남이 아니므로 적지 마라: 한쪽에만 조건·예외·설명이 더 있음, 한쪽이 더 자세하거나 일부만 적음, "
        "담당·입력·구성이 여럿일 수 있음, 현재와 계획 또는 버전·시점이 다름, 표기·번역·약어만 다름, 두 대상이 이름만 비슷함.\n"
        "조금이라도 둘 다 맞을 수 있으면 적지 마라. 없으면 빈 배열이다.\n"
        "relations에는 어긋나는 구절에서 나온 관계의 번호를 모두 적는다. 한쪽만 관계로 뽑혔으면 그 번호만 적는다. "
        "quotes에는 서로 어긋나는 두 구절을 문서에서 글자 그대로 하나씩 옮긴다. why는 무엇이 어긋나는지 짧은 한국어 한 문장으로 적는다.\n\n<문서>\n"
        + source + "\n</문서>\n\n<관계: 번호, 주체, 관계, 대상, 근거>\n" + rows + "\n</관계>\n")


def _spans(text, source):
    return [(found.start(), found.end()) for found in re.finditer(re.escape(text), source)]


def accept(value, relations, source):
    """{관계 번호: (이유, 두 구절)}. 두 구절이 원문의 다른 곳이고 관계의 근거가 그중 하나와 겹칠 때만 받는다."""
    accepted = {}
    for row in value["conflicts"]:
        quotes = row["quotes"]
        if any(not quote.strip() or len(quote) > constants.MAX_EVIDENCE_CHARACTERS for quote in quotes):
            continue
        places = [_spans(quote, source) for quote in quotes]
        if not all(places) or quotes[0] in quotes[1] or quotes[1] in quotes[0]:
            continue
        for at in row["relations"]:
            if at >= len(relations) or at in accepted:
                continue
            if any(start < right and left < end for start, end in _spans(relations[at]["evidence"], source)
                   for spans in places for left, right in spans):
                accepted[at] = {"quotes": quotes, "why": row["why"]}
    return accepted


def apply(graph, found, check):
    """(새 그래프, 옮긴 관계 번호, 항목의 새 자리)를 돌려준다. 전체 검사에 걸리면 아무것도 옮기지 않는다."""
    if not found or len(graph["relation_candidates"]) + len(found) > constants.MAX_RELATION_CANDIDATES:
        return graph, [], {}
    labels = {item["id"]: item["label"] for item in graph["entities"]}
    relations, candidates, places = [], list(graph["relation_candidates"]), {}
    for at, item in enumerate(graph["relations"]):
        if at not in found:
            places["relations", at] = ("relations", len(relations))
            relations.append(item)
            continue
        places["relations", at] = ("relation_candidates", len(candidates))
        reason = " ".join([found[at]["why"], *(f"문서의 구절: “{quote}”" for quote in found[at]["quotes"])])
        subject, target = (labels.get(value, value) if isinstance(value, str) else "값"
                           for value in (item["subject"], item["object"]))
        candidates.append({**item, "id": f"conflict-{at:04}",
            "reason": reason[:constants.MAX_CANDIDATE_REASON_CHARACTERS],
            "question": f"문서에 서로 다르게 적혀 있습니다. '{subject}', '{target}' 사이의 이 관계를 쓸까요?"
                        [:constants.MAX_CANDIDATE_QUESTION_CHARACTERS]})
    merged = {**graph, "relations": relations, "relation_candidates": candidates}
    return (merged, sorted(found), places) if check(merged, places)["passed"] else (graph, [], {})


def _facing(item, other):
    """같은 두 대상을 같은 관계로 이었지만 앞뒤나 긍정·부정이 반대인지 본다."""
    if item["predicate"] != other["predicate"] or item["evidence"] == other["evidence"]:
        return False
    ends, others = (item["subject"], item["object"]), (other["subject"], other["object"])
    return (ends == others[::-1] and ends[0] != ends[1]
            or ends == others and item["qualifiers"]["polarity"] != other["qualifiers"]["polarity"])


def suspected(graph, diagnostics):
    """어긋난 관계가 있을 만한 결과인지 값만으로 본다. 어긋남인지는 여기서 정하지 않는다."""
    relations = graph["relations"]
    if any(_facing(item, other) for at, item in enumerate(relations) for other in relations[at + 1:]):
        return True
    for finding in diagnostics["findings"]:
        place = finding["target"]
        if not place or place["collection"] not in ("relations", "relation_candidates"):
            continue
        if finding["verdict"] == "contradicted":
            return True
        # 같은 어긋남을 AI가 ambiguous로 적을 때도 있다. 이유에 다른 관계의 근거를 옮겨 적었을 때만 본다.
        if finding["verdict"] == "ambiguous" and place["index"] < len(graph[place["collection"]]):
            target = graph[place["collection"]][place["index"]]
            if any(item["evidence"] != target["evidence"] and item["evidence"].strip().rstrip(".") in finding["reason"]
                   and {item["subject"], item["object"]} & {target["subject"], target["object"]}
                   for item in relations if isinstance(item["object"], str) and isinstance(target["object"], str)):
                return True
    return False


async def separate(value, *, source, inspect, call):
    """한 번에 추출한 결과의 어긋난 관계를 승인할 후보로 옮긴다. inspect는 바꾼 결과를 저장 전 검사로 확인한다."""
    graph, diagnostics = value["submission"], value["diagnostics"]
    if not graph["relations"] or not suspected(graph, diagnostics):
        return value

    def check(submission, places):
        return inspect({"submission": submission, "diagnostics": retarget(diagnostics, places)})

    found, warnings = await find(graph, source=source, call=call)
    separated, moved, places = apply(graph, found, check)
    if found and not moved:
        warnings = [NOT_MOVED]
    return {**value, "submission": separated, "diagnostics": {**retarget(diagnostics, places),
            "warnings": (diagnostics["warnings"] + warnings)[-100:]}}


async def find(graph, *, source, call):
    """(어긋난 관계, 경고)를 돌려준다. call은 이름·프롬프트·스키마로 AI를 한 번 부른다."""
    if len(source) > MAX_SOURCE_CHARACTERS:
        return {}, ["문서가 길어 서로 다르게 적힌 관계가 있는지 문서 전체에서 살피지 않았다."]
    text = prompt(graph, source)
    try:
        try:
            value = await call("conflicts", text, SCHEMA)
        except AnalysisClientError as error:
            # 긴 문서에서는 AI가 답을 내기 전에 끊길 때가 있다. 그 경우만 한 번 더 부른다.
            if error.code != "ai_incomplete_turn":
                raise
            value = await call("conflicts-again", text, SCHEMA)
    except AnalysisClientError as error:
        # AI의 답을 못 받은 경우만 건너뛴다. 권한·사용권·취소·판본 변경·사용 한도는 그대로 멈춘다.
        if not error.code.startswith("ai_") or error.code in {"ai_cancelled", "ai_rate_limited"}:
            raise
        return {}, ["문서에 서로 다르게 적힌 관계가 있는지 살피는 일을 끝내지 못했다."]
    return accept(value, graph["relations"], source), []
