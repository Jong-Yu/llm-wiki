"""한 잠금의 제한된 스냅샷에서 문서 링크와 공통 이름 후보를 계산한다.

Markdown 링크는 명시 연결이며 이름/유형 일치는 미확정 후보다. 탐색·읽기·
처리·출력 한도를 구분해 불완전한 조회를 전체 연결 없음으로 오해하지 않게 한다."""

# connections_snapshot_locked가 이미 잡힌 저장 잠금 안에서 연결 후보를 계산한다.
# explicit_links는 원문 Markdown에 있는 링크, candidates는 이름·유형이 겹치는 개념 후보다.
# 두 문서의 이름이 같아도 같은 대상이라고 병합하지 않으며 문서/개체/버전 근거를 함께 반환한다.

import os
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import posixpath
import re
import stat
import unicodedata
from urllib.parse import unquote, urlsplit

from markdown_it import MarkdownIt

from core.common.json_codec import canonical_json_bytes
from core.modules.documents.store import DocumentSnapshot
from core.modules.documents.metadata import parse_document
from . import constants
from .errors import (
    OntologyValidationError, OntologyCorruptError, _ContextBudgetError, _connection_error,
)
from .snapshots import _query_snapshot


@dataclass(frozen=True)
class _ValidatedGraph:
    """Immutable proof of one successful, request-local machine validation."""

    root: str
    document: str
    source_revision: str
    source_content: str
    raw: object
    encoded: bytes
    digest: str

    @classmethod
    def capture(cls, store, document, source, raw, snapshot):
        try:
            encoded = canonical_json_bytes(snapshot)
        except (TypeError, ValueError, UnicodeError, RecursionError):
            return None
        return cls(str(store.data_dir), document, source.revision, source.content, raw,
                   encoded, sha256(encoded).hexdigest())

    def read(self, store, document, source, raw):
        """Return an isolated snapshot only for the exact captured inputs."""
        try:
            if ((self.root, self.document, self.source_revision, self.source_content, self.raw)
                    != (str(store.data_dir), document, source.revision, source.content, raw)
                    or sha256(self.encoded).hexdigest() != self.digest):
                return None
            value = json.loads(self.encoded)
            if (type(value) is not dict or value.get("document") != document
                    or value.get("source_revision") != source.revision
                    or value.get("status") not in {"ready", "stale", "missing"}
                    or any(type(value.get(name)) is not list for name in
                           ("entities", "relations", "relation_candidates", "attributes"))):
                return None
            return value
        except (AttributeError, TypeError, ValueError, UnicodeError, RecursionError):
            return None


def _link_target(document: str, href: str):
    """Decode a relative Markdown destination once, never a URL or wiki escape."""
    if not isinstance(href, str) or len(href) > constants.MAX_LINK_HREF_CHARACTERS:
        return None
    if any(ord(char) < 32 for char in href) or "\\" in href:
        return None
    try:
        parts = urlsplit(href)
        if parts.scheme or parts.netloc or "?" in href.split("#", 1)[0]:
            return None
        path = unquote(parts.path, encoding="utf-8", errors="strict")
        if not path or path.startswith("/") or "\\" in path or "\x00" in path:
            return None
        if urlsplit(path).scheme or not path.endswith(".md"):
            return None
        target = posixpath.normpath(posixpath.join(posixpath.dirname(document), path))
        if target == ".." or target.startswith("../") or target.startswith("/"):
            return None
        return target, parts.fragment
    except (ValueError, UnicodeError):
        return None


