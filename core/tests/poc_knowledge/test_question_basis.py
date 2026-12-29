"""전체 질문 근거의 불변 분리 저장을 격리 자료에서 확인한다."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.knowledge_pack import pack_knowledge, unpack_knowledge
from core.modules.knowledge.aggregation import prepare_question
from core.modules.personal import question_basis as module
from core.modules.personal.question_basis import QuestionBasisStore, describe_basis, is_basis_reference
from core.modules.personal.workflow_io import observe_basis
from core.modules.personal.store import PersonalCorruptError, PersonalLimitError
from core.modules.sources import files
from core.tests.poc_knowledge.test_storage import KnowledgeFixture, ACTOR


class QuestionBasisTests(KnowledgeFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.document()
        self.generate()
        self.scope = SimpleNamespace(store=self.wiki, **ACTOR)
        self.store = QuestionBasisStore(self.scope)
        self.basis = prepare_question(self.wiki, ACTOR, documents=["a.md"],
            required_documents=["a.md"], claims=[], source_refs=[])

    def changed(self, **values):
        basis = {**deepcopy(self.basis), **values}
        basis.pop("snapshot_revision")
        return {**basis, "snapshot_revision": canonical_json_hash(basis)}

    def large(self):
        return self.changed(verified_history_text="원문·조건과 예외 😀\n" * 100000)

    def preserved_files(self, directory):
        return {p.relative_to(directory).as_posix(): p.read_bytes()
            for p in directory.rglob("*") if p.is_file() and not p.is_symlink()}

    def parts(self):
        return sorted(self.store.parts_root.glob("*.txt"))

    def test_repeated_knowledge_is_stored_once_and_restored_exactly(self):
        knowledge = self.basis["documents"][0]["knowledge"]
        original = deepcopy(knowledge)
        edited = deepcopy(knowledge)
        edited["current_claims"][0]["reviewed_value"]["qualifiers"] = {"condition": "사람이 고친 조건"}
        edited["effective_graph"]["relations"] = []
        edited["claims"].append({"claim_id": "x", "value": None, "reviewed_value": True})
        for value in (knowledge, edited, {"status": "unavailable", "claims": [], "machine_graph": {"entities": []}}):
            packed = pack_knowledge(value)
            self.assertEqual(canonical_json_bytes(unpack_knowledge(packed)), canonical_json_bytes(value))
        self.assertEqual(knowledge, original)
        relation = canonical_json_bytes(knowledge["claims"][0]["value"]).strip()
        self.assertEqual(canonical_json_bytes(knowledge).count(relation), 6)
        self.assertEqual(canonical_json_bytes(pack_knowledge(knowledge)).count(relation), 1)
        broken = pack_knowledge(knowledge)
        broken["value"]["claims"] = [len(broken["items"])]
        with self.assertRaises(ValueError):
            unpack_knowledge(broken)

    def test_documents_share_stored_parts_across_questions_in_any_order(self):
        rows = [{**deepcopy(self.basis["documents"][0]), "document": f"{n}.md", "content": f"{n} 원문\n" * 60000} for n in range(3)]
        self.store.freeze(self.changed(documents=rows))
        before = {part.name for part in self.parts()}
        turned = self.changed(documents=rows[::-1])
        self.assertEqual(self.store.load(self.store.freeze(turned)), turned)
        self.assertLessEqual(len({part.name for part in self.parts()} - before), 1)

    def publish_version_one(self, basis):
        """0.8.x까지 쓰던, 묶음마다 구성 파일을 모두 가진 형식을 그대로 만든다."""
        raw = canonical_json_bytes(basis)
        reference, text = self.store._reference(basis, sha256(raw).hexdigest()), raw.decode("utf-8")
        size = module._PART_CHARACTERS
        components = {f"part-{index:04d}": text[start:start + size]
            for index, start in enumerate(range(0, len(text), size))}
        manifest = {"schema_version": 1, "kind": module.REFERENCE_KIND, "basis_id": reference["basis_id"],
            "snapshot_revision": basis["snapshot_revision"], "binding": self.store.binding,
            "raw_size_bytes": len(raw), "reference_revision": canonical_json_hash(reference),
            "components": module.immutable_files.descriptors(components)}
        with self.store.personal._coordination(create=True):
            module.immutable_files.publish(self.wiki, self.store._path(reference["basis_id"]), manifest, components,
                                           maximum=module._MAX_STORED_BYTES)
        return reference

    def test_descriptor_does_not_write_or_change_input(self):
        basis = self.large()
        original = deepcopy(basis)
        tree = self.tree()
        value = describe_basis(basis)
        self.assertEqual(self.tree(), tree)
        self.assertEqual(basis, original)
        self.assertFalse(is_basis_reference(value))
        self.assertNotIn("verified_history_text", value)
        self.assertNotIn("content", value["documents"][0])
        self.assertNotIn("knowledge", value["documents"][0])
        self.assertEqual(value["documents"][0]["id"], "d1")
        self.assertEqual(value["documents"][0]["title"], "A uses B.")
        self.assertEqual(value["documents"][0]["graph_revision"], basis["documents"][0]["knowledge"]["graph_revision"])
        for key in ("scope", "snapshot_revision", "complete", "can_prepare", "truncated", "skipped"):
            self.assertEqual(value[key], basis[key])

    def test_large_unicode_basis_round_trips_and_each_file_stays_below_json_cap(self):
        basis = self.large()
        original = deepcopy(basis)
        self.assertGreater(len(canonical_json_bytes(basis)), 1024 * 1024)
        reference = self.store.freeze(basis)
        self.assertTrue(is_basis_reference(reference))
        self.assertLess(len(canonical_json_bytes(reference)), 128 * 1024)
        self.assertEqual(self.store.load(reference), basis)
        self.assertEqual(basis, original)
        self.assertGreater(len(self.parts()), 1)
        self.assertTrue(all(p.stat().st_size < 1024 * 1024 for p in self.parts()))
        loaded = self.store.load(reference)
        loaded["documents"].clear()
        self.assertEqual(self.store.load(reference), original)

    def test_same_basis_reuses_immutable_files_and_works_under_parent_lock(self):
        reference = self.store.freeze(self.basis)
        path = self.store._path(reference["basis_id"])
        before = self.preserved_files(path)
        mtimes = {p.name: p.stat().st_mtime_ns for p in path.iterdir()}
        self.assertEqual(self.store.freeze(deepcopy(self.basis)), reference)
        self.assertEqual(self.preserved_files(path), before)
        self.assertEqual({p.name: p.stat().st_mtime_ns for p in path.iterdir()}, mtimes)
        with self.store.personal._coordination():
            self.assertEqual(self.store.load(reference), self.basis)

    def test_concurrent_same_basis_has_one_publication(self):
        basis = self.large()
        barrier = Barrier(4)
        def freeze():
            barrier.wait()
            return QuestionBasisStore(self.scope).freeze(basis)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: freeze(), range(4)))
        self.assertTrue(all(value == results[0] for value in results))
        self.assertEqual(files.entries(self.wiki, self.store.root, maximum=10), [results[0]["basis_id"]])
        self.assertEqual(self.store.load(results[0]), basis)

    def test_owner_tenant_and_profile_roots_do_not_read_another_binding(self):
        reference = self.store.freeze(self.basis)
        for values in ({"user_id": "bob"}, {"tenant": "other-team"}, {"profile_id": "other-view"}):
            with self.subTest(values=values):
                scope = SimpleNamespace(store=self.wiki, **{**ACTOR, **values})
                other = QuestionBasisStore(scope)
                self.assertNotEqual(other.root, self.store.root)
                with self.assertRaises(FileNotFoundError):
                    other.load(reference)
                changed = deepcopy(self.basis)
                changed["scope"]["profile"].update(values)
                changed.pop("snapshot_revision")
                changed["snapshot_revision"] = canonical_json_hash(changed)
                own = other.freeze(changed)
                self.assertEqual(other.load(own), changed)
                self.assertEqual(self.store.load(reference), self.basis)

    def test_wrong_binding_or_changed_snapshot_is_rejected_before_publication(self):
        before = self.tree()
        changed = deepcopy(self.basis)
        changed["scope"]["profile"]["user_id"] = "bob"
        changed.pop("snapshot_revision")
        changed["snapshot_revision"] = canonical_json_hash(changed)
        with self.assertRaises(PersonalCorruptError):
            self.store.freeze(changed)
        broken = deepcopy(self.basis)
        broken["documents"][0]["content"] = "Changed after preparation"
        with self.assertRaises(PersonalCorruptError):
            self.store.freeze(broken)
        self.assertEqual(self.tree(), before)

    def test_tampered_reference_and_traversal_do_not_change_existing_files(self):
        reference = self.store.freeze(self.basis)
        before = self.tree()
        for patch_value in ({"basis_id": "../a"}, {"snapshot_revision": "f" * 64},
                            {"documents": []}, {"extra": "not a reference field"}):
            with self.subTest(patch_value=patch_value), self.assertRaises(PersonalCorruptError):
                self.store.load({**reference, **patch_value})
        self.assertEqual(self.tree(), before)

    def test_missing_or_tampered_component_is_corrupt_without_repair(self):
        reference = self.store.freeze(self.large())
        part = self.parts()[0]
        original = part.read_bytes()
        part.write_bytes(b"invalid replacement")
        with self.assertRaises(PersonalCorruptError):
            self.store.load(reference)
        self.assertEqual(part.read_bytes(), b"invalid replacement")
        part.write_bytes(original)
        part.unlink()
        with self.assertRaises(PersonalCorruptError):
            self.store.load(reference)
        self.assertFalse(part.exists())

    def test_symlink_components_are_rejected(self):
        reference = self.store.freeze(self.basis)
        part = self.parts()[0]
        other = self.root / "unrelated.txt"
        other.write_bytes(part.read_bytes())
        part.unlink()
        part.symlink_to(other)
        with self.assertRaises(PersonalCorruptError):
            self.store.load(reference)
        self.assertTrue(part.is_symlink())

    def test_manifest_binding_or_descriptor_tamper_is_rejected(self):
        reference = self.store.freeze(self.basis)
        path = self.store._path(reference["basis_id"])
        manifest_path = path / "manifest.json"
        original = files.read_json(self.wiki, manifest_path)
        bad = deepcopy(original)
        bad["binding"]["user_id"] = "bob"
        files.write_json(self.wiki, manifest_path, bad)
        with self.assertRaises(PersonalCorruptError):
            self.store.load(reference)
        bad = deepcopy(original)
        bad["parts"][0].pop("sha256")
        files.write_json(self.wiki, manifest_path, bad)
        with self.assertRaises(PersonalCorruptError):
            self.store.freeze(self.basis)
        self.assertEqual(files.read_json(self.wiki, manifest_path), bad)

    def test_similar_questions_share_unchanged_parts(self):
        first, second = self.large(), None
        reference = self.store.freeze(first)
        before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in self.parts()}
        second = {**deepcopy(first), "z_question": "다른 질문"}
        second.pop("snapshot_revision")
        second["snapshot_revision"] = canonical_json_hash(second)
        other = self.store.freeze(second)
        after = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in self.parts()}
        self.assertNotEqual(reference["basis_id"], other["basis_id"])
        self.assertEqual({key: after[key] for key in before}, before)
        self.assertLessEqual(len(after) - len(before), 2)
        self.assertEqual(self.store.load(reference), first)
        self.assertEqual(self.store.load(other), second)

    def test_earlier_format_stays_readable_and_unchanged(self):
        reference = self.publish_version_one(self.large())
        path = self.store._path(reference["basis_id"])
        before = self.preserved_files(path)
        self.assertEqual(self.store.freeze(self.large()), reference)
        added = self.store.freeze(self.basis)
        self.assertEqual(self.store.load(reference), self.large())
        self.assertEqual(self.store.load(added), self.basis)
        self.assertEqual(self.preserved_files(path), before)

    def test_number_of_retained_questions_is_not_limited(self):
        references = [(self.store.freeze(basis), basis)
                      for basis in (self.changed(extra=f"question {index}") for index in range(230))]
        self.assertEqual(len({reference["basis_id"] for reference, _ in references}), 230)
        self.assertTrue(all(self.store.load(reference) == basis for reference, basis in references[::50]))

    def test_personal_records_are_not_limited_and_reused_listing_stays_current(self):
        personal, made = self.store.personal, []
        for index in range(230):
            made.append(personal.create("conversations", f"{index:032x}", {"n": index}, {"title": f"대화 {index}"},
                                        "alice", before_commit=lambda: None)["record"])
        def titles():
            rows, cursor = {}, None
            while True:
                page = personal.list("conversations", scope_key="s", limit=50, cursor=cursor)
                rows.update({row["id"]: row for row in page["items"]})
                cursor = page["next_cursor"]
                if cursor is None:
                    return rows
        first = titles()
        self.assertEqual(len(first), 230)
        with patch.object(type(personal), "_read", side_effect=AssertionError("unchanged records are reused")):
            self.assertEqual(titles(), first)
        record = made[7]
        personal.append("conversations", record["id"], "f" * 32, first[record["id"]]["revision"], {"q": 1},
                        {"role": "user", "content": "질문"}, "alice", before_commit=lambda: None)
        after = titles()
        self.assertEqual((after[record["id"]]["status"], after[record["id"]]["turn_count"]), ("waiting", 1))
        self.assertNotEqual(after[record["id"]]["revision"], first[record["id"]]["revision"])
        path = personal._path("conversations", made[9]["id"])
        path.write_bytes(b"{}")
        with self.assertRaises(PersonalCorruptError):
            titles()

    def test_long_conversation_continues_past_previous_length_limits(self):
        personal = self.store.personal
        made = personal.create("conversations", "a" * 32, {"n": 1}, {"title": "긴 대화"}, "alice", before_commit=lambda: None)
        revision, record_id = made["revision"], made["record"]["id"]
        for index in range(130):
            made = personal.append("conversations", record_id, f"{index:032x}", revision, {"q": index},
                {"role": "user", "content": "가" * 3000}, "alice", before_commit=lambda: None)
            revision = made["revision"]
        path = personal._path("conversations", record_id)
        self.assertGreater(path.stat().st_size, 1024 * 1024)
        self.assertEqual(len(personal.read("conversations", record_id)["record"]["events"]), 130)
        before = path.read_bytes()
        with patch("core.modules.personal.store.MAX_CONVERSATION_BYTES", len(before) + 10), self.assertRaises(PersonalLimitError):
            personal.append("conversations", record_id, "f" * 32, revision, {"q": 1}, {"role": "user", "content": "더"},
                            "alice", before_commit=lambda: None)
        self.assertEqual(path.read_bytes(), before)

    def test_damaged_part_is_noticed_after_an_earlier_successful_check(self):
        reference = self.store.freeze(self.large())
        self.assertEqual(observe_basis(self.wiki, reference, ACTOR)["status"], "current")
        with patch.object(QuestionBasisStore, "load", side_effect=AssertionError("unchanged evidence was read again")):
            self.assertEqual(observe_basis(self.wiki, reference, ACTOR)["status"], "current")
        part = max(self.parts(), key=lambda p: p.stat().st_size)
        part.write_bytes(b"x" * part.stat().st_size)
        with self.assertRaises(PersonalCorruptError):
            observe_basis(self.wiki, reference, ACTOR)

    def test_damaged_shared_part_is_not_reused_or_repaired(self):
        self.store.freeze(self.large())
        part = max(self.parts(), key=lambda p: p.stat().st_size)
        damaged = b"x" * part.stat().st_size
        part.write_bytes(damaged)
        changed = {**self.large(), "z_question": "새 질문"}
        changed.pop("snapshot_revision")
        changed["snapshot_revision"] = canonical_json_hash(changed)
        with self.assertRaises(PersonalCorruptError):
            self.store.freeze(changed)
        self.assertEqual(part.read_bytes(), damaged)

    def test_part_failure_publishes_no_bundle_and_can_be_repeated(self):
        original, calls = module.immutable_files.write_text, []
        def fail_second(store, path, text):
            calls.append(path)
            if len(calls) == 2:
                raise OSError("isolated write failure")
            return original(store, path, text)
        with patch.object(module.immutable_files, "write_text", side_effect=fail_second), self.assertRaises(OSError):
            self.store.freeze(self.large())
        self.assertEqual(files.entries(self.wiki, self.store.root, maximum=10), [])
        self.assertFalse(list(self.store.parts_root.glob(".pending-*")))
        (self.store.parts_root / ".pending-interrupted").write_bytes(b"left by a stopped process")
        reference = self.store.freeze(self.large())
        self.assertEqual(self.store.load(reference), self.large())
        self.assertTrue((self.store.parts_root / ".pending-interrupted").exists())

    def test_partial_basis_is_described_but_cannot_be_frozen(self):
        basis = self.changed(complete=False, can_prepare=False, skipped=[{"code": "capture_limit"}], truncated=True)
        before = self.tree()
        self.assertFalse(describe_basis(basis)["can_prepare"])
        with self.assertRaises(ValueError):
            self.store.freeze(basis)
        self.assertEqual(self.tree(), before)

    def test_size_limit_rejects_without_altering_prior_bundle(self):
        reference = self.store.freeze(self.basis)
        path = self.store._path(reference["basis_id"])
        before = self.preserved_files(path)
        changed = self.changed(extra="a new immutable version")
        with patch.object(module, "MAX_BASIS_BYTES", 1024), self.assertRaises(PersonalLimitError):
            self.store.freeze(changed)
        self.assertEqual(self.preserved_files(path), before)
        self.assertEqual(self.store.load(reference), self.basis)

    def test_publication_failure_preserves_prior_bundle_and_removes_own_pending(self):
        reference = self.store.freeze(self.basis)
        path = self.store._path(reference["basis_id"])
        before = self.preserved_files(path)
        with patch.object(module.immutable_files.os, "rename", side_effect=OSError("isolated rename failure")):
            with self.assertRaises(OSError):
                self.store.freeze(self.changed(extra="new"))
        self.assertEqual(self.preserved_files(path), before)
        self.assertEqual(files.entries(self.wiki, self.store.root, maximum=10), [reference["basis_id"]])
        self.assertEqual(self.store.load(reference), self.basis)

    def test_cleanup_failure_is_attached_to_original_failure_without_retry(self):
        reference = self.store.freeze(self.basis)
        path = self.store._path(reference["basis_id"])
        before = self.preserved_files(path)
        original_unlink = Path.unlink
        def deny_own_cleanup(value, *args, **kwargs):
            if any(part.startswith(".pending-") for part in value.parts):
                raise PermissionError("isolated cleanup failure")
            return original_unlink(value, *args, **kwargs)
        with patch.object(module.immutable_files.os, "rename", side_effect=OSError("isolated publication failure")) as rename:
            with patch.object(Path, "unlink", deny_own_cleanup):
                with self.assertRaises(OSError) as raised:
                    self.store.freeze(self.changed(extra="new version"))
        self.assertEqual(rename.call_count, 1)
        self.assertTrue(raised.exception.cleanup_failures)
        self.assertTrue(all(".pending-" in row["path"] for row in raised.exception.cleanup_failures))
        self.assertEqual(self.preserved_files(path), before)
        self.assertEqual(self.store.load(reference), self.basis)

    def test_oversized_component_is_rejected_before_common_bundle_read(self):
        reference = self.store.freeze(self.basis)
        part = self.parts()[0]
        part.write_bytes(b"x" * (module._MAX_PART_BYTES + 1))
        with patch.object(module.immutable_files, "load") as load:
            with self.assertRaises(PersonalCorruptError):
                self.store.load(reference)
        load.assert_not_called()

    def test_old_wiki_and_history_are_unchanged_and_old_basis_stays_exact(self):
        source = self.wiki.read("a.md")
        reference = self.store.freeze(self.basis)
        changed = self.wiki.save("a.md", source.content + "A newer fact.\n", expected_revision=source.revision)
        history = changed.history_path.read_bytes()
        self.assertEqual(self.store.load(reference), self.basis)
        self.assertEqual(self.wiki.read("a.md").revision, changed.revision)
        self.assertEqual(changed.history_path.read_bytes(), history)
        self.assertEqual(sha256(history).hexdigest(), source.revision)

    def test_original_and_web_descriptors_keep_origin_without_copying_text(self):
        source_ref = {"source_id": "a" * 32, "source_version": "b" * 32, "source_sha256": "c" * 64}
        web = {"query": "isolated example", "status": "complete", "warnings": [], "sources": [{
            "url": "https://example.com/reference", "title": "Source title", "content": "Full web text\n",
            "content_sha256": sha256(b"Full web text\n").hexdigest(), "retrieved_at": "2026-11-06T00:00:00Z"}]}
        basis = self.changed(originals=[{"source_ref": source_ref, "manifest": {"title": "Original title"},
                                        "content": "Exact original text\n"}], web=web)
        descriptor = describe_basis(basis)
        self.assertEqual(descriptor["originals"][0]["id"], "o1")
        self.assertEqual(descriptor["originals"][0]["source_ref"], source_ref)
        self.assertEqual(descriptor["web"]["sources"][0]["id"], "w1")
        self.assertNotIn("content", descriptor["web"]["sources"][0])
        reference = self.store.freeze(basis)
        self.assertEqual(self.store.load(reference), basis)

    def test_material_line_count_keeps_unicode_separators_inside_original_line(self):
        self.document("unicode.md", body="A\u2028B\r\nC\u2029D\n", plain=True)
        basis = prepare_question(self.wiki, ACTOR, documents=["unicode.md"],
            required_documents=[], claims=[], source_refs=[])
        descriptor = describe_basis(basis)
        self.assertEqual(descriptor["documents"][0]["line_count"], 2)
        self.assertEqual(self.store.load(self.store.freeze(basis)), basis)


if __name__ == "__main__":
    unittest.main()
