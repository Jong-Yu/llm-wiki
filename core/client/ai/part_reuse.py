"""문서를 고친 뒤 다시 추출할 때 글이 그대로인 묶음의 결과를 다시 쓴다(D-193).

묶음은 자기 범위만 읽고 따로 추출한다(D-190). 글·맥락·검토·규약·사용자 관점·AI 설정이 같은 묶음은 문서의 다른 곳이
바뀌어도 입력이 같다. 여기서는 묶음 결과를 작업이 아닌 문서별로 보관하고, 밀린 줄 번호만 현재 판본으로 옮긴다.
옮긴 결과도 현재 원문으로 전체 검사를 다시 통과해야 쓰며, 하나라도 맞지 않으면 그 묶음은 AI가 다시 추출한다.
앞에 장이 끼어 제목의 번호와 목차만 달라진 묶음도 같은 방법으로 옮긴다(part_shift).
"""

from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from uuid import uuid4

from core.client.inputs import _local_bytes
from core.client.transport import AnalysisClientError
from core.common import numbered_sections
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.runtime.client_platform import private_directory, write_new
from . import part_links, part_shift, segmented_input
from .part_artifacts import MAX_ARTIFACT_BYTES, write_artifact

MAX_ENTRY_BYTES = 8 * 1024 * 1024
_FAILURES = (OSError, KeyError, TypeError, ValueError, AnalysisClientError)
_LINE_ITEM = r"\d{1,7}(?:\s*[~\-–—]\s*\d{1,7})?"
# "978~1002, 1011~1019행"처럼 '행'을 한 번만 적은 목록은 모두 같은 줄 번호다.
_LINES = re.compile(rf"(?<![\d.,])(?<!\d[~\-–—]){_LINE_ITEM}(?:(?:,\s+|\s*·\s*|\s+및\s+|[와과]\s+){_LINE_ITEM})*(?=\s*행)")
_COUNT_AFTER = re.compile(r"\s*행\s*(?:[×xX,]?\s*\d+\s*열|이\s*있|이다|입니다|으로\s*구성)")
_COUNT_BEFORE = re.compile(r"\b(?:총|최대|최소|약)\s*$")
_SOURCE_BEFORE = re.compile(r"(?:원문|본문)\s*$")
# AI의 안내문은 문장이나 마디의 처음에 줄 번호를 적는다. "데이터 1200행"처럼 앞말이 꾸미면 행 수일 수 있다.
_CLAUSE_BEFORE = re.compile(r"(?:^|[.,;:·(\[]|(?:하고|했고|이고|였고|하며|했으며|이며|으며|으나|지만|[와과]|및))\s*$")
_LINE_AFTER = re.compile(r"\s*행(?:은|는|의|에|과|와|부터|까지|\s*(?:및|이후|이전|끝|확인|검토|참조|[,.·)]))")
_ROWS_OF = re.compile(r"\s*행의?\s*(?:표|데이터|자료|로그|목록|기록|코드)")


def extraction_binding(adapter):
    """간소화 지침을 실제로 적용하기 전의 묶음과 구분한다."""
    if not getattr(adapter, "compact_extraction", False):
        return {}
    from .extraction_profile import configuration
    return {"extraction_profile_sha256": canonical_json_hash(configuration())}


