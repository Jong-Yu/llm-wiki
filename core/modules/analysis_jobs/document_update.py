"""새 원본 판본으로 같은 문서를 이어 쓰는 등록. 저장 전에 바뀔 곳을 보여 주고 확인한 판본 위에만 쓴다.

같은 이름이라는 이유로 다른 문서를 덮지 않는다. 문서에 적힌 원본이 지금 올린 원본과 같고 판본만 다를 때만 이어 쓴다.
"""

from collections import Counter
from difflib import SequenceMatcher
from hashlib import sha256

from core.common import numbered_sections
from core.common.sensitive import mask_text
from core.modules.documents.metadata import parse_document
from core.modules.reviews.store import ReviewStore
from . import commands, contracts as limits, records
from .contracts import JobConflictError

MAX_CHANGES = 200
MAX_SIDE_CHARACTERS = 4000
MAX_SAME_SECTIONS = 50


def _same_source(metadata, source):
    linked = metadata.get("source")
    return linked is not None and linked["id"] == source["source_id"] and linked["version"] != source["source_version"]


def freeze_base(jobs, registration, document, current_revision, source):
    """접수할 때 이어 쓸 문서의 판본과 이름표를 고정한다. 호출자가 조정 잠금을 보유한다."""
    if current_revision != registration["base"]["revision"]:
        raise JobConflictError("document_changed", current_revision=current_revision)
    snapshot = jobs.store.read(document)
    metadata = parse_document(snapshot.content).display_metadata
    if snapshot.revision != current_revision:
        raise JobConflictError("document_changed", current_revision=snapshot.revision)
    if not _same_source(metadata, source):
        raise JobConflictError("document_exists")
    kept = {key: metadata[key] for key in ("document_id", "title", "tags", "description") if key in metadata}
    return {**registration, "base": {"revision": current_revision, "metadata": kept}}


def _sides(before, after):
    """바뀐 줄과 그 앞뒤 한 줄만 남긴다. 긴 절의 끝이 바뀌어도 바뀐 곳이 잘리지 않는다."""
    left, right = before.strip("\n").split("\n"), after.strip("\n").split("\n")
    skipped = 0
    if before and after:
        head = 0
        while head < min(len(left), len(right)) and left[head] == right[head]:
            head += 1
        tail = 0
        while tail < min(len(left), len(right)) - head and left[-1 - tail] == right[-1 - tail]:
            tail += 1
        skipped = max(head - 1, 0)
        left, right = (side[max(head - 1, 0):len(side) - max(tail - 1, 0)] for side in (left, right))
    texts = ["\n".join(side) for side in (left, right)]
    return *(text[:MAX_SIDE_CHARACTERS] for text in texts), any(len(text) > MAX_SIDE_CHARACTERS for text in texts), skipped


def _title(section):
    first = section.split("\n", 1)[0]
    return first.removeprefix("## ").strip()[:300] if first.startswith("## ") else "첫머리"


def _keys(sides):
    """내용이 같은 빈 쪽이 아주 많으면 몇 번째인지로 구별한다. 서로 모두 견주면 큰 문서에서 몇 분이 걸린다."""
    if all(count <= MAX_SAME_SECTIONS for side in sides for count in Counter(side).values()):
        return sides
    numbered = []
    for side in sides:
        seen = Counter()
        numbered.append([])
        for value in side:
            numbered[-1].append((value, seen[value]))
            seen[value] += 1
    return numbered