def _normalized_label(label: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", label).casefold().split())


# 숫자 사이의 구분 기호는 남긴다. ‘1-2’와 ‘12’는 다른 번호다.
_LABEL_SEPARATORS = re.compile(r"[\s_\-\u2010-\u2015]+")
# 이름과 종류가 모두 같은 후보를 먼저 두어, 한도에 걸려도 넓힌 후보가 밀어내지 않게 한다(D-197).
CANDIDATE_REASONS = ("same_type_and_normalized_label", "same_normalized_label", "same_label_except_separators")


def _candidate_key(label: str) -> str:
    normalized = _normalized_label(label)

    def keep_numeric_separators(match):
        start, end = match.span()
        if (start > 0 and end < len(normalized)
                and normalized[start - 1].isdecimal() and normalized[end].isdecimal()):
            return match.group()
        return ""

    return _LABEL_SEPARATORS.sub(keep_numeric_separators, normalized) or normalized


def _candidate_rank(entity: dict, other: dict) -> int:
    """같은 _candidate_key를 가진 두 대상이 CANDIDATE_REASONS의 몇 번째 이유로 후보인지 돌려준다."""
    if _normalized_label(entity["label"]) != _normalized_label(other["label"]):
        return 2
    return 0 if entity["type"] == other["type"] else 1


def _source_links(content, *, parsed=None):
    """Yield Markdown links, excluding images, code and raw HTML/comments."""
    # 본문을 Markdown으로 해석해 실제 링크만 모은다. 코드 블록/이미지의 비슷한 문자열을 문서 연결로 삼지 않는다.
    parsed = parse_document(content) if parsed is None else parsed
    offset = parsed.body_start_line - 1
    for block in MarkdownIt("commonmark").parse(parsed.body):
        if block.type == "inline" and block.map is not None:
            for token in block.children or ():
                if token.type == "link_open":
                    yield token.attrGet("href"), {"start_line": block.map[0] + 1 + offset,
                                                  "end_line": block.map[1] + offset, "scope": "block"}


def connection_documents(ontology, skipped: list) -> tuple:
    """Walk at most the entry budget, without following symlink directories."""
    pending = [ontology.store.wiki_dir]
    documents = set()
    entries = 0
    complete = True
    while pending:
        directory = pending.pop()
        try:
            with os.scandir(directory) as iterator:
                for entry in iterator:
                    if entries >= constants.MAX_CONNECTION_SCAN_ENTRIES:
                        return sorted(documents), False, entries
                    entries += 1
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            pending.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False) and entry.name.endswith(".md"):
                            documents.add(Path(entry.path).relative_to(ontology.store.wiki_dir).as_posix())
                    except OSError as error:
                        complete = False
                        if len(skipped) < constants.MAX_CONNECTION_DOCUMENTS:
                            skipped.append({"document": Path(entry.path).relative_to(ontology.store.wiki_dir).as_posix(),
                                            "code": _connection_error(error)})
        except OSError as error:
            complete = False
            if len(skipped) < constants.MAX_CONNECTION_DOCUMENTS:
                skipped.append({"document": directory.relative_to(ontology.store.wiki_dir).as_posix(),
                                "code": _connection_error(error)})
    return sorted(documents), complete, entries


