"""화면 목록 캡처용 합성 자료를 새 격리 서버에만 만든다.

실행기가 만든 `/private/tmp/wiki-screen-catalog-*/server`만 허용하며, 모든 위키 쓰기는 WikiStore.save()와
기존 저장소 API(온톨로지·검토·휴지통)를 거친다. 사용자 계정의 소속은 이 임시 정책에만 부여한다.
"""

import json
import sys
from pathlib import Path

from core.api.dependencies import access_value
from core.common.access import author_dict
from core.modules.access.auth import AuthService
from core.modules.access.policy import AccessPolicy
from core.modules.documents import trash
from core.modules.documents.metadata import parse_document, render_document
from core.modules.documents.store import WikiStore
from core.modules.ontology.store import OntologyStore
from core.modules.reviews.store import ReviewStore
from core.modules.templates.store import TemplateStore
from core.tests.poc_access.fixtures import _PERMISSIONS, _publish, canonical_json_bytes

TENANT = "sdv-platform"
SECOND_TENANT = "product-research"


def isolated_root(value):
    """새로 만든 캡처 전용 임시 서버 경로가 아니면 실행하지 않는다."""
    root = Path(value).resolve()
    if root.name != "server" or not root.parent.name.startswith("wiki-screen-catalog-") \
            or root.parent.parent != Path("/private/tmp"):
        raise RuntimeError("Only a new isolated screen catalog server directory is permitted")
    return root


def grant(policy, user_id, tenant, display_name, *, default):
    """임시 정책의 사용자에게 시험 소속을 명시 부여한다."""
    (policy.tenant_root / tenant).mkdir(exist_ok=True)
    value, _ = policy._load()
    value["tenants"].setdefault(tenant, {"display_name": display_name,
        "profiles": {"default": {"domain": None, "viewpoint": None}}})
    value["users"][user_id]["memberships"][tenant] = {
        "permissions": sorted(_PERMISSIONS), "profiles": ["default"], "default_profile": "default"}
    if default:
        value["users"][user_id]["default_tenant"] = tenant
    policy._validate_policy(value)
    _publish(policy.config_path, canonical_json_bytes(value), replace=True)


def entity(identifier, label, kind, evidence):
    return dict(id=identifier, label=label, type=kind, evidence=evidence)


def relation(subject, predicate, obj, evidence, **qualifiers):
    value = dict(subject=subject, predicate=predicate, object=obj, evidence=evidence)
    if qualifiers:
        value["qualifiers"] = qualifiers
    return value


SENSOR_LINES = [
    "온도 센서는 냉각수 온도를 100 ms 주기로 측정한다.",
    "온도 센서는 CAN 버스를 사용해 측정값을 보낸다.",
    "경고 관리자는 온도 센서에 의존한다.",
    "온도가 설정 범위를 벗어나면 경고 관리자는 경고 신호를 보낸다.",
    "차량 제어기는 경고 관리자를 사용한다.",
    "정비 모드에서는 차량 제어기가 경고 관리자를 사용하지 않는다.",
    "온도 센서의 측정 주기는 100 ms이다.",
    "냉각수 온도 경고 기준: 105℃",
    "경고 해제 임계값은 추가 확인이 필요하다.",
]

MODE_LINES = [
    "운전 모드 관리자는 차량 제어기에 의존한다.",
    "운전 모드가 전환되는 동안 경고 관리자는 기존 경고 상태를 유지한다.",
    "주행 모드는 운전 모드 관리자의 일부이다.",
    "정비 모드는 운전 모드 관리자의 일부이다.",
]

BATTERY_LINES = [
    "배터리 관리 시스템은 셀 전압을 측정한다.",
    "배터리 관리 시스템은 온도 센서를 사용한다.",
    "충전 제어기는 배터리 관리 시스템에 의존한다.",
    "배터리 관리 시스템의 최대 충전 전류는 200 A이다.",
]

