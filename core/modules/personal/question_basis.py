"""질문의 전체 근거는 불변 보관하고 개인 대화에는 작은 판본 참조를 남긴다."""

from copy import deepcopy
from hashlib import sha256
import json
import os
import re
from uuid import uuid4

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.knowledge_pack import pack_knowledge, unpack_knowledge
from core.modules.analysis_inputs import files as immutable_files
from core.modules.analysis_inputs.contracts import InputCorruptError, InputLimitError
from core.modules.documents.metadata import parse_document, DocumentMetadataError
from core.modules.knowledge.contracts import MAX_QUESTION_DOCUMENTS
from core.modules.sources import files
from core.modules.sources.contracts import SourceCorruptError, SourceLimitError
from .freshness import file_state
from .store import PersonalStore, PersonalCorruptError, PersonalLimitError


REFERENCE_KIND = "question_basis_ref_v1"
# 반복 항목을 한 번만 담은 저장 크기의 한도다. 질문 준비 한도(64 MiB)에 목록과 웹 자료의 여유를 더했다.
MAX_BASIS_BYTES = 72 * 1024 * 1024
MAX_REFERENCE_BYTES = 256 * 1024
_PART_CHARACTERS = 128 * 1024
_MAX_PART_BYTES = 512 * 1024
_MAX_LINES = MAX_QUESTION_DOCUMENTS + 1  # 문서를 뺀 근거 한 줄과 문서마다 한 줄
_PENDING = ".pending-"
_MAX_MANIFEST_BYTES = 1024 * 1024
_MAX_STORED_BYTES = MAX_BASIS_BYTES + _MAX_MANIFEST_BYTES
_HEX = re.compile(r"[0-9a-f]{64}")
_BINDING_FIELDS = ("tenant", "user_id", "profile_id", "domain", "viewpoint")
_IDENTITY_FIELDS = ("tenant", "user_id", "profile_id")


def is_basis_reference(value):
    """보관 참조인지 판별하며 원본 question_context를 참조로 오해하지 않는다."""
    return type(value) is dict and value.get("kind") == REFERENCE_KIND


def _basis(value):
    """정규 JSON 지문과 작은 목록을 만들 수 있는 전체 근거 형태를 확인한다."""
    if (type(value) is not dict or value.get("kind") != "question_context"
            or type(value.get("scope")) is not dict
            or type(value["scope"].get("profile")) is not dict
            or type(value.get("documents")) is not list or len(value["documents"]) > MAX_QUESTION_DOCUMENTS
            or type(value.get("originals")) is not list or len(value["originals"]) > 4
            or type(value.get("snapshot_revision")) is not str
            or not _HEX.fullmatch(value["snapshot_revision"])):
        raise PersonalCorruptError("The complete question basis is invalid")
    if canonical_json_hash({key: item for key, item in value.items() if key != "snapshot_revision"}) != value["snapshot_revision"]:
        raise PersonalCorruptError("The question basis snapshot fingerprint is invalid")
    return value


def _stored_lines(basis):
    """첫 줄은 문서를 뺀 근거, 다음 줄부터 문서 하나씩이다. 문서마다 줄을 나눠 다른 질문과 같은 조각을 함께 쓴다."""
    rows = [{**row, "knowledge": pack_knowledge(row["knowledge"])} for row in basis["documents"]]
    return [canonical_json_bytes(value).decode("utf-8")
            for value in ({key: value for key, value in basis.items() if key != "documents"}, *rows)]


def _json(text):
    return json.loads(text, object_pairs_hook=files._object, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))


def _restored(text):
    """판본 3의 줄을 원래 근거로 되돌린다. 값이 같은지는 호출자가 지문으로 확인한다."""
    if not text.endswith("\n"):
        raise PersonalCorruptError("The packed question basis is incomplete")
    head, *rows = text[:-1].split("\n")
    return {**_json(head), "documents": [{**row, "knowledge": unpack_knowledge(row["knowledge"])} for row in map(_json, rows)]}