class _ConnectionScan:
    """한 번의 잠금 안에서 문서와 그래프를 한도까지 읽고 연결을 계산한다.

    문서당 상태를 이 객체가 모으므로 각 단계는 앞 단계가 읽은 값만 쓴다."""

    def __init__(self, ontology, document, limit):
        self.ontology, self.store = ontology, ontology.store
        self.document, self.limit = document, limit
        self.skipped, self.truncated, self.scan_complete = [], False, True
        self.snapshots, self.raw_graphs, self.identities = {}, {}, {}
        self.graph_errors, self.source_errors = {}, {}
        self.explicit, self.ready, self.validated = [], {}, {}
        self.remaining = [constants.MAX_CONNECTION_BYTES]
        self.scanned = self.scan_entries = 0

    def skip(self, name, code):
        self.truncated = True
        if len(self.skipped) < constants.MAX_CONNECTION_DOCUMENTS:
            self.skipped.append({"document": name, "code": code})

    def capture(self):
        """요청 문서를 먼저 읽고, 남은 한도로 다른 문서와 그래프를 읽는다."""
        focus = self.ontology._read_source(self.document)
        self.remaining[0] -= len(focus.content.encode("utf-8"))
        self.snapshots[self.document] = focus
        names, self.scan_complete, self.scan_entries = self.ontology._connection_documents(self.skipped)
        self.truncated = bool(self.skipped) or not self.scan_complete
        for name in [self.document, *(name for name in names if name != self.document)]:
            if self.scanned >= constants.MAX_CONNECTION_DOCUMENTS:
                self.truncated, self.scan_complete = True, False
                break
            if self._capture_source(name):
                self._capture_graph(name)

    def _capture_source(self, name) -> bool:
        """문서 한 개를 읽는다. 같은 파일의 다른 이름이거나 읽지 못했으면 False다."""
        counted = False
        try:
            path = self.store._document_path(self.store.wiki_dir, name)
            info = path.stat()
            identity = (info.st_dev, info.st_ino)
            # Filesystem aliases (case/Unicode on macOS) remain one
            # source identity, with the focus spelling taking priority.
            if identity in self.identities:
                return False
            if not stat.S_ISREG(info.st_mode):
                raise OntologyValidationError("source must be a regular file")
            counted = True
            self.identities[identity] = name
            if name != self.document:
                if info.st_size > self.remaining[0]:
                    raise _ContextBudgetError()
                raw = self.ontology._context_bytes(path, self.remaining, name, "source")
                self.snapshots[name] = DocumentSnapshot(raw.decode("utf-8"), self.store._revision(raw))
            return True
        except (OSError, ValueError, TypeError) as error:
            if name == self.document:
                raise
            # Count failed documents too, so failures cannot evade the
            # document processing budget.
            counted = True
            self.source_errors[name] = _scan_error(error)
            self.skip(name, self.source_errors[name])
            self.scan_complete = False
            return False
        finally:
            self.scanned += counted

    def _capture_graph(self, name):
        try:
            cache = self.ontology._path(name)
            try:
                size = cache.stat().st_size
            except FileNotFoundError:
                size = 0
            if size > constants.MAX_ONTOLOGY_BYTES:
                raise OntologyCorruptError("Stored ontology exceeds the 1 MiB byte limit")
            if size > self.remaining[0]:
                raise _ContextBudgetError()
            self.raw_graphs[name] = self.ontology._context_bytes(cache, self.remaining, name, "ontology")
        except (OSError, ValueError, TypeError) as error:
            self.graph_errors[name] = _scan_error(error)
            self.skip(name, self.graph_errors[name])

    def links(self):
        """읽은 문서의 Markdown 링크 중 요청 문서에서 나가거나 들어오는 것을 모은다."""
        count, seen = 0, set()
        for name, source in self.snapshots.items():
            try:
                parsed = parse_document(source.content)
            except ValueError:
                self.skip(name, "invalid_document_metadata")
                continue
            for href, evidence in _source_links(source.content, parsed=parsed):
                if count >= constants.MAX_CONNECTION_LINKS:
                    self.truncated = True
                    return
                count += 1
                link = self._link(name, href, seen)
                if link is None:
                    continue
                if len(self.explicit) >= self.limit:
                    self.truncated = True
                    return
                fragment = link.pop("fragment")
                self.explicit.append({"source_document": name, "source_revision": source.revision, **link,
                                      "direction": "outgoing" if name == self.document else "incoming",
                                      "href": href, "fragment": fragment, "evidence": evidence})

    def _link(self, name, href, seen):
        """링크가 가리키는 문서를 잠금 안에서 확인한다. 요청 문서와 무관하거나 이미 나온 링크는 None이다."""
        if isinstance(href, str) and len(href) > constants.MAX_LINK_HREF_CHARACTERS:
            self.skip(name, "link_href_too_long")
            return None
        destination = _link_target(name, href)
        if destination is None:
            return None
        target, fragment = destination
        try:
            path = self.store._document_path(self.store.wiki_dir, target)
        except OSError as error:
            self.skip(name, _connection_error(error))
            return None
        except (ValueError, TypeError):
            # Includes symlinks and paths outside the wiki.
            return None
        failure = None
        try:
            info = path.stat()
            target = self.identities.get((info.st_dev, info.st_ino), target)
            failure = None if stat.S_ISREG(info.st_mode) else "invalid_argument"
        except FileNotFoundError:
            pass
        except OSError as error:
            failure = _connection_error(error)
        if target == name or self.document not in (name, target) or (name, target) in seen:
            return None
        if failure is not None:
            self.skip(target, failure)
        seen.add((name, target))
        source = self.snapshots.get(target)
        return {"target_document": target, "target_revision": None if source is None else source.revision,
                "target_status": self._target_status(target, failure), "fragment": fragment}

    def _target_status(self, target, failure):
        if target in self.snapshots:
            return "resolved"
        if target in self.source_errors:
            return "unscanned" if self.source_errors[target] == "byte_budget" else "unavailable"
        if failure is not None:
            return "unavailable"
        return "missing" if self.scan_complete else "unscanned"

    def graphs(self, *, capture_validated) -> list:
        """저장된 그래프를 검증해 문서별 상태를 돌려주고 쓸 수 있는 것을 ready에 둔다."""
        states = []
        for name, source in self.snapshots.items():
            state = {"document": name, "source_revision": source.revision}
            if name in self.graph_errors:
                corrupt = self.graph_errors[name] == "ontology_corrupt"
                states.append({**state, "status": "corrupt" if corrupt else "unavailable"})
                continue
            raw = self.raw_graphs[name]
            try:
                graph = _query_snapshot(name, source, raw)
            except OntologyCorruptError:
                self.skip(name, "ontology_corrupt")
                states.append({**state, "status": "corrupt"})
                continue
            states.append({key: graph[key] for key in (
                "document", "source_revision", "status", "indexed_revision", "needs_reextraction",
            ) if key in graph})
            if capture_validated:
                proof = _ValidatedGraph.capture(self.store, name, source, raw, graph)
                if proof is not None:
                    self.validated[name] = proof
            if graph["status"] == "ready":
                self.ready[name] = graph
        states.extend({"document": name, "source_revision": None, "status": "unavailable"}
                      for name in self.source_errors)
        return states

    def candidates(self) -> list:
        """요청 문서의 개념과 이름이 겹치는 다른 문서의 개념을 가까운 순서로 고른다."""
        focus = self.ready.get(self.document)
        if focus is None:
            return []
        by_label = {}
        for entity in focus["entities"]:
            by_label.setdefault(_candidate_key(entity["label"]), []).append(entity)
        matches = []
        for name, graph in self.ready.items():
            if name == self.document:
                continue
            for other in graph["entities"]:
                matches.extend((_candidate_rank(entity, other), entity, name, graph["source_revision"], other)
                               for entity in by_label.get(_candidate_key(other["label"]), ()))
        matches.sort(key=lambda match: match[0])
        self.truncated = self.truncated or len(matches) > self.limit
        return [{
            "status": "candidate", "reason": CANDIDATE_REASONS[rank],
            "source_entity": {"document": self.document, "source_revision": focus["source_revision"], **entity},
            "target_entity": {"document": name, "source_revision": revision, **other},
        } for rank, entity, name, revision, other in matches[:self.limit]]