def scope(manifest, *, document, adapter, part_characters, input_view, rules_view, components=None,
          execution_config_sha256=None):
    """결과를 바꿀 수 있는 조건. 하나라도 다르면 다른 보관함을 쓴다."""
    actor = manifest["actor"]
    # 대상의 전체 판본과 이전 기계 그래프는 빼고, 검토 원장과 묶음에 남는 판단을 비교한다(D-195).
    dependencies = [row if row["document"] != document else {"review_revision": row.get("review_revision")}
                    for row in manifest["dependency"]["documents"]]
    retained = None
    if components is not None:
        context = json.loads(components["data/context.json"])
        target = next(row for row in context["documents"] if row["document"] == document)
        review = segmented_input._reviewed_only(target.get("review") or {})
        retained = {key: review.get(key) for key in ("claims", "policies", "history", "pending_history",
            "current_pending_history", "cleanup", "authored_relations", "relation_history")}
    return {"policy": segmented_input.PART_POLICY, "part_characters": part_characters, "document": document,
            "tenant": manifest["tenant"], "ruleset_ref": manifest["ruleset_ref"],
            "ruleset_policy_revision": manifest.get("ruleset_policy_revision"),
            "context_sha256": canonical_json_hash({"selection": manifest["selection"],
                                                   "documents": dependencies, "review": retained}),
            "execution_config_sha256": execution_config_sha256, **extraction_binding(adapter),
            "actor": {key: actor.get(key) for key in ("user_id", "profile_id", "domain", "viewpoint")},
            "adapter": type(adapter).__qualname__, "requested_model": getattr(adapter, "model", None),
            "input_view": input_view, "rules_view": rules_view}


def _shape(text, copied):
    return tuple(numbered_sections.shape(text[start:end], copied=copied) for start, end in numbered_sections.split(text))


def _first_lines(source, part, coordinates):
    lines = segmented_input._line_view(source, part, coordinates)
    return {"number": lines[0]["number"], "last": lines[-1]["number"], "anchor": lines[0]["source_anchor_line"]}


def rebase(entry, *, identity, lines, shift=None):
    """줄 번호와 판본 지문만 옮긴다. 주장·근거·판정은 바꾸지 않는다.

    shift가 있으면 제목 번호와 목차가 달라진 묶음이다. 절마다 다른 줄 이동과 바뀐 번호도 함께 옮긴다."""
    payload, before = deepcopy(entry["payload"]), entry["lines"]
    moved, anchored = lines["number"] - before["number"], lines["anchor"] - before["anchor"]
    line = shift.line if shift else lambda number: number + moved
    anchor = shift.anchor if shift else lambda number: number + anchored
    if shift:
        payload["submission"] = shift.renumber(payload["submission"])
        payload["diagnostics"] = shift.renumber(payload["diagnostics"])

    def text(value):
        def replace(match):
            numbers = [int(number) for number in re.findall(r"\d+", match[0])]
            inside = [before["number"] <= number <= before["last"] for number in numbers]
            # 이 묶음의 줄을 가리키는 번호만 옮긴다. 표의 '3000행' 같은 다른 수는 그대로 둔다.
            if not any(inside):
                return match[0]
            prefix, suffix = value[:match.start()], value[match.end():]
            # 표의 크기와 행 수는 범위로 적혀 있어도 그대로 둔다.
            if _COUNT_AFTER.match(suffix) or _COUNT_BEFORE.search(prefix):
                return match[0]
            several, clause = len(numbers) > 1, _CLAUSE_BEFORE.search(prefix)
            rows = _ROWS_OF.match(suffix) and not (several and clause)
            if not all(inside) or not (_SOURCE_BEFORE.search(prefix)
                                       or not rows and (clause and re.match(r"\s*행\s+\S", suffix)
                                                        or (several or clause) and _LINE_AFTER.match(suffix))):
                raise ValueError("원문 줄 번호와 행 수를 구분할 수 없어 묶음을 다시 추출한다.")
            return re.sub(r"\d+", lambda number: str(line(int(number[0]))), match[0])
        return _LINES.sub(replace, value) if moved or shift else value

    pending = [payload["submission"]]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            if value.get("kind") == "source_anchor":
                value.update(source_revision=identity["source_revision"], start_line=anchor(value["start_line"]),
                             end_line=anchor(value["end_line"]))
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)
    report = payload["diagnostics"]
    for item in report["reviewed_ranges"]:
        item["start_line"], item["end_line"] = ((shift.bound if shift else line)(item[key]) for key in ("start_line", "end_line"))
    for item in [row["source"] for row in report["findings"] if row["source"] is not None]:
        item["start_line"], item["end_line"] = line(item["start_line"]), line(item["end_line"])
    for key in ("warnings", "omissions", "unread_ranges"):
        report[key] = [text(value) for value in report[key]]
    for row in report["findings"]:
        for key in ("reason", "recommendation", "question"):
            if isinstance(row.get(key), str):
                row[key] = text(row[key])
    payload["segment"] = dict(identity)
    return payload


