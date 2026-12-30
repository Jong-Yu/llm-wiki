"""문서에 적힌 비밀번호·주민등록번호가 저장과 응답 어디에도 남지 않는지 실제 HTTP/MCP로 확인한다. 값은 모두 가짜다."""
import json
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from core.common.sensitive import mask_report, masked_places
from core.client.question_ai import answer_payload
from core.client.source_check import check_source, masked_document, reuse
from core.client.source_conversion_parts import same_text
from core.client.transport import AnalysisClientError
from core.modules.knowledge.aggregation import prepare_question
from core.modules.personal.question_grounding import mask_basis
from core.modules.sources.store import SourceStore
from core.tests.poc_mcp.test_server_integration import ServerFixture

SECRET, NUMBER = "Fake!pass77", "900101-1234568"
TEXT = f"# 접속 안내\n\n관리자 비밀번호: {SECRET}\n\n담당자 주민등록번호 {NUMBER}\n\n비밀번호 입력 화면은 로그인 뒤에 나온다.\n"


class SensitiveValueTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.prefix = f"/api/v1/tenants/{self.tenant}"
        self.store = self.policy.authorize(self.token, self.tenant, "read").store

    def clean(self, value):
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        self.assertNotIn(SECRET, text)
        self.assertNotIn(NUMBER, text)
        return text

    def register(self, content, **fields):
        return self.client.post(self.prefix + "/sources", headers=self.headers(), json={
            "request_id": uuid4().hex, "title": "안내", "format": "md", "content": content, **fields})

    def test_registered_text_is_masked_before_it_is_kept(self):
        body = {"request_id": uuid4().hex}
        response = self.register(TEXT, **body)
        self.assertEqual(response.status_code, 201, response.text)
        data = response.json()["data"]
        self.assertTrue(data["content_masked"])
        stream, manifest = SourceStore(self.store).open_original(data["source_id"], data["source_version"])
        with stream:
            kept = stream.read().decode()
        self.clean(kept)
        self.assertIn("[비밀번호 가림]", kept)
        self.assertIn("[주민등록번호 가림]", kept)
        self.assertIn("비밀번호 입력 화면은 로그인 뒤에 나온다.", kept)
        self.assertEqual((manifest["size_bytes"], manifest["source_sha256"]), (data["size_bytes"], data["source_sha256"]))
        for path in self.store.data_dir.rglob("*"):
            if path.is_file():
                self.clean(path.read_bytes().decode("utf-8", "replace"))
        again = self.register(TEXT, **body)
        self.assertEqual(again.status_code, 200, again.text)
        self.assertTrue(again.json()["data"]["content_masked"])
        receipt = self.client.get(f"{self.prefix}/requests/{body['request_id']}", headers=self.headers())
        self.assertTrue(receipt.json()["data"]["content_masked"])

    def test_plain_text_keeps_its_exact_bytes(self):
        content = "비밀번호 입력 화면\r\n주민등록번호 항목은 필수다.\r\n"
        data = self.register(content).json()["data"]
        self.assertFalse(data["content_masked"])
        stream, _ = SourceStore(self.store).open_original(data["source_id"], data["source_version"])
        with stream:
            self.assertEqual(stream.read(), content.encode())

    def test_saved_document_is_masked(self):
        saved = self.client.put(self.prefix + "/documents/content", headers=self.headers(), json={
            "document": "guide.md", "content": TEXT, "expected_revision": None})
        self.assertIn(saved.status_code, (200, 201), saved.text)
        self.clean(self.store.read("guide.md").content)

    def test_document_kept_before_masking_is_hidden_on_the_way_out_only(self):
        self.store.save("old.md", TEXT, expected_revision=None)
        revision = self.store.read("old.md").revision
        read = self.client.get(self.prefix + "/documents/content", headers=self.headers(), params={"document": "old.md"})
        self.assertIn("[비밀번호 가림]", self.clean(read.text))
        self.assertEqual(read.json()["data"]["revision"], revision)
        found = self.client.get(self.prefix + "/documents/search", headers=self.headers(), params={"query": "비밀번호"})
        self.clean(found.text)
        for name, fields in (("wiki_read", {"document": "old.md"}), ("wiki_search", {"query": "비밀번호"})):
            self.clean(self.mcp(name, {"tenant": self.tenant, **fields}))
        self.assertIn(SECRET, self.store.read("old.md").content)

        actor = self.client.get(self.prefix + "/documents/content", headers=self.headers(),
                                params={"document": "old.md"}).json()["data"]["access"]
        basis = prepare_question(self.store, actor, documents=["old.md"], required_documents=[], claims=[], source_refs=[])
        masked = mask_basis(basis)
        self.clean(masked["documents"][0]["content"])
        self.assertEqual(masked["documents"][0]["source_revision"], revision)
        self.assertEqual(len(masked["documents"][0]["content"].splitlines()), len(TEXT.splitlines()))
        self.assertIn(SECRET, basis["documents"][0]["content"])

    def test_conversion_report_names_the_pages_without_the_values(self):
        def unit(number, content):
            return {"unit_id": f"page-{number}", "content": content,
                    "location": {"kind": "pages", "start": number, "end": number}}
        report = {"units": [unit(1, "소개"), unit(2, TEXT)], "warnings": ["page 1: other"]}
        masked = mask_report(report)
        self.clean(masked)
        self.assertEqual(masked["units"][0], report["units"][0])
        self.assertEqual(masked_places(masked["warnings"]), {2})
        self.assertEqual(mask_report(masked), masked)
        self.assertIs(mask_report({"units": [unit(1, "소개")], "warnings": []})["units"][0]["content"], "소개")
        self.assertEqual(masked_places(["page 1: other"]), set())

    def test_client_accepts_a_changed_receipt_only_where_the_server_masked(self):
        sent, stored = {"a": TEXT, "b": "소개"}, {"a": mask_report({"units": [{"unit_id": "a", "content": TEXT,
            "location": {"kind": "document", "start": 1, "end": 1}}], "warnings": []})["units"][0]["content"], "b": "소개"}
        self.assertTrue(same_text({"masked_values": {"비밀번호": 1}}, stored, sent))
        self.assertFalse(same_text({}, stored, sent))
        self.assertFalse(same_text({"masked_values": {"비밀번호": 1}}, {**stored, "b": "다른 글"}, sent))

    def test_answer_is_masked_before_its_fingerprint(self):
        prompt = "질문"
        from unittest.mock import patch
        result = {"value": {"content": f"비밀번호는 {SECRET}입니다. 비밀번호: {SECRET} [1]"}, "evidence_ids": [],
                  "citation_uses": [{"citation": 1, "at": 3}],
                  "execution": {"status": "completed", "prompt_sha256": sha256(prompt.encode()).hexdigest(),
                                "provider": "test", "cli_version": "1"}}
        handoff = {"input_sha256": "0" * 64, "contract_version": "personal-question-v6"}
        with patch("core.client.question_ai.question_answer_schema", return_value={}):
            payload = answer_payload(result, handoff=handoff, prompt=prompt)
        self.clean(payload)
        self.assertNotIn("citation_uses", payload)
        self.assertEqual(payload["execution"]["output_sha256"], sha256(payload["content"].encode()).hexdigest())