def _title(document):
    """제목은 조회 안내에만 쓰며 원래 본문을 수정하거나 자르지 않는다."""
    try:
        parsed = parse_document(document["content"])
        title = parsed.metadata.get("title")
        if title:
            return title
        heading = next((line.lstrip("# ").strip() for line in parsed.body.splitlines()
                        if line.startswith("#") and line.lstrip("# ").strip()), None)
        return (heading or document["document"])[:200]
    except DocumentMetadataError:
        return document["document"]


def _line_count(content):
    """원문 좌표와 같이 CR/LF만 줄 경계로 센다. Unicode 구분자는 본문 그대로다."""
    return len(re.findall(r"\r\n|\r|\n", content)) + (1 if content and not content.endswith(("\r", "\n")) else 0)


def describe_basis(full_basis):
    """저장/AI 호출 없이 범위·준비 상태와 자료별 작은 안내만 만든다."""
    return _describe(_basis(full_basis))


def _describe(basis):
    """_basis를 통과한 근거의 안내를 만든다. 큰 근거의 지문을 다시 계산하지 않는다."""
    try:
        documents = []
        for index, row in enumerate(basis["documents"], 1):
            knowledge = row["knowledge"]
            documents.append({"id": f"d{index}", "document": row["document"],
                "title": _title(row), "source_revision": row["source_revision"],
                "state_revision": knowledge["state_revision"], "graph_revision": knowledge["graph_revision"],
                "history_revision": knowledge["history_revision"], "status": knowledge["status"],
                "line_count": _line_count(row["content"])})
        originals = [{"id": f"o{index}", "source_ref": deepcopy(row["source_ref"]),
            "title": row["manifest"]["title"], "line_count": _line_count(row["content"]),
            "reported_conversion": "conversion" in row}
            for index, row in enumerate(basis["originals"], 1)]
        result = {key: deepcopy(basis[key]) for key in (
            "snapshot_revision", "scope", "can_prepare", "complete", "truncated", "skipped")}
        result.update(documents=documents, originals=originals)
        if "retrieval" in basis:
            result["retrieval"] = {k: deepcopy(v) for k, v in basis["retrieval"].items()
                                   if k != "selected_documents"}
        if "web" in basis:
            web = basis["web"]
            result["web"] = {**{key: deepcopy(web[key]) for key in ("query", "status", "warnings")},
                "sources": [{"id": f"w{index}", **{key: row[key] for key in (
                    "url", "title", "content_sha256", "retrieved_at")},
                    "line_count": _line_count(row["content"])}
                    for index, row in enumerate(web["sources"], 1)]}
        if len(canonical_json_bytes(result)) > MAX_REFERENCE_BYTES:
            raise PersonalLimitError("The question basis reference exceeds its byte limit")
        return result
    except (KeyError, TypeError, AttributeError) as error:
        raise PersonalCorruptError("The question basis material metadata is invalid") from error


def _mapped(error, target, message):
    """정리 실패 부가정보는 원래 실패와 구별한 채 보존한다."""
    result = target(message)
    if getattr(error, "cleanup_failures", None):
        result.cleanup_failures = deepcopy(error.cleanup_failures)
    return result