GLOSSARY = """# SDV 플랫폼 용어집

이 문서는 SDV 플랫폼 문서에서 자주 쓰는 용어를 정리한다.

## 차량 제어

| 용어 | 설명 | 관련 문서 |
| --- | --- | --- |
| 차량 제어기 | 주행 기능을 조정하는 중앙 제어 장치 | 운전 모드 전환 |
| 경고 관리자 | 센서 이상을 판단해 경고를 보내는 기능 | 온도 센서 인터페이스 |
| 운전 모드 | 주행·정비 등 차량 동작 상태 | 운전 모드 전환 |

## 통신

- **CAN 버스:** 차량 내부 제어기 사이의 통신 경로
- **진단 포트:** 정비 장비를 연결하는 외부 포트

> 용어의 정의는 각 설계 문서의 원문을 우선한다.

### 설정 예시

```json
{
  "warning": "out_of_range",
  "mode_transition": "preserve_warning"
}
```

1. 새 용어는 설계 문서에 먼저 등록한다.
2. 용어집에는 요약만 남긴다.
"""


def seed(root, user_id):
    policy = AccessPolicy(root / ".local/tenancy/access.json", root / "data")
    grant(policy, user_id, SECOND_TENANT, "제품 연구", default=True)
    grant(policy, user_id, TENANT, "SDV 플랫폼", default=True)
    reviewer = AuthService(policy).signup("김검토")
    grant(policy, reviewer["user_id"], TENANT, "SDV 플랫폼", default=True)
    scope = policy.authorize(reviewer["token"], TENANT, "read")
    actor = access_value(scope)
    wiki = WikiStore(root / "data" / TENANT)
    ontology = OntologyStore(wiki)
    reviews = ReviewStore(wiki)

    author = author_dict(scope)

    def save(document, body, title, origin="human", reason=None, **metadata):
        previous = None
        if (wiki.wiki_dir / document).exists():
            snapshot = wiki.read(document)
            previous = snapshot.revision
            metadata["document_id"] = parse_document(snapshot.content).metadata["document_id"]
        wiki.save(document, render_document(body, title=title, **metadata), expected_revision=previous,
                  actor=author, origin=origin, reason=reason)
        return wiki.read(document)

    # 1) 온도 센서: 관계·속성·후보가 있고 일부만 검토한 현재 그래프. 시안(DH)처럼 버전 3까지 쌓는다.
    body = "# 온도 센서 인터페이스\n\n" + "\n".join(SENSOR_LINES) + "\n"
    for draft, reason in ((SENSOR_LINES[:6], None), (SENSOR_LINES[:7], "본문 1줄 수정")):
        prior = save("설계/온도-센서-인터페이스.md", "# 온도 센서 인터페이스\n\n" + "\n".join(draft) + "\n냉각수 온도 경고 기준: 110℃\n",
             "온도 센서 인터페이스", reason=reason, tags=["센서", "인터페이스"],
             description="냉각수 온도 센서와 경고 관리자의 연결 규칙")
    sensor = save("설계/온도-센서-인터페이스.md", body, "온도 센서 인터페이스",
                  reason="본문 %d줄 수정" % (len(SENSOR_LINES) - 7), tags=["센서", "인터페이스"], description="냉각수 온도 센서와 경고 관리자의 연결 규칙")
    ontology.generate("설계/온도-센서-인터페이스.md", sensor.revision, [
        entity("sensor", "온도 센서", "physical_object", SENSOR_LINES[0]),
        entity("can", "CAN 버스", "system", SENSOR_LINES[1]),
        entity("warning", "경고 관리자", "system", SENSOR_LINES[2]),
        entity("controller", "차량 제어기", "system", SENSOR_LINES[4]),
    ], [
        relation("sensor", "uses", "can", SENSOR_LINES[1]),
        relation("warning", "depends_on", "sensor", SENSOR_LINES[2]),
        relation("controller", "uses", "warning", SENSOR_LINES[4]),
        relation("controller", "uses", "warning", SENSOR_LINES[5], polarity="negative",
                 condition="정비 모드에서는"),
        relation("sensor", "measures", "warning", SENSOR_LINES[3]),
    ], relation_candidates=[dict(id="release", subject="warning", predicate="related_to", object="controller",
                                  reason="경고 해제 조건이 문서에 없음", question="경고 해제 임계값이 차량 제어기에 있는가?",
                                  evidence=None)],
        attributes=[dict(id="period", subject="sensor", property="측정 주기", datatype="number", value="100",
                         unit="ms", evidence=SENSOR_LINES[6])])
    current = reviews.query("설계/온도-센서-인터페이스.md")
    claims = current["claims"]
    reviews.review("설계/온도-센서-인터페이스.md", action="accept", claim_id=claims[0]["claim_id"],
                   expected_state_revision=current["state_revision"], reason="원문과 일치", actor=actor)
    current = reviews.query("설계/온도-센서-인터페이스.md")
    reviews.review("설계/온도-센서-인터페이스.md", action="defer", claim_id=current["claims"][1]["claim_id"],
                   expected_state_revision=current["state_revision"], reason="담당 부서 확인 필요", actor=actor)

    # 2) 운전 모드: 관계 추출 후 본문이 바뀌어 재추출이 필요한 문서
    body = "# 운전 모드 전환\n\n" + "\n".join(MODE_LINES) + "\n"
    mode = save("설계/운전-모드-전환.md", body, "운전 모드 전환", tags=["운전 모드"])
    ontology.generate("설계/운전-모드-전환.md", mode.revision, [
        entity("manager", "운전 모드 관리자", "system", MODE_LINES[0]),
        entity("controller", "차량 제어기", "system", MODE_LINES[0]),
        entity("drive", "주행 모드", "concept", MODE_LINES[2]),
        entity("service", "정비 모드", "concept", MODE_LINES[3]),
    ], [
        relation("manager", "depends_on", "controller", MODE_LINES[0]),
        relation("drive", "part_of", "manager", MODE_LINES[2]),
        relation("service", "part_of", "manager", MODE_LINES[3]),
    ])
    save("설계/운전-모드-전환.md", body + "\n전환이 끝나면 온도 범위를 다시 확인한다.\n", "운전 모드 전환",
         tags=["운전 모드"])

    # 3) 배터리: 여러 버전이 쌓인 문서와 최신 그래프
    battery_body = "# 배터리 관리 시스템\n\n" + "\n".join(BATTERY_LINES[:2]) + "\n"
    save("설계/배터리-관리-시스템.md", battery_body, "배터리 관리 시스템 초안", tags=["배터리"])
    battery_body += BATTERY_LINES[2] + "\n"
    save("설계/배터리-관리-시스템.md", battery_body, "배터리 관리 시스템", tags=["배터리"])
    battery_body += BATTERY_LINES[3] + "\n"
    battery = save("설계/배터리-관리-시스템.md", battery_body, "배터리 관리 시스템", tags=["배터리", "충전"],
                   description="셀 전압 측정과 충전 제어 연결")
    ontology.generate("설계/배터리-관리-시스템.md", battery.revision, [
        entity("bms", "배터리 관리 시스템", "system", BATTERY_LINES[0]),
        entity("sensor", "온도 센서", "physical_object", BATTERY_LINES[1]),
        entity("charger", "충전 제어기", "system", BATTERY_LINES[2]),
    ], [
        relation("bms", "uses", "sensor", BATTERY_LINES[1]),
        relation("charger", "depends_on", "bms", BATTERY_LINES[2]),
    ], attributes=[dict(id="current", subject="bms", property="최대 충전 전류", datatype="number", value="200",
                        unit="A", evidence=BATTERY_LINES[3])])

    # 4) 관계 미추출 문서, 용어집(긴 Markdown), 빈 본문, 휴지통 대상
    save("운영/경고-처리-절차.md", "# 경고 처리 절차\n\n1. 경고 코드를 확인한다.\n2. 정비 이력을 조회한다.\n"
         "3. 필요하면 차량을 정비소로 이동한다.\n", "경고 처리 절차", tags=["운영"])
    save("참고/용어집.md", GLOSSARY, "SDV 플랫폼 용어집", tags=["용어"])
    save("회의록/주간-회의-메모.md", "", "주간 회의 메모")
    removed = save("정책/데이터-보관-정책.md", "# 데이터 보관 정책\n\n주행 기록은 90일 동안 보관한다.\n",
                   "데이터 보관 정책", tags=["정책"])
    trash.move_to_trash(wiki, "정책/데이터-보관-정책.md", removed.revision, actor=actor)
    seed_templates(policy, user_id)
    print(json.dumps({"current": sensor.revision, "previous": prior.revision}), flush=True)


