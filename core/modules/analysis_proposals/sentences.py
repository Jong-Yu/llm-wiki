"""사라진 주장을 다시 확인할 본문 한 문장과, 그 범위에서만 나온 초안을 검증한다."""

from copy import deepcopy
from hashlib import sha256
import re

from core.common.json_codec import canonical_json_hash
from core.modules.documents.metadata import parse_document
from core.modules.ontology.values import _context_key


# 줄은 원문 그대로 유지한다. 소수점·주소·목록 번호 뒤의 마침표는 문장 끝으로 자르지 않는다.
_END = re.compile(r"""(?:[!?。！？…]+|\.+)["'”’」』）)\]】*]*""")
_ABBREVIATION = re.compile(r"(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|e\.g|i\.e)$", re.I)
_CLAIMS = ("relations", "relation_candidates", "attributes")
PROPOSAL_PREFIX = "proposal_execution:"


def execution_purpose(proposal_id, execution_id, target=None, text_hash=None):
    """일반 분석 경로에서도 문장 전용 계획을 알아볼 수 있게 판본에 묶인 범위를 구분한다."""
    purpose = PROPOSAL_PREFIX + proposal_id + ":" + execution_id
    if target is not None:
        purpose += ":sentence-" + canonical_json_hash([target, text_hash])
    return purpose


def sentence_ranges(content):
    """서버가 분리한 본문 범위만 제공한다. 전체 파일의 유니코드 문자 [시작, 끝)와 1부터 센 행이다."""
    parsed = parse_document(content)
    offset = len(content) - len(parsed.body)
    for number, line in enumerate(parsed.body.splitlines(keepends=True), parsed.body_start_line):
        start = len(line) - len(line.lstrip())
        for match in _END.finditer(line):
            end = match.end()
            if match.start() < start:
                continue
            if match.group() == ".":
                if end < len(line) and not line[end].isspace() and line[end - 2:end] not in ("다.", "요."):
                    continue
                if _ABBREVIATION.search(line[max(start, end - 8):match.start()]) or (
                        match.start() - start < 10 and line[start:match.start()].isdecimal()):
                    continue
            if line[start:end].strip():
                yield offset + start, offset + end, number
            start = end
            while start < len(line) and line[start].isspace():
                start += 1
        end = len(line.rstrip())
        if start < end:
            yield offset + start, offset + end, number
        offset += len(line)


def sentence_window(content, target):
    """클라이언트가 보낸 문구를 사용하지 않고 고정 원문에서 선택한 한 문장만 다시 찾는다."""
    start, end = target["start"], target["end"]
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(content):
        raise ValueError("Invalid sentence range")
    number = next((n for a, b, n in sentence_ranges(content) if (a, b) == (start, end)), None)
    if number is None:
        raise ValueError("Select exactly one sentence in the fixed body")
    text = content[start:end]
    return {"text": text, "number": number, "sha256": sha256(text.encode()).hexdigest(),
            "source_anchor_line": 1 + sum(1 for _ in re.finditer(r"\r\n|\r|\n", content[:start]))}


def check_target(content, target, previous, present):
    """인용이 남아 있으면 해당 문장 중 하나만, 변경된 인용이면 사용자가 다시 지정한 본문 한 문장만 받는다."""
    old = next((item for item in previous if item["claim_id"] == target["old_claim_id"]), None)
    if old is None or old["claim_id"] in present:
        raise ValueError("Select an actually missing claim")
    window = sentence_window(content, target)
    evidence = old["value"].get("evidence")
    quote = evidence.get("quote") if isinstance(evidence, dict) else evidence
    if quote:
        body = parse_document(content).body
        if quote in body:
            start, end = target["start"], target["end"]
            # 옛 인용이 여러 문장을 포함하는 경우에도 그 인용과 겹치는 문장만 선택할 수 있다.
            lower = max(len(content) - len(body), start - len(quote) + 1)
            if content.find(quote, lower, end + len(quote) - 1) < 0:
                raise ValueError("The selected sentence is outside the prior evidence")
    return window