class QuestionBasisStore:
    """사용자·tenant·관점에 결합한 원래 전체 근거를 정확히 복원한다."""

    def __init__(self, scope):
        self.scope, self.store = scope, scope.store
        self.personal = PersonalStore(scope)
        self.binding = {key: getattr(scope, key, None) for key in _BINDING_FIELDS}
        # 같은 관점 이름의 정의가 바뀌어도 소유자의 과거 근거는 읽을 수 있어야 한다.
        # 현재 적용 가능 여부는 호출자가 observe_basis로 별도 확인한다.
        self.identity = {key: self.binding[key] for key in _IDENTITY_FIELDS}
        self.root = self.personal.root / "question-bases" / canonical_json_hash(self.identity)
        # 같은 문서로 물으면 근거의 대부분이 같다. 새 묶음은 조각을 내용 지문으로 한 번만 둔다.
        self.parts_root = self.personal.root / "question-basis-parts" / canonical_json_hash(self.identity)

    def _path(self, basis_id):
        if type(basis_id) is not str or not _HEX.fullmatch(basis_id):
            raise PersonalCorruptError("A question basis ID must be a complete fingerprint")
        return files.checked(self.store, self.root / basis_id)

    def _bound(self, basis, *, historical=False):
        profile = basis["scope"]["profile"]
        fields = _IDENTITY_FIELDS if historical else _BINDING_FIELDS
        if any(profile.get(key) != self.binding[key] for key in fields):
            raise PersonalCorruptError("The question basis belongs to another user or scope")

    def _reference(self, basis, basis_id, *, historical=False):
        """basis_id는 근거의 정규 JSON 바이트 전체에서 계산한 지문이다."""
        self._bound(basis, historical=historical)
        reference = {"kind": REFERENCE_KIND, "basis_id": basis_id, **_describe(basis)}
        if len(canonical_json_bytes(reference)) > MAX_REFERENCE_BYTES:
            raise PersonalLimitError("The question basis reference exceeds its byte limit")
        return reference

    def _manifest(self, path):
        """판본 1은 묶음 안의 구성 파일, 판본 2·3은 함께 쓰는 조각의 지문 목록을 가진다. 판본 3은 반복 항목을 한 번만 담는다."""
        value = files.read_json(self.store, path / "manifest.json")
        version = value.get("schema_version")
        fields = {"schema_version", "kind", "basis_id", "snapshot_revision", "binding",
                  "raw_size_bytes", "reference_revision", "components"}
        if (type(version) is not int or version not in (1, 2, 3)
                or set(value) != (fields | {"parts"} if version >= 2 else fields)
                or value["kind"] != REFERENCE_KIND
                or type(value["binding"]) is not dict or set(value["binding"]) != set(_BINDING_FIELDS)
                or any(value["binding"].get(key) != self.identity[key] for key in _IDENTITY_FIELDS)
                or value["basis_id"] != path.name
                or type(value["snapshot_revision"]) is not str or not _HEX.fullmatch(value["snapshot_revision"])
                or type(value["reference_revision"]) is not str or not _HEX.fullmatch(value["reference_revision"])
                or type(value["raw_size_bytes"]) is not int
                or not 0 < value["raw_size_bytes"] <= MAX_BASIS_BYTES
                or type(value["components"]) is not dict):
            raise PersonalCorruptError("The immutable question basis manifest is invalid")
        if version >= 2:
            if value["components"] or type(value["parts"]) is not list:
                raise PersonalCorruptError("The immutable question basis manifest is invalid")
            rows = value["parts"]
        else:
            rows = []
            for index, (name, descriptor) in enumerate(value["components"].items()):
                if (name != f"part-{index:04d}" or type(descriptor) is not dict
                        or set(descriptor) != {"file", "sha256", "size_bytes"}
                        or descriptor["file"] != f"component-{index}.txt"):
                    raise PersonalCorruptError("A question basis component descriptor is invalid")
                rows.append({key: descriptor[key] for key in ("sha256", "size_bytes")})
        if not 1 <= len(rows) <= MAX_BASIS_BYTES // _PART_CHARACTERS + _MAX_LINES:
            raise PersonalCorruptError("The immutable question basis manifest is invalid")
        for row in rows:
            if (type(row) is not dict or set(row) != {"sha256", "size_bytes"}
                    or type(row["sha256"]) is not str or not _HEX.fullmatch(row["sha256"])
                    or type(row["size_bytes"]) is not int or not 0 < row["size_bytes"] <= _MAX_PART_BYTES):
                raise PersonalCorruptError("A question basis component descriptor is invalid")
        return value

    def _read_part(self, row):
        """함께 쓰는 조각을 읽고 설명서의 크기와 지문을 다시 맞춘다. 손상된 조각은 고치지 않는다."""
        path = files.checked(self.store, self.parts_root / f"{row['sha256']}.txt")
        self._check_part_size(path)
        text = immutable_files.read_text(self.store, path, maximum=_MAX_PART_BYTES)
        raw = text.encode("utf-8")
        if len(raw) != row["size_bytes"] or sha256(raw).hexdigest() != row["sha256"]:
            raise PersonalCorruptError("A shared question basis part changed")
        return text

    def _write_part(self, digest, text):
        """완성한 조각만 지문 이름으로 공개한다. 공개한 조각은 교체하거나 지우지 않는다."""
        destination = files.checked(self.store, self.parts_root / f"{digest}.txt")
        pending = self.parts_root / (_PENDING + uuid4().hex)
        primary = None
        try:
            immutable_files.write_text(self.store, pending, text)
            os.rename(pending, destination)
        except BaseException as error:
            primary = error
            raise
        finally:
            try:
                pending.unlink(missing_ok=True)
            except OSError as error:
                if primary is None:
                    raise
                primary.cleanup_failures = [*getattr(primary, "cleanup_failures", []), {
                    "path": pending.relative_to(self.store.data_dir).as_posix(),
                    "error_type": type(error).__name__, "errno": error.errno}]

    def _check_part_size(self, path):
        """각 구성 파일의 실제 크기도 읽기 전에 확인한다."""
        with files.open_regular(self.store, path) as stream:
            size = os.fstat(stream.fileno()).st_size
        if size > _MAX_PART_BYTES:
            raise PersonalCorruptError("An immutable question basis file exceeds its size limit")

    def freeze(self, full_basis):
        """전체 준비 완료 근거를 한 번 공개한다. 기존 묶음과 사용자 자료는 덮어쓰지 않는다."""
        reference, publish_locked = self.prepare_freeze(full_basis)
        try:
            with self.personal._coordination(create=True):
                publish_locked()
        except SourceCorruptError as error:
            raise _mapped(error, PersonalCorruptError, "The immutable question basis could not be stored") from error
        return reference

    def prepare_freeze(self, full_basis):
        """참조와 조각을 메모리에 준비한다. 공개 함수는 개인 조정 잠금 안에서만 호출한다."""
        basis = _basis(deepcopy(full_basis))
        if basis.get("can_prepare") is not True or basis.get("complete") is not True or basis.get("truncated") or basis.get("skipped"):
            raise ValueError("Only a complete ready question basis can be frozen")
        reference = self._reference(basis, canonical_json_hash(basis))
        lines = _stored_lines(basis)
        texts = [line[start:start + _PART_CHARACTERS] for line in lines for start in range(0, len(line), _PART_CHARACTERS)]
        parts = [{"sha256": sha256(part).hexdigest(), "size_bytes": len(part)}
                 for part in (value.encode("utf-8") for value in texts)]
        size = sum(part["size_bytes"] for part in parts)
        if size > MAX_BASIS_BYTES:
            raise PersonalLimitError("The complete question basis exceeds its byte limit")
        manifest = {"schema_version": 3, "kind": REFERENCE_KIND, "basis_id": reference["basis_id"],
            "snapshot_revision": basis["snapshot_revision"], "binding": self.binding,
            "raw_size_bytes": size, "reference_revision": canonical_json_hash(reference),
            "components": {}, "parts": parts}
        manifest_size = len(canonical_json_bytes(manifest))
        if manifest_size > _MAX_MANIFEST_BYTES:
            raise PersonalLimitError("The question basis manifest exceeds its byte limit")

        def publish_locked():
            try:
                destination = self._path(reference["basis_id"])
                if destination.exists():
                    if self.load(reference) != basis:
                        raise PersonalCorruptError("The existing immutable question basis differs")
                    return
                files.mkdir(self.store, self.parts_root)
                # 조각을 모두 공개한 뒤 설명서를 공개한다. 중간에 멈춰도 읽을 수 없는 묶음은 생기지 않는다.
                # 이미 있는 조각은 내용이 그대로인지 확인하고 함께 쓴다.
                for row, value in zip(parts, texts):
                    if files.checked(self.store, self.parts_root / f"{row['sha256']}.txt").exists():
                        self._read_part(row)
                    else:
                        self._write_part(row["sha256"], value)
                immutable_files.publish(self.store, destination, manifest, {}, maximum=_MAX_STORED_BYTES)
            except (InputLimitError, SourceLimitError) as error:
                raise _mapped(error, PersonalLimitError, "The question basis storage limit was reached") from error
            except (InputCorruptError, SourceCorruptError) as error:
                raise _mapped(error, PersonalCorruptError, "The immutable question basis could not be stored") from error

        return reference, publish_locked

    def file_states(self, reference):
        """보관한 근거를 이루는 파일의 상태. 내용은 설명서만 읽는다."""
        path = self._path(reference.get("basis_id"))
        try:
            manifest = self._manifest(path)
            members = [path / "manifest.json", *(path / row["file"] for row in manifest["components"].values()),
                       *(self.parts_root / f"{row['sha256']}.txt" for row in manifest.get("parts", []))]
            return tuple(file_state(self.store, member) for member in members)
        except (SourceCorruptError, FileNotFoundError, ValueError) as error:
            if isinstance(error, PersonalCorruptError):
                raise
            raise _mapped(error, PersonalCorruptError, "The immutable question basis is incomplete or corrupt") from error

    def load(self, reference):
        """불변 공개 경로를 읽어 원래 근거를 복원한다. 부모 조정 잠금 안에서도 중첩 잠금을 잡지 않는다."""
        if not is_basis_reference(reference) or len(canonical_json_bytes(reference)) > MAX_REFERENCE_BYTES:
            raise PersonalCorruptError("Select a bounded immutable question basis reference")
        path = self._path(reference.get("basis_id"))
        try:
            manifest = self._manifest(path)
        except SourceCorruptError as error:
            raise PersonalCorruptError("The immutable question basis manifest is invalid") from error
        try:
            if canonical_json_hash(reference) != manifest["reference_revision"]:
                raise PersonalCorruptError("The question basis reference changed")
            for descriptor in manifest["components"].values():
                self._check_part_size(path / descriptor["file"])
            for row in manifest.get("parts", []):
                self._check_part_size(self.parts_root / f"{row['sha256']}.txt")
            actual, _, parts = immutable_files.load(self.store, path,
                expected_revision=canonical_json_hash(manifest), maximum=_MAX_STORED_BYTES)
            if actual != manifest:
                raise PersonalCorruptError("The question basis manifest changed while reading")
            texts = [self._read_part(row) for row in manifest["parts"]] if "parts" in manifest else parts.values()
            text = "".join(texts)
            if len(text.encode("utf-8")) != manifest["raw_size_bytes"]:
                raise PersonalCorruptError("The complete question basis fingerprint changed")
            basis = _restored(text) if manifest["schema_version"] == 3 else _json(text)
            # 판본 3의 basis_id도 풀어 낸 원래 근거의 지문이다. 아래에서 그 지문까지 다시 맞춘다.
            raw = canonical_json_bytes(basis)
            if (manifest["schema_version"] != 3 and raw != text.encode("utf-8")
                    or self._reference(_basis(basis), sha256(raw).hexdigest(), historical=True) != reference
                    or manifest["binding"] != {key: basis["scope"]["profile"].get(key) for key in _BINDING_FIELDS}):
                raise PersonalCorruptError("The original question basis metadata changed")
            return basis
        except (InputCorruptError, InputLimitError, SourceCorruptError, FileNotFoundError,
                ValueError, TypeError, KeyError, UnicodeError, RecursionError) as error:
            if isinstance(error, PersonalCorruptError):
                raise
            raise _mapped(error, PersonalCorruptError, "The immutable question basis is incomplete or corrupt") from error
