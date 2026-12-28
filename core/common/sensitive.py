"""문서와 대화에 적힌 비밀번호·키·주민등록번호 값을 이름표로 바꾼다(D-211).

서버 저장과 개인 PC의 AI 입력이 같은 규칙을 쓴다. 값이 있는 자리만 바꾸고 "비밀번호 입력 화면"처럼
값이 없는 설명, 형식 안내, 코드의 변수 이름은 그대로 둔다. 줄 수를 바꾸지 않으므로 줄 번호 근거가
유지되고, 이미 가린 글에 다시 적용해도 결과가 같다. 찾은 값은 기록하거나 반환하지 않는다.
"""

from bisect import bisect_right
from collections import Counter
from functools import lru_cache
from hashlib import sha256
import json
import re

PASSWORD, KEY, RESIDENT = "비밀번호", "인증키", "주민등록번호"
LABELS = {kind: f"[{kind} 가림]" for kind in (PASSWORD, KEY, RESIDENT)}
_MARK = re.compile("|".join(re.escape(value) for value in LABELS.values()))

# 이름표. 영문 약어는 다른 낱말의 일부(예: apwd)가 아닐 때만 인정한다.
_PASSWORD_NAME = (r"(?:비밀\s?번호|비번|패스워드|암호|PIN\s?번호|passphrase|password|passwd"
                  r"|(?:(?<![A-Za-z])|(?<=[a-z])(?=P))(?:pwd|pw|Pwd|Pw|PWD|PW))")
_KEY_NAME = (r"(?:(?:API|접근|접속|액세스|인증|비밀|시크릿|보안|서비스)\s?(?:인증\s?)?(?:키|토큰)|시크릿|토큰"
             r"|(?:api[_\- ]?key|secret[_\- ]?key|access[_\- ]?key(?:[_\- ]?id)?|private[_\- ]?key|auth[_\- ]?key"
             r"|service[_\- ]?key|client[_\- ]?secret|token|secret))")
_NAME = rf"(?:(?P<password>{_PASSWORD_NAME})|(?P<key>{_KEY_NAME}))"
# 따옴표·&·;는 보통 값의 끝이지만 영문·숫자 사이에 끼어 있으면 값의 일부로 본다. "&user=…"처럼 다음 항목이면 끝이다.
_VALUE = (r"(?:[^\s|<>\"'`;&가-힣ㄱ-ㅎ]|(?<=[A-Za-z0-9!@#$%^*])[\"'`;&](?=[A-Za-z0-9!@#$%^*])(?![A-Za-z][\w. ]{0,30}=))+")
_QUOTED = r"\"(?P<double>[^\"\n]{1,256})\"|'(?P<single>[^'\n]{1,256})'|`(?P<code>[^`\n]{1,256})`"
_ANNOTATION = r"(?:[ \t]*\([^()\n]{0,40}\))?"

# "비밀번호: 값", "password=값", JSON·YAML·표시 강조(**비밀번호**:)를 함께 읽는다.
_ASSIGNED = re.compile(rf"(?i:{_NAME})(?P<tail>[\"'`*_]{{0,3}}{_ANNOTATION}[ \t]*(?::=|=>|[:=：→])[*_]{{0,2}}[ \t]*)"
                       rf"(?:{_QUOTED}|(?P<plain>{_VALUE}))")
# "비밀번호는 abc123입니다", "비밀번호(abc123)", "--password abc123", "IDENTIFIED BY abc123"
_SPOKEN = re.compile(rf"(?i:{_NAME})(?P<tail>(?:은|는|이|가|을|를)?[ \t]+|(?:은|는|이|가|을|를)[ \t]*|[ \t]*\()"
                     rf"(?:{_QUOTED}|(?P<plain>{_VALUE}))")
_IDENTIFIED = re.compile(rf"(?i:(?P<password>identified[ \t]+by))(?P<tail>[ \t]+)(?:{_QUOTED}|(?P<plain>{_VALUE}))")
# "ID/PW: admin / abc123"
_PAIR_NAME = (r"(?:(?:접속|로그인|관리자|테스트)?[ \t]*(?:ID|아이디|계정|user(?:name)?)[ \t]*(?:/|,|·|및|&)[ \t]*"
              r"(?:PW|PWD|PASSWORD|PASSWD|비밀\s?번호|비번|패스워드|암호))")
