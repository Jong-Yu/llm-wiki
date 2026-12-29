"""선택 자료나 허용 공간의 검토함·이력, 선택 근거의 질문 준비 서비스다.

페이지는 전체 원장을 검증하고 현재 판단을 계산한 뒤 잘라서 반환한다.
문서끼리 같은 전역 시점을 보장하지 않으므로 각 자료의 판본을 따로 보존한다.
"""

from core.modules.reviews.values import actor_basis
from hashlib import sha256

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.knowledge_pack import pack_knowledge
from core.common.sensitive import mask_basis
from core.modules.documents.listing import (
    _encode_cursor, _decode_cursor, CatalogChangedError, InvalidCursorError,
)
from core.modules.documents.store import StorageBusyError
from core.modules.documents.history import list_versions
from core.modules.reviews.state import _scope
from core.modules.reviews.store import ReviewStore
from core.modules.correspondences.store import CorrespondenceStore
from core.modules.correspondences.schema import identifier
from core.modules.analysis_jobs.store import JobStore
from core.modules.analysis_jobs.contracts import identifier as job_identifier
from core.modules.analysis_plans.store import PlanStore
from core.modules.analysis_inputs.contracts import InputConflictError
from core.modules.sources.store import SourceStore
from core.modules.personal.web_evidence import validate_web_evidence
from .schema import documents as validate_documents
from .capture_errors import _error_code
from .contracts import MAX_QUESTION_DOCUMENTS
from .question_evidence import _lines, read_evidence

MAX_AGGREGATE_BYTES = 8 * 1024 * 1024
# 전체를 응답으로 보내지 않고 서버에 두고 필요한 부분만 읽는 질문의 한도. 반복 항목은 한 번만 센다.
MAX_QUESTION_BYTES = 64 * 1024 * 1024
MAX_HISTORY_ITEMS = 1000
# 근거 전체를 응답·대화·AI 입력에 그대로 담는 질문의 문서 수(D-182).
MAX_FULL_DOCUMENTS = 16


def _selection(store, documents, correspondence_ids, job_ids=()):
    """사용자 입력의 경로·중복·상한을 읽기 전에 검사한다."""
    paths = validate_documents(documents, store)
    for values, maximum, check in ((correspondence_ids, 8, identifier), (job_ids, 8, job_identifier)):
        if len(values) > maximum or len(set(values)) != len(values):
            raise ValueError("Select unique resource references within the limit")
        for value in values:
            check(value)
    return paths


def _room(stored):
    """담을 수 있는 크기. stored는 근거를 서버에 두고 필요한 부분만 읽는 질문이다."""
    return MAX_QUESTION_BYTES if stored else MAX_AGGREGATE_BYTES


def _knowledge_size(knowledge, stored):
    """서버에 둘 때는 반복 항목을 한 번만 담으므로 그 크기로 센다."""
    return len(canonical_json_bytes(pack_knowledge(knowledge) if stored else knowledge))


def _capture(store, actor, documents, correspondence_ids, *, stored=False):
    """각 자료를 공용 조회 함수에서 읽고 읽기 실패를 빈 정상 자료와 구분한다."""
    resources, skipped, used = [], [], 0
    reviews = ReviewStore(store)
    correspondences = CorrespondenceStore(store, actor)
    for kind, references in (("document", documents), ("correspondence", correspondence_ids)):
        for reference in references:
            try:
                value = (reviews.query(reference, domain=actor["domain"], viewpoint=actor["viewpoint"])
                    if kind == "document" else correspondences.query(reference))
                size = _knowledge_size(value, stored and kind == "document")
                if used + size > _room(stored):
                    skipped.append({"kind": kind, "reference": reference, "code": "capture_limit"})
                    continue
                used += size
                resources.append({"kind": kind, "reference": reference, "value": value})
            except StorageBusyError:
                raise
            except (OSError, ValueError) as error:
                skipped.append({"kind": kind, "reference": reference, "code": _error_code(error)})
    return resources, skipped


