"""고친 원본을 같은 문서에 이어 저장하고, 번호만 밀린 묶음은 다시 추출하지 않는지 확인한다."""
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
import unittest
from uuid import uuid4

from core.client.ai import part_shift, segmented_input as inputs
from core.client.ai.part_reuse import PartStore
from core.client.analysis import prepare
from core.common import numbered_sections
from core.modules.analysis_inputs.contracts import InputConflictError
from core.modules.analysis_jobs.contracts import JobConflictError
from core.modules.analysis_jobs.document_update import compare
from core.modules.analysis_results.contracts import ResultError
from core.modules.documents.metadata import parse_document, render_document
from core.modules.ontology.store import OntologyStore
from core.tests.poc_analysis import test_draft_workflow as draft_workflow, test_registration
from core.tests.poc_analysis.test_draft_workflow import isolated_server
from core.tests.poc_analysis.test_part_reuse import payload, revision
from core.tests.poc_analysis.test_segmented_analysis_transport import LargeAdapter


def deck(titles, bodies=None):
    """변환기가 만드는 모양의 슬라이드 문서. 목차와 번호는 장의 순서로 붙는다."""
    bodies = bodies or {}
    rows = "".join(f"- 슬라이드 {n} · {title}\n" for n, title in enumerate(titles, 1))
    pages = "".join(f"## 슬라이드 {n} · {title}\n\n{bodies.get(title, f'{title} 본문 ' * 60)}\n\n"
                    for n, title in enumerate(titles, 1))
    return f"Pump.\nPump direction is toward.\n\n## 목차\n\n{rows}\n{pages}"


TITLES = [f"제목{chr(0xAC00 + n)}" for n in range(12)]


