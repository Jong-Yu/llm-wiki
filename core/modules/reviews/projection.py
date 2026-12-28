"""검증한 전체 검토 원장에서 목록·단건 응답만 골라낸다.

원장을 먼저 자르면 앞선 판단과 되돌림을 잃을 수 있으므로 ReviewStore.query가
전체 이력을 검증한 뒤 마지막 출력 단계에서만 페이지를 나눈다.
"""

from core.modules.reviews.store import ReviewStore


def _snapshot(store, document, domain, viewpoint):
    """현재 원문·그래프·전체 원장이 함께 검증된 응답을 얻는다."""
    return ReviewStore(store).query(document, domain=domain, viewpoint=viewpoint)


def focus_claim(value, claim_id):
    """검증이 끝난 전체 조회에서 한 주장의 판단에 필요한 부분만 남긴다.

    판본·상태는 전체 조회와 같다. 개체는 이름을 보이고 고르는 데 쓰는 값만 두고 다른 주장은 뺀다.
    `focus_claim_id`가 있는 응답은 문서 전체의 지식이 아니다. 없는 주장이면 claims가 빈다.
    """
    def same(items):
        return [item for item in items if item.get("claim_id") == claim_id]

    empty = {"relations": [], "attributes": [], "relation_candidates": []}
    machine = value["machine_graph"]
    history, authored = same(value["history"]), same(value["relation_history"])
    pending = {event["id"] for event in history + authored}
    return {**value, "focus_claim_id": claim_id,
            "machine_graph": {**machine, **empty,
                              "entities": [{key: entity[key] for key in ("id", "label", "type")}
                                           for entity in machine["entities"]]},
            "effective_graph": {"status": value["effective_graph"]["status"], "entities": [], **empty},
            "claims": same(value["claims"]), "current_claims": same(value["current_claims"]),
            "policies": same(value["policies"]), "history": history,
            "pending_history": [item for item in value["pending_history"] if item in pending],
            "current_pending_history": [item for item in value["current_pending_history"] if item in pending],
            "authored_relations": same(value["authored_relations"]),
            "relation_history": authored,
            "cleanup": {}, "selection": {}}