def _resource_ref(resource):
    """본문·그래프·검토의 서로 다른 판본을 하나로 합치지 않고 출처에 붙인다."""
    value = resource["value"]
    names = {"document": ("source_revision", "graph_revision", "review_revision", "history_revision", "state_revision", "status"),
        "correspondence": ("correspondence_revision", "state_revision", "complete"),
        "job": ("job_revision", "state")}[resource["kind"]]
    return {"kind": resource["kind"], "reference": resource["reference"],
            **{name: value.get(name) for name in names}}


def _page(actor, kind, scope, items, resources, skipped, limit, cursor, *, coverage="explicit_selection_only", sort_key=None, reverse=False, scope_basis=None):
    """기존 목록의 cursor 검사 규칙을 재사용해 다른 범위·판본의 이어읽기를 거부한다."""
    ordered = sorted(items, key=sort_key or (lambda item: item["key"]), reverse=reverse)
    if len({item["key"] for item in ordered}) != len(ordered):
        raise ValueError("Aggregate item references must be unique")
    refs = [_resource_ref(resource) for resource in resources]
    scope_hash = canonical_json_hash({"actor": actor_basis(actor), "kind": kind, "scope": scope if scope_basis is None else scope_basis})
    snapshot_value = {"items": ordered, "resources": refs, "skipped": skipped}
    if "resource_discovery_revision" in scope:
        snapshot_value["resource_discovery_revision"] = scope["resource_discovery_revision"]
    snapshot = canonical_json_hash(snapshot_value)
    start = 0
    if cursor is not None:
        previous = _decode_cursor(cursor, actor["tenant"], scope_hash)
        if previous["catalog"] != snapshot:
            raise CatalogChangedError()
        positions = [index for index, item in enumerate(ordered) if item["key"] == previous["after"]]
        if not positions:
            raise InvalidCursorError("The aggregate cursor is unavailable")
        start = positions[0] + 1
    selected = ordered[start:start + limit]
    more = start + len(selected) < len(ordered)
    next_cursor = (_encode_cursor({"version": 1, "tenant": actor["tenant"], "scope": scope_hash,
        "catalog": snapshot, "after": selected[-1]["key"]}) if more else None)
    return {"kind": kind, "scope": {**scope, "coverage": coverage},
        "items": selected, "resources": refs, "snapshot_revision": snapshot,
        "consistency": "per_resource_snapshots", "total_items": len(ordered),
        "next_cursor": next_cursor, "scope_complete": not skipped,
        "complete": not skipped and not more, "truncated": any(item["code"].endswith("limit") for item in skipped),
        "skipped": skipped, "requires_refresh": False}


def _queue_items(resources, skipped, states):
    """이미 검증한 자료에서 검토 항목을 만든다. 명시/공간 전체 조회가 함께 사용한다."""
    items = []
    for resource in resources:
        value, reference = resource["value"], resource["reference"]
        ref = _resource_ref(resource)
        if resource["kind"] == "document":
            for claim in value.get("current_claims", value["claims"]):
                decision = claim["decision"]
                # 원문 근거가 있는 미판단 관계·속성은 확인을 기다리지 않는다(D-199).
                if decision in states and claim["needs_review"]:
                    items.append({"key": f"document:{reference}:claim:{claim['claim_id']}",
                        "kind": "document_claim", "status": decision, "ref": ref, "claim": claim})
            if "pending" in states:
                pending = value.get("current_pending_history", value["pending_history"])
                # 재추출 뒤에는 다른 관점의 정책도 pending이므로 적용 범위를 따로 확인한다.
                additions = [item["event_id"] for item in value.get("authored_relations", [])
                             if item["status"] == "pending"
                             and (item["kind"] != "policy" or item["scope"] == _scope(value["selection"]))]
                for ledger, events in (("pending", pending), ("pending_relation", additions)):
                    for event_id in dict.fromkeys(events):
                        items.append({"key": f"document:{reference}:{ledger}:{event_id}",
                            "kind": "pending_document_event", "status": "pending", "ref": ref, "event_id": event_id})
            if value["status"] != "ready" and "pending" in states:
                items.append({"key": f"document:{reference}:graph", "kind": "document_graph",
                    "status": "pending", "ref": ref, "graph_status": value["status"]})
        else:
            if not value["complete"]:
                skipped.append({"kind": "correspondence", "reference": reference, "code": "missing_dependency"})
            # source_proposal은 reviews에도 들어 있으므로 같은 이벤트를 두 번 세지 않는다.
            judgments = {item["event_id"]: item for item in [value["source_proposal"], *value["reviews"], *value["policies"]]}
            for judgment in judgments.values():
                decision = judgment.get("decision")
                applicability = judgment.get("applicability")
                status = ("defer" if decision == "deferred" else "unreviewed" if decision == "unreviewed"
                    else "pending" if applicability in {"needs_review", "unavailable", "unknown_scope"} else None)
                if status in states:
                    items.append({"key": f"correspondence:{reference}:{judgment['event_id']}", "kind": "correspondence_judgment",
                        "status": status, "ref": ref, "judgment": judgment})
    return items