class UpdateRegistrationTests(unittest.TestCase):
    setUp = test_registration.RegistrationTest.setUp
    auth = test_registration.RegistrationTest.auth
    new = test_registration.RegistrationTest.new
    query = test_registration.RegistrationTest.query
    claim = test_registration.RegistrationTest.claim
    prepare = test_registration.RegistrationTest.prepare
    save_markdown = test_registration.RegistrationTest.save_markdown
    graph_args = test_registration.RegistrationTest.graph_args

    def first(self):
        self.new()
        self.claim()
        self.save_markdown()
        args, _ = self.graph_args()
        self.results.generate_ontology(self.job_id, **args)
        return self.store.read("pump.md")

    def upload(self, text):
        """같은 원본의 다음 판본."""
        staged = self.sources.stage(BytesIO(text.encode()), kind="text", title="Pump", format="txt")
        self.sources.commit(staged, **self.scope, request_id=uuid4().hex, authorize=self.auth,
            source_id=self.source["source_id"], expected_registration_revision=self.source["registration_revision"])
        catalog = self.sources.get_source(self.source["source_id"])
        self.source = {key: catalog["versions"][-1][key] for key in ("source_id", "source_version", "source_sha256")}
        self.source["registration_revision"] = catalog["registration_revision"]
        self.request = {**self.request, "source_ref": self.source, "request_id": uuid4().hex}

    def preview(self, document="pump.md"):
        return self.jobs.registration_preview(**self.scope, source_ref=self.source, document=document,
                                              title="Pump", authorize=self.auth)

    def write(self, base):
        args, _, parts = self.prepare("prepare_wiki")
        return self.results.write_wiki(self.job_id, **args, content=parts["data/registration.md"], expected_revision=base)

    def test_new_version_updates_the_same_document_and_keeps_history_and_labels(self):
        before = self.first()
        meta = parse_document(before.content).metadata
        labelled = self.store.save("pump.md", render_document(parse_document(before.content).body, title="사람이 붙인 제목",
            document_id=meta["document_id"], tags=["설비"], source=meta["source"]), expected_revision=before.revision)
        replaced = self.store.read("pump.md").content
        self.upload("A pump moves water.\nKeep every condition.\n")
        plan = self.preview()
        self.assertEqual((plan["status"], plan["base_revision"], plan["changed"]), ("update", labelled.revision, 1))
        self.assertTrue(plan["edited"])
        self.assertEqual(self.store.read("pump.md").revision, labelled.revision)
        with self.assertRaises(JobConflictError) as occupied:
            self.jobs.create_registration(**self.request)
        self.assertEqual(occupied.exception.code, "document_exists")
        self.request["base_revision"] = plan["base_revision"]
        self.new()
        self.claim()
        self.assertTrue(self.write(labelled.revision)["saved"])
        after = parse_document(self.store.read("pump.md").content)
        self.assertEqual(after.body, "A pump moves water.\nKeep every condition.\n")
        self.assertEqual((after.metadata["document_id"], after.metadata["title"], after.metadata["tags"]),
                         (meta["document_id"], "사람이 붙인 제목", ["설비"]))
        self.assertEqual(after.metadata["source"]["version"], self.source["source_version"])
        args, _ = self.graph_args()
        self.assertTrue(self.results.generate_ontology(self.job_id, **args)["saved"])
        self.assertEqual(self.query()["result_summary"]["status"], "complete")
        old = [path.read_text() for path in (self.store.data_dir / "_history").rglob("*") if path.is_file()]
        self.assertIn(replaced, old)

    def test_stale_or_unrelated_document_is_never_replaced(self):
        first = self.first()
        with self.assertRaises(JobConflictError) as same:
            self.jobs.create_registration(**{**self.request, "request_id": uuid4().hex, "base_revision": first.revision})
        self.assertEqual(same.exception.code, "document_exists")
        self.store.save("other.md", render_document("다른 글\n", title="다른 문서"), expected_revision=None)
        self.upload("A pump moves oil.\n")
        self.assertEqual(self.preview("other.md")["status"], "occupied")
        self.assertEqual(self.preview("empty.md")["status"], "new")
        self.assertFalse(self.preview()["edited"])
        with self.assertRaises(JobConflictError) as stale:
            self.jobs.create_registration(**self.request, base_revision="0" * 64)
        self.assertEqual(stale.exception.code, "document_changed")
        other = self.store.read("other.md").revision
        with self.assertRaises(JobConflictError):
            self.jobs.create_registration(**{**self.request, "document": "other.md"}, base_revision=other)

    def test_secret_left_in_an_old_document_is_not_shown(self):
        first = self.first()
        self.store.save("pump.md", first.content + "비밀번호: hunter2abc\n", expected_revision=first.revision)
        self.upload("A pump moves oil.\n")
        plan = self.preview()
        self.assertNotIn("hunter2abc", str(plan))
        self.assertIn("비밀번호", str(plan))

    def test_edit_after_confirmation_is_not_overwritten(self):
        first = self.first()
        self.upload("A pump moves oil.\n")
        self.request["base_revision"] = first.revision
        self.new()
        edited = self.store.save("pump.md", first.content + "사람이 고친 조건입니다.\n", expected_revision=first.revision)
        self.claim()
        with self.assertRaises(InputConflictError):
            self.write(edited.revision)
        # 바뀐 문서로 기준을 다시 잡아도 사람이 확인한 판본이 아니므로 저장하지 않는다.
        job = self.query()
        self.inputs.prepare(self.job_id, **self.scope, run_id=job["run_id"], expected_job_revision=job["job_revision"],
            stage="read_source", rebase=True, rebase_reason="편집 후 재개", authorize=self.auth)
        with self.assertRaises(ResultError) as rejected:
            self.write(edited.revision)
        self.assertEqual(rejected.exception.code, "conflict")
        self.assertEqual(self.store.read("pump.md").revision, edited.revision)

    def test_other_documents_made_from_the_same_source_are_listed(self):
        first = parse_document(self.first().content)
        self.store.save("pump-2.md", render_document("예전 방식의 새 문서\n", title="Pump", source=first.metadata["source"]),
                        expected_revision=None)
        self.upload("A pump moves oil.\n")
        self.assertEqual(self.preview()["other_documents"], ["pump-2.md"])


