"""할 일 묶음 조회: 관계 판단·추출 상태(공간 검토함)와 본인의 내용 확인(등록 알림)을 한 목록으로.

화면이 두 목록을 따로 읽어 합치면 종류별 개수와 ‘더 불러오기’가 어긋난다. 여기서 같은
탐색 한도·누락 표시를 유지한 채 합치고, 거르기(종류·문서·글자) 전후의 개수를 함께 돌려준다.
내용 확인은 요청자 본인의 알림만 읽으며 다른 사람의 등록 작업은 보이지 않는다.
"""

from datetime import datetime, timezone

from core.common.json_codec import canonical_json_bytes
from .aggregation import _page
from .tenant_aggregation import TENANT_BOUNDS, tenant_collect

TODO_KINDS = ("relation", "content", "extract")
MAX_CONTENT_CHECKS = 500
MAX_DOCUMENT_CHIPS = 50


def todo_kind(item):
    """검토함 항목 종류를 할 일 종류 셋으로 묶는다(앱의 종류 거르기와 같은 기준)."""
    if item["kind"] == "content_check":
        return "content"
    if item["kind"] == "document_graph":
        return "extract"
    return "relation"


def _instant(value):
    """서로 다른 시각 표기를 UTC로 맞춘다. 읽을 수 없으면 빈 값으로 맨 뒤에 둔다."""
    try:
        return datetime.fromisoformat(value).astimezone(timezone.utc).isoformat() if value else ""
    except (TypeError, ValueError):
        return ""


def _resource_times(resources):
    """문서·대응마다 가장 최근 기록 시각을 그 자료의 할 일 시각으로 쓴다."""
    times = {}
    for resource in resources:
        latest = ""
        for event in resource["value"].get("history", []) or []:
            latest = max(latest, _instant(event.get("timestamp")))
        times[(resource["kind"], resource["reference"])] = latest or None
    return times


def _content_checks(notifications, skipped):
    """내용 확인을 기다리는 등록 알림을 등록 작업마다 가장 최근 것 하나로 줄인다."""
    latest, cursor, read = {}, None, 0
    while True:
        page = notifications.list(filter="approval", limit=100, cursor=cursor)
        for item in page["items"]:
            if item.get("kind") != "approval_required":
                continue
            previous = latest.get(item["workflow_id"])
            if previous is None or previous["sequence"] < item["sequence"]:
                latest[item["workflow_id"]] = item
        read += len(page["items"])
        cursor = page["next_cursor"]
        if cursor is None:
            break
        if read >= MAX_CONTENT_CHECKS:
            skipped.append({"kind": "content_check", "reference": "user", "code": "notification_scan_limit"})
            break
    return [{"key": f"content:{workflow_id}", "kind": "content_check", "status": "unreviewed",
             "workflow_id": workflow_id, "title": item.get("title") or "", "created_at": item.get("created_at"),
             "warning_count": item.get("warning_count"), "notification_id": item.get("notification_id")}
            for workflow_id, item in latest.items()]


def _endpoint_labels(resources):
    """이번 읽기에 포함된 같은 문서·판본의 개체 이름만 목록에 쓴다."""
    return {resource["reference"]: {entity["id"]: entity["label"]
            for entity in (resource["value"].get("machine_graph") or {}).get("entities", [])}
            for resource in resources if resource["kind"] == "document"}


def _number_items(items):
    """현재 목록에서 오래된 순으로 부여한 표시 순번. 필터·페이지를 바꿔도 같은 기준을 쓴다."""
    counters = {"R": 0, "T": 0}
    for item in sorted(items, key=lambda entry: (_instant(entry["time"]), entry["key"])):
        prefix = "T" if item["todo_kind"] == "content" else "R"
        counters[prefix] += 1
        item["display_number"] = f"{prefix}-{counters[prefix]:03d}"


