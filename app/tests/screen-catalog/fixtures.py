"""문서 등록 화면 캡처용 합성 원본 파일을 지정한 임시 폴더에 만든다."""

import random
import subprocess
import sys
from pathlib import Path

from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT = "/System/Library/Fonts/AppleSDGothicNeo.ttc"


def text_pdf(directory):
    """문자가 있는 3쪽 PDF: Word로 만든 뒤 LibreOffice로 변환한다."""
    document = Document()
    document.add_heading("센서 점검 기준", 0)
    for page in range(1, 4):
        document.add_heading(f"{page}. 점검 항목", 1)
        document.add_paragraph(f"온도 센서는 {page * 10}분마다 측정값을 기록한다. 측정값이 범위를 벗어나면 경고 관리자에 알린다.")
        table = document.add_table(rows=3, cols=3)
        for row, values in enumerate([("항목", "기준", "주기"), ("냉각수 온도", "-20~110℃", "100 ms"), ("배터리 온도", "-10~60℃", "1 s")]):
            for column, value in enumerate(values):
                table.cell(row, column).text = value
        if page < 3:
            document.add_page_break()
    source = directory / "센서-점검-기준.docx"
    document.save(source)
    subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(directory), str(source)],
                   check=True, capture_output=True)
    return directory / "센서-점검-기준.pdf"


def image(directory, name, lines, size=(1200, 800), blur=False):
    """한국어 문자가 있는 그림. blur이면 낮은 신뢰도 인식을 유도한다."""
    picture = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(picture)
    font = ImageFont.truetype(FONT, 44)
    for index, line in enumerate(lines):
        draw.text((60, 60 + index * 80), line, fill="black", font=font)
    draw.rectangle((60, size[1] - 260, size[0] - 60, size[1] - 60), outline="black", width=4)
    draw.ellipse((120, size[1] - 230, 300, size[1] - 90), outline="black", width=4)
    if blur:
        picture = picture.resize((size[0] // 4, size[1] // 4)).resize(size)
    path = directory / name
    picture.save(path)
    return path


def scan_pdf(directory):
    """문자 층이 없는 2쪽 스캔 PDF."""
    pages = [Image.open(image(directory, f"scan-{index}.png", lines, blur=index == 2))
             for index, lines in ((1, ["주행 시험 보고서", "시험 차량: SDV-01", "결과: 통과"]),
                                  (2, ["부록 사진", "계기판 경고등 점등 확인"]))]
    path = directory / "주행-시험-스캔.pdf"
    pages[0].save(path, save_all=True, append_images=pages[1:])
    return path


def low_confidence_memo(directory):
    """흐리고 기울어진 메모 사진. 문자 인식 신뢰도가 기준(60) 아래로 나와 내용 확인 화면을 연다."""
    picture = Image.new("L", (1200, 800), 235)
    draw = ImageDraw.Draw(picture)
    font = ImageFont.truetype(FONT, 26)
    for index, line in enumerate(["현장 점검 메모 (손글씨 사본)", "냉각수 온도 경고 3회 발생", "배터리 팩 B 교체 필요", "다음 점검일: 12월 2일"]):
        draw.text((80, 120 + index * 120), line, fill=120, font=font)
    noise = random.Random(1)
    for _ in range(20000):
        draw.point((noise.randrange(1200), noise.randrange(800)), fill=noise.randrange(60, 220))
    picture = picture.rotate(4, fillcolor=235).filter(ImageFilter.GaussianBlur(2.4)).resize((400, 266)).resize((1200, 800))
    path = directory / "현장-점검-메모.png"
    picture.save(path)
    return path


def weekly_report(directory):
    """주간 보고서의 첫 장과 편집용 빈칸을 별개로 확인한다."""
    document = Document()
    document.add_heading("주간 보고", 0)
    document.add_paragraph("작성자                    작성일")
    for title, text in [
        ("1. 이번 주 한 일", "요약 항목 — 근거 문서 이름을 괄호로"),
        ("2. 문제와 조치", "문제와 처리 결과"),
        ("3. 다음 주 계획", "다음 주에 할 일"),
    ]:
        document.add_heading(title, 1)
        document.add_paragraph(text)
    document.save(directory / "주간보고.docx")


def workbook(directory):
    book = Workbook()
    sheet = book.active
    sheet.title = "시험 결과"
    for row in [("시험", "차량", "결과"), ("냉각 시험", "SDV-01", "통과"), ("충전 시험", "SDV-02", "보류")]:
        sheet.append(row)
    path = directory / "시험-결과.xlsx"
    book.save(path)
    return path


if __name__ == "__main__":
    target = Path(sys.argv[1])
    target.mkdir(parents=True, exist_ok=True)
    text_pdf(target)
    weekly_report(target)
    image(target, "계기판-경고.png", ["계기판 경고 표시", "냉각수 온도 경고: 빨간색", "배터리 경고: 주황색"])
    scan_pdf(target)
    workbook(target)
    low_confidence_memo(target)
    print("fixtures", target)