def _read(directory, name):
    """쓰다가 끊긴 파일 하나 때문에 다른 묶음까지 버리지 않는다."""
    try:
        value = json.loads(_local_bytes(directory, name, MAX_ENTRY_BYTES))
        return value if type(value) is dict else None
    except _FAILURES:
        return None


def save_auxiliary(path, value):
    """다 쓴 파일만 최종 이름으로 공개하고 이미 있는 판정은 덮어쓰지 않는다."""
    temporary = path.with_name(f"{path.name}.{uuid4().hex}.tmp")
    try:
        write_artifact(temporary, value)
        if os.name == "nt":
            temporary.rename(path)  # Windows에서는 대상이 있으면 실패한다.
        else:
            os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def read_auxiliary(path, valid, *, basis_sha256=None):
    """이전 실행이 남긴 불완전한 판정만 따로 보존하고 해당 단계부터 다시 확인한다."""
    if not path.exists():
        return None
    try:
        value = json.loads(_local_bytes(path.parent, path.name, MAX_ARTIFACT_BYTES))
        digest = value["basis_sha256"]
        if (re.fullmatch(r"[0-9a-f]{64}", digest) and (basis_sha256 is None or digest == basis_sha256)
                and valid(value)):
            return value
    except (KeyError, TypeError, ValueError, RecursionError):
        pass
    except AnalysisClientError as error:
        if error.code != "input_component_limit":
            raise
    path.rename(path.with_name(f"{path.name}.{uuid4().hex}.invalid"))
    return None


def _round_binding(path, directory, source_revision, reference):
    """초안과 회차가 모두 원래 위치에 있고 같은 판본일 때만 저장 영수증과 대조할 수 있게 한다."""
    state = _read(directory, "round.json")
    if not state or state["source_revision"] != source_revision:
        raise ValueError()
    info = directory.stat()
    return {"scope_sha256": directory.parent.name, "round": directory.name, "source_revision": source_revision,
            "binding_sha256": canonical_json_hash([str(path.absolute()), str(directory), info.st_dev, info.st_ino,
                                                   state, reference])}


def _complete(directory):
    if not (directory / "complete.json").exists():
        save_auxiliary(directory / "complete.json", {})


def complete_bound(root, path, source_revision, reference):
    """재개할 때 최신 회차를 열지 않는다. 옛 초안이나 보관함 오류는 저장 결과에 영향을 주지 않는다."""
    try:
        if root is None or not path.is_file():
            return
        binding = _read(path.parent, path.name)
        if (not binding or not re.fullmatch(r"[0-9a-f]{64}", binding["scope_sha256"])
                or not re.fullmatch(r"round-[0-9]{4}", binding["round"])):
            return
        directory = Path(root).absolute() / "documents" / binding["scope_sha256"] / binding["round"]
        if directory.is_dir() and binding == _round_binding(path, directory, source_revision, reference):
            _complete(directory)
    except _FAILURES + (RecursionError,):
        pass


def complete_registration(root, job_id, result):
    """등록은 실행 폴더가 달라져도 같은 작업의 저장 요청과 영수증을 대조한다."""
    receipt = result.get("receipt") or {}
    request_id = result.get("request_id")
    if (root and result.get("job_id") == job_id and result.get("state") == "complete" and result.get("saved") is True
            and isinstance(receipt, dict) and receipt.get("stage") == "extract_ontology"
            and re.fullmatch(r"[0-9a-f]{32}", job_id) and isinstance(request_id, str)
            and re.fullmatch(r"[0-9a-f]{32}", request_id)):
        complete_bound(root, Path(root) / job_id / f"part-round-{request_id}.json", receipt.get("source_revision"),
                       [receipt.get("bundle_revision"), receipt.get("payload_hash")])


