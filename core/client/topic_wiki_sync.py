"""서버의 문서와 위키를 견주어 달라진 만큼만 개인 AI로 다시 쓰고 저장한다."""

import hashlib
from pathlib import Path
import shutil
from urllib.parse import urlencode

from core.client.topic_wiki import Builder, wiki_payload
from core.client.analysis import _private_directory
from core.client.transport import AnalysisClientError, request_when_free
from core.common.topic_sections import section_sources, split_documents

# 처음 만들 때 한 번에 계획하는 글자 수. 이보다 많으면 나머지 문서는 앞선 위키에 차례로 더한다.
FIRST_CHARACTERS = 600_000


async def _data(http, method, path, body=None):
    response = await (http.put(path, json=body) if method == "PUT" else request_when_free(http, method, path))
    try:
        value = response.json()
        if response.status_code == 200 and type(value["data"]) is dict:
            return value["data"]
        code = value["error"]["code"]
    except (ValueError, KeyError, TypeError):
        raise AnalysisClientError("invalid_api_result") from None
    raise AnalysisClientError(code if code in ("conflict", "topic_document_changed", "topic_decided_terms_changed", "access_denied",
                                               "storage_busy", "catalog_changed", "invalid_input") else "api_request_failed")


async def read_documents(http, prefix, profile, known):
    """추출 글 전체를 읽는다. 전에 쓰던 문서는 같은 번호를 이어 쓰고 새 문서는 다음 번호를 받는다."""
    scope = {"profile": profile} if profile else {}
    names, cursor = [], None
    while True:
        page = await _data(http, "GET", _url(prefix + "/documents", {**scope, "limit": 50, **({"cursor": cursor} if cursor else {})}))
        if page["skipped"] or page["truncated"]:
            # 일부만 보고 다시 쓰면 못 읽은 문서의 사실이 사라진다.
            raise AnalysisClientError("topic_documents_incomplete")
        names += [item["document"] for item in page["items"] if item.get("document")]
        cursor = page["next_cursor"]
        if not cursor:
            break
    ids, documents = {item["document"]: item["id"] for item in known}, []
    following = max(ids.values(), default=0) + 1
    for name in sorted(dict.fromkeys(names), key=lambda name: (ids.get(name, following), name)):
        value = await _data(http, "GET", _url(prefix + "/documents/content", {**scope, "document": name}))
        item = {"id": ids.get(name), "document": name, "revision": value["revision"], "content": value["content"]}
        try:
            split_documents([{**item, "id": 1}])
        except ValueError:
            continue
        if item["id"] is None:
            item["id"], following = following, following + 1
        documents.append(item)
    return documents


def _url(path, query):
    return path + "?" + urlencode(query)


def _first_batch(documents):
    taken, size = 0, 0
    for item in documents:
        size += len(item["content"])
        if taken and size > FIRST_CHARACTERS:
            break
        taken += 1
    return documents[:taken]


async def sync_topic_wiki(http, *, tenant, profile, adapter, cache, emit=lambda value: None):
    """달라진 것이 없으면 AI를 부르지 않는다. 실패해도 서버의 현재 위키는 그대로 있고 끝난 단계는 이어서 쓴다."""
    prefix = f"api/v1/tenants/{tenant}"
    current = await _data(http, "GET", _url(prefix + "/topic-wiki/basis", {"profile": profile} if profile else {}))
    wiki = current["wiki"]
    documents = await read_documents(http, prefix, profile, wiki["documents"] if wiki else [])
    if not documents:
        return {"status": "empty", "revision": current["revision"]}
    if wiki and [(item["id"], item["document"], item["revision"]) for item in wiki["documents"]] == [
            (item["id"], item["document"], item["revision"]) for item in documents]:
        return {"status": "current", "revision": current["revision"]}
    scope = hashlib.sha256(f"{http.base_url}\n{tenant}\n{profile or ''}".encode("utf-8")).hexdigest()[:32]
    work = _private_directory(_private_directory(cache) / scope)
    builder = Builder(adapter, work, emit, current["decided_names"])
    emit({"type": "started", "documents": len(documents)})
    if wiki is None:
        batch = _first_batch(documents)
        result = await builder.build(batch)
        for end in range(len(batch) + 1, len(documents) + 1):
            result = await builder.update(documents[:end], result)
    else:
        result = await builder.update(documents, wiki)
    if result["sources"] != section_sources(split_documents(documents)):
        raise AnalysisClientError("topic_wiki_inconsistent")
    saved = await _data(http, "PUT", prefix + "/topic-wiki", {"profile": profile, "expected_revision": current["revision"],
                                                              "wiki": wiki_payload(result, documents)})
    # 저장이 끝난 뒤에만 이어쓰기용 중간 결과를 지운다.
    shutil.rmtree(work, ignore_errors=True)
    return {"status": "saved", "revision": saved["revision"], "topics": saved["topics"], "facts": saved["facts"]}
