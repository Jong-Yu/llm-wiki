"""목록 한 줄에 쓸 관계 추출 상태를 그래프 머리 값만으로 판정한다.

전체 근거 검증은 문서를 열 때(query) 한다. 목록은 문서마다 따로 묻지 않도록
그래프 JSON을 읽어 기준 판본·스키마 버전만 판정에 쓴다. 읽을 수 없으면 unknown으로 남기고
'미추출'로 바꾸지 않는다. 이 함수는 잠금을 얻지 않는다(목록은 저장 잠금 안에서, 검색은 잠금 밖에서 부른다).
"""

import json

from .capture import read_graph_bytes
from .errors import OntologyCorruptError


def graph_status(store, document, revision):
    """ready·stale·missing·unknown 중 하나를 돌려준다."""
    from .store import OntologyStore
    ontology = OntologyStore(store)
    try:
        raw = read_graph_bytes(ontology, ontology._path(document))
        if raw is None:
            return "missing"
        graph = json.loads(raw)
        if type(graph) is not dict or type(graph.get("source_revision")) is not str:
            return "unknown"
        if graph["source_revision"] != revision:
            return "stale"
        version = graph.get("schema_version")
        if type(version) is not int:
            return "unknown"
        return "stale" if version < 3 else "ready"
    except (OSError, ValueError, OntologyCorruptError):
        return "unknown"