_PAIR = re.compile(rf"(?i:{_PAIR_NAME})[*_]{{0,2}}[ \t]*[:=：][*_]{{0,2}}[ \t]*[^\s/|]+[ \t]*(?:/|,)[ \t]*(?P<plain>{_VALUE})")
_PAIR_CELL = re.compile(rf"[^\s/|]+[ \t]*/[ \t]*(?P<plain>{_VALUE})")
_URL = re.compile(r"(?<![A-Za-z0-9+.\-])[A-Za-z][A-Za-z0-9+.\-]{0,30}://[^\s:/@<>|]{0,200}:(?P<plain>[^\s@/<>|]+)@")
_ORACLE = re.compile(r"(?i:\bthin:|\bsqlplus[ \t]+)[^\s/@|]+/(?P<plain>[^\s@|]+)@")
_BEARER = re.compile(r"(?i:\b(?:bearer|basic)[ \t]+)(?P<plain>[A-Za-z0-9_\-.=+/]{16,})")
# 모양만으로 알 수 있는 키
_SHAPED = re.compile(
    r"(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_\-]{20,}"
    r"|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[abeoprs]-[A-Za-z0-9\-]{20,}|AIza[A-Za-z0-9_\-]{35}|sk-[A-Za-z0-9_\-]{20,}"
    r"|npm_[A-Za-z0-9]{36}|eyJ[A-Za-z0-9_\-]{8,}\.eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,})(?![A-Za-z0-9])")
_PRIVATE = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\Z)", re.S)

_RESIDENT = re.compile(r"(?<![\d\-])(?P<birth>\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))"
                       r"(?P<join>[ \t]?[-–—][ \t]?|[ \t]?)(?P<rest>[1-8]\d{6})(?![\d\-])")
# 지문(SHA-256)·ID처럼 긴 16진수 안의 숫자는 주민등록번호가 아니다. 가리면 판본 대조가 깨진다.
_HEX_LEFT, _HEX_RIGHT = re.compile(r"[0-9a-fA-F]*\Z"), re.compile(r"[0-9a-fA-F]*")
_RESIDENT_NAME = re.compile(r"주민|외국인\s?등록|거소\s?신고|resident|RRN|jumin", re.I)

# 표에서 이름표만 있는 칸·줄
_CELL_NAME = re.compile(rf"[*_`\s]*(?:[가-힣A-Za-z0-9]+[ \t]){{0,2}}(?i:(?:초기|임시|관리자|기본|접속|로그인|테스트|운영|사용자|DB|WAS|서버)*(?:[A-Za-z0-9.]{{1,20}}[_.\-]){{0,4}}{_NAME})"
                        r"[*_`\s:：]*(?:\([^()\n]{0,20}\))?[*_`\s:：]*")
_PAIRED = re.compile(r"(?i:ID|아이디|계정|user(?:name)?)[ \t]*(?:/|,|·|및|&)[ \t]*\0")
_CELL_PAIR = re.compile(rf"[*_`\s]*(?i:{_PAIR_NAME})[*_`\s:：]*")

# 대부분의 글에는 해당 낱말이나 숫자 모양이 없다. 한 번만 훑어 나머지 규칙을 건너뛴다.
_HINT = re.compile(r"(?i:비밀|비번|패스워드|암호|PIN|pass|pw|키|토큰|시크릿|key|token|secret|identified|://|thin:|sqlplus|bearer|basic"
                   r"|gh[pousr]_|github_|glpat-|AKIA|ASIA|xox|AIza|sk-|npm_|eyJ)|\d{6}(?:[ \t]?[-–—][ \t]?|[ \t]?)[1-8]\d{6}")