def _searchable(item):
    """검색 대상 글자: 문서 주소·제목과 주장·판단의 값(대소문자 무시)."""
    parts = [item.get(name) or "" for name in
             ("document", "title", "subject_label", "object_label", "display_number")]
    for name in ("claim", "judgment"):
        if name in item:
            parts.append(canonical_json_bytes(item[name]).decode("utf-8", "replace"))
    return " ".join(parts).casefold()


def todo_query(store, actor, notifications, *, kind="all", document=None, text="", states=None, limit=20, cursor=None):
    """할 일 한 페이지와 종류별 개수·문서 칩을 돌려준다.

    개수(kind_counts)는 문서·글자 거르기를 적용한 뒤, 종류 거르기 전에 센다(종류 칩에 그대로 보임).
    문서 칩(documents)은 글자 거르기만 적용한 뒤 센다(문서를 골라도 다른 문서 칩이 남음).
    """
    if kind != "all" and kind not in TODO_KINDS:
        raise ValueError("Select a supported to-do kind")
    if type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("Invalid to-do page size")
    states = states or ["unreviewed", "defer", "pending"]
    if len(states) != len(set(states)) or not set(states) <= {"unreviewed", "defer", "pending"}:
        raise ValueError("Select unique review states")
    needle = (text or "").strip().casefold()
    if len(needle) > 200:
        raise ValueError("Search text is too long")
    queue, resources, skipped, scope = tenant_collect(store, actor, kind="review_queue", states=states)
    times = _resource_times(resources)
    labels = _endpoint_labels(resources)
    items = []
    for item in queue:
        ref = item["ref"]
        value = {**item, "todo_kind": todo_kind(item), "time": times.get((ref["kind"], ref["reference"])),
                 "document": ref["reference"] if ref["kind"] == "document" else None}
        if item["kind"] == "document_claim":
            names = labels.get(value["document"], {})
            claim = item["claim"]["reviewed_value"] or {}
            for endpoint in ("subject", "object"):
                entity = claim.get(endpoint)
                if isinstance(entity, str) and entity in names:
                    value[f"{endpoint}_label"] = names[entity]
        items.append(value)
    # 내용 확인은 아직 판단하지 않은 일이라 ‘검토 대기’가 들어간 조회에만 넣는다.
    for item in (_content_checks(notifications, skipped) if "unreviewed" in states else []):
        items.append({**item, "todo_kind": "content", "time": item["created_at"], "document": None})
    _number_items(items)
    searched = [item for item in items if not needle or needle in _searchable(item)]
    chips = {}
    for item in searched:
        if item["document"]:
            chips[item["document"]] = chips.get(item["document"], 0) + 1
    in_document = [item for item in searched if document is None or item["document"] == document]
    counts = {"all": len(in_document), **{name: 0 for name in TODO_KINDS}}
    for item in in_document:
        counts[item["todo_kind"]] += 1
    selected = [item for item in in_document if kind == "all" or item["todo_kind"] == kind]
    filters = {"kind": kind, "document": document, "text": needle, "states": sorted(states)}
    page_scope = {**scope, "states": states, "order": "newest_first", "filters": filters,
                  "content_checks": "current_user_only"}
    value = _page(actor, "todo", page_scope, selected, resources, skipped, limit, cursor,
                  coverage="tenant_visible_resources",
                  sort_key=lambda item: (_instant(item["time"]), item["key"]), reverse=True,
                  scope_basis={"tenant": scope["tenant"], "order": "newest_first", "filters": filters})
    ordered_chips = sorted(chips.items(), key=lambda pair: (-pair[1], pair[0]))
    return {**value, "kind_counts": counts,
            "documents": [{"document": path, "count": count} for path, count in ordered_chips[:MAX_DOCUMENT_CHIPS]],
            "documents_truncated": len(ordered_chips) > MAX_DOCUMENT_CHIPS,
            "bounds": {**TENANT_BOUNDS, "content_checks": MAX_CONTENT_CHECKS}}
