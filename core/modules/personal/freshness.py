"""같은 근거를 다시 확인할 때 파일이 그대로면 앞서 검증한 결과를 재사용한다.

질문 하나는 접수부터 답변 저장까지 같은 근거를 열 번 넘게 확인한다. 매번 큰 문서와
그래프를 다시 읽고 검증하면 저장 잠금을 오래 잡아 함께 보낸 질문이 기다리다 실패한다.
서버 메모리에만 두며, 파일의 위치·크기·시각 중 하나라도 다르면 처음부터 다시 검증한다.
"""

from collections import OrderedDict
import os
import stat
from threading import Lock

from core.modules.documents.metadata import parse_document
from core.modules.knowledge.ontology_exploration_index import component_paths
from core.modules.reviews.store import ReviewStore

TOKEN_FIELDS = ("source_revision", "graph_revision", "state_revision", "history_revision")
_MAX_ENTRIES = 512
_entries, _guard = OrderedDict(), Lock()


def remember(key, signature, load):
    """signature()가 앞뒤로 같을 때만 결과를 기억한다. 실패는 기억하지 않는다."""
    before = signature()
    with _guard:
        known = _entries.get(key)
        if known is not None and known[0] == before:
            _entries.move_to_end(key)
            return known[1]
    value = load()
    if signature() == before:
        with _guard:
            _entries[key] = before, value
            _entries.move_to_end(key)
            while len(_entries) > _MAX_ENTRIES:
                _entries.popitem(last=False)
    return value


def file_state(store, path, *, missing=False):
    """링크를 따라가지 않고 정규 파일의 상태만 읽는다. 내용은 열지 않는다."""
    store._check_path(path)
    try:
        info = path.lstat()
    except FileNotFoundError:
        if missing:
            return None
        raise
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("A stored record must be a regular file")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def document_tokens(store, document, actor):
    """현재 문서·그래프·검토·이력의 판본. 호출자는 위키 잠금을 갖는다."""
    reviews = ReviewStore(store)
    source = store._document_path(store.wiki_dir, document)
    history = store._document_path(store.history_dir, document)
    root = store.data_dir.resolve()

    def history_names():
        try:
            return tuple(sorted(os.listdir(history)))
        except FileNotFoundError:
            return ()

    def identity():
        return parse_document(reviews.ontology._read_source(document).content).document_id

    state = file_state(store, source)
    document_id = remember((root, "identity", document), lambda: file_state(store, source), identity)
    paths = [store.data_dir / path for path in component_paths(document, document_id)]

    def signature():
        return (state, file_state(store, source), history_names(),
                tuple(file_state(store, path, missing=True) for path in paths))

    def load():
        captured = reviews.ontology._read_source(document)
        current = reviews._query_captured(document, captured, reviews.ontology._read_bytes(reviews.ontology._path(document)),
            reviews._read_bytes(document), reviews._history_revision(document),
            domain=actor["domain"], viewpoint=actor["viewpoint"])
        return {key: current[key] for key in TOKEN_FIELDS}

    return dict(remember((root, "tokens", document, actor["domain"], actor["viewpoint"]), signature, load))