_TYPE = re.compile(r"(?i:(?:n?var)?char2?|n?varchar2?|string|str|text|clob|blob|bytes?|number|numeric|int(?:eger)?|bigint|long|"
                   r"decimal|float|double|bool(?:ean)?|date(?:time)?|timestamp|object|array|uuid|enum|json|xml)(?:[(\[].*)?")
_WORD = re.compile(r"(?i:true|false|null|none|nil|undefined|empty|blank|yes|no|not|required|optional|mandatory|input|output|hidden|"
                   r"encrypted|encoded|hashed|hash|masked|masking|plain(?:text)?|placeholder|value|field|column|label|type|name|"
                   r"example|sample|dummy|redacted|secret|token|bearer|basic|request|response|expired|invalid|valid|refresh|access|"
                   r"change|changed|reset|unknown|default|n/?a|tbd|todo|pk|fk|ok|nn)")
_ALGORITHM = re.compile(r"(?i:(?:pbkdf\d?|bcrypt|scrypt|argon\d?(?:id|i|d)?|hmac|sha|md|aes|aria|seed|des|3des|rsa|ecc?|ecdsa|oauth|"
                        r"openid|oidc|saml|tls|ssl|iso|base|utf|https?|jwt|otp|totp|sms|sso|ldap|kisa|cbc|gcm|hs|rs|v)"
                        r"[\d\-_./]*(?i:bits?|cbc|gcm|ecb|encoder|hash|hmac|sha|aes|with|rsa|\d|[\-_./])*)")
_FILLER = re.compile(r"(?i:[*xX●○•·._\-?#0]+|(?:your|my|insert|replace|enter|change|put)[_\-].*|.*[_\-]here)")
_REFERENCE = re.compile(r"\$\{.*|\$\(.*|\$[A-Z_][A-Z0-9_]*|#\{.*|\{.*|%[A-Za-z_]+%|:[A-Za-z_]+|@[A-Za-z_]+|\[.*|\(.*|https?://.*|/.*|"
                        r"(?i:enc)\(.*|\?.*")
_CALL = re.compile(r"!?[A-Za-z_$][\w$]*(?:(?:\??\.#?|->|::)[A-Za-z_$][\w$]*)*[(\[].*")
_PATH = re.compile(r"!?[A-Za-z_$][\w$]*(?:(?:\??\.#?|->)[A-Za-z_$][\w$]*)+")
_CODE_ID = re.compile(r"[A-Z]{2,6}(?:[_\-][A-Z0-9]{1,8})*[_\-]\d{1,5}|[A-Z]{1,4}\d{1,3}")
_COMMON = re.compile(r"(?i:admin|root|qwerty|changeme|change_me!?|oracle|manager|tiger|postgres|test|guest|welcome|system|letmein|"
                     r"iloveyou|master|superuser)")
_UNIT = re.compile(r"[ \t]*(?:자|회|일|개|분|년|월|시간|초|번째|글|건|명|단계|이상|이하|이내|종|항|절|장|쪽|차|주)")
_TRAILING = ".,;:)]}*_~!?"


def _candidate(value):
    """문장 부호를 떼어 실제 값만 남긴다. 느낌표 등은 값의 일부일 수 있어 섞인 값에서는 떼지 않는다."""
    return value.rstrip(".,;:)]}*" if re.search(r"[\d!@#$%^]", value) else _TRAILING)


def _described(value):
    """값이 아니라 형식·자리표시자·참조·코드로 보이면 참이다."""
    return bool(_TYPE.fullmatch(value) or _WORD.fullmatch(value) or _FILLER.fullmatch(value)
                or _REFERENCE.fullmatch(value) or _CALL.fullmatch(value) or _ALGORITHM.fullmatch(value)
                or (_PATH.fullmatch(value) and not re.search(r"\d", value)))


def _mixed(value):
    """글자와 숫자·특수문자가 섞여 우연한 낱말로 보기 어려운 값이다."""
    letters = bool(re.search(r"[A-Za-z]", value))
    return letters and bool(re.search(r"\d", value)) or bool(re.search(r"[!@#$%^&*+=?~]", value)) and bool(re.search(r"\w", value))


