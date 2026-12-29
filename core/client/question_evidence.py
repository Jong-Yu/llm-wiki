"""질문이 서버에 보내는 근거 조회와, 받은 근거를 인용표에 올리는 규칙."""

from core.client.ai.contracts import AIAdapterError

_DEFAULTS = {"query": "", "material_id": None, "start_line": 1, "line_count": 60, "offset": 0, "limit": 10,
             "start_character": 0, "character_count": 4000}


def evidence_query(action, **values):
    """달라지는 값만 받아 조회 하나의 전체 칸을 채운다. topics처럼 일부 조회만 쓰는 칸은 넘긴 때에만 들어간다."""
    return {"action": action, **_DEFAULTS, **values}


def append_evidence(query, response, registry, reads):
    """단일/묶음 조회가 동일한 실제 인용 검사와 원본 응답 보존을 사용한다."""
    if (len(response["citations"]) != len(response["evidence_ids"])
            or set(response["evidence_ids"]) != {item["evidence_id"] for item in response["citations"]}
            or len(response["evidence_ids"]) != len(set(response["evidence_ids"]))):
        raise AIAdapterError("ai_invalid_result")
    for item in response["citations"]:
        previous = registry.get(item["evidence_id"])
        if previous is not None and previous != item["citation"]:
            raise AIAdapterError("ai_invalid_result")
        registry[item["evidence_id"]] = item["citation"]
    view = {key: value for key, value in response.items() if key != "citations"}
    reads.append({"query": query, "result": view})