class PartStore:
    """문서별 회차 보관함. 한 회차는 한 원문 판본의 추출이며, 저장까지 끝나면 완료로 표시한다.

    - 같은 판본의 미완료 회차: 이어서 쓴다(실패 뒤 다시 시도).
    - 판본이 바뀜: 새 회차를 열고 이전 회차의 묶음을 재사용 후보로 쓴다.
    - 같은 판본이 이미 완료됨: 사용자가 결과를 새로 원한 것이므로 재사용하지 않는다.
    보관함의 문제는 추출을 막지 않고 재사용만 끈다.
    """

    def __init__(self, root, key):
        self.root, self.key = root, key
        self.round, self.entries, self.found = None, {}, None
        # 제목 번호와 목차를 뺀 모양으로 찾는 묶음. 글이 똑같은 묶음을 언제나 먼저 쓴다.
        self.shapes = {}

    def open(self, source_revision):
        try:
            documents = private_directory(private_directory(self.root) / "documents")
            base = private_directory(documents / canonical_json_hash(self.key))
            rounds = sorted(path for path in base.iterdir() if re.fullmatch(r"round-\d{4}", path.name))
            latest = rounds[-1] if rounds else None
            state = _read(latest, "round.json") if latest else None
            sealed = latest is not None and (latest / "complete.json").exists()
            if state and not sealed and state["source_revision"] == source_revision:
                self.round, bases = latest, state["bases"]
            else:
                bases = ([] if state is None or sealed and state["source_revision"] == source_revision
                         else [latest.name] if sealed else [latest.name, *state["bases"]])
                number = int(latest.name[-4:]) + 1 if latest else 0
                self.round = private_directory(base / f"round-{number:04}", exist_ok=False)
                write_new(self.round / "round.json", canonical_json_bytes(
                    {"source_revision": source_revision, "bases": bases}))
            for directory in [self.round, *(base / name for name in bases if re.fullmatch(r"round-\d{4}", name))]:
                self.found = self.found or read_auxiliary(directory / "links.json", part_links.valid_cache)
                for path in sorted(directory.glob("part-*.json")):
                    entry = _read(directory, path.name)
                    if (entry and path.name == f"part-{entry.get('sha256')}.json" and type(entry.get("characters")) is int
                            and entry.get("payload_sha256") == canonical_json_hash(entry.get("payload"))):
                        self.entries.setdefault(entry["sha256"], entry)
            for entry in self.entries.values():
                text = entry.get("text")
                if type(text) is str and sha256(text.encode("utf-8")).hexdigest() == entry["sha256"]:
                    self.shapes.setdefault(_shape(text, entry.get("copied_toc") is True), entry)
        except _FAILURES:
            self.round, self.entries, self.found, self.shapes = None, {}, None, {}
        return self

    def links(self):
        """이번 회차나 직전 회차에서 찾은 묶음 사이 연결(D-194)."""
        found = self.found
        return found if found and type(found.get("items")) is list else None

    def save_links(self, value):
        if self.round is None:
            return
        try:
            save_auxiliary(self.round / "links.json", value)
        except _FAILURES:
            pass

    def plan(self, source, *, part_characters, coordinates):
        """그대로인 묶음의 경계를 지키고 사이만 다시 나눈다. 앞쪽 수정이 뒤쪽 경계를 밀지 않게 한다."""
        whole = segmented_input.plan_parts(source, part_characters=part_characters, coordinates=coordinates)
        if not self.entries:
            return whole
        body = whole[0]["start"]
        fresh_ends = {part["end"] for part in whole}
        starts = [body] + [match.start() + 1 for match in re.finditer(r"\n## ", source) if match.start() + 1 > body]
        sizes = sorted({entry["characters"] for entry in self.entries.values()}, reverse=True)
        sections = [(body + first, body + last) for first, last in numbered_sections.split(source[body:])]
        section_at = {first: index for index, (first, _) in enumerate(sections)}
        copied = numbered_sections.copied_toc(source)
        shapes = [numbered_sections.shape(source[first:last], copied=copied) for first, last in sections]
        lengths = sorted({len(key) for key in self.shapes}, reverse=True)
        kept, at = [], body

        def match(start):
            for size in sizes:
                end = start + size
                # 새로 나눠도 필요한 경계 외에는 이어 쓴 줄을 예전 끝에서 자르지 않는다.
                if not start < end <= len(source) or (end not in fresh_ends and source[end - 1] != "\n"):
                    continue
                digest = sha256(source[start:end].encode("utf-8")).hexdigest()
                if digest in self.entries:
                    return end
            first = section_at.get(start)
            for length in lengths if first is not None else ():
                if first + length <= len(sections) and tuple(shapes[first:first + length]) in self.shapes:
                    end = sections[first + length - 1][1]
                    # 목차가 길어져 한 번에 읽을 크기를 넘으면 처음처럼 나눈다.
                    if end - start <= part_characters * 5 // 4 and segmented_input.line_count(
                            coordinates, start, end) <= segmented_input.MAX_WINDOW_LINES:
                        return end
            return None

        pending = iter(starts)
        start = next(pending, None)
        while start is not None:
            end = match(start) if start >= at else None
            if end is not None:
                kept.append((start, end))
                at = end
                # 제목이 아닌 곳에서 끝난 묶음의 바로 다음도 확인한다.
                while at < len(source) and (end := match(at)) is not None:
                    kept.append((at, end))
                    at = end
            start = next(pending, None)
        ranges, at = [], body
        for start, end in [*kept, (len(source), len(source))]:
            if at < start:
                # 앞뒤 경계 사이만 같은 규칙으로 나눈다.
                ranges += segmented_input.plan_range(source, at, start, part_characters=part_characters,
                                                     coordinates=coordinates)
            if start < end:
                ranges.append((start, end))
            at = end
        if len(ranges) > segmented_input.MAX_PARTS:
            return whole
        return [segmented_input.part_range(source, index, start, end) for index, (start, end) in enumerate(ranges)]

    def find(self, part, *, source, coordinates, identity):
        entry, shift = self.entries.get(part["sha256"]), None
        try:
            lines = _first_lines(source, part, coordinates)
            if entry is None:
                text = source[part["start"]:part["end"]]
                entry = self.shapes.get(_shape(text, numbered_sections.copied_toc(source)))
                if entry is None:
                    return None
                shift = part_shift.Shift(entry["text"], text, before_lines=entry["lines"], after_lines=lines)
            return {"payload": rebase(entry, identity=identity, lines=lines, shift=shift),
                    "execution": entry["execution"]}
        except _FAILURES:
            return None

    def save(self, part, *, source, coordinates, payload, execution):
        if self.round is None:
            return
        try:
            write_new(self.round / f"part-{part['sha256']}.json", canonical_json_bytes({
                "sha256": part["sha256"], "characters": part["end"] - part["start"],
                "text": source[part["start"]:part["end"]], "copied_toc": numbered_sections.copied_toc(source),
                "lines": _first_lines(source, part, coordinates), "payload": payload,
                "payload_sha256": canonical_json_hash(payload), "execution": execution}))
        except _FAILURES:
            pass  # 이미 있거나 보관할 수 없다. 이번 추출 결과에는 영향이 없다.

    def bind(self, path, source_revision, reference):
        """서버에 보내기 전에 이 초안을 만든 문서별 회차를 고정한다."""
        if self.round is None:
            return
        try:
            save_auxiliary(path, _round_binding(path, self.round, source_revision, reference))
        except _FAILURES + (RecursionError,):
            pass

    def complete(self):
        """서버 저장을 확인한 뒤에만 부른다. 그 전에 실패하면 다음 실행이 이 회차를 이어 쓴다."""
        if self.round is None:
            return
        try:
            _complete(self.round)
        except _FAILURES:
            pass