def _secret(value, *, key=False, after="", strict=False, quoted=False):
    """이름표 뒤의 후보가 실제 값인지 판단한다. strict는 이름표와 값 사이에 구분 기호가 없는 자리다."""
    if len(value) < (8 if key else 4) or _described(value) or _CODE_ID.fullmatch(value) or _MARK.search(value):
        return False
    if re.fullmatch(r"[\d.,~\-–%+]+", value):
        # 숫자만 있는 값은 "1234"는 비밀번호, "8~20자"·"90일"·"4.2.1"은 설명이다.
        return not key and value.isdigit() and not strict and not _UNIT.match(after)
    if key:
        # 키는 글자와 숫자가 섞인 긴 값만 인정한다. 코드의 token·secret 변수와 구분하기 위해서다.
        return bool(re.search(r"[A-Za-z]", value) and re.search(r"\d", value)) or (
            not strict and len(value) >= 20 and not re.search(r"(?i:key|token|secret)|_", value))
    if _mixed(value):
        return not (strict and re.fullmatch(r"[A-Za-z]+[\-_.]?\d{1,2}", value) and len(value) < 6)
    if re.search(r"(?i:pass|pwd|pw)", value):
        return False  # password = userPassword 같은 변수 이름
    if strict:
        return bool(_COMMON.fullmatch(value))
    if not re.search(r"[A-Za-z]", value):
        return False
    # 글자만 있는 값은 뒤에 영문 문장이 이어지지 않을 때만 값으로 본다.
    return quoted or not re.match(r"[ \t]+[A-Za-z(]", after)


