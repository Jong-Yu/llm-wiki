"""묶음별 추출 결과를 ID가 겹치지 않게 한 그래프로 합친다(D-190).

묶음 번호를 ID 접두어로 붙인다. 이름이 같다는 이유로 묶음 사이의 개체를 합치지 않는다.
"""

from copy import deepcopy
from hashlib import sha256

from core.client.transport import AnalysisClientError
from . import candidate_recheck
from .graph_identity import attribute_key, claim_key, entity_key
from .part_artifacts import COLLECTIONS

_ID_LENGTH = 64


def part_id(index, value):
    """묶음 번호를 붙인 ID. 길면 원래 ID의 지문으로 줄여 스키마 길이(64자)를 지킨다."""
    prefix = f"s{index:02d}-"
    if len(prefix) + len(value) <= _ID_LENGTH:
        return prefix + value
    return prefix + "h" + sha256(value.encode("utf-8")).hexdigest()[:24]


def _rename(item, names, fields):
    def rename(value):
        return names.get(value, value) if type(value) is str else value
    for key in fields:
        item[key] = rename(item.get(key))
    provenance = item.get("provenance")
    if type(provenance) is dict:
        for key in ("attributed_to", "source_entity"):
            if key in provenance:
                provenance[key] = rename(provenance[key])
    mapping = item.get("mapping")
    if type(mapping) is dict and "within" in mapping:
        mapping["within"] = rename(mapping["within"])
    return item


def merge_parts(payloads):
    """묶음 결과를 순서대로 합친다. 서버 기준으로 같은 개체·주장은 하나만 남기고,
    진단의 대상 목록과 번호도 먼저 남긴 항목으로 옮긴다."""
    versions = {payload["submission"]["schema_version"] for payload in payloads}
    if not versions <= {3, 4, 5, 6}:
        raise AnalysisClientError("segmented_schema_mismatch")
    # 스키마 3~6은 앞 판의 항목을 그대로 받는 확장이다. 묶음마다 고른 판이 달라도 가장 높은 판으로
    # 합친다. 합친 결과는 저장 전 전체 검사를 다시 거친다.
    merged = {"schema_version": max(versions), **{name: [] for name in COLLECTIONS}}
    entity_at, claim_at, attribute_at = {}, {}, {}
    reports = []
    for index, payload in enumerate(payloads):
        submission = deepcopy(payload["submission"])
        positions = {}
        names = {}
        for at, item in enumerate(submission["entities"]):
            key = entity_key(item)
            if key in entity_at:
                names[item["id"]] = merged["entities"][entity_at[key]]["id"]
                positions["entities", at] = ("entities", entity_at[key])
                continue
            names[item["id"]] = part_id(index, item["id"])
            item["id"] = names[item["id"]]
            entity_at[key] = len(merged["entities"])
            positions["entities", at] = ("entities", entity_at[key])
            merged["entities"].append(item)
        for at, item in enumerate(submission["relations"]):
            _rename(item, names, ("subject", "object"))
            key = claim_key(item)
            if key not in claim_at:
                claim_at[key] = ("relations", len(merged["relations"]))
                merged["relations"].append(item)
            positions["relations", at] = claim_at[key]
        for at, item in enumerate(submission["relation_candidates"]):
            _rename(item, names, ("subject", "object"))
            key = claim_key(item)
            if key not in claim_at:
                item["id"] = part_id(index, item["id"])
                claim_at[key] = ("relation_candidates", len(merged["relation_candidates"]))
                merged["relation_candidates"].append(item)
            positions["relation_candidates", at] = claim_at[key]
        for at, item in enumerate(submission["attributes"]):
            _rename(item, names, ("subject",))
            key = attribute_key(item)
            if key in attribute_at:
                positions["attributes", at] = ("attributes", attribute_at[key])
                continue
            item["id"] = part_id(index, item["id"])
            attribute_at[key] = len(merged["attributes"])
            positions["attributes", at] = ("attributes", attribute_at[key])
            merged["attributes"].append(item)
        reports.append(candidate_recheck.retarget(deepcopy(payload["diagnostics"]), positions))
    return merged, reports