def review_queue(store, actor, *, documents, correspondence_ids, states, limit=20, cursor=None, coverage="selected"):
    """선택 범위 또는 현재 허용 공간에서 근거로 판단할 수 없는 후보·보류·오래된 판단을 읽는다."""
    if coverage == "tenant":
        if documents or correspondence_ids:
            raise ValueError("Tenant coverage cannot also select individual resources")
        from .tenant_aggregation import tenant_query
        return tenant_query(store, actor, kind="review_queue", states=states, limit=limit, cursor=cursor)
    documents = _selection(store, documents, correspondence_ids)
    if len(set(states)) != len(states) or coverage != "selected":
        raise ValueError("Select unique review states and a supported coverage")
    resources, skipped = _capture(store, actor, documents, correspondence_ids)
    return _page(actor, "review_queue", {"documents": documents, "correspondence_ids": correspondence_ids,
        "states": states}, _queue_items(resources, skipped, states), resources, skipped, limit, cursor)


def _history_items(store, actor, resources, skipped, job_ids):
    """원본 이력을 조립한다. 작업 결과물 검증은 작업 상세 조회에서 수행한다."""
    items = []
    for resource in resources:
        reference, value, ref = resource["reference"], resource["value"], _resource_ref(resource)
        for event in value.get("history", []):
            items.append({"key": f"{resource['kind']}:{reference}:event:{event['id']}",
                "kind": resource["kind"] + "_event", "ref": ref, "event": event})
        if resource["kind"] != "document":
            continue
        for event in value.get("relation_history", []):
            items.append({"key": f"document:{reference}:relation_event:{event['id']}",
                "kind": "document_event", "ref": ref, "event": event})
        version_items = []
        position, scanned = None, 0
        try:
            while True:
                versions = list_versions(store, reference, tenant=actor["tenant"],
                    scope_key=canonical_json_hash(actor_basis(actor)), limit=50, cursor=position)
                for version in versions["items"]:
                    version_items.append({"key": f"document:{reference}:version:{version['history_id']}",
                        "kind": "document_version", "ref": ref, "version": version})
                scanned += len(versions["items"])
                position = versions["next_cursor"]
                skipped.extend({"kind": "document_history", "reference": reference, **item} for item in versions["skipped"])
                if not position:
                    break
                if scanned >= MAX_HISTORY_ITEMS:
                    skipped.append({"kind": "document_history", "reference": reference, "code": "history_scan_limit"})
                    break
            # 저장 뒤 같은 본문으로 복원해도 보관 이력은 달라진다.
            with store._write_lock():
                if (store.read(reference).revision != ref["source_revision"]
                        or ReviewStore(store)._history_revision(reference) != ref["history_revision"]):
                    raise CatalogChangedError()
            items.extend(version_items)
        except StorageBusyError:
            raise
        except (OSError, ValueError) as error:
            skipped.append({"kind": "document_history", "reference": reference, "code": _error_code(error)})
    jobs = JobStore(store)
    for job_id in job_ids:
        try:
            job = jobs.history(job_id, tenant=actor["tenant"], user_id=actor["user_id"])
            # 소유·원본 상태·lease/등록은 확인하며 결과/입력 상세 조립은 이력에 사용하지 않는다.
            resource = {"kind": "job", "reference": job_id, "value": job}
            resources.append(resource)
            for index, event in enumerate(job["events"]):
                items.append({"key": f"job:{job_id}:{index:06d}", "kind": "job_event",
                    "ref": {"kind": "job", "job_id": job_id, "job_revision": job["job_revision"]}, "event": event})
        except StorageBusyError:
            raise
        except (OSError, ValueError) as error:
            skipped.append({"kind": "job", "reference": job_id, "code": _error_code(error)})
    return items


