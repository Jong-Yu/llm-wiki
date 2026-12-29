"""기본 등록: 기존 원본/변환 참조로 보존형 Markdown 한 개를 만든다.

독립 계획이나 파생 TXT 원본을 만들지 않는다. 변환 보고는 인용 위치와
미독/경고를 보존하며 실제 저장 판본은 결과 영수증이 확인된 뒤 연결한다.
"""
from hashlib import sha256
import re

from core.common.storage_layout import source_version_root
from core.modules.sources import files, queries
from .contracts import JobValidationError, JobCorruptError, identifier, revision


def registration(job):
    value = job["events"][0]["details"].get("registration")
    if value is not None:
        validate(value, approved=True)
    return value


def _validate_base(value, *, approved):
    """이어 쓸 문서의 기준 판본. 문서의 이름표는 서버가 접수할 때만 채운다."""
    from core.modules.documents.metadata import validate_metadata
    if type(value) is not dict or set(value) != ({"revision", "metadata"} if approved else {"revision"}):
        raise JobValidationError("A document update needs the exact current revision.")
    revision(value["revision"])
    if approved:
        validate_metadata({"schema_version": 1, **value["metadata"]}, stored=True)


def validate(value, *, approved=False):
    fields = {"mode", "title", "conversion_ref"}
    extra = {"approved_corrections", "approval_ref"}
    if type(value) is dict and "base" in value:
        _validate_base(value["base"], approved=approved)
        fields = fields | {"base"}
    if (type(value) is not dict or (set(value) != fields and not (approved and set(value) == fields | extra))
            or value["mode"] != "preserve" or type(value["title"]) is not str
            or not value["title"].strip() or len(value["title"]) > 200):
        raise JobValidationError("A preservation registration needs a bounded title.")
    ref = value["conversion_ref"]
    if ref is not None:
        if type(ref) is not dict or set(ref) != {"conversion_id", "conversion_revision"}:
            raise JobValidationError("A complete conversion reference is required.")
        identifier(ref["conversion_id"]); revision(ref["conversion_revision"])
    if 'approved_corrections' in value:
        from core.modules.analysis_plans.corrections import validate_reference, target, target_key
        fixed = value['approved_corrections']
        approval = value['approval_ref']
        if (ref is None or type(fixed) is not list or not fixed or len(fixed) > 10101
                or type(approval) is not dict or set(approval) != {'workflow_id', 'request_id', 'approval_revision'}):
            raise JobValidationError('A fixed page correction needs its server approval reference.')
        identifier(approval['workflow_id']); identifier(approval['request_id']); revision(approval['approval_revision'])
        if approval['workflow_id'] != ref['conversion_id']:
            raise JobValidationError('The approved correction belongs to a different workflow.')
        pages, identifiers = set(), set()
        for item in fixed:
            if type(item) is not dict or set(item) != set(target(item)) | {'correction_ref'}:
                raise JobValidationError('An approved correction needs its exact content target.')
            validate_reference(item['correction_ref'])
            key = target_key(item)
            if key in pages or item['correction_ref']['correction_id'] in identifiers:
                raise JobValidationError('Approved corrections must identify distinct pages and records.')
            pages.add(key); identifiers.add(item['correction_ref']['correction_id'])


def freeze_approval(value, workflow):
    """서버가 확인한 승인 참조만 최초 접수 사건에 고정한다. 외부 요청은 이를 받지 않는다."""
    from core.common.json_codec import canonical_json_hash
    from core.modules.analysis_plans.corrections import target
    if workflow is None:
        return value
    approval = workflow['approval']
    corrections = [dict(**target(page), correction_ref=dict(page['correction_ref']))
                   for page in approval['pages'] if page.get('correction_ref')]
    if not corrections:
        return value
    fixed = dict(value, approved_corrections=corrections, approval_ref=dict(
        workflow_id=workflow['workflow_id'], request_id=approval['request_id'],
        approval_revision=canonical_json_hash(approval)))
    validate(fixed, approved=True)
    return fixed


