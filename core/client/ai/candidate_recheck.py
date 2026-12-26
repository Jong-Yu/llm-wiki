"""추출이 정하지 못한 관계 후보를 문서 전체와 다시 대조한다(D-205).

묶음은 서로를 보지 못해 다른 절을 보면 풀릴 후보도 사람에게 넘긴다. 문서 전체를 한 번에 주고,
원문 인용으로 확인된 후보는 관계로 옮기고 근거 구절 없이 추측한 후보가 아님으로 확인되면 뺀다.
제 근거 구절이 있는 후보는 다른 곳이 아니라고 적어도 버리지 않고, 나머지와 함께 사람의 판단으로 남긴다(D-210).
사람 승인으로 기록하지 않는다. 이 단계의 AI 실패는 추출 결과를 막지 않고 후보를 모두 그대로 둔다.
"""

import json
import re

from core.client.transport import AnalysisClientError
from core.modules.ontology import constants
from .part_links import _DATA, _TEXT, _REASON, _object, gather

POLICY = "whole_document_recheck_v2"
BATCH = 40
MAX_QUOTES = 3
# 한 번에 읽힐 수 있는 문서만 대조한다. 더 긴 문서는 일부만 보고 '전체와 대조했다'고 하지 않는다.
MAX_SOURCE_CHARACTERS = 400_000
_QUOTES = {"type": "array", "maxItems": MAX_QUOTES, "items": _TEXT}
SCHEMA = _object(checks={"type": "array", "items": _object(
    id=_TEXT, against=_QUOTES, verdict={"type": "string", "enum": ["confirmed", "rejected", "unresolved"]},
    quotes=_QUOTES, why=_REASON)})


def _side(entity):
    return {key: entity[key] for key in ("type", "label", "evidence")}


def prompt(candidates, entities, source):
    rows = "\n".join(json.dumps({
        "id": item["id"], "subject": _side(entities[item["subject"]]), "predicate": item["predicate"],
        "object": _side(entities[item["object"]]), "qualifiers": item.get("qualifiers"), "quote": item.get("evidence"),
        "reason": item["reason"], "question": item["question"]}, ensure_ascii=False) for item in candidates)
    return (
        _DATA + "앞서 문서를 나눠 읽으며 정하지 못한 관계 후보다. 문서 전체를 다시 살펴 후보마다 한 번씩 판정하라.\n"
        "먼저 이 관계와 다르게 말하는 곳을 문서 전체에서 찾아 against에 글자 그대로 옮긴다. 같은 일을 다른 대상이 한다고 적은 곳, "
        "다른 이름이나 다른 순서로 적은 곳이 여기에 든다. 없으면 빈 배열이다. 그다음 verdict를 고른다.\n"
        "- confirmed: 문서의 다른 곳까지 보면 이 관계가 맞다고 확인되고 다르게 말하는 곳이 없다.\n"
        "- rejected: 문서가 이 관계가 아님을 보여 주거나, 둘이 서로 다른 것임을 보여 준다.\n"
        "- unresolved: 문서만으로는 정할 수 없다. 문서 안의 서술이 서로 엇갈리는 경우도 여기에 둔다.\n"
        "same_as는 두 이름이 이 문서에서 같은 대상을 가리킬 때만 confirmed다. 이름이 같아도 실물과 그 데이터, 전체와 부분, "
        "과정과 결과처럼 가리키는 것이 다르면 rejected다. 표기·번역·약어 차이만 있으면 같은 대상이다.\n"
        "그럴듯하다는 이유로 confirmed를 고르지 마라. 근거 없이 짐작해야 하면 unresolved다.\n"
        f"quotes에는 판정의 근거가 된 문서 구절을 글자 그대로 1~{MAX_QUOTES}개 옮긴다. unresolved는 비워도 된다. "
        "why는 짧은 한국어 한 문장이다.\n\n<문서>\n" + source + "\n</문서>\n\n<후보>\n" + rows + "\n</후보>\n")


def accept(value, candidates, source):
    """AI의 판정 이름만 믿지 않는다. 인용이 원문에 그대로 있고 엇갈리는 곳이 없는 판정만 받는다."""
    quoted, accepted = {item["id"]: bool(item.get("evidence")) for item in candidates}, {}
    for row in value["checks"]:
        if row["id"] not in quoted or row["id"] in accepted:
            continue
        exact = bool(row["quotes"]) and all(
            quote.strip() and len(quote) <= constants.MAX_EVIDENCE_CHARACTERS and quote in source for quote in row["quotes"])
        # 근거 구절이 있는 후보를 AI가 아님으로 골랐다면 문서가 서로 다르게 적은 것일 수 있다. 버리지 않고 사람에게 묻는다.
        settled = exact and (row["verdict"] == "rejected" and not quoted[row["id"]]
                             or row["verdict"] == "confirmed" and not row["against"])
        accepted[row["id"]] = {**{key: row[key] for key in ("against", "quotes", "why")},
                               "verdict": row["verdict"] if settled else "unresolved"}
    return accepted