def history_query(store, actor, *, documents, correspondence_ids, job_ids, limit=20, cursor=None, coverage="selected"):
    """본문·판단·대응·본인 작업을 명시 선택 또는 허용된 공간 범위에서 읽는다."""
    if coverage == "tenant":
        if documents or correspondence_ids or job_ids:
            raise ValueError("Tenant coverage cannot also select individual resources")
        from .tenant_aggregation import tenant_query
        return tenant_query(store, actor, kind="history", limit=limit, cursor=cursor)
    if coverage != "selected":
        raise ValueError("Select a supported coverage")
    documents = _selection(store, documents, correspondence_ids, job_ids)
    resources, skipped = _capture(store, actor, documents, correspondence_ids)
    return _page(actor, "history", {"documents": documents, "correspondence_ids": correspondence_ids,
        "job_ids": job_ids}, _history_items(store, actor, resources, skipped, job_ids), resources, skipped, limit, cursor)


MAX_LOOKUP_DOCUMENTS = 8
MAX_SEARCH_TERMS_CHARACTERS = 2000


def lookup_question(store, actor, *, question, documents, max_documents):
    """질문 하나로 허용 공간의 후보를 찾고 상위 문서의 질문에 맞는 근거를 돌려준다. AI 실행·저장은 없다.

    기존 discover(색인·개념·관계 순위)와 prepare_question(전체 원문·현재 판단·한도)으로 준비한 뒤,
    결과는 lookup_view로 문서 목록과 질문에 맞는 단락·지식만 남긴다(D-139). 전체 원문·지식은
    knowledge_context_prepare가 준다. 준비하지 않은 후보는 경로만 남겨 누락으로 숨기지 않는다.
    """
    from .question_index import catalog_revision, discover
    if type(max_documents) is not int or not 1 <= max_documents <= MAX_LOOKUP_DOCUMENTS:
        raise ValueError("max_documents must be from 1 to 8")
    if not isinstance(question, str) or not question.strip():
        raise ValueError("Ask a nonblank question")
    if len(set(documents)) != len(documents):
        raise ValueError("Select unique document paths")
    # 지정 문서는 순위와 관계없이 먼저 고정하고 나머지를 검색 순위로 채운다.
    retrieval = discover(store, actor, question, documents, documents)
    candidates = retrieval.pop("documents")
    selected = candidates[:max_documents]
    value = prepare_question(store, actor, documents=selected, required_documents=[], claims=[],
                             source_refs=[], allow_empty=not selected, stored=True)
    with store._write_lock():
        if catalog_revision(store) != retrieval["catalog_revision"]:
            raise CatalogChangedError()
    value.pop("snapshot_revision")
    retrieval.update(selected_documents=selected, candidates_not_prepared=candidates[max_documents:],
                     prepared_limit=max_documents, question_sha256=sha256(question.encode()).hexdigest(),
                     query_prefix_length=len(question))
    if retrieval["candidates_not_prepared"]:
        retrieval.update(complete=False, truncated=True)
    value = {**value, "retrieval": retrieval}
    return lookup_view({**value, "snapshot_revision": canonical_json_hash(value)}, question)