class CompareTests(unittest.TestCase):
    def counts(self, before, after):
        value = compare(before, after)
        return tuple(value[key] for key in ("added", "removed", "changed", "unchanged")), value["changes"]

    def test_shifted_numbers_and_toc_are_not_changes(self):
        counts, changes = self.counts(deck(TITLES), deck([*TITLES[:4], "끼운 장", *TITLES[4:]]))
        self.assertEqual(counts, (1, 0, 0, 13))
        self.assertEqual((changes[0]["kind"], changes[0]["title"]), ("added", "슬라이드 5 · 끼운 장"))
        counts, _ = self.counts(deck(TITLES), deck([*TITLES[:4], *TITLES[5:]]))
        self.assertEqual(counts, (0, 1, 0, 12))

    def test_changed_line_is_shown_with_its_neighbours_only(self):
        lines = "\n".join(f"{n}번째 규칙" for n in range(900))
        counts, [change] = self.counts(deck(TITLES, {TITLES[3]: lines}),
                                       deck(TITLES, {TITLES[3]: lines.replace("850번째 규칙", "850번째 바뀐 규칙")}))
        self.assertEqual(counts, (0, 0, 1, 12))
        self.assertEqual(change["before"], "849번째 규칙\n850번째 규칙\n851번째 규칙")
        self.assertEqual(change["after"], "849번째 규칙\n850번째 바뀐 규칙\n851번째 규칙")
        self.assertFalse(change["truncated"])
        body = deck(TITLES, {TITLES[3]: lines}).split("\n")
        self.assertEqual(body[change["before_line"]], "849번째 규칙")

    def test_only_a_copied_toc_is_left_out(self):
        for before, after in (("## 목차\n- 납기 5일\n\n## 가\n본문\n", "## 목차\n- 납기 10일\n\n## 가\n본문\n"),
                              (deck(TITLES), deck(TITLES).replace("- 슬라이드 3 · ", "- 슬라이드 3 · 납기 10일 "))):
            with self.subTest(before=before[:20]):
                self.assertEqual(sum(self.counts(before, after)[0][:3]), 1)

    def test_removed_toc_row_and_removed_number_are_changes(self):
        base = deck(TITLES)
        row = next(line for line in base.splitlines(keepends=True) if line.startswith("- 슬라이드 3 · "))
        self.assertEqual(sum(self.counts(base, base.replace(row, "", 1))[0][:3]), 1)
        self.assertEqual(self.counts("## 슬라이드 3\n본문\n", "## 슬라이드\n본문\n")[0], (0, 0, 1, 0))

    def test_many_identical_pages_are_compared_quickly(self):
        pages = "".join(f"## 쪽 {n}\n\n" for n in range(1, 32001))
        started = perf_counter()
        self.assertEqual(self.counts(pages, pages + "## 새 절\n본문\n")[0], (1, 0, 0, 32000))
        self.assertLess(perf_counter() - started, 10)

    def test_many_changed_sections_are_compared_quickly(self):
        def text(word):
            return "".join(f"## 절 {n}\n{word}\n" for n in range(2700))
        started = perf_counter()
        self.assertEqual(self.counts(text("가"), text("나"))[0], (0, 0, 2700, 0))
        self.assertLess(perf_counter() - started, 5)


