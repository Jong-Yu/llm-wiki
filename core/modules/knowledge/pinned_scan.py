"""답하기 전에 고정한 문서를 앞 순위부터 훑어 준다. 무엇이 필요한지는 AI가 고른다."""

from core.common.json_codec import canonical_json_bytes
from .question_evidence import _lines, read_evidence

MAX_SCAN_BYTES = 100 * 1024  # 한 번에 줄 본문의 양
WHOLE_LINES = 100
SEARCH_PAGES = 2


def _document(basis, material_id, whole, question):
    """짧은 문서는 전문을, 긴 문서는 질문과 가까운 구절을 두 쪽까지 읽는다. (응답들, 빠짐없이 읽었는지)를 돌려준다."""
    query = ({"action": "read", "query": "", "material_id": material_id, "start_line": 1, "line_count": WHOLE_LINES, "limit": 20}
             if whole else {"action": "search", "query": question[:200], "material_id": material_id, "limit": 20})
    options = {"whole_window": True} if whole else {"question": question}
    pages, offset = [], 0
    while offset is not None and len(pages) < SEARCH_PAGES:
        pages.append(read_evidence(basis, {**query, "offset": offset}, **options))
        offset = pages[-1]["next_offset"]
    return pages, whole and offset is None and not any(page["skipped"] for page in pages)


def pinned_scan(basis, question, offset):
    """offset번째 문서부터 한 번에 줄 양만큼 담는다. 남은 문서는 next_offset으로 이어 받는다."""
    documents = basis["documents"]
    if offset > len(documents):
        raise ValueError("Evidence page offset is outside the query result")
    items, citations, partial, size, following = [], {}, [], 0, None
    for index in range(offset, len(documents)):
        material_id = f"d{index + 1}"
        whole = len(_lines(documents[index]["content"])) <= WHOLE_LINES
        pages, complete = _document(basis, material_id, whole, question)
        rows = [{key: item[key] for key in ("kind", "material_id", "evidence_id", "start_line", "end_line", "text")}
                for page in pages for item in page["items"] if item.get("evidence_id")]
        length = len(canonical_json_bytes(rows))
        if items and size + length > MAX_SCAN_BYTES:
            following = index
            break
        size += length
        items += rows
        citations.update({row["evidence_id"]: row for page in pages for row in page["citations"]})
        if not complete:
            partial.append(material_id)
    return {"kind": "question_evidence", "action": "pinned_scan", "items": items, "evidence_ids": list(citations),
            "citations": list(citations.values()), "documents_partly_read": partial, "next_offset": following}