def original_path(sources, source_id, source_version):
    """기존/새 판본 둘 중 하나만 읽는다. 겹치는 자료는 자동 선택하지 않는다."""
    new = source_version_root(sources.store.data_dir, source_id, source_version)
    old = sources.sources_dir / source_id / source_version
    if files.checked(sources.store, new).exists():
        if files.checked(sources.store, old).exists():
            raise JobCorruptError("Both legacy and current source versions exist.")
        return new / "original"
    return old / "original"


def create(jobs, *, tenant, user_id, request_id, source_ref, document, title, authorize, conversion_ref=None,
           base_revision=None):
    if type(source_ref) is not dict or set(source_ref) != {
            "source_id", "source_version", "source_sha256", "registration_revision"}:
        raise JobValidationError("A complete original source reference is required.")
    return jobs.create(tenant=tenant, user_id=user_id, request_id=request_id,
        source_id=source_ref["source_id"], source_version=source_ref["source_version"],
        source_sha256=source_ref["source_sha256"], expected_registration_revision=source_ref["registration_revision"],
        targets=[document], outputs=["wiki", "ontology"], authorize=authorize,
        registration={"mode": "preserve", "title": title, "conversion_ref": conversion_ref,
                      **({"base": {"revision": base_revision}} if base_revision is not None else {})})


# 위키 정리본 v3(D-200)은 wiki_render가 단위별로 조립한다. 아래 v2는 v3 전에 접수한 작업을 같은 바이트로
# 복원할 때만 쓴다. 고정 입력과 저장 영수증이 그 본문의 지문을 가리키므로 고치지 않는다.
#
# 위키 정리본 v2: PPTX 변환의 원자료 줄(도형 번호·좌표·종류, 연결선 참조, 표시 여부를 모르는 공통 문자)을
# 빼고 슬라이드 제목·글·표·발표자 노트와 변환 단계가 만든 '도식 관계'·'포함 관계' 문장만 남긴다.
# 원래 변환 보고와 사용자 보정은 따로 보관되므로 지운 줄은 그쪽에서 다시 볼 수 있다(D-188).
WIKI_CLEANUP_VERSION = 6
MAX_LISTED_UNITS = 1000
_RAW_LINE = re.compile(
    r"원본 좌표·변환 \(좌표는 EMU, rot·flip은 원본 속성값, 슬라이드 또는 상위 그룹 기준\): [^\n]*"
    r"|도형 종류: (?:prst=\"[A-Za-z0-9]*\")?"
    r"|### (?:도형|그림|그래픽): (?:id=\"[^\"\n]*\"(?:, name=\"[^\n]*\")?(?:, descr=\"[^\n]*\")?)?"
    r"|### 그룹 (?:시작|끝)(?:: [^\n]*)?"
    r"|연결선 (?:시작|끝) 도형 참조: [^\n]*"
    r"|선 끝 장식 (?:headEnd|tailEnd): [^\n]*")
_RAW_SECTION = re.compile(r"### 연결선(?:: [^\n]*)?|### [^\n]* 공통 문자 \(표시 여부 미검증\)")
_RELATION_DETAIL = re.compile(r" · (?:선 모양 [A-Za-z]+|연결선 id=[^ ]+)")


def wiki_body_v2(body):
    """변환 본문을 사람이 읽기 좋은 위키 본문으로 정리한다. 글과 관계 문장은 고치지 않는다."""
    # 지운 줄 자리에 남는 빈 줄만 하나로 줄인다. 원문 자체의 연속 빈 줄(빈 셀 등)은 그대로 둔다.
    lines, removed, skipping, gap = [], 0, False, False
    for line in body.split("\n"):
        if line.startswith("## ") or line.startswith("### "):
            skipping = bool(_RAW_SECTION.fullmatch(line))
        if skipping or _RAW_LINE.fullmatch(line):
            removed += 1
            gap = True
            continue
        if not line:
            if gap and lines and not lines[-1]:
                continue
        else:
            gap = False
            if line.startswith("- ") and "[id=" in line:
                line = _RELATION_DETAIL.sub("", line)
        lines.append(line)
    cleaned = "\n".join(lines)
    return cleaned, {"version": 2, "removed_lines": removed,
                     "original_characters": len(body), "characters": len(cleaned),
                     "original_body_sha256": sha256(body.encode()).hexdigest()}