def lookup_view(value, question):
    """질문 조회 준비값을 MCP 결과로 줄인다: 문서 목록과 질문에 맞는 단락·지식만 남긴다.

    전체 원문·전체 지식은 knowledge_context_prepare가 그대로 제공한다. 이 결과의 부분 표시는
    부재나 의미상 완전성을 증명하지 않는다.
    """
    from .question_evidence import lookup_evidence
    listed = []
    actor = value["scope"]["profile"]
    for item in value["documents"]:
        knowledge = item["knowledge"]
        pending = knowledge.get("pending_history", [])
        decisions = {}
        for claim in knowledge.get("claims", []):
            decision = claim.get("decision", "unreviewed")
            decisions[decision] = decisions.get(decision, 0) + 1
        listed.append({"document": item["document"], "source_revision": item["source_revision"],
                       "state_revision": knowledge.get("state_revision"),
                       "status": knowledge["status"], "needs_review": knowledge["needs_review"],
                       **({"needs_reextraction": knowledge["machine_graph"]["needs_reextraction"]}
                          if "needs_reextraction" in knowledge["machine_graph"] else {}),
                       # 감사 원장은 보존하되 현재 목록에서 정리한 판단을 다시 보류로 표시하지 않는다.
                       "pending_history_count": len(pending),
                       "current_pending_history_count": len(knowledge.get("current_pending_history", pending)),
                       "detail_query": {"tool": "ontology_review_query", "arguments": {
                           "document": item["document"], "tenant": actor["tenant"], "profile": actor["profile_id"]}},
                       "line_count": len(_lines(item["content"])), "bytes": len(item["content"].encode()),
                       "claim_decisions": decisions, "policies": len(knowledge.get("policies", []))})
    evidence = lookup_evidence(mask_basis(value), question)
    retrieval = value["retrieval"]
    view = {"kind": "question_lookup", "scope": value["scope"], "retrieval": retrieval,
            "documents": listed, "evidence": evidence, "can_prepare": value["can_prepare"],
            "complete": value["complete"] and retrieval.get("complete", True) and evidence["complete"],
            "truncated": value["truncated"] or retrieval.get("truncated", False) or evidence["truncated"],
            "skipped": value["skipped"], "read_only": True, "ai_executed": False, "persisted": False}
    return {**view, "snapshot_revision": canonical_json_hash(view)}


def _source_pages(limit, documents=(), originals=(), web=None):
    """앱이 원문 전체를 읽는 데 드는 실제 조회 수. limit을 넘으면 더 세지 않는다."""
    # 응답에 함께 실리는 판본 지문도 쪽 크기에 들어간다.
    basis = {"documents": [*documents], "originals": [*originals], "snapshot_revision": "0" * 64,
             **({"web": web} if web is not None else {})}
    names = [f"{prefix}{index}" for prefix, items in (
        ("d", basis["documents"]), ("o", basis["originals"]), ("w", basis.get("web", {}).get("sources", [])))
        for index in range(1, len(items) + 1)]
    pages = 0
    for name in names:
        offset = 0
        while offset is not None and pages <= limit:
            offset = read_evidence(basis, {"action": "search", "query": "", "material_id": name,
                                           "offset": offset, "limit": 20})["next_offset"]
            pages += 1
    return pages


def _question_snapshots(store, resources, skipped, used=0, *, stored=False):
    """남은 근거 용량에 들어가는 문서를 순위대로 담는다."""
    snapshots = []
    for resource in resources:
        reference, knowledge = resource["reference"], resource["value"]
        try:
            source = store.read(reference)
            if source.revision != knowledge["source_revision"]:
                skipped.append({"kind": "document", "reference": reference, "code": "snapshot_changed"})
                continue
            snapshot = {"document": reference, "source_revision": source.revision,
                "content": source.content, "knowledge": knowledge}
            size = (_knowledge_size(knowledge, stored)
                    + len(canonical_json_bytes({key: value for key, value in snapshot.items() if key != "knowledge"}))
                    if stored else len(canonical_json_bytes(snapshot)))
            if used + size > _room(stored):
                skipped.append({"kind": "document", "reference": reference, "code": "capture_limit"})
                continue
            used += size
            snapshots.append(snapshot)
        except StorageBusyError:
            raise
        except (OSError, ValueError) as error:
            skipped.append({"kind": "document", "reference": reference, "code": _error_code(error)})
    return snapshots, used