class _Masker:
    def __init__(self):
        self.counts, self.found = Counter(), {}

    def label(self, kind, value):
        self.counts[kind] += 1
        # 이름표 없이 다시 적힌 같은 값도 가리기 위해 이 호출 안에서만 기억한다.
        if len(value) >= 8 and _mixed(value):
            self.found[value] = kind
        return LABELS[kind]

    def _named(self, match, *, strict=False):
        groups = match.groupdict()
        group = next(name for name in ("double", "single", "code", "plain") if groups.get(name) is not None)
        raw = groups[group]
        value = raw if group != "plain" else _candidate(raw)
        key = groups.get("password") is None
        start, end = match.start(group), match.start(group) + len(value)
        after = match.string[end:end + 24]
        if group != "plain" and (re.search(r"[가-힣]", value) or value != value.strip() or " " in value and not _mixed(value)):
            return match[0]
        if ("/" in raw or re.match(r"[ \t]*[/,]", match.string[end:])) and _PAIRED.search(match.string[max(0, match.start() - 24):match.start()] + "\0"):
            return match[0]  # "ID/PW: 아이디 / 값"은 _PAIR가 이미 뒤쪽 값만 가렸다.
        if not _secret(value, key=key, after=after, strict=strict, quoted=group != "plain"):
            return match[0]
        offset = match.start()
        return match[0][:start - offset] + self.label(KEY if key else PASSWORD, value) + match[0][end - offset:]

    def _plain(self, kind, *, check=True):
        def replace(match):
            value = match["plain"] if kind == KEY else _candidate(match["plain"])
            if check and (_described(value) or len(value) < 3 or _MARK.search(value)
                          or re.fullmatch(r"(?i:pass(?:word|wd)?|pwd?|secret)", value)):
                return match[0]
            start = match.start("plain") - match.start()
            return match[0][:start] + self.label(kind, value) + match[0][start + len(value):]
        return replace

    def _resident(self, match):
        text, joined = match.string, match["join"]
        digits = match["birth"] + match["rest"]
        if not joined:
            left = _HEX_LEFT.search(text, max(0, match.start() - 128), match.start())
            right = _HEX_RIGHT.match(text, match.end(), match.end() + 128)
            if len(left[0]) + len(digits) + len(right[0]) >= 32:
                return match[0]
        if not joined.strip():
            named = _RESIDENT_NAME.search(text, max(0, match.start() - 40), match.start())
            total = sum(int(a) * b for a, b in zip(digits, (2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5)))
            if not named and (joined or (11 - total % 11) % 10 != int(digits[12])):
                return match[0]  # 시각·일련번호처럼 우연히 13자리인 숫자
        self.counts[RESIDENT] += 1
        return LABELS[RESIDENT]

    def text(self, value):
        """한 덩어리의 글을 가린다. 줄바꿈 수는 그대로다."""
        value = _PRIVATE.sub(self._block, value)
        value = _SHAPED.sub(lambda match: self.label(KEY, match[0]), value)
        value = _URL.sub(self._plain(PASSWORD), value)
        value = _ORACLE.sub(self._plain(PASSWORD), value)
        value = _BEARER.sub(self._plain(KEY), value)
        if "주민" in value or re.search(r"\d{6}", value):
            value = _RESIDENT.sub(self._resident, value)
        value = _PAIR.sub(self._plain(PASSWORD), value)
        value = _ASSIGNED.sub(self._named, value)
        value = _IDENTIFIED.sub(self._named, value)
        value = _SPOKEN.sub(lambda match: self._named(match, strict=True), value)
        return self._lines(value)

    def _block(self, match):
        self.counts[KEY] += 1
        return LABELS[KEY] + "\n" * match[0].count("\n")

    def _lines(self, value):
        """이름표만 있는 줄 다음의 값, 마크다운 표, 변환기가 적은 '행 · 열' 표를 읽는다."""
        lines = value.split("\n")
        table, slide, target = [], {}, None
        named = None
        for index, line in enumerate([*lines, ""]):
            stripped = line.strip()
            if stripped.startswith("|") and stripped.count("|") > 1:
                table.append(index)
            elif table:
                self._markdown(lines, table)
                table = []
            if cell := _SLIDE_CELL.fullmatch(stripped):
                target = int(cell[1]), int(cell[2])
                if target == (1, 1) and slide:
                    self._slide(lines, slide)
                    slide = {}
                slide[target] = []
            elif target is not None and stripped.startswith("#"):
                self._slide(lines, slide)
                slide, target = {}, None
            elif target is not None and index < len(lines):
                slide[target].append(index)
            if target is None and index < len(lines) and stripped and not table:
                if named is not None:
                    lines[index] = self._cell(line, named, column=False)
                match = _CELL_NAME.fullmatch(stripped) if len(stripped) <= 60 else None
                named = None if match is None else PASSWORD if match["password"] else KEY
        if slide:
            self._slide(lines, slide)
        return "\n".join(lines)

    def _markdown(self, lines, indexes):
        grid = {}
        for row, index in enumerate(indexes):
            pieces = re.split(r"(?<!\\)\|", lines[index])
            for column, piece in enumerate(pieces[1:], 1):
                grid[row, column] = piece
        changed = self.grid(grid)
        for row in {key[0] for key in changed}:
            pieces = re.split(r"(?<!\\)\|", lines[indexes[row]])
            lines[indexes[row]] = "|".join([pieces[0], *(changed.get((row, column), piece)
                                                         for column, piece in enumerate(pieces[1:], 1))])

    def _slide(self, lines, cells):
        """여러 줄인 칸은 한 줄짜리 값만 바꾼다."""
        grid, places = {}, {}
        for key, indexes in cells.items():
            filled = [index for index in indexes if lines[index].strip()]
            if len(filled) == 1:
                grid[key], places[key] = lines[filled[0]], filled[0]
        for key, value in self.grid(grid).items():
            lines[places[key]] = value

    def _cell(self, value, kind, *, column):
        """이름표가 가리키는 칸 하나를 본다. 한 낱말로 된 값만 바꾼다."""
        text = value.strip().strip("*`\"'")
        if kind == "pair":
            match = _PAIR_CELL.fullmatch(text)
            if match is None or _described(match["plain"]) or len(match["plain"]) < 4:
                return value
            text, kind = match["plain"], PASSWORD
        elif not text or re.search(r"[\s가-힣ㄱ-ㅎ]", text) or not _secret(text, key=kind == KEY, strict=not column):
            return value
        at = value.rindex(text)
        return value[:at] + self.label(kind, text) + value[at + len(text):]

    def grid(self, cells):
        """(행, 열) → 글에서 이름표 칸의 오른쪽 칸과, 머리글인 이름표 아래의 칸을 가린다. 바뀐 칸만 돌려준다."""
        names = {}
        for key, value in cells.items():
            text = value.strip()
            if len(text) <= 60:
                if _CELL_PAIR.fullmatch(text):
                    names[key] = "pair"
                elif match := _CELL_NAME.fullmatch(text):
                    names[key] = PASSWORD if match["password"] else KEY
        if not names:
            return {}
        changed, rows, columns = {}, {}, {}
        for row, column in sorted(cells):
            rows.setdefault(row, []).append(column)
            columns.setdefault(column, []).append(row)
        for (row, column), kind in names.items():
            following = next((value for value in rows[row] if value > column and cells[row, value].strip()), None)
            targets = [((row, following), False)] if following is not None else []
            for below in columns[column][bisect_right(columns[column], row):]:
                if (below, column) in names:
                    break
                targets.append(((below, column), True))
            for key, down in targets:
                if key not in names and key not in changed:
                    value = self._cell(cells[key], kind, column=down)
                    if value != cells[key]:
                        changed[key] = value
        return changed

    def repeated(self, value):
        """같은 문서에서 이미 비밀로 확인한 값이 이름표 없이 다시 나오면 함께 가린다."""
        for secret, kind in self.found.items():
            if secret in value:
                value, count = re.subn(rf"(?<![A-Za-z0-9]){re.escape(secret)}(?![A-Za-z0-9])", lambda match: LABELS[kind], value)
                self.counts[kind] += count
        return value


