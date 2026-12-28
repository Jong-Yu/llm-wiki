"""위키 파일이 바뀐 문서만 색인 행을 다시 만든다. 색인은 언제든 정본에서 다시 만들 수 있다."""

from collections import defaultdict

from core.common.read_index import CanonicalIndexUnavailable
from .ontology_exploration_index import observations, signature

# 파일 정보만으로는 읽기·권한 실패가 계속되는지 알 수 없다. 이번 응답에는 실패를 보이되 다음 요청에서 다시 읽는다.
# 오래됨·없음·손상처럼 정해진 상태는 파일이 바뀔 때까지 그대로 쓴다.
_RETRY_CAPTURE_CODES = frozenset({"read_error", "permission_denied", "not_found", "observation_failed"})


class IndexPreparationStopped(Exception):
    """A background index build was asked to stop between two documents."""


def refresh(store, index, namespace, scope, *, manifest_key, project, row_count, current=None, should_stop=None):
    """바뀐 문서의 행만 바꾸고 (파일 관측, 문서별 manifest)를 돌려준다. 위키 잠금은 부른 쪽이 잡는다.

    project(document, files)는 manifest를 뺀 (행 목록, manifest)를, row_count(manifest)는 그 문서의 전체 행 수를
    돌려준다. current(manifest)가 거짓이면 파일이 그대로여도 다시 만든다."""
    observed = observations(store)
    files = observed["files"]
    history = defaultdict(list)
    for path, value in sorted(files.items()):
        if path.startswith("_history/"):
            history[path.removeprefix("_history/").rpartition("/")[0]].append((path, value))
    documents = sorted(path.removeprefix("wiki/") for path in files
                       if path.startswith("wiki/") and path.endswith(".md"))
    manifests = index.lookup(namespace, scope, filters={"state": "manifest"})
    active = set(documents)
    for key, (_, manifest) in list(manifests.items()):
        if manifest["owner"] not in active:
            index.replace_owner(namespace, scope, manifest["owner"], [])
            del manifests[key]
    for document in documents:
        if should_stop is not None and should_stop():
            raise IndexPreparationStopped()
        key = manifest_key(document)
        stamp, before = manifests.get(key, (None, {}))
        found = signature(files, document, before.get("document_id"), history=history[document])
        retry = any(item["code"] in _RETRY_CAPTURE_CODES for item in before.get("skipped", []))
        if key in manifests and stamp == found and not retry and (current is None or current(before)):
            continue
        rows, manifest = project(document, files)
        found = signature(files, document, manifest.get("document_id"), history=history[document])
        index.replace_owner(namespace, scope, document,
                            [(row_key, found, payload) for row_key, payload in [*rows, (key, manifest)]])
        manifests[key] = found, manifest
    if index.count(namespace, scope) != sum(row_count(manifest) for _, manifest in manifests.values()):
        raise CanonicalIndexUnavailable("Projection rows are incomplete", reason="corrupt")
    return observed, manifests