def wiki_body(units, parts, *, method, warnings=(), corrected=(), recovered=(), version=WIKI_CLEANUP_VERSION):
    """변환 단위를 읽기 좋은 위키 본문으로 조립한다. 원래 변환 보고와 사용자 보정은 바꾸지 않는다."""
    from .wiki_render import render
    original = "\n\n".join(parts[unit["unit_id"]] for unit in units)
    body = render(units, parts, method=method, warnings=warnings, corrected=corrected, recovered=recovered, version=version)
    return body, {"version": version, "original_characters": len(original), "characters": len(body),
                  "original_body_sha256": sha256(original.encode()).hexdigest()}


def _cleanup_version(jobs, job):
    """이미 접수한 작업은 접수할 때 쓴 정리 판본으로, 새 작업은 현재 판본으로 만든다."""
    from core.common.storage_layout import analysis_job_root
    from . import records
    # 고정 입력을 복원하는 호출자는 작업 위치를 아직 조회하지 않았으므로 소유자 폴더도 확인한다.
    # 고정 입력의 작업 참조에는 최상위 user_id가 없으므로 접수한 사용자를 쓴다.
    owner = job.get("user_id") or job["actor"]["user_id"]
    paths = (jobs.job_root(job["job_id"]), analysis_job_root(jobs.store.data_dir, owner, job["job_id"]))
    path = next((root / "conversion.json" for root in paths if (root / "conversion.json").exists()), None)
    if path is None:
        return WIKI_CLEANUP_VERSION
    # 정리 기록이 없거나 1판인 이전 작업은 지금까지처럼 2판으로 복원한다.
    version = records.read(jobs, path).get("wiki_cleanup", {}).get("version", 2)
    if version == 1:
        version = 2
    if version not in {2, 3, 4, 5, WIKI_CLEANUP_VERSION}:
        raise JobCorruptError("The registration used an unsupported wiki text version.")
    return version