def _confirmed(item, quotes, outside):
    relation = {key: value for key, value in item.items() if key not in ("id", "reason", "question")}
    if not outside:
        # 후보에 이미 붙은 인용은 조건·범위의 근거이기도 하므로 그대로 쓴다.
        return {**relation, "evidence": item.get("evidence") or quotes[0]}
    # 관계에는 인용 하나만 저장하므로 기존 조건과 복원할 조건을 모두 담은 구절이 필요하다.
    qualifiers = {**item["qualifiers"], **outside}
    required = [qualifiers[key] for key in ("condition", "scope", "time") if qualifiers[key]]
    for quote in quotes:
        if all(value in quote for value in required):
            return {**relation, "qualifiers": qualifiers, "evidence": quote}
    return None


def apply(graph, checks, check, *, displaced=None):
    """(새 그래프, 실제로 적용한 후보 id별 판정, 후보의 새 자리)를 돌려준다. 전체 검사에 걸린 항목은 후보로 되돌린다.

    check는 새 그래프와 함께 후보의 새 자리를 받는다. 진단은 항목을 번호로 가리키므로 같이 옮겨야 한다."""
    displaced = displaced or {}
    checks = {identifier: row for identifier, row in checks.items() if row["verdict"] != "unresolved"}
    while checks:
        relations, candidates, moved, places = list(graph["relations"]), [], {}, {}
        for at, item in enumerate(graph["relation_candidates"]):
            row = checks.get(item["id"])
            places["relation_candidates", at] = None
            if row and row["verdict"] == "rejected":
                continue
            relation = None
            if row and row["verdict"] == "confirmed" and len(relations) < constants.MAX_RELATIONS:
                relation = _confirmed(item, row["quotes"], displaced.get(item["id"]))
            if relation is None:
                places["relation_candidates", at] = ("relation_candidates", len(candidates))
                candidates.append(item)
            else:
                moved[len(relations)] = item["id"]
                places["relation_candidates", at] = ("relations", len(relations))
                relations.append(relation)
        merged = {**graph, "relations": relations, "relation_candidates": candidates}
        report = check(merged, places)
        if report["passed"]:
            left = {item["id"] for item in candidates}
            return merged, {identifier: row for identifier, row in checks.items() if identifier not in left}, places
        wrong = {moved[int(found[1])] for error in report.get("errors", [])
                 if (found := re.match(r"/relations/(\d+)", error.get("path", ""))) and int(found[1]) in moved}
        if not wrong:
            break
        checks = {identifier: row for identifier, row in checks.items() if identifier not in wrong}
    return graph, {}, {}


def retarget(diagnostics, places):
    """옮긴 항목을 가리키던 진단이 계속 같은 항목을 가리키게 한다. 빠진 후보를 가리키던 진단은 대상만 비운다."""
    findings = []
    for finding in diagnostics["findings"]:
        target = finding["target"]
        if target and (at := (target["collection"], target["index"])) in places:
            place = places[at]
            finding = {**finding, "target": place and {**target, "collection": place[0], "index": place[1]}}
        findings.append(finding)
    return {**diagnostics, "findings": findings}


async def find(graph, *, source, call):
    """(후보 id별 판정, 경고)를 돌려준다. call은 이름·프롬프트·스키마로 AI를 한 번 부른다."""
    items = graph["relation_candidates"]
    if len(source) > MAX_SOURCE_CHARACTERS:
        return {}, ["문서가 길어 정하지 못한 관계를 문서 전체와 다시 대조하지 않았다."]
    entities = {item["id"]: item for item in graph["entities"]}
    failed = []

    async def one(number, batch):
        try:
            value = await call(f"recheck-{number:02}", prompt(batch, entities, source), SCHEMA)
        except AnalysisClientError as error:
            # AI의 답을 못 받은 경우만 건너뛴다. 권한·사용권·취소·판본 변경은 그대로 멈춘다.
            if not error.code.startswith("ai_") or error.code in {"ai_cancelled", "ai_rate_limited"}:
                raise
            failed.append(number)
            return {}
        return accept(value, batch, source)

    found = await gather(*(one(number, items[at:at + BATCH]) for number, at in enumerate(range(0, len(items), BATCH))))
    if failed:
        return {}, ["정하지 못한 관계를 문서 전체와 다시 대조하는 일을 끝내지 못했다. 남은 관계는 직접 확인할 목록에 둔다."]
    return {identifier: row for rows in found for identifier, row in rows.items()}, []


def counts(applied):
    return {verdict: sum(row["verdict"] == verdict for row in applied.values()) for verdict in ("confirmed", "rejected")}
