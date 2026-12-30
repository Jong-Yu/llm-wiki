"""로컬 원본 미리보기의 원본 보존·정적 사본·페이지 경계를 격리 검증한다."""

import os
from pathlib import Path
import shutil
import socket
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader

from core.client.office_runtime import office_environment
from tools.source_preview_cli import PreviewError, network_guard, office_binary, prepare, render


class LocalSourcePreviewTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(prefix="wiki-local-preview-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()

    def test_image_frames_orientation_bounds_and_original_preserved(self):
        source = self.root / "source.tiff"
        first = Image.new("RGB", (2500, 1000), "red")
        second = Image.new("RGB", (100, 150), "blue")
        first.save(source, save_all=True, append_images=[second])
        original = source.read_bytes()
        self.assertEqual(prepare(self.root, "tiff")["pageCount"], 2)
        for page, size in ((1, (1600, 640)), (2, (100, 150))):
            render(self.root, "tiff", page)
            with Image.open(self.root / "page.png") as result:
                self.assertEqual(result.size, size)
        with self.assertRaisesRegex(PreviewError, "preview_page_not_found"):
            render(self.root, "tiff", 3)
        self.assertEqual(source.read_bytes(), original)
        jpeg = self.root / "source.jpg"
        metadata = Image.Exif()
        metadata[274] = 6
        Image.new("RGB", (30, 20), "green").save(jpeg, exif=metadata)
        render(self.root, "jpg", 1)
        with Image.open(self.root / "page.png") as result:
            self.assertEqual(result.size, (20, 30))

    def test_pdf_pages_bounds_and_broken_file(self):
        from pypdf import PdfWriter
        source = self.root / "source.pdf"
        writer = PdfWriter()
        for width in (100, 200):
            writer.add_blank_page(width=width, height=100)
        with source.open("wb") as output:
            writer.write(output)
        original = source.read_bytes()
        self.assertEqual(prepare(self.root, "pdf"), {"pageCount": 2, "kind": "pdf", "limited": False})
        render(self.root, "pdf", 2)
        with Image.open(self.root / "page.png") as result:
            self.assertEqual(result.size, (400, 200))
        with self.assertRaisesRegex(PreviewError, "preview_page_not_found"):
            render(self.root, "pdf", 3)
        self.assertEqual(source.read_bytes(), original)
        source.write_bytes(b"%PDF-1.7 broken")
        with self.assertRaisesRegex(PreviewError, "pdf_preview_failed"):
            prepare(self.root, "pdf")

    def test_word_excel_pptx_are_left_to_the_app(self):
        for format in ("docx", "xlsx", "pptx"):
            with self.subTest(format=format), self.assertRaisesRegex(PreviewError, "preview_format_unsupported"):
                prepare(self.root, format)

    def test_legacy_ppt_is_not_opened_without_network_guard(self):
        (self.root / "source.ppt").write_bytes(b"synthetic-legacy")
        with patch("tools.source_preview_cli.office_binary", return_value="soffice"), patch("tools.source_preview_cli.network_guard", side_effect=PreviewError("legacy_office_preview_unavailable")), patch("tools.source_preview_cli.subprocess.run") as run:
            with self.assertRaisesRegex(PreviewError, "legacy_office_preview_unavailable"):
                prepare(self.root, "ppt")
            run.assert_not_called()

    def test_windows_existing_office_discovery_does_not_install(self):
        programs = self.root / "Program Files"
        binary = programs / "LibreOffice/program/soffice.exe"
        binary.parent.mkdir(parents=True)
        binary.write_bytes(b"isolated discovery fixture")
        for name in ("PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "LOCALAPPDATA", "ProgramFiles", "ProgramW6432"):
            with self.subTest(name=name), patch("tools.source_preview_cli.sys.platform", "win32"), patch("core.client.office_runtime.shutil.which", return_value=None), patch.dict(os.environ, {name: str(programs)}, clear=True):
                self.assertEqual(office_binary(), str(binary))

    def test_mac_font_environment_is_private_and_keeps_explicit_configuration(self):
        with patch.dict(os.environ, {}, clear=True):
            environment = office_environment(self.root, platform="darwin")
            config = Path(environment["FONTCONFIG_FILE"])
            self.assertEqual(config.parent, self.root)
            self.assertIn("/System/Library/Fonts", config.read_text())
            self.assertNotIn("FONTCONFIG_FILE", os.environ)
        custom = self.root / "explicit"
        custom.mkdir()
        with patch.dict(os.environ, {"FONTCONFIG_FILE": "existing-fonts.conf"}, clear=True):
            self.assertEqual(office_environment(custom, platform="darwin")["FONTCONFIG_FILE"], "existing-fonts.conf")
        self.assertFalse((custom / "fonts.conf").exists())

    @unittest.skipUnless(os.environ.get("WIKI_TEST_OFFICE_PREVIEW") == "1", "실제 LibreOffice 검증은 명시 환경에서 실행")
    def test_real_guarded_legacy_capability(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("PPTX 합성 fixture 생성용 기존 node 없음")
        repository = Path(__file__).resolve().parents[3]
        source = self.root / "source.pptx"
        script = "const pptxgen=require('./app/node_modules/pptxgenjs'); const doc=new pptxgen(); for (const text of ['SLIDE ONE FIXTURE','SLIDE TWO FIXTURE']) {const slide=doc.addSlide();slide.addText(text,{x:1,y:1,w:8,h:1});} doc.writeFile({fileName:process.argv[1]});"
        subprocess.run([node, "-e", script, str(source)], cwd=repository, check=True, capture_output=True, timeout=20)
        if os.sys.platform != "darwin":
            return
        legacy = self.root / "legacy"
        legacy.mkdir()
        subprocess.run([office_binary(), "-env:UserInstallation=" + (legacy / "fixture-profile").as_uri(), "--headless", "--convert-to", "ppt", "--outdir", str(legacy), str(source)], check=True, capture_output=True, timeout=60)
        legacy_bytes = (legacy / "source.ppt").read_bytes()
        try:
            metadata = prepare(legacy, "ppt")
        except PreviewError as error:
            # 강화된 격리가 렌더러 필수 동작도 막는 환경은 우회 없이 지원 불가로 끝낸다.
            self.assertEqual(str(error), "legacy_office_preview_unavailable")
            self.assertFalse((legacy / "preview.pdf").exists())
        else:
            self.assertEqual(metadata["pageCount"], 2)
            render(legacy, "ppt", 1)
            self.assertIn("SLIDE ONE FIXTURE", PdfReader(legacy / "preview.pdf").pages[0].extract_text())
        self.assertEqual((legacy / "source.ppt").read_bytes(), legacy_bytes)
        protected = self.root / "outside-source.txt"
        protected.write_text("must not enter a preview")
        guard = network_guard(legacy)
        blocked = subprocess.run([*guard, "/usr/bin/head", str(protected)], capture_output=True, timeout=5)
        self.assertNotEqual(blocked.returncode, 0)
        self.assertNotIn(b"must not enter", blocked.stdout)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            listener.settimeout(0.1)
            blocked = subprocess.run([*guard, "/usr/bin/curl", "--max-time", "1", f"http://127.0.0.1:{listener.getsockname()[1]}/blocked"], capture_output=True, timeout=5)
            self.assertNotEqual(blocked.returncode, 0)
            with self.assertRaises(TimeoutError):
                listener.accept()


if __name__ == "__main__":
    unittest.main()