def check_fragment(window, submission, diagnostics):
    """문서의 다른 위치에만 있는 근거와 범위 밖 진단을 한 문장의 결과로 받지 않는다."""
    def check_quote(quote):
        if not isinstance(quote, str) or not quote.strip() or quote not in window["text"]:
            raise ValueError("Evidence is outside the selected sentence")

    for collection in ("entities", *_CLAIMS):
        for item in submission[collection]:
            check_quote(item.get("evidence"))
            for identifier in item.get("identifiers", []):
                check_quote(identifier["evidence"])
            for key in ("subject", "object"):
                anchor = item.get(key)
                if isinstance(anchor, dict):
                    check_quote(anchor["quote"])
                    if anchor["start_line"] != window["source_anchor_line"] or anchor["end_line"] != anchor["start_line"]:
                        raise ValueError("Anchor is outside the selected sentence")
    if diagnostics:
        ranges = list(diagnostics.get("reviewed_ranges", []))
        for item in diagnostics.get("findings", []):
            if item.get("source"):
                check_quote(item["source"]["quote"])
                ranges.append(item["source"])
        if any(row["start_line"] != window["number"] or row["end_line"] != window["number"] for row in ranges):
            raise ValueError("Diagnostic is outside the selected sentence")


def _entity_key(entity):
    """전체 그래프의 중복 검사와 같은 종류·이름·맥락·식별자 조합으로만 기존 개체를 참조한다."""
    identifiers = tuple(sorted((item["namespace"], item["value"]) for item in entity["identifiers"]))
    return entity["type"], entity["label"], _context_key(entity["context"]), identifiers


def _claim_key(value):
    """정규화된 관계와 미확정 후보는 중복 검사를 공유한다. 기존 인용과 판단을 우선 보존한다."""
    key = {k: v for k, v in value.items() if k not in {"id", "evidence", "status", "reason", "question"}}
    key["context"] = _context_key(value["context"])
    return canonical_json_hash(key)


def _allocate(name, used):
    """모델이 기존 로컬 ID를 다른 뜻으로 썼으면 새 항목의 ID만 바꾼다."""
    candidate = name
    suffix = 0
    while candidate in used:
        suffix += 1
        tail = f"-{suffix}"
        candidate = name[:64 - len(tail)] + tail
    used.add(candidate)
    return candidate


def _remap(value, names):
    """끝점·대응 범위·출처의 내부 참조를 옮기되 원문 앵커는 그대로 둔다."""
    item = deepcopy(value)
    for row, keys in ((item, ("subject", "object")), (item.get("mapping"), ("within",)),
                      (item.get("provenance"), ("source_entity", "attributed_to"))):
        for key in keys:
            if row and isinstance(row.get(key), str):
                row[key] = names[row[key]]
    return item


def merge_fragment(base, normalized, fragment, extracted):
    """서로 독립 검증한 두 제출값에서 새 주장과 그에 필요한 개체만 기존 전체 후보 뒤에 추가한다."""
    merged = deepcopy(base)
    used = {name: {item["id"] for item in base[name]} for name in ("entities", "attributes", "relation_candidates")}
    existing = {_entity_key(item): item["id"] for item in normalized["entities"]}
    names, additions = {}, {}
    for raw, item in zip(fragment["entities"], extracted["entities"], strict=True):
        identifier = existing.get(_entity_key(item))
        if identifier is None:
            identifier = _allocate(item["id"], used["entities"])
            additions[identifier] = {**raw, "id": identifier}
        names[item["id"]] = identifier
    known = {_claim_key(item) for name in _CLAIMS for item in normalized[name]}
    referenced = set()
    for name in _CLAIMS:
        for raw, item in zip(fragment[name], extracted[name], strict=True):
            claim = _remap(item, names)
            key = _claim_key(claim)
            if key in known:
                continue
            known.add(key)
            new = _remap(raw, names)
            if name in used:
                new["id"] = _allocate(new["id"], used[name])
            merged[name].append(new)
            referenced.update(v for v in (claim["subject"], claim.get("object"), claim.get("mapping", {}).get("within"),
                claim["provenance"]["source_entity"], claim["provenance"]["attributed_to"]) if isinstance(v, str))
    merged["entities"].extend(item for key, item in additions.items() if key in referenced)
    if merged != base:
        merged["schema_version"] = max(base["schema_version"], fragment["schema_version"])
    return merged