class SourceCheckTests(ServerFixture):
    """서버로 보내기 전에 이 PC에서 파일을 확인하는 단계. 실제 변환기를 쓰고 AI는 부르지 않는다."""

    def setUp(self):
        super().setUp()
        self.prefix = f"/api/v1/tenants/{self.tenant}"
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.work = Path(self.temporary.name).resolve()
        self.store = self.policy.authorize(self.token, self.tenant, "read").store

    clean = SensitiveValueTests.clean

    def file(self, *lines, rows=()):
        from docx import Document
        document = Document()
        document.add_heading("접속 안내", 1)
        for line in lines:
            document.add_paragraph(line)
        if rows:
            table = document.add_table(rows=len(rows), cols=len(rows[0]))
            for row, values in enumerate(rows):
                for column, value in enumerate(values):
                    table.cell(row, column).text = value
        path = self.work / "original.docx"
        document.save(path)
        return path

    def check(self, path, **options):
        import asyncio
        return asyncio.run(check_source(path=path, format="docx", filename="접속 안내.docx", ocr="never", **options))

    def test_a_file_with_values_leaves_only_its_masked_text(self):
        path = self.file("비밀번호 입력 화면은 로그인 뒤에 나온다.", rows=(("계정", "비밀번호"), ("admin", SECRET), ("주민등록번호", NUMBER)))
        self.assertEqual(self.check(path), {"masked": True})
        self.assertEqual([item.name for item in self.work.iterdir()], ["masked.md"])
        text = (self.work / "masked.md").read_text(encoding="utf-8")
        for value in (SECRET, NUMBER):
            self.assertNotIn(value, text)
        self.assertIn("[비밀번호 가림]", text)
        self.assertIn("[주민등록번호 가림]", text)
        self.assertIn("비밀번호 입력 화면은 로그인 뒤에 나온다.", text)
        self.assertIn("접속 안내.docx에서 읽은 글입니다.", text)

        # 가린 글은 보통의 Markdown 원본이다. 그대로 저장되고 내려받는 것도 같은 글이다.
        response = self.client.post(self.prefix + "/sources", headers=self.headers(),
            data={"request_id": uuid4().hex, "title": "접속 안내"}, files={"file": ("접속 안내.md", text.encode(), "text/markdown")})
        self.assertEqual(response.status_code, 201, response.text)
        data = response.json()["data"]
        self.assertEqual(data["source_sha256"], sha256(text.encode()).hexdigest())
        kept = self.client.get(f"{self.prefix}/sources/{data['source_id']}/versions/{data['source_version']}/file", headers=self.headers())
        self.assertEqual(kept.content.decode(), text)

        # Word로 등록한 문서의 다음 판본으로도 올릴 수 있고, 두 판본이 모두 남는다.
        clean = self.file("이전 안내").read_bytes()
        first = self.client.post(self.prefix + "/sources", headers=self.headers(), files={"file": ("안내.docx", clean, "application/octet-stream")},
            data={"request_id": uuid4().hex, "title": "안내", "content_checked": "true"}).json()["data"]
        second = self.client.post(f"{self.prefix}/sources/{first['source_id']}/versions", headers=self.headers(),
            data={"request_id": uuid4().hex, "title": "안내", "expected_registration_revision": first["registration_revision"]},
            files={"file": ("안내.md", text.encode(), "text/markdown")})
        self.assertEqual(second.status_code, 201, second.text)
        catalog = self.client.get(f"{self.prefix}/sources/{first['source_id']}", headers=self.headers()).json()["data"]
        self.assertEqual([item["format"] for item in catalog["versions"]], ["docx", "md"])
        for path in self.store.data_dir.rglob("*"):
            if path.is_file():
                self.clean(path.read_bytes().decode("utf-8", "replace"))

    def test_a_clean_file_is_read_once_and_reused_only_for_the_same_file(self):
        path = self.file("비밀번호 입력 화면은 로그인 뒤에 나온다.")
        digest = sha256(path.read_bytes()).hexdigest()
        self.assertEqual(self.check(path), {"masked": False})
        self.assertEqual(sorted(item.name for item in self.work.iterdir()), ["check.json", "conversion.json"])
        same = {"source_sha256": digest, "format": "docx", "ocr": "never", "language": "eng"}
        conversion, pictures = reuse(self.work, **same)
        self.assertEqual(conversion["state"], "complete")
        self.assertIsNone(pictures)
        for changed in ({"source_sha256": "0" * 64}, {"ocr": "auto"}, {"language": "kor+eng"}, {"format": "pdf"}):
            self.assertIsNone(reuse(self.work, **{**same, **changed}))

    def test_masked_text_says_that_unread_parts_were_not_checked(self):
        conversion = {"units": [{"unit_id": "page-1", "location": {"kind": "pages", "start": 1, "end": 1}, "content": "본문"}],
                      "method": "ocr", "warnings": [], "unread_ranges": []}
        self.assertNotIn("확인하지 못했습니다", masked_document(conversion, "a.pdf"))
        text = masked_document({**conversion, "unread_ranges": ["page 2: ocr_no_text_detected_manual_review_required"]}, "a.pdf")
        self.assertIn("가려야 할 값이 있는지는 확인하지 못했습니다.", text)
        self.assertIn("> - page 2: ", text)

    def test_a_file_that_cannot_be_checked_is_refused_and_removed(self):
        broken = self.work / "original.docx"
        broken.write_bytes(b"not a document")
        with self.assertRaises(AnalysisClientError):
            self.check(broken)
        self.assertEqual(list(self.work.iterdir()), [])
        path = self.file("본문")
        cancel = self.work.parent / (self.work.name + "-cancel")
        cancel.touch()
        self.addCleanup(cancel.unlink)
        with self.assertRaises(AnalysisClientError):
            self.check(path, cancel_file=cancel)
        self.assertEqual(list(self.work.iterdir()), [])

    def test_a_legacy_ppt_without_libreoffice_has_its_own_reason(self):
        import asyncio
        from unittest.mock import patch
        path = self.work / "original.ppt"
        path.write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1fixture")
        async def converted(*_args, **_options):
            return {"state": "failed", "units": [], "warnings": [],
                    "unread_ranges": ["whole source: legacy_ppt_requires_libreoffice_or_pptx"]}, None, None
        with patch("core.client.source_check.convert_original", converted), self.assertRaises(AnalysisClientError) as caught:
            asyncio.run(check_source(path=path, format="ppt", filename="옛날.ppt", ocr="never"))
        self.assertEqual(caught.exception.code, "legacy_ppt_unsupported")
        self.assertEqual(list(self.work.iterdir()), [])

    def test_server_accepts_other_formats_only_after_the_check(self):
        content = self.file("본문").read_bytes()
        def send(**fields):
            return self.client.post(self.prefix + "/sources", headers=self.headers(),
                data={"request_id": uuid4().hex, "title": "안내", **fields}, files={"file": ("안내.docx", content, "application/octet-stream")})
        for fields in ({}, {"content_checked": "false"}):
            self.assertIn(send(**fields).status_code, {400, 422})
        self.assertEqual(send().json()["error"]["code"], "content_check_required")
        self.assertEqual(self.client.get(self.prefix + "/sources", headers=self.headers()).json()["data"]["items"], [])
        self.assertEqual(send(content_checked="true").status_code, 201)