def materialize(jobs, job, actor, *, historical=False):
    """호출자가 조정 잠금을 보유한다. 고정 원본/변환을 읽되 사본을 저장하지 않는다."""
    from core.modules.documents.metadata import render_document
    value = registration(job)
    if value is None:
        raise JobValidationError("The job is not a preservation registration.")
    source = job["source_ref"]
    reference = {key: source[key] for key in ("source_id", "source_version", "source_sha256", "registration_revision")}
    # 이미 공개한 입력의 고정 판본만 휴지통에서도 복원한다.
    catalog = queries.get_source_locked(jobs.sources, source["source_id"], include_deleted=historical)
    original = next(item for item in catalog["versions"] if item["source_version"] == source["source_version"])
    if value["conversion_ref"] is None:
        if original["format"] not in {"txt", "md"}:
            raise JobValidationError("A binary original needs its immutable conversion reference.")
        with files.verify_original(jobs.store, original_path(jobs.sources, source["source_id"], source["source_version"]), original) as stream:
            body = stream.read().decode("utf-8")
        report = {"method": "verbatim", "complete": True, "unread_ranges": [], "warnings": [],
            "coverage": "whole_original", "original_coverage": "byte_verified",
            "units": [{"unit_id": "original", "location": {"kind": "whole"}}]}
    else:
        from core.modules.analysis_plans.store import PlanStore
        ref = value["conversion_ref"]
        plans = PlanStore(jobs.store, actor)
        manifest, _, parts = plans._load_locked("conversions", ref["conversion_id"], ref["conversion_revision"])
        if manifest["source_ref"] != reference:
            raise JobValidationError("The conversion belongs to a different original version.")
        corrected, raw_parts = [], parts
        units = manifest['units']
        if value.get('approved_corrections'):
            from core.modules.analysis_plans import corrections
            raw_report = dict(manifest=manifest, components=parts)
            index = corrections.UnitIndex(raw_report)
            corrected = [corrections.load(plans, item['correction_ref'],
                workflow_id=value['approval_ref']['workflow_id'], source_ref=reference, conversion_ref=ref,
                selected_target=corrections.target(item), report=raw_report, index=index)
                for item in value['approved_corrections']]
            units, parts = corrections.effective_units(raw_report, corrected)
        report = {key: manifest[key] for key in ("method", "complete", "unread_ranges", "warnings",
                    "coverage", "original_coverage", "units")}
        if corrected:
            report['approved_corrections'] = [dict(**corrections.target(item), **{key: item[key] for key in
                ('correction_ref', 'method', 'warnings', 'created_at', 'request_id')}) for item in corrected]
            report['approval_ref'] = value['approval_ref']
            report['effective_units'] = units
            report['user_input_resolution'] = corrections.resolution(raw_report, corrected)
        version = _cleanup_version(jobs, job)
        if version == 2:
            body, report['wiki_cleanup'] = wiki_body_v2("\n\n".join(parts[unit["unit_id"]] for unit in units))
        else:
            changed = {unit["unit_id"] for unit in units if raw_parts.get(unit["unit_id"]) != parts[unit["unit_id"]]}
            recovered = set()
            if version >= 6:
                # 원문과 같은 글도 승인된 보정이다. 그림 문자 자동 복구만 변환기의 도형 형식을 유지한다.
                for item in corrected:
                    if "unit_id" not in item:
                        continue
                    changed.add(item["unit_id"])
                    if item["method"] == "ocr" and any(
                            note == "ai_image_recovery_candidate_manual_review_required"
                            or note.startswith("ai_image_recovery_candidate_v1;") for note in item["warnings"]):
                        recovered.add(item["unit_id"])
            body, report['wiki_cleanup'] = wiki_body(units, parts, method=manifest["method"],
                warnings=manifest["warnings"], corrected=changed, recovered=recovered, version=version)
        if version >= 4:
            # 칸·문단마다 한 줄씩인 위치 목록은 불변 변환 보고에 그대로 있다. 작업 기록과 AI 입력에는 개수만 둔다.
            # 엑셀·긴 워드에서는 이 목록이 본문의 몇 배가 되어 기록 상한을 넘거나 AI 입력을 낭비한다.
            report["unit_count"] = len(report.pop("units"))
            if len(report.get("effective_units", ())) > MAX_LISTED_UNITS:
                report["effective_unit_count"] = len(report.pop("effective_units"))
    # 이어 쓰는 문서는 사람이 붙인 제목·태그·설명과 문서 번호를 그대로 두고 본문과 원본 판본만 바꾼다.
    kept = value["base"]["metadata"] if "base" in value else {"title": value["title"], "document_id": job["job_id"]}
    content = render_document(body, **kept, source={"id": source["source_id"], "version": source["source_version"]})
    return content, {"schema_version": 1, "mode": "preserve", "source_ref": reference,
        "conversion_ref": value["conversion_ref"], "author": "AI", "actor": job["actor"],
        "semantic_validation": "not_run", "body_sha256": sha256(body.encode()).hexdigest(),
        "planned_document_revision": sha256(content.encode()).hexdigest(), "first_markdown": None, **report}


def confirm(jobs, job, receipt):
    """저장 함수의 성공 증거에서만 최초 MD 판본을 연결한다. 본문을 다시 저장하지 않는다."""
    from . import records
    value = registration(job)
    path = jobs.job_root(job["job_id"]) / "conversion.json"
    report = records.read(jobs, path)
    reference = {"document": receipt["document"], "revision": receipt["source_revision"],
                 "body_revision": report["body_sha256"],
                 "document_id": value["base"]["metadata"]["document_id"] if "base" in value else job["job_id"]}
    if report["first_markdown"] is not None and report["first_markdown"] != reference:
        raise JobCorruptError("The first converted Markdown must not be replaced.")
    if report["planned_document_revision"] != reference["revision"]:
        raise JobCorruptError("The saved Markdown differs from the preservation input.")
    if report["first_markdown"] is None:
        jobs._write(path, {**report, "first_markdown": reference})