def _docx(title, lines):
    """한 쪽짜리 Word 양식. 칸은 {{이름}} 자리표시로 둔다."""
    from io import BytesIO
    from docx import Document
    document = Document()
    document.add_heading(title, 0)
    for line in lines:
        document.add_paragraph(line)
    stream = BytesIO()
    document.save(stream)
    return stream.getvalue()


def _xlsx(title, header):
    from io import BytesIO
    from openpyxl import Workbook
    book = Workbook()
    sheet = book.active
    sheet.title = title[:30]
    sheet.append(header)
    sheet.append(["{{" + name + "}}" for name in header])
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def _pptx(title):
    """python-pptx 없이 슬라이드 한 장짜리 최소 PPTX를 만든다(core 템플릿 시험과 같은 구성)."""
    from io import BytesIO
    from zipfile import ZipFile
    p = "http://schemas.openxmlformats.org/presentationml/2006/main"
    a = "http://schemas.openxmlformats.org/drawingml/2006/main"
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
            '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
        "ppt/presentation.xml": f'<p:presentation xmlns:p="{p}"/>',
        "ppt/slides/slide1.xml": f'<p:sld xmlns:p="{p}" xmlns:a="{a}"><p:cSld><p:spTree><p:sp><p:txBody>'
            f'<a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>{title}</a:t></a:r></a:p>'
            '<a:p><a:r><a:t>{{검토 요약}}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    }
    stream = BytesIO()
    with ZipFile(stream, "w") as archive:
        for name, text in parts.items():
            archive.writestr(name, text)
    return stream.getvalue()


