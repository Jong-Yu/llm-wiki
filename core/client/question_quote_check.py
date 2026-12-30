"""답변 인용마다 모델이 옮겨 적은 원문 구절을 실제 제공 근거와 글자로 대조한다.

추가 모델 호출 없이 `[[근거ID|구절]]`의 구절이 그 근거의 실제 인용문에 있는지만
확인한다. 구절이 있다고 해서 문장의 의미가 맞다는 증명은 아니며, 찾지 못하면 그
인용 바로 뒤에 확인 안 됨 표시를 남긴다. 구절은 저장 본문에서 빼되, 문장 성분으로 쓰인 확인된
구절은 따옴표로 남긴다. 인용 위치별 구절은 citation_uses로 서버에 보내 다시 대조해 저장한다(D-178).
"""

import re

from core.common.excerpt_match import excerpt_match

UNVERIFIED_NOTE = " (근거 구절 확인 안 됨)"
MAX_USES = 1024
MAX_STORED_EXCERPT = 1000
# 구절 안의 Markdown 링크(`[D-009]`)처럼 `]`로 끝나는 구절은 마지막 `]]`까지 읽는다.
# 닫히지 않은 구절 표식(줄바꿈 등)은 같은 위치에서 두 번째 대안으로 읽어 순서를 지킨다.
_MARKER = re.compile(r"\[\[(?P<id>[^\[\]\r\n|]+)(?:\|(?P<excerpt>[^\r\n]*?))?\]\](?!\])"
                     r"|\[\[(?P<open>[^\[\]\r\n|]+)\|[^\r\n]*?(?:\]\]+|(?=[\r\n])|\Z)")
_WORD = re.compile(r"\w")
_COLON = re.compile(r":\s*\Z")

PROMPT_GUIDE = (
    "Write every inline citation as [[ID|excerpt]]: the excerpt is a short phrase of about 10-80 characters "
    "copied verbatim from that evidence item's own text that directly supports the statement. "
    "Never paraphrase, translate or summarize inside an excerpt; use ... between two verbatim pieces if needed. "
    "The excerpt is removed before the reader sees the answer, so every sentence must state its facts "
    "completely in your own words before the marker; never use the excerpt as part of a sentence. "
    "An excerpt never contains ]] or a line break. Put only the plain ID in evidence_ids. "
    "The client checks each excerpt against the evidence text and flags statements it cannot find. "
)


def marked_ids(content):
    """본문 표식의 근거 ID를 첫 등장 순서로 모은다. 구절이 붙은 표식에서도 ID만 읽는다."""
    return list(dict.fromkeys((match["id"] or match["open"]).strip() for match in _MARKER.finditer(content)))


def check_excerpts(content, registry):
    """구절 표식을 일반 `[[ID]]`로 바꾸고 표식별 대조 결과를 함께 돌려준다.

    모르는 ID는 그대로 두어 기존 인용 검사가 답변을 거부하게 한다. 원문 인용문이 없는
    근거(검토 이력 등)는 `no_quote`로 기록하고 표시하지 않는다.
    """
    occurrences = []

    def replace(match):
        if match.group("open") is not None:
            identifier = match.group("open").strip()
            if identifier not in registry:
                return match.group(0)
            # 닫히지 않은 구절 표식도 답변 전체를 버리지 않고 확인 안 됨으로 남긴다.
            occurrences.append({"evidence_id": identifier, "excerpt": None, "status": "unparsed"})
            return f"[[{identifier}]]" + UNVERIFIED_NOTE
        identifier = match.group("id").strip()
        excerpt = (match.group("excerpt") or "").strip() or None
        if identifier not in registry:
            return match.group(0)
        status = excerpt_match(excerpt, registry[identifier])
        # 표식이 문장 성분으로 쓰였으면(`[[ID|구절]]고 되어 있다`, `다음과 같다: [[ID|구절]]`) 구절을
        # 지우면 내용이 사라진다. 이때는 원문 구절을 따옴표로 그대로 보여 준다.
        inline = excerpt is not None and status == "verified" and (
            _WORD.match(content, match.end()) is not None
            or _COLON.search(content, 0, match.start()) is not None)
        occurrences.append({"evidence_id": identifier, "excerpt": excerpt, "status": status,
                            **({"shown_inline": True} if inline else {})})
        if inline:
            return f"“{excerpt}” [[{identifier}]]"
        return f"[[{identifier}]]" + (UNVERIFIED_NOTE if status in {"not_found", "no_excerpt"} else "")

    replaced = _MARKER.sub(replace, content)
    counts = {}
    for item in occurrences:
        counts[item["status"]] = counts.get(item["status"], 0) + 1
    return replaced, {"version": 1, "occurrences": occurrences, "counts": counts}


def citation_uses(checked, report, rendered):
    """렌더링한 본문의 인용 번호 위치마다 구절과 대조 결과를 붙인다.

    `render_evidence_citations`와 같은 표식 정규식으로 위치를 계산한다. 표식 수가 대조 기록과
    다르면 잘못 짝지을 수 있으므로 붙이지 않는다(답변은 그대로 저장한다).
    """
    from core.client.question_citations import _MARKER as RENDERED

    numbers = {identifier: index + 1 for index, identifier in enumerate(rendered["evidence_ids"])}
    occurrences = report["occurrences"]
    markers = list(RENDERED.finditer(checked))
    if len(markers) != len(occurrences) or len(markers) > MAX_USES:
        return None
    uses, shift = [], 0
    for marker, occurrence in zip(markers, occurrences):
        identifier = marker.group(1)
        if identifier != occurrence["evidence_id"] or identifier not in numbers:
            return None
        label = f"[{numbers[identifier]}]"
        at = marker.start() + shift
        if rendered["content"][at:at + len(label)] != label:
            return None
        if occurrence["excerpt"] is not None and len(occurrence["excerpt"]) > MAX_STORED_EXCERPT:
            return None
        uses.append({"citation": numbers[identifier], "at": at, "excerpt": occurrence["excerpt"],
                     "match": occurrence["status"]})
        shift += len(label) - len(marker.group(0))
    return uses