def _scan_error(error):
    return "byte_budget" if isinstance(error, _ContextBudgetError) else _connection_error(error)


def connections_snapshot_locked(ontology, document: str, limit: int = 20, *, capture_validated=False) -> tuple:
    """Derive explicit links and unmerged concept candidates from one snapshot.

    The limit applies separately to links and candidates. Missing/stale
    ontology is a normal state; skipped inputs and every processing/output
    limit make truncated true. No derived files or source files are written.
    """
    # 원문과 그래프를 같은 잠금 아래 캡처한 뒤 명시 연결과 이름/유형 후보를 구분해 반환한다.
    if type(limit) is not int or not 1 <= limit <= constants.MAX_CONNECTION_LIMIT:
        raise ValueError(f"limit must be an integer from 1 to {constants.MAX_CONNECTION_LIMIT}")
    ontology.store._document_path(ontology.store.wiki_dir, document)
    scan = _ConnectionScan(ontology, document, limit)
    scan.capture()
    scan.links()
    states = scan.graphs(capture_validated=capture_validated)
    candidates = scan.candidates()
    result = {
        "document": document, "source_revision": scan.snapshots[document].revision,
        "layer": "machine", "review_tool": "ontology_review_query",
        "explicit_links": scan.explicit, "candidates": candidates,
        "ontology_states": states, "skipped": scan.skipped,
        "truncated": scan.truncated, "scanned": scan.scanned,
    }
    captured = {"sources": scan.snapshots, "raw_graphs": scan.raw_graphs, "graphs": scan.ready,
                "graph_errors": scan.graph_errors, "source_errors": scan.source_errors,
                "identities": scan.identities, "scan_complete": scan.scan_complete,
                "scan_entries": scan.scan_entries,
                "captured_bytes": constants.MAX_CONNECTION_BYTES - scan.remaining[0]}
    if capture_validated:
        captured["validated_graphs"] = scan.validated
    return result, captured
