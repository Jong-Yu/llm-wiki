"""같은 개체·주장으로 볼 기준. 서버 검증기의 기준과 같다."""

import json


def _context_key(item):
    context = item.get("context") or {}
    return (context.get("domain"), tuple(sorted(context.get("viewpoints") or [])))


def _provenance_key(item):
    provenance = item.get("provenance") or {}
    return tuple(provenance.get(key) for key in ("source_entity", "attributed_to", "basis"))


def _qualifier_key(item):
    qualifiers = item.get("qualifiers") or {}
    return tuple(qualifiers.get(key) for key in ("polarity", "modality", "condition", "scope", "time"))


def _endpoint(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False) if isinstance(value, dict) else value


def entity_key(item):
    # 서버 검증기가 같은 개체로 보는 기준(종류·이름·맥락·식별자)과 같다. 이 기준이 같으면 한 문서에
    # 두 번 둘 수 없으므로, 묶음 사이에서는 먼저 나온 개체 하나로 합친다(D-190).
    identifiers = tuple(sorted((value.get("namespace"), value.get("value")) for value in item.get("identifiers") or []))
    return (item.get("type"), item.get("label"), _context_key(item), identifiers)


def claim_key(item):
    mapping = item.get("mapping") or {}
    return (_endpoint(item.get("subject")), item.get("predicate"), _endpoint(item.get("object")),
            mapping.get("within"), _qualifier_key(item), _context_key(item), _provenance_key(item))


def attribute_key(item):
    return (item.get("subject"), item.get("property"), item.get("datatype"), item.get("value"), item.get("unit"),
            _qualifier_key(item), _context_key(item), _provenance_key(item))
