"""등록 템플릿의 전체 원문 선조회가 판단을 가리지 않는 범위만 고정한다."""

from core.modules.knowledge.question_evidence import judgment_counts

TEMPLATE_MAX_EVIDENCE_READS = 16
# 큰 문서의 전체 원문 조회 상한. 이전 앱은 위 16회 계약만 읽으므로 새 필드로 따로 알린다.
TEMPLATE_MAX_SOURCE_READS = 64
# 검색으로 고른 문서를 담을 때 쓰는 쪽 수. 사람의 판단을 읽을 몇 번은 남겨 둔다.
TEMPLATE_SOURCE_PAGES = 60
# 근거를 많이 단 답변·산출물을 버리지 않도록 저장은 답변 API 한도까지 받는다(D-244). 산출물은 모델에 64개를 목표로 알린다.
ANSWER_MAX_CITATIONS = 100
SOURCE_PREFETCH_MODE = "all_source_passages_v1"
JUDGMENT_PREFETCH_MODE = "all_current_judgments_v1"


def source_prefetch_contract(basis):
    """원문으로 대체할 수 없는 검토 상태가 있으면 명시적으로 불완전 차단한다."""
    reasons, judged = [], False
    if not basis.get("complete") or basis.get("truncated") or basis.get("skipped"):
        reasons.append("incomplete_basis")
    for document in basis["documents"]:
        knowledge = document["knowledge"]
        if (any(claim.get("decision") != "unreviewed" or claim.get("authored_event_id")
                for claim in knowledge.get("claims", []))
                or any(knowledge.get(key) for key in (
                    "policies", "history", "relation_history", "authored_relations",
                    "pending_history", "current_pending_history"))):
            reasons.append("review_judgments_require_full_read")
            judged = True
            break
    contract = {"mode": SOURCE_PREFETCH_MODE, "status": "blocked" if reasons else "ready",
                "reasons": reasons, "scope": "all_selected_source_passages_not_full_graph"}
    if judged:
        # 이 필드를 모르는 앱은 계속 막힌다. 아는 앱은 판단을 이 수만큼 모두 읽은 뒤에만 쓴다.
        contract["judgments"] = {"mode": JUDGMENT_PREFETCH_MODE, **judgment_counts(basis)}
    return contract