def _question_scope(store, actor, documents, required_documents, claims, *, retrieval_scope, question, search_terms,
                    allow_empty, limit):
    """질문에 쓸 문서를 정한다. 전체 범위면 검색으로 고르고, 고른 방법을 함께 돌려준다."""
    if search_terms is not None and (retrieval_scope != "workspace" or not isinstance(search_terms, str)
                                     or not search_terms.strip() or len(search_terms) > MAX_SEARCH_TERMS_CHARACTERS):
        raise ValueError("Search terms need workspace retrieval and 1-2000 characters")
    if retrieval_scope is None:
        if question is not None:
            raise ValueError("Select a question retrieval scope")
        return documents, None, allow_empty
    if retrieval_scope not in {"selected", "workspace"} or not isinstance(question, str) or not question.strip():
        raise ValueError("Question retrieval requires an explicit scope and question")
    if retrieval_scope == "workspace":
        from .question_index import discover
        pinned = list(dict.fromkeys([*required_documents, *(c["document"] for c in claims)]))
        # AI가 만든 검색어는 문서 순위에만 쓰고, 고른 수는 질문 전용 한도까지 넓힌다(D-182).
        retrieval = discover(store, actor, question, documents, pinned, search_text=search_terms,
                             limit=limit)
        documents = retrieval.pop("documents")
        if search_terms is not None:
            retrieval["search_terms_sha256"] = sha256(search_terms.encode()).hexdigest()
        allow_empty = allow_empty or not documents
    else:
        retrieval = {"coverage": "explicit_selection_only", "complete": True, "truncated": False,
                     "skipped": [], "absence_proven": False, "policy": "question_grounding_v1"}
    retrieval["question_sha256"] = sha256(question.encode()).hexdigest()
    retrieval["query_prefix_length"] = len(question)
    return documents, retrieval, allow_empty


def _selected_claims(claims, snapshots, skipped) -> list:
    """사용자가 고른 주장이 지금도 같은 상태인지 확인한다. 달라졌으면 skipped에 남긴다."""
    selected_claims = []
    by_document = {item["document"]: item["knowledge"] for item in snapshots}
    for selection in claims:
        knowledge = by_document.get(selection["document"])
        claim = next((item for item in knowledge["claims"] if item["claim_id"] == selection["claim_id"]), None) if knowledge else None
        if knowledge and claim is None:
            # 독립 추가는 현재 관점에서 활성인 경우에만 current_claims에 들어간다.
            claim = next((item for item in knowledge["current_claims"]
                          if item.get("authored_event_id") and item["claim_id"] == selection["claim_id"]), None)
        current = bool(knowledge and knowledge["state_revision"] == selection["state_revision"] and claim)
        selected_claims.append({"selection": selection, "status": "current" if current else "changed_or_unavailable",
            "claim": claim if current else None})
        if not current:
            skipped.append({"kind": "claim", "reference": selection["claim_id"], "code": "selection_changed"})
    return selected_claims


class _OriginalSkipped(Exception):
    """이번 질문에 담지 않은 원본의 이유 코드."""


def _read_original(sources, plans, reference, room) -> dict:
    """선택한 원본의 글자를 읽는다. 문서 형식이면 개인 PC가 만든 고정 변환본을 쓴다."""
    stream, manifest = sources.open_original(reference["source_id"], reference["source_version"])
    with stream:
        # open_original은 원시 바이트 전체의 크기/hash를 이미 검사한다.
        # 바이너리는 다시 UTF-8로 해석하거나 서버에서 변환하지 않는다.
        if manifest["source_sha256"] != reference["source_sha256"]:
            raise _OriginalSkipped("selection_changed")
        conversion_ref = reference.get("conversion_ref")
        if conversion_ref is None and manifest["format"] not in {"md", "txt"}:
            raise _OriginalSkipped("client_conversion_required")
        if conversion_ref is None:
            if manifest["size_bytes"] > room:
                raise _OriginalSkipped("capture_limit")
            content = stream.read(room + 1)
    if conversion_ref is None:
        if sha256(content).hexdigest() != reference["source_sha256"] or len(content) != manifest["size_bytes"]:
            raise _OriginalSkipped("selection_changed")
        return {"source_ref": reference, "manifest": manifest, "content": content.decode("utf-8")}
    # 분석 계획과 같은 불변 묶음 조회를 재사용해 소유자·revision과
    # 각 문자 파일의 크기/hash를 검사한다. 다른 원본의 변환은 섞지 않는다.
    conversion = plans.read("conversions", conversion_ref["conversion_id"], conversion_ref["conversion_revision"])
    converted = conversion["manifest"]
    if any(converted["source_ref"][key] != reference[key]
            for key in ("source_id", "source_version", "source_sha256")):
        raise _OriginalSkipped("conversion_source_changed")
    if not converted["complete"] or converted["unread_ranges"]:
        raise _OriginalSkipped("conversion_incomplete")
    # 기존 질문 인용은 content에서 확인한다. 구성별 본문도 함께 보존해
    # 페이지/셀 위치와 인용을 다시 대조할 수 있게 한다. complete는 PC의
    # 보고이며, 원시 파일 전체의 판독 정확도를 서버가 검증한 뜻은 아니다.
    content = "\n\n".join(conversion["components"][unit["unit_id"]] for unit in converted["units"])
    return {"source_ref": reference, "manifest": manifest, "content": content,
        "conversion": {"conversion_ref": conversion_ref, "manifest": converted,
            "components": conversion["components"]}}


