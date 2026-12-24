"""원본 탭 검사용 격리 서버에 PPTX·DOCX·XLSX·PDF·PNG 원본을 만들어 보관한다. 실제 자료 루트에는 쓰지 않는다."""

from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

from docx import Document
from openpyxl import Workbook
from PIL import Image
from pypdf import PdfWriter

from core.modules.documents.store import WikiStore
from core.modules.sources.store import SourceStore

REPOSITORY = Path(__file__).resolve().parents[3]


def saved(value):
    """저장 함수가 있는 합성 문서를 바이트로 바꾼다."""
    output = BytesIO()
    value.save(output)
    return output.getvalue()


def presentation(work):
    """앱에 이미 있는 생성기로 슬라이드 세 장을 만든다."""
    target = work / "fixture.pptx"
    script = ("const p=require('./app/node_modules/pptxgenjs');const d=new p();"
              "for(const t of ['첫째 장','둘째 장','셋째 장'])d.addSlide().addText(t,{x:1,y:1,w:8,h:1,fontSize:40});"
              "d.writeFile({fileName:process.argv[1]});")
    subprocess.run(["node", "-e", script, str(target)], cwd=REPOSITORY, check=True, capture_output=True, timeout=20)
    return target.read_bytes()


def main():
    root, extra = Path(sys.argv[1]), sys.argv[2:]
    document = Document()
    document.add_paragraph("첫 쪽")
    document.add_page_break()
    document.add_paragraph("둘째 쪽")
    workbook = Workbook()
    workbook.active["A1"] = "표 내용"
    pdf = PdfWriter()
    pdf.add_blank_page(width=300, height=200)
    pdf.add_blank_page(width=300, height=200)
    output = BytesIO()
    pdf.write(output)
    image = BytesIO()
    Image.new("RGB", (320, 180), "teal").save(image, format="PNG")
    files = {"fixture.pptx": presentation(root.parent), "fixture.docx": saved(document),
             "fixture.xlsx": saved(workbook), "fixture.pdf": output.getvalue(), "fixture.png": image.getvalue(),
             "broken.pdf": b"%PDF-1.7\nbroken\n%%EOF\n"}
    for path in extra:
        files[Path(path).name] = Path(path).read_bytes()
    sources = SourceStore(WikiStore(root))
    actor = {"user_id": "fixture", "tenant": root.name, "profile_id": "default", "domain": None,
             "viewpoint": None, "policy_revision": "a" * 64}
    result = {}
    for name, content in files.items():
        staged = sources.stage(BytesIO(content), kind="file", title=name, format=name.rsplit(".", 1)[1], filename=name)
        registered = sources.commit(staged, tenant=root.name, user_id="fixture", request_id=uuid4().hex, authorize=lambda: actor)
        result[name] = registered["receipt"]["source_id"]
    print(json.dumps(result))


if __name__ == "__main__":
    main()