# 시안(TP)의 템플릿 6개: 이름·파일·분류·쓰인 횟수·별표
TEMPLATES = [
    ("주간 보고 양식", "주간보고.docx", "보고서", 12, True),
    ("부품 점검 기록표", "점검기록.xlsx", "기록표", 7, True),
    ("설계 검토 발표", "설계검토.pptx", "발표", 3, False),
    ("회의록", "회의록.docx", "보고서", 9, False),
    ("시험 결과 요약", "시험결과.docx", "보고서", 2, False),
    ("변경 요청서", "변경요청.docx", "요청서", 1, False),
]


def seed_templates(policy, user_id):
    """앱 사용자 이름으로 범위를 얻어 시안과 같은 템플릿·쓰인 횟수·별표를 만든다."""
    value, _ = policy._load()
    token = AuthService(policy).login(value["users"][user_id]["display_name"])["token"]
    store = TemplateStore(policy.authorize(token, TENANT, "source_write"))
    for index, (name, filename, category, used, starred) in enumerate(TEMPLATES):
        content = (_xlsx(name, ["부품", "점검 결과", "점검자"]) if filename.endswith(".xlsx")
                   else _pptx(name) if filename.endswith(".pptx")
                   else _docx(name, ["{{요약}}", "{{세부 내용}}"]))
        instructions = "각 항목은 한 문장으로 요약하세요."
        if name == "주간 보고 양식":
            content = _docx("주간 보고 · [주차]", [
                "작성자 [작성자]   작성일 [날짜]",
                "1. 이번 주 한 일", "[요약 항목] — 근거 문서 이름을 괄호로",
                "2. 문제와 조치", "[문제]", "3. 다음 주 계획", "[다음 주 계획]", "결재 [결재자]",
            ])
            instructions = "\n".join([
                "주차는 질문한 날짜 기준", "날짜는 보고서 작성일", "작성자는 보고 담당자 이름",
                "요약 항목별로 근거 문서 이름 표시", "문제가 없으면 ‘없음’", "다음 주 계획은 질문에 적은 내용",
            ])
        saved = store.save(request_id=f"{index:032x}", name=name, instructions=instructions,
                           filename=filename, content=content, category=category, example_questions=[])
        template_id = saved["id"] if isinstance(saved, dict) and "id" in saved else saved["template"]["id"]
        for _ in range(used):
            store.record_use(template_id, title="센서 점검 주간 보고" if name == "주간 보고 양식" else None)
        if starred:
            store.set_star(template_id, True)


if __name__ == "__main__":
    seed(isolated_root(sys.argv[1]), sys.argv[2])
