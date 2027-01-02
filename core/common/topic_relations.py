"""위키 문장에서 뽑은 온톨로지 관계. 만드는 클라이언트와 저장·조회하는 서버가 같은 기준으로 본다."""

import re

# 관계 이름은 문서 온톨로지의 어휘를 그대로 쓴다. 값·이름·상태처럼 대상 사이의 관계가 아닌 것은 has_attribute로 적는다.
PREDICATES = (
    "uses", "depends_on", "part_of", "implements", "related_to", "authored_by", "subclass_of", "instance_of", "composed_of",
    "located_in", "has_input", "has_output", "participates_in", "precedes", "causes", "enables", "prevents", "measures", "observes",
    "same_as", "different_from", "responsible_for", "approves", "maps_to", "targets", "follows_reference", "requires", "includes_step",
    "delivered_to", "recommends", "has_attribute")
MAX_NAME = 120


def entity_key(name):
    """같은 이름으로 볼 글자. 띄어쓰기·대소문자·따옴표만 무시하고 뜻이 비슷한 이름은 합치지 않는다."""
    return re.sub(r"[\s`'\"‘’“”()·_-]", "", name.casefold())


def good_relation(relation, facts):
    """있는 문장에 붙고 대상 이름과 관계 이름이 쓸 수 있는 것인지."""
    names = (relation["subject"], relation["object"])
    return (relation["fact"] in facts and relation["predicate"] in PREDICATES
            and all(entity_key(name) and len(name) <= MAX_NAME for name in names))
