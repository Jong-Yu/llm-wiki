"""한 문서의 지식 조회 결과에서 똑같이 반복되는 관계·개체를 한 번만 담는다.

조회 결과는 같은 관계를 기계 그래프, 현재 그래프, 주장 목록에 거듭 담는다. 여기서는 그 항목을 `items`에 한 번 두고
원래 자리에는 번호를 남긴다. 풀면 원래 값과 완전히 같다. 뜻이나 판단은 해석하지 않는다.
"""

from .json_codec import canonical_json_bytes

PACK_KIND = "knowledge_pack_v1"
_GRAPHS = ("machine_graph", "effective_graph")
_COLLECTIONS = ("entities", "relations", "attributes", "relation_candidates")
_CLAIMS = ("claims", "current_claims")
_VALUES = ("value", "reviewed_value", "source_reviewed_value")


def pack_knowledge(knowledge):
    """반복 항목을 번호로 바꾼 새 값을 돌려준다. 입력은 바꾸지 않는다."""
    items, known = [], {}

    def share(item, stored=None):
        # 번호는 원래 객체가 있던 자리에만 쓴다. 객체가 아닌 값은 그대로 두며, 정수는 번호와 헷갈리므로 거부한다.
        if type(item) is int:
            raise ValueError("A knowledge item cannot be an integer")
        if type(item) is not dict:
            return item
        key = stored is None, canonical_json_bytes(item)
        if key not in known:
            value = item if stored is None else stored(item)
            known[key] = len(items)
            items.append(value)
        return known[key]

    def claim(value):
        return {key: share(part) if key in _VALUES else part for key, part in value.items()}

    packed = dict(knowledge)
    for name in _GRAPHS:
        if type(packed.get(name)) is dict:
            packed[name] = {key: [share(item) for item in value] if key in _COLLECTIONS and type(value) is list else value
                            for key, value in packed[name].items()}
    for name in _CLAIMS:
        if type(packed.get(name)) is list:
            packed[name] = [share(item, claim) for item in packed[name]]
    return {"kind": PACK_KIND, "items": items, "value": packed}


def unpack_knowledge(packed):
    """pack_knowledge가 만든 값을 원래 값으로 되돌린다. 같은 항목은 한 객체를 함께 쓰므로 고치려면 복사해야 한다."""
    if type(packed) is not dict or set(packed) != {"kind", "items", "value"} or packed["kind"] != PACK_KIND:
        raise ValueError("The packed knowledge format is unsupported")
    items = packed["items"]

    def restore(value):
        if type(value) is not int:
            return value
        if not 0 <= value < len(items):
            raise ValueError("A packed knowledge item is missing")
        return items[value]

    knowledge = dict(packed["value"])
    for name in _GRAPHS:
        if type(knowledge.get(name)) is dict:
            knowledge[name] = {key: [restore(item) for item in value] if key in _COLLECTIONS and type(value) is list else value
                               for key, value in knowledge[name].items()}
    claims = {}

    def claim(index):
        if type(index) is int and index in claims:
            return claims[index]
        value = restore(index)
        if type(value) is dict:
            value = {key: restore(part) if key in _VALUES else part for key, part in value.items()}
            claims[index] = value
        return value

    for name in _CLAIMS:
        if type(knowledge.get(name)) is list:
            knowledge[name] = [claim(item) for item in knowledge[name]]
    return knowledge
