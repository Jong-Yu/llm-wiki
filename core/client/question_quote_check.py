"""답변 인용마다 모델이 옮겨 적은 원문 구절을 실제 제공 근거와 글자로 대조한다.

추가 모델 호출 없이 `[[근거ID|구절]]`의 구절이 그 근거의 실제 인용문에 있는지만
확인한다. 구절이 있다고 해서 문장의 의미가 맞다는 증명은 아니며, 찾지 못하면 그
인용 바로 뒤에 확인 안 됨 표시를 남긴다. 구절은 저장 본문에서 빼고 로컬 기록에만 둔다.
"""

import re
import unicodedata

UNVERIFIED_NOTE = " (근거 구절 확인 안 됨)"
MIN_EXCERPT_CHARACTERS = 6
MAX_EXCERPT_CHARACTERS = 200
# 구절 안의 Markdown 링크(`[D-009]`)처럼 `]`로 끝나는 구절은 마지막 `]]`까지 읽는다.
_MARKER = re.compile(r"\[\[([^\[\]\r\n|]+)(?:\|([^\r\n]*?))?\]\](?!\])")
_LEFTOVER = re.compile(r"\[\[([^\[\]\r\n|]+)\|[^\r\n]*?(?:\]\]+|(?=[\r\n])|\Z)")
_WORD = re.compile(r"\w")
_COLON = re.compile(r":\s*\Z")
_ELLIPSIS = re.compile(r"\.{3,}|…")
# 띄어쓰기·따옴표·강조 기호·표 구분자 차이는 같은 글자로 본다.
_IGNORED = set("\"'“”‘’「」『』《》〈〉`*_|~")

PROMPT_GUIDE = (
    "Write every inline citation as [[ID|excerpt]]: the excerpt is a short phrase of about 10-80 characters "
    "copied verbatim from that evidence item's own text that directly supports the statement. "
    "Never paraphrase, translate or summarize inside an excerpt; use ... between two verbatim pieces if needed. "
    "The excerpt is removed before the reader sees the answer, so every sentence must state its facts "
    "completely in your own words before the marker; never use the excerpt as part of a sentence. "
    "An excerpt never contains ]] or a line break. Put only the plain ID in evidence_ids. "
    "The client checks each excerpt against the evidence text and flags statements it cannot find. "
)


def _normalized(text):
    value = unicodedata.normalize("NFKC", text).casefold()
    return "".join(character for character in value if not character.isspace() and character not in _IGNORED)


def _quote(citation):
    quote = citation.get("quote") if isinstance(citation, dict) else None
    return quote if isinstance(quote, str) and quote else None


def _status(excerpt, citation):
    quote = _quote(citation)
    if quote is None:
        return "unverifiable"
    if excerpt is None:
        return "no_excerpt"
    pieces = [piece for piece in (_normalized(part) for part in _ELLIPSIS.split(excerpt)) if piece]
    if sum(map(len, pieces)) < MIN_EXCERPT_CHARACTERS or len(excerpt) > MAX_EXCERPT_CHARACTERS:
        return "mismatch"
    haystack, position = _normalized(quote), 0
    for piece in pieces:
        found = haystack.find(piece, position)
        if found < 0:
            return "mismatch"
        position = found + len(piece)
    return "verified"


def check_excerpts(content, registry):
    """구절 표식을 일반 `[[ID]]`로 바꾸고 표식별 대조 결과를 함께 돌려준다.

    모르는 ID는 그대로 두어 기존 인용 검사가 답변을 거부하게 한다. 원문 인용문이 없는
    근거(검토 이력 등)는 대조할 수 없음으로 기록하고 표시하지 않는다.
    """
    occurrences = []

    def replace(match):
        identifier = match.group(1).strip()
        excerpt = match.group(2).strip() if match.group(2) is not None else None
        if identifier not in registry:
            return match.group(0)
        status = _status(excerpt, registry[identifier])
        # 표식이 문장 성분으로 쓰였으면(`[[ID|구절]]고 되어 있다`, `다음과 같다: [[ID|구절]]`) 구절을
        # 지우면 내용이 사라진다. 이때는 원문 구절을 따옴표로 그대로 보여 준다.
        inline = excerpt is not None and status == "verified" and (
            _WORD.match(content, match.end()) is not None
            or _COLON.search(content, 0, match.start()) is not None)
        occurrences.append({"evidence_id": identifier, "excerpt": excerpt, "status": status,
                            **({"shown_inline": True} if inline else {})})
        if inline:
            return f"“{excerpt}” [[{identifier}]]"
        return f"[[{identifier}]]" + (UNVERIFIED_NOTE if status in {"mismatch", "no_excerpt"} else "")

    replaced = _MARKER.sub(replace, content)

    def leftover(match):
        identifier = match.group(1).strip()
        if identifier not in registry:
            return match.group(0)
        # 줄바꿈 등으로 닫히지 않은 구절 표식도 답변 전체를 버리지 않고 확인 안 됨으로 남긴다.
        occurrences.append({"evidence_id": identifier, "excerpt": None, "status": "unparsed"})
        return f"[[{identifier}]]" + UNVERIFIED_NOTE

    replaced = _LEFTOVER.sub(leftover, replaced)
    counts = {}
    for item in occurrences:
        counts[item["status"]] = counts.get(item["status"], 0) + 1
    return replaced, {"version": 1, "occurrences": occurrences, "counts": counts}