def compare(before, after):
    """두 본문을 절마다 견준다. 번호만 밀린 절과 목차는 바뀐 것으로 세지 않는다."""
    def sections(text):
        found, line = [], 0
        spans = numbered_sections.split(text)
        copied = numbered_sections.copied_toc(text)
        for start, end in spans:
            value = text[start:end]
            # 제목을 그대로 옮긴 목차만 뺀다. 한 줄이라도 다르면 바뀐 곳으로 보인다.
            if value.strip() and not (copied and numbered_sections.is_toc(value)):
                # 앞의 빈 줄은 비교에서 빼므로 화면의 줄 번호도 그만큼 뒤에서 시작한다.
                found.append((value, line + len(value) - len(value.lstrip("\n"))))
            line += value.count("\n")
        return found
    (old, old_lines), (new, new_lines) = (tuple(zip(*sections(text))) or ((), ()) for text in (before, after))
    shapes = [[numbered_sections.shape(value, copied=False).rstrip() for value in side] for side in (old, new)]
    heads = [[value.split("\n", 1)[0] for value in side] for side in shapes]
    counts, changes = {"added": 0, "removed": 0, "changed": 0, "unchanged": 0}, []

    def add(kind, i, j):
        counts[kind] += 1
        left, right = "" if i is None else old[i], "" if j is None else new[j]
        first, second, cut, skipped = _sides(left, right)
        changes.append({"kind": kind, "title": _title(right or left), "before": first, "after": second, "truncated": cut,
                        "before_line": 0 if i is None else old_lines[i] + skipped,
                        "after_line": 0 if j is None else new_lines[j] + skipped})

    for tag, a, b, c, d in SequenceMatcher(None, *_keys(shapes), autojunk=False).get_opcodes():
        if tag == "equal":
            counts["unchanged"] += b - a
            continue
        # 제목이 같은 절끼리 먼저 짝짓고, 나머지는 자리가 아니라 넣은 것과 뺀 것으로 보인다.
        left, right = list(range(a, b)), list(range(c, d))
        pairs, free = {}, {}
        for j in reversed(right):
            free.setdefault(heads[1][j], []).append(j)
        for i in left:
            if free.get(heads[0][i]):
                pairs[i] = free[heads[0][i]].pop()
        taken = set(pairs.values())
        rest = [i for i in left if i not in pairs], [j for j in right if j not in taken]
        if len(rest[0]) == len(rest[1]) == 1:
            pairs[rest[0][0]] = rest[1][0]
        for i in left:
            if i not in pairs:
                add("removed", i, None)
        paired = {j: i for i, j in pairs.items()}
        for j in right:
            add("changed", paired[j], j) if j in paired else add("added", None, j)
    return {**counts, "changes": changes[:MAX_CHANGES], "truncated": len(changes) > MAX_CHANGES}


def _edited(store, document, revision):
    """현재 본문을 등록이 아닌 편집이 만들었는지 본다. 이력을 읽지 못하면 편집했다고 알린다."""
    from core.modules.documents import changes
    try:
        latest = changes.authorship(store, document, revision)["updated"]
    except (OSError, ValueError):
        return True
    return latest is None or latest["reason"] != "preserve_source"


def preview(jobs, *, tenant, user_id, source_ref, document, title, authorize, conversion_ref=None):
    """저장하지 않고 이 등록이 문서에 남길 변화를 계산한다."""
    from core.modules.knowledge.catalogue import documents_of_source
    from .registration import freeze_approval, materialize, validate
    value = {"mode": "preserve", "title": title, "conversion_ref": conversion_ref}
    validate(value)
    with jobs.sources._coordination_lock():
        actor = records.authorized(authorize, tenant, user_id)
        records.validate_targets(jobs, [document], ["wiki", "ontology"])
        catalog = jobs.sources._get_source_locked(source_ref["source_id"])
        source = {**source_ref, "size_bytes": catalog["versions"][-1]["size_bytes"]}
        commands.check_basis(jobs, source)
        try:
            snapshot = ReviewStore(jobs.store).query(document, domain=actor["domain"], viewpoint=actor["viewpoint"])
            current = jobs.store.read(document)
        except FileNotFoundError:
            return {"status": "new", "document": document}
        parsed = parse_document(current.content)
        if not _same_source(parsed.metadata, source):
            return {"status": "occupied", "document": document}
        if current.revision != snapshot["source_revision"]:
            raise JobConflictError("document_changed", current_revision=current.revision)
        if conversion_ref is not None:
            from core.modules.notifications.store import NotificationStore
            notifications = NotificationStore(jobs.store, actor, rulesets=jobs.rulesets)
            manifest = notifications._conversion(conversion_ref)["manifest"]
            value = freeze_approval(value, notifications.require_approval_locked(manifest, conversion_ref))
        # 저장하는 등록과 같은 함수로 본문을 만든다. 작업 번호는 이름표에만 쓰이고 비교에는 들어가지 않는다.
        draft = {"job_id": sha256(document.encode("utf-8")).hexdigest()[:32], "user_id": user_id, "actor": actor,
                 "source_ref": source, "events": [{"details": {"registration": value}}]}
        content, _ = materialize(jobs, draft, actor)
        # 사람이 직접 더한 관계는 추출한 주장과 다른 목록에 있다.
        reviewed = (sum(claim["decision"] != "unreviewed" for claim in snapshot["claims"])
                    + sum("authored_event_id" in claim for claim in snapshot["current_claims"]))
        others = [name for name in documents_of_source(jobs.store, source["source_id"]) if name != document]
        return {"status": "update", "document": document, "base_revision": current.revision,
                "edited": _edited(jobs.store, document, current.revision), "reviewed_count": reviewed,
                # 가리기 전에 저장한 본문에는 비밀번호 같은 값이 남아 있을 수 있다(D-211).
                "other_documents": others, **compare(mask_text(parsed.body), mask_text(parse_document(content).body))}
