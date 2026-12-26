"""팀 공용 접속 코드와 이름 추측 제한. 코드 원문은 저장하지 않고 정책 옆 비공개 파일에 지문만 둔다.

파일이 없으면 기존 이름 로그인과 같다. 파일이 있는데 읽지 못하면 열린 로그인으로 돌아가지 않고 막는다.
코드는 서버 명령이 무작위로 만든 것만 받으므로(60비트) 느린 해시 없이 SHA-256으로 비교한다.
"""

from collections import OrderedDict
from hashlib import sha256
import ipaddress
import json
import re
import secrets
import threading
import time

from core.common.json_codec import canonical_json_bytes

FILE_NAME = "access-code.json"
_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_SHAPE = re.compile(r"[A-HJ-NP-Z2-9]{12}")
MAX_FAILURES = 10
WINDOW_SECONDS = 600
MAX_CLIENTS = 4096


def generate():
    raw = "".join(secrets.choice(_ALPHABET) for _ in range(12))
    return "-".join(raw[index:index + 4] for index in range(0, 12, 4))


def _normalize(code):
    value = re.sub(r"[\s-]", "", code).upper() if type(code) is str else ""
    return value if _SHAPE.fullmatch(value) else None


def _digest(salt, value):
    return sha256((salt + ":" + value).encode("ascii")).hexdigest()


def encode(code):
    salt = secrets.token_hex(16)
    return canonical_json_bytes({"version": 1, "salt": salt, "sha256": _digest(salt, _normalize(code))})


def matches(content, code):
    """손상된 파일은 ValueError로 알려 호출자가 로그인을 닫게 한다."""
    value = json.loads(content)
    if (type(value) is not dict or set(value) != {"version", "salt", "sha256"} or value["version"] != 1
            or type(value["salt"]) is not str or re.fullmatch(r"[0-9a-f]{32}", value["salt"]) is None
            or type(value["sha256"]) is not str or re.fullmatch(r"[0-9a-f]{64}", value["sha256"]) is None):
        raise ValueError("Invalid access code file")
    normalized = _normalize(code)
    return normalized is not None and secrets.compare_digest(_digest(value["salt"], normalized), value["sha256"])


def client_key(request):
    """터널 뒤에서는 모든 연결이 loopback이므로 Cloudflare가 덮어쓰는 방문자 주소를 쓴다. IPv6은 /64로 묶는다."""
    peer = request.client.host if request.client else "unknown"
    values = request.headers.getlist("cf-connecting-ip")
    if len(values) == 1:
        try:
            address = ipaddress.ip_address(values[0].strip())
        except ValueError:
            return peer
        return str(ipaddress.ip_network((address, 64), strict=False)) if address.version == 6 else str(address)
    return peer


class AttemptLimiter:
    """단일 worker 메모리에서 주소별 최근 실패만 센다. 이미 발급된 토큰의 사용은 막지 않는다."""

    def __init__(self, *, clock=time.monotonic, maximum=MAX_FAILURES, window=WINDOW_SECONDS):
        self.maximum, self.window = maximum, window
        self._clock, self._lock, self._failures = clock, threading.Lock(), OrderedDict()

    def _recent(self, key):
        limit = self._clock() - self.window
        values = [at for at in self._failures.pop(key, ()) if at > limit]
        if values:
            self._failures[key] = values
        return values

    def retry_after(self, key):
        with self._lock:
            values = self._recent(key)
            return 0 if len(values) < self.maximum else max(1, int(values[0] + self.window - self._clock()) + 1)

    def failed(self, key):
        """실패 한 번, 또는 횟수를 제한할 접수 한 번을 기록한다."""
        with self._lock:
            self._failures[key] = [*self._recent(key), self._clock()][-self.maximum:]
            self._failures.move_to_end(key)
            while len(self._failures) > MAX_CLIENTS:
                self._failures.popitem(last=False)
