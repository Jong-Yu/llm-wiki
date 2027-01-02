"""답변 인용 구절이 실제 인용문에 글자 그대로 있는지 클라이언트와 서버가 같은 기준으로 본다.

띄어쓰기·따옴표·강조 기호·표 구분자·대소문자 차이만 무시하고 `...`/`…`로 나눈 조각은
순서대로 찾는다. 일치는 문장 의미의 검증이 아니다.
"""

from functools import lru_cache
import re
import unicodedata

MIN_EXCERPT_CHARACTERS = 6
MAX_EXCERPT_CHARACTERS = 200
_ELLIPSIS = re.compile(r"\.{3,}|…")
_IGNORED = set("\"'“”‘’「」『』《》〈〉`*_|")
_STRIKE = re.compile(r"(?<![~\\])~~(?![\s~])((?:[^~\r\n]|~(?!~))+)(?<![\s\\])~~(?!~)")


# 위키 문장의 근거 줄을 찾을 때 같은 줄을 여러 번 견준다.
@lru_cache(maxsize=16384)
def normalized(text):
    # 짝이 맞는 취소선만 걷어 내고 10~20일 같은 범위 기호는 보존한다.
    value = unicodedata.normalize("NFKC", _STRIKE.sub(r"  \1  ", text)).casefold()
    return "".join(character for character in value if not character.isspace() and character not in _IGNORED)


def excerpt_found(excerpt, quote):
    """너무 짧거나 긴 구절은 찾은 것으로 보지 않는다."""
    if not isinstance(excerpt, str) or not isinstance(quote, str) or len(excerpt) > MAX_EXCERPT_CHARACTERS:
        return False
    pieces = [piece for piece in (normalized(part) for part in _ELLIPSIS.split(excerpt)) if piece]
    if sum(map(len, pieces)) < MIN_EXCERPT_CHARACTERS:
        return False
    haystack, position = normalized(quote), 0
    for piece in pieces:
        found = haystack.find(piece, position)
        if found < 0:
            return False
        position = found + len(piece)
    return True


def citation_quote(citation):
    quote = citation.get("quote") if isinstance(citation, dict) else None
    return quote if isinstance(quote, str) and quote else None


def excerpt_match(excerpt, citation):
    """구절과 인용 하나의 대조 결과. `unparsed`는 호출자가 표식을 읽지 못했을 때만 쓴다."""
    if citation_quote(citation) is None:
        return "no_quote"
    if excerpt is None:
        return "no_excerpt"
    return "verified" if excerpt_found(excerpt, citation_quote(citation)) else "not_found"