_SLIDE_CELL = re.compile(r"행 (\d+) · 열 (\d+)(?: \([^()]*\))?")
_LITERAL_CELL = re.compile(r"(`{3,})text\n([^\n]*)\n(.*)\n\1", re.S)
_ADDRESS = re.compile(r"([A-Z]{1,3})(\d+)")


def mask(text):
    """가린 글과 종류별 개수를 돌려준다."""
    if _HINT.search(text) is None:
        return text, {}
    masker = _Masker()
    value = masker.repeated(masker.text(text))
    return value, dict(masker.counts)


# 가릴 것이 없다고 확인한 긴 글의 지문. 같은 문서를 볼 때마다 다시 훑지 않는다. 글과 찾은 값은 두지 않는다.
_clean = set()
_CLEAN_MIN_CHARACTERS, _CLEAN_MAX_ENTRIES = 2000, 4096


def mask_text(text):
    if len(text) < _CLEAN_MIN_CHARACTERS:
        return mask(text)[0]
    digest = sha256(text.encode("utf-8", "surrogatepass")).digest()
    if digest in _clean:
        return text
    masked = mask(text)[0]
    if masked == text:
        if len(_clean) >= _CLEAN_MAX_ENTRIES:
            _clean.clear()
        _clean.add(digest)
    return masked


def mask_value(value):
    """JSON 값 안의 모든 문자열을 가린다. 키와 자료 모양은 바꾸지 않는다."""
    seen = {}  # 같은 근거 문장이 응답 안에 여러 번 나온다. 한 번만 훑는다.

    def masked_text(text):
        masked = mask_text(text)
        if masked != text and text.lstrip()[:1] in {"{", "["}:
            # 글 속에 JSON이 통째로 들어 있으면 풀어서 가린다. 이스케이프가 잘려 읽지 못하는 JSON이 되지 않게 한다.
            try:
                inner = json.loads(text)
            except ValueError:
                return masked
            return json.dumps(convert(inner), ensure_ascii=False)
        return masked

    def convert(item):
        if isinstance(item, str):
            if item not in seen:
                seen[item] = masked_text(item)
            return seen[item]
        if isinstance(item, dict):
            return {key: convert(part) for key, part in item.items()}
        if isinstance(item, (list, tuple)):
            return type(item)(convert(part) for part in item)
        return item

    return convert(value)


