"""정규화·검색 값 순회와 실제 판단 이력의 참조를 계산한다."""

# 검색 문자열 정규화와 표시/이력 참조를 계산하는 작은 함수들이다.
# 문자열을 정규화해도 원문 값은 바꾸지 않는다. 감사 이유·actor 같은 필드를 개념 내용 검색으로 오인하지 않게 한다.

from core.modules.reviews.state import _is_policy
from core.modules.ontology.anchors import is_source_anchor
from core.common.json_codec import canonical_json_hash
from collections import defaultdict
import unicodedata


def _normalized(value):
    return unicodedata.normalize("NFKC", value).casefold()

def _strings(value, prefix=""):
    """Search semantic values only, never free-form audit reasons or actors."""
    # yield는 발견한 문자열을 하나씩 전달한다. 감사 이유/실행 주체 같은 메타데이터를 원문 내용 탐색에서 제외한다.
    if isinstance(value, str):
        yield prefix, value
    elif isinstance(value, dict):
        for name, item in value.items():
            if name not in {"provenance", "reason", "question", "actor", "timestamp"}:
                yield from _strings(item, f"{prefix}.{name}".strip("."))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _strings(item, f"{prefix}[{index}]")

def _latest(events, key):
    result = {}
    for event in events:
        result[key(event)] = event
    return result

def _display_collection(claim):
    original = claim.get("original_collection", claim.get("collection"))
    return "relations" if original == "relation_candidates" and claim.get("decision") in {"accept", "edit"} else original

def _effective_claims(entry):
    """반려·보류를 뺀 주장을 (표시 묶음, 검토값 지문)별로 모은다. 같은 값이 여럿이면 원래 순서대로 꺼내 쓴다."""
    claims = defaultdict(list)
    for claim in entry.get("claims", []):
        value = claim.get("reviewed_value")
        if value is not None and claim.get("decision") not in {"reject", "defer"}:
            claims[(_display_collection(claim), canonical_json_hash(value))].append(claim)
    return claims

def _claim_origin(claim):
    # 되돌림 이벤트는 감사용으로 남더라도 출처는 복원된 판단을 따른다.
    if claim.get("authored_kind") == "policy" or claim.get("policy_event_id") or claim.get("latest_policy_event_id"):
        return "policy"
    if claim.get("authored_event_id"):
        return "independent"
    return "reviewed" if claim.get("decision") in {"accept", "edit", "reject", "defer"} else "machine"

def _relation_creations(knowledge):
    return {(event["id"], event["claim_id"]): event for event in knowledge.get("relation_history", [])
            if event.get("action") == "relation_create"}

def _authored_entities(relation, creations, current):
    if relation.get("status") == "active":
        return current
    # 재추출하면 같은 ID가 다른 개체를 가리킬 수 있어 추가 당시의 개체만 쓴다.
    event = creations.get((relation.get("event_id"), relation.get("claim_id")), {})
    return {entity["id"]: entity for entity in event.get("entities", [])}

def _value_selector(collection, value, field):
    if collection == "attributes" and field.startswith("value"):
        return "value"
    if collection == "relations":
        for endpoint in ("subject", "object"):
            if field.startswith(endpoint + ".") and is_source_anchor(value.get(endpoint)):
                return endpoint
    return None

def _audit_refs(history, selected):
    """Keep the selected event and its restored decision's real audit origin."""
    # 선택한 판단을 이해하는 데 필요한 되돌림/이전 연결 이벤트 참조를 따라가 보존한다.
    by_id = {event["id"]: (index, event) for index, event in enumerate(history)}
    refs, pending = set(selected), list(selected)
    while pending:
        identifier = pending.pop()
        if identifier not in by_id:
            continue
        index, event = by_id[identifier]
        after = event.get("after", {})
        value = after.get("value")
        dependencies = [event.get("undo_of"), after.get("origin_event_id")]
        if isinstance(value, dict):
            dependencies.append(value.get("provenance", {}).get("event_id"))
        if event.get("action") == "undo":
            restored = [previous for previous in history[:index] if not _is_policy(previous)
                        and previous.get("claim_id") == event.get("claim_id")
                        and previous.get("collection") == event.get("collection")
                        and all(previous.get(name) == event.get(name) for name in ("source_revision", "graph_revision", "history_revision"))
                        and previous.get("action") != "undo" and previous.get("after") == after]
            if restored:
                dependencies.append(restored[-1]["id"])
        for dependency in dependencies:
            if dependency is not None and dependency not in refs:
                refs.add(dependency)
                pending.append(dependency)
    return refs