class ShiftedPartTests(unittest.TestCase):
    SIZE = 1200

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "cache"

    def parts(self, source):
        store = PartStore(self.root, {"key": "k"}).open(revision(source))
        coordinates = inputs.source_coordinates(source)
        return store, coordinates, store.plan(source, part_characters=self.SIZE, coordinates=coordinates)

    def fill(self, source, reason=None):
        store, coordinates, parts = self.parts(source)
        for part in parts:
            value = payload(inputs._line_view(source, part, coordinates)[0]["number"])
            if reason:
                value["diagnostics"]["findings"][1]["reason"] = reason
            store.save(part, source=source, coordinates=coordinates, payload=value, execution={"provider": "codex"})
        store.complete()
        return parts

    def found(self, source):
        store, coordinates, parts = self.parts(source)
        self.assertEqual("".join(source[part["start"]:part["end"]] for part in parts), source)
        return parts, [store.find(part, source=source, coordinates=coordinates, identity={
            "index": part["index"], "sha256": part["sha256"], "source_revision": revision(source)}) for part in parts]

    def test_inserted_and_removed_slides_only_extract_what_changed(self):
        self.fill(deck(TITLES))
        for titles, fresh in (([*TITLES[:6], "끼운 장", *TITLES[6:]], 2), ([*TITLES[:6], *TITLES[7:]], 1)):
            source = deck(titles)
            parts, found = self.found(source)
            missing = [source[part["start"]:part["end"]] for part, value in zip(parts, found) if value is None]
            with self.subTest(count=len(titles)):
                self.assertLessEqual(len(missing), fresh)
                self.assertTrue(all(row["payload"]["segment"]["source_revision"] == revision(source) for row in found if row))

    def test_moved_lines_point_at_the_same_text(self):
        old, new = deck(TITLES), deck(["끼운 장", *TITLES])
        old_lines, new_lines = old.splitlines(), new.splitlines()
        parts, found = (self.fill(old), self.found(new))
        checked = 0
        for part, value in zip(*found):
            if value is None:
                continue
            start = value["payload"]["submission"]["relations"][0]["subject"]["start_line"]
            row = new_lines[start - 1]
            self.assertIn(numbered_sections.shape(row + "\n", copied=False), [numbered_sections.shape(line + "\n", copied=False) for line in old_lines])
            self.assertEqual(new[part["start"]:].splitlines()[0], row)
            checked += 1
        self.assertGreater(checked, len(parts) // 2)

    def shift(self, before, after):
        lines = {"number": 1, "last": 99, "anchor": 1}
        return part_shift.Shift(before, after, before_lines=lines, after_lines=lines)

    def test_slide_numbers_written_by_the_ai_follow_and_unclear_ones_are_extracted_again(self):
        shift = self.shift("## 슬라이드 3 · 가\n\n본문\n", "## 슬라이드 4 · 가\n\n본문\n")
        self.assertEqual(shift.renumber({"a": ["슬라이드 3의 표", "3쪽", "3개 항목"]}), {"a": ["슬라이드 4의 표", "4쪽", "3개 항목"]})
        for text in ("슬라이드 3~5의 표", "슬라이드 3, 5의 표", "슬라이드 9를 본다", "슬라이드 3개", "슬라이드 3 및 4 참조", "총 3페이지", "2, 3쪽", "2,3쪽"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                shift.renumber(text)

    def test_body_that_mentions_another_slide_is_extracted_again(self):
        with self.assertRaises(ValueError):
            self.shift("## 슬라이드 3 · 가\n\n슬라이드 7 참조\n", "## 슬라이드 4 · 가\n\n슬라이드 7 참조\n")
        # 검사 결과를 찍은 화면의 "9/9" 다음 줄 "Press"나 "pages"는 쪽 번호가 아니다.
        self.shift("## 슬라이드 3 · 가\n\nLines 9/9\nPress n\n9 Press\n", "## 슬라이드 4 · 가\n\nLines 9/9\nPress n\n9 Press\n")
        self.shift("## 슬라이드 3 · 가\n\n슬라이드 7 참조\n", "## 슬라이드 3 · 가\n\n슬라이드 7 참조\n")

    def test_slide_range_moves_only_when_both_ends_move_together(self):
        def text(*numbers):
            return "".join(f"## 슬라이드 {n} · 제목{k}\n\n본문\n" for k, n in enumerate(numbers))
        self.assertEqual(self.shift(text(96, 97, 98), text(97, 98, 99)).renumber("슬라이드 96~98의 범위"), "슬라이드 97~99의 범위")
        with self.assertRaises(ValueError):
            self.shift(text(96, 97, 98), text(96, 97, 99)).renumber("슬라이드 96~98의 범위")

    def test_names_that_look_like_page_numbers_are_extracted_again(self):
        before, after = "## 슬라이드 3 · P3 단가, P4 제외\n\n단가 10원.\n", "## 슬라이드 4 · P3 단가, P4 제외\n\n단가 10원.\n"
        with self.assertRaises(ValueError):
            self.shift(before, after)

    def test_edited_toc_is_read_by_the_ai_again(self):
        source = deck(TITLES)
        self.fill(source)
        edited = source.replace("- 슬라이드 2 · ", "- 슬라이드 2 · 납기는 10일 ", 1)
        self.assertIsNone(self.found(edited)[1][0])

    def test_toc_evidence_follows_its_own_row_and_range_ends_follow_the_toc(self):
        before, after = "## 목차\n\n- 슬라이드 2 · 가동 조건\n", "## 목차\n\n- 슬라이드 2 · 가동 조건\n- 슬라이드 3 · 정지 조건\n"
        shift = self.shift(before, after)
        self.assertEqual((shift.anchor(3), shift.line(3), shift.bound(3)), (3, 3, 4))
        shift = self.shift(before, "## 목차\n\n- 슬라이드 1 · 끼움\n- 슬라이드 3 · 가동 조건\n")
        with self.assertRaises(ValueError):
            shift.renumber("슬라이드 2의 조건")

    def test_last_line_without_a_break_can_move(self):
        shift = self.shift("## 슬라이드 3 · 가\n\n본문", "## 슬라이드 4 · 가\n\n본문")
        self.assertEqual(shift.anchor(3), 3)

    def test_grown_toc_is_split_again(self):
        self.fill(deck(TITLES))
        source = deck([*(f"새 장 {n}" for n in range(300)), *TITLES])
        for part in self.found(source)[0]:
            self.assertLessEqual(part["end"] - part["start"], self.SIZE * 5 // 4)

    def test_code_fence_headings_do_not_split_sections(self):
        text = "## 하나\n```\n## 아님\n```\n## 둘\n"
        self.assertEqual([text[a:b].split("\n")[0] for a, b in numbered_sections.split(text)], ["## 하나", "## 둘"])


class UpdateTransportTests(unittest.IsolatedAsyncioTestCase):
    setup_server = draft_workflow.DraftWorkflowTests.setup_server
    graph_writes = draft_workflow.DraftWorkflowTests.graph_writes

    async def post(self, path, body, status=201):
        import httpx2
        async with httpx2.AsyncClient(base_url=self.base, headers={"Authorization": "Bearer " + self.user["token"]}) as http:
            response = await http.post(f"/api/v1/tenants/{self.tenant}/{path}", json=body)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()["data"]

    async def register(self, text, *, previous=None):
        body = {"request_id": uuid4().hex, "title": "Deck", "format": "txt", "content": text}
        if previous:
            body["expected_registration_revision"] = previous["registration_revision"]
        source = await self.post(f"sources/{previous['source_id']}/versions" if previous else "sources", body)
        request = {"title": "Deck", "document": "deck.md", "source_ref": {key: source[key] for key in (
            "source_id", "source_version", "source_sha256", "registration_revision")}}
        plan = await self.post("analysis-jobs/registration-preview", request, 200)
        if plan["status"] == "update":
            request["base_revision"] = plan["base_revision"]
        job = await self.post("analysis-jobs/registrations", {"request_id": uuid4().hex, **request})
        adapter = LargeAdapter()
        adapter.part_characters = 4096
        result = await prepare(base_url=self.base, tenant=self.tenant, job_id=job["job_id"], token=self.user["token"],
            work_dir=self.root / f"work-{job['job_id']}", adapter=adapter, part_cache=self.root / "part-cache")
        self.assertEqual(result["ai_execution"]["status"], "stored")
        return source, plan, adapter.calls

    @isolated_server
    async def test_second_version_reuses_unchanged_parts_of_the_same_document(self):
        titles = [f"제목{chr(0xAC00 + n)}" for n in range(40)]
        bodies = {title: f"{title} 본문 " * 120 for title in titles}
        source, plan, total = await self.register(deck(titles, bodies))
        self.assertEqual(plan["status"], "new")
        self.assertGreater(total, 6)
        edited = {**bodies, titles[20]: bodies[titles[20]] + "고친 문장."}
        source, plan, calls = await self.register(deck(titles, edited), previous=source)
        self.assertEqual((plan["status"], plan["changed"], plan["added"]), ("update", 1, 0))
        self.assertLessEqual(calls, 2)
        moved = [*titles[:20], "끼운 장", *titles[20:]]
        source, plan, calls = await self.register(deck(moved, edited), previous=source)
        self.assertEqual((plan["changed"], plan["added"]), (0, 1))
        self.assertLessEqual(calls, 3)
        store = self.policy.authorize(self.user["token"], self.tenant, "read").store
        self.assertEqual(parse_document(store.read("deck.md").content).body, deck(moved, edited))
        self.assertEqual(OntologyStore(store).query("deck.md")["status"], "ready")
        self.assertEqual(len(self.graph_writes()), 3)


if __name__ == "__main__":
    unittest.main()