def mask_units(units):
    """변환 단위의 글을 가린 새 목록과 종류별 개수를 돌려준다. 칸마다 나뉜 표는 이웃 칸의 이름표를 함께 본다."""
    masker = _Masker()
    contents = [masker.text(unit["content"]) for unit in units]
    grids = {}
    for index, unit in enumerate(units):
        where = unit["location"]
        if where["kind"] == "table_cells":
            grids.setdefault(("table", where["table"]), {})[where["row"], where["column"]] = (index, "", contents[index], "")
        elif where["kind"] == "cells" and (address := _ADDRESS.fullmatch(where["cells"] or "")):
            column = 0
            for letter in address[1]:
                column = column * 26 + ord(letter) - 64
            literal = _LITERAL_CELL.fullmatch(contents[index])
            text, start = (literal[3], literal.start(3)) if literal else (contents[index], 0)
            grids.setdefault(("sheet", where["sheet"]), {})[int(address[2]), column] = (
                index, contents[index][:start], text, contents[index][start + len(text):])
    for cells in grids.values():
        for key, value in masker.grid({key: item[2] for key, item in cells.items()}).items():
            index, before, _, after = cells[key]
            contents[index] = before + value + after
    return [{**unit, "content": masker.repeated(content)} for unit, content in zip(units, contents)], dict(masker.counts)


WARNING = "sensitive_values_masked"
_WARNED = re.compile(r"(?:(pages|slides|frames) (\d+(?:,\d+)*)|whole source): " + WARNING + r"(?: \([^()]*\))?")


def mask_report(value):
    """변환 보고의 단위를 가리고, 가린 쪽과 개수를 경고 한 줄로 남긴다. 값은 적지 않는다."""
    units, counts = mask_units(value["units"])
    if not counts:
        return value
    places = {}
    for before, after in zip(value["units"], units):
        where = before["location"]
        if before["content"] != after["content"]:
            kind = where["kind"] if where["kind"] in {"pages", "slides"} else None
            places.setdefault(kind, set()).update(range(where["start"], where["end"] + 1) if kind else ())
    scope = "whole source"
    if len(places) == 1 and None not in places:
        kind, numbers = next(iter(places.items()))
        listed = f"{kind} " + ",".join(map(str, sorted(numbers)))
        scope = listed if len(listed) <= 900 else scope
    warnings = [item for item in value["warnings"] if not _WARNED.fullmatch(item)]
    note = f"{scope}: {WARNING} ({summary(counts)})"
    return {**value, "units": units, "warnings": [*warnings[:99], note]}


def masked_places(warnings):
    """가린 값이 있는 쪽 번호. 어느 쪽인지 알 수 없으면 None이고, 가린 값이 없으면 빈 집합이다."""
    numbers = set()
    for item in warnings or ():
        if isinstance(item, str) and (match := _WARNED.fullmatch(item)):
            if match[2] is None:
                return None
            numbers.update(map(int, match[2].split(",")))
    return numbers


@lru_cache(maxsize=64)
def _cached(text):
    return mask_text(text)


def mask_basis(basis):
    """질문에 고정한 근거를 가려서 돌려준다. 보관한 근거와 판본 지문은 바꾸지 않는다."""
    def material(item):
        content = item.get("content") if isinstance(item, dict) else None
        if not isinstance(content, str) or (masked := _cached(content)) == content:
            return item
        return {**{key: mask_value(value) for key, value in item.items() if key != "content"}, "content": masked}
    result = dict(basis)
    for key in ("documents", "originals"):
        if isinstance(result.get(key), list):
            result[key] = [material(item) for item in result[key]]
    if isinstance(result.get("web"), dict) and isinstance(result["web"].get("sources"), list):
        result["web"] = {**result["web"], "sources": [material(item) for item in result["web"]["sources"]]}
    return result


def contains_mark(text):
    return _MARK.search(text) is not None


def summary(counts):
    """사용자에게 보일 개수. 값이나 위치는 담지 않는다."""
    return ", ".join(f"{kind} {counts[kind]}" for kind in LABELS if counts.get(kind))