def _question_originals(store, actor, source_refs, used, skipped, *, stored=False) -> tuple:
    """선택한 원본을 남은 용량까지 담고, 담은 목록과 지금까지 쓴 크기를 돌려준다."""
    sources = SourceStore(store)
    plans, originals = PlanStore(store, actor), []
    for reference in source_refs:
        try:
            original = _read_original(sources, plans, reference, _room(stored) - used)
            size = len(canonical_json_bytes(original))
            if used + size > _room(stored):
                raise _OriginalSkipped("capture_limit")
            used += size
            originals.append(original)
        except _OriginalSkipped as reason:
            skipped.append({"kind": "source", "reference": reference, "code": str(reason)})
        except StorageBusyError:
            raise
        except InputConflictError as error:
            skipped.append({"kind": "source", "reference": reference, "code": error.code})
        except (OSError, ValueError) as error:
            skipped.append({"kind": "source", "reference": reference, "code": _error_code(error)})
    return originals, used


def prepare_question(store, actor, *, documents, required_documents, claims, source_refs, allow_empty=False, web=None,
                     retrieval_scope=None, lookup_question=None, search_terms=None, stored=False, source_pages=None):
    """선택 근거의 전체 본문·현재 판단·고정 원본을 읽어 질문 준비값을 반환한다.

    stored는 결과를 응답으로 보내지 않고 서버에 두는 질문이다. 크기 한도를 넓히고, 검색으로 고른 문서가
    그래도 넘치면 질문을 거절하지 않고 뺀 문서 이름을 남긴다. 사용자가 직접 고른 자료는 빼지 않는다.
    source_pages는 고른 원문을 모두 읽는 등록 양식이 읽을 수 있는 쪽 수다. 검색으로 고른 문서는 그 안에서만 담는다.

    snapshot_revision은 이 조회의 내용 지문이다. 영구 보관이나 쓰기 CAS가 아니며
    다음 질문/저장 때는 해당 자료의 현재 권한과 판본을 다시 검사해야 한다.
    """
    chosen = {*documents, *required_documents, *(claim["document"] for claim in claims)}
    documents, retrieval, allow_empty = _question_scope(store, actor, documents, required_documents, claims,
        retrieval_scope=retrieval_scope, question=lookup_question, search_terms=search_terms, allow_empty=allow_empty,
        # 등록 양식은 고른 원문을 모두 AI 입력에 싣는다. 문서를 더 고르면 입력 한도를 넘는다.
        limit=MAX_QUESTION_DOCUMENTS if stored and source_pages is None else MAX_FULL_DOCUMENTS)
    # 외부 자료는 개인 PC의 보고다. 형식과 보관한 문자 hash만 검사하며 서버에서 웹에 접속하지 않는다.
    web = validate_web_evidence(web) if web is not None else None
    # 새 선택 항목을 생략한 기존 md/txt 요청은 이전 응답 구조와 지문을 유지한다.
    source_refs = [{key: value for key, value in reference.items()
        if key != "conversion_ref" or value is not None} for reference in source_refs]
    for values in (documents, required_documents):
        if len(set(values)) != len(values):
            raise ValueError("Select unique document paths")
    selected = list(dict.fromkeys([*documents, *required_documents]))
    # 아직 파생 위키가 없는 원본만으로도 질문할 수 있다. 빈 전체 범위는 허용하지 않는다.
    if selected:
        validate_documents(selected, store,
                           maximum=MAX_QUESTION_DOCUMENTS if retrieval_scope == "workspace" else 8)
    elif not source_refs and not allow_empty:
        raise ValueError("Select documents or original source references")
    for claim in claims:
        if claim["document"] not in selected:
            raise ValueError("Every selected claim must belong to the explicit documents")
    if len({(value["source_id"], value["source_version"]) for value in source_refs}) != len(source_refs):
        raise ValueError("Select unique original versions")
    # 필수 문서와 선택한 주장의 출처는 discover가 상위 8개에 고정한다(D-182).
    extra = ([] if retrieval_scope != "workspace" else [document for document in documents if document not in chosen]
             if stored else documents[MAX_LOOKUP_DOCUMENTS:])
    resources, skipped = _capture(store, actor, [name for name in selected if name not in extra], [], stored=stored)
    snapshots, used = _question_snapshots(store, resources, skipped, stored=stored)
    selected_claims = _selected_claims(claims, snapshots, skipped)
    originals, used = _question_originals(store, actor, source_refs, used, skipped, stored=stored)
    if extra:
        # 선택한 원본까지 담은 뒤 남은 용량만 추가 후보에 쓴다. 하나씩 담아, 큰 문서가 빠져도 뒤의 작은 문서는 남긴다.
        pages = 0 if source_pages is None else _source_pages(
            source_pages, snapshots, originals, web)
        for document in extra:
            resources, missed = _capture(store, actor, [document], [], stored=stored)
            added, following = _question_snapshots(store, resources, missed, used, stored=stored)
            needed = 0 if source_pages is None else _source_pages(source_pages, added)
            # 읽을 수 있는 만큼을 넘으면 뺀다. 아직 담은 자료가 없으면 남겨, 다 읽지 못했다고 앱이 알리게 한다.
            if added and pages and pages + needed > source_pages:
                skipped.append({"kind": "document", "reference": document, "code": "capture_limit"})
                continue
            skipped.extend(missed)
            snapshots.extend(added)
            used, pages = following, pages + needed
        limited = {item["reference"] for item in skipped
                   if item["kind"] == "document" and item["code"] == "capture_limit"}
        dropped = [document for document in extra if document in limited]
        if dropped:
            skipped = [item for item in skipped if not (item["kind"] == "document" and item["reference"] in dropped)]
            documents = [document for document in documents if document not in dropped]
            retrieval["not_prepared_over_budget"] = dropped
            retrieval["complete"] = False
            retrieval["left_out"].append("size_budget")
    scope = {"documents": documents, "required_documents": required_documents, "claims": claims,
        "source_refs": source_refs, "coverage": "explicit_selection_only", "profile": actor}
    if allow_empty and not selected and not source_refs:
        # 검색으로 관련 자료를 찾지 못한 질문임을 근거 묶음에 남겨, 빈 선택을 실수로 허용한 것과 구별한다.
        scope["empty_selection"] = "no_matching_documents"

    value = {"kind": "question_context", "scope": scope, "documents": snapshots,
        "selected_claims": selected_claims, "originals": originals,
        "can_prepare": not skipped, "complete": not skipped,
        "truncated": any(item["code"].endswith("limit") for item in skipped), "skipped": skipped,
        "consistency": "per_resource_snapshots", "read_only": True, "ai_executed": False, "persisted": False}
    if web is not None:
        value["web"] = web
    if retrieval is not None:
        if retrieval_scope == "workspace":
            from .question_index import catalog_revision
            with store._write_lock():
                if catalog_revision(store) != retrieval["catalog_revision"]:
                    raise CatalogChangedError()
        value["retrieval"] = retrieval
    return {**value, "snapshot_revision": canonical_json_hash(value)}
