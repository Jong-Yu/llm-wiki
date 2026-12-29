"""D-072/073 지식 저장 계약. 모든 쓰기는 TemporaryDirectory에 한정한다."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import stat
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch
from uuid import uuid4

from core.common.json_codec import canonical_json_bytes
from core.modules.documents.metadata import parse_document, render_document, DocumentMetadataError
from core.modules.documents.store import WikiStore, RevisionConflictError
from core.modules.documents.listing import list_documents, InvalidCursorError
from core.modules.ontology.store import OntologyStore
from core.modules.ontology.storage import KnowledgeStorageConflict, legacy_key
from core.modules.ontology.validation import _graph
from core.modules.ontology.errors import OntologyValidationError, OntologyCorruptError
from core.modules.ontology.connections import _source_links
from core.modules.reviews.store import ReviewStore
from core.modules.reviews.contracts import ReviewConflictError, ReviewCorruptError
from core.modules.reviews.values import _input
from core.modules.knowledge.catalogue import list_catalogue
from core.modules.knowledge.capture import ConceptCapture
from core.modules.knowledge.concepts import ConceptStore
from core.modules.knowledge.impact import ImpactStore
from core.modules.knowledge.impact_history import _review_prefix
from core.modules.knowledge.impact import ImpactStore
from core.modules.knowledge.aggregation import lookup_question, prepare_question, review_queue
from core.modules.knowledge.question_index import discover
from core.modules.correspondences.store import CorrespondenceStore
from core.modules.correspondences.contracts import CorrespondenceConflictError, CorrespondenceLimitError, CorrespondenceValidationError
from core.modules.sources.store import SourceStore
from tools import transition_check
from tools.transition_check import check_transition


ACTOR = dict(user_id="alice", tenant="team", profile_id="all", domain=None,
             viewpoint=None, policy_revision="0" * 64, access_revision="1" * 64)
OLD_ACTOR = {key: value for key, value in ACTOR.items() if key != "access_revision"}
BODY = "A uses B.\n"
ENTITIES = [{"id": char.lower(), "label": char, "type": "system", "evidence": BODY.strip()} for char in "AB"]
RELATIONS = [{"subject": "a", "predicate": "uses", "object": "b", "evidence": BODY.strip()}]
# 근거로 정하지 못해 사람의 판단을 기다리는 후보(D-199).
CANDIDATES = [{"id": "maybe", "subject": "b", "predicate": "depends_on", "object": "a", "evidence": None,
               "reason": "원문에 방향이 없다.", "question": "B가 A에 의존합니까?"}]


class KnowledgeFixture:
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.wiki = WikiStore(self.root)
        self.ontology = OntologyStore(self.wiki)
        self.reviews = ReviewStore(self.wiki)

    def document(self, name="a.md", *, body=BODY, title="A uses B.", plain=False):
        content = body if plain else render_document(body, title=title)
        self.wiki.save(name, content, expected_revision=None)
        return self.wiki.read(name)

    def generate(self, name="a.md", **kwargs):
        return self.ontology.generate(name, self.wiki.read(name).revision, deepcopy(ENTITIES), deepcopy(RELATIONS), **kwargs)

    def accept(self, name="a.md", actor=ACTOR):
        current = self.reviews.query(name)
        return self.reviews.review(name, action="accept", claim_id=current["claims"][0]["claim_id"],
            expected_state_revision=current["state_revision"], reason="isolated contract test", actor=actor)

    def tree(self):
        # Durable invalidation intents may advance even when publication fails.
        # Preservation assertions cover canonical files, not coordination state.
        return {path.relative_to(self.root).as_posix(): path.read_bytes()
                for path in self.root.rglob("*") if path.is_file() and not path.is_symlink()
                and path.relative_to(self.root).as_posix() != ".storage.lock"
                and path.relative_to(self.root).parts[0] != "_index"}


class KnowledgeStorageTests(KnowledgeFixture, unittest.TestCase):
    @unittest.skipUnless(os.name == "posix", "파일 디스크립터 한도는 POSIX에서 검사한다.")
    def test_transition_scans_and_rechecks_more_siblings_than_open_files(self):
        import resource

        root = self.root / "wide"
        for index in range(100):
            (root / "wiki" / str(index)).mkdir(parents=True)
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        try:
            resource.setrlimit(resource.RLIMIT_NOFILE, (min(64, soft), hard))
            report = check_transition(root, tenant="team")
        finally:
            resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
        self.assertTrue(report["inspection_passed"], report["blockers"])
        self.assertTrue(report["source"]["observed_unchanged"])
        self.assertEqual(report["source"]["directories"], 102)
        limited = check_transition(root, tenant="team", limits={"directories": 100})
        self.assertIn("source:directory_limit", limited["blockers"])

    def test_transition_counts_markdown_and_history_within_capture_budget(self):
        original = self.document(plain=True)
        self.wiki.save("a.md", "수정한 본문", expected_revision=original.revision)
        size = sum(path.stat().st_size for path in self.root.rglob("*") if path.is_file())
        report = check_transition(self.root, tenant="team", limits={"capture_bytes": size})
        self.assertTrue(report["inspection_passed"], report["blockers"])
        self.assertEqual(report["source"]["documents"], 1)
        # 전체 보관본과 변경 기록(changes.json)을 모두 보존 대상으로 센다.
        self.assertEqual(report["source"]["history_files"], 2)
        self.assertEqual(report["source"]["bytes"], size)
        blocked = check_transition(self.root, tenant="team", limits={"capture_bytes": size - 1})
        self.assertIn("source:byte_limit", blocked["blockers"])
        self.assertFalse(blocked["inspection_passed"])

    @unittest.skipUnless(os.name == "posix", "권한 비트는 POSIX에서 검사한다.")
    def test_transition_compares_ownership_and_permissions_of_copies(self):
        self.document()
        with TemporaryDirectory() as directory:
            private = Path(directory).resolve()
            copy = private / "copy"
            shutil.copytree(self.root, copy)
            same = check_transition(self.root, tenant="team", target=copy)
            self.assertTrue(same["inspection_passed"], same["blockers"])
            self.assertEqual((same["comparison"]["ownership_equal"], same["comparison"]["permissions_equal"]), (True, True))
            for path in (copy / "wiki", copy / "wiki/a.md", copy):
                with self.subTest(path=path.name):
                    mode = stat.S_IMODE(path.stat().st_mode)
                    path.chmod(mode ^ 0o004)
                    changed = check_transition(self.root, tenant="team", target=copy)
                    path.chmod(mode)
                    self.assertFalse(changed["inspection_passed"])
                    self.assertTrue(changed["comparison"]["content_equal"])
                    self.assertFalse(changed["comparison"]["permissions_equal"])
                    self.assertTrue(changed["comparison"]["ownership_equal"])
                    self.assertIn("copy_permissions_changed", changed["blockers"])
            # 다른 계정의 파일은 만들 수 없어 복사본을 읽을 때의 소유자 값만 바꾼다.
            real = transition_check._ownership
            inodes = {path.stat().st_ino for path in (copy, *copy.rglob("*"))}
            for field in ("uid", "gid"):
                def foreign(info):
                    value = real(info)
                    return {**value, field: value[field] + 1} if info.st_ino in inodes else value
                report = private / (field + ".json")
                with self.subTest(field=field), patch.object(transition_check, "_ownership", foreign):
                    changed = check_transition(self.root, tenant="team", target=copy, report=report)
                    self.assertFalse(changed["comparison"]["ownership_equal"])
                    self.assertTrue(changed["comparison"]["permissions_equal"])
                    self.assertIn("copy_ownership_changed", changed["blockers"])
                    self.assertNotIn("a.md", json.dumps(changed))
                    self.assertIn("wiki/a.md", json.loads(report.read_bytes())["ownership_differences"]["owner"])

    @unittest.skipUnless(os.name == "posix", "권한 비트는 POSIX에서 검사한다.")
    def test_transition_baseline_detects_permission_changes_and_marks_old_reports(self):
        self.document()
        with TemporaryDirectory() as directory:
            baseline = Path(directory).resolve() / "baseline.json"
            self.assertTrue(check_transition(self.root, tenant="team", report=baseline)["report_written"])
            matched = check_transition(self.root, tenant="team", baseline=baseline)
            self.assertEqual(matched["baseline"], {"status": "matched", "unchanged": True})
            self.assertTrue(matched["inspection_passed"])
            path = self.root / "wiki/a.md"
            mode = stat.S_IMODE(path.stat().st_mode)
            path.chmod(mode ^ 0o004)
            changed = check_transition(self.root, tenant="team", baseline=baseline)
            path.chmod(mode)
            self.assertEqual(changed["baseline"], {"status": "changed", "unchanged": False})
            self.assertIn("baseline_changed", changed["blockers"])
            # 소유권·권한이 없는 예전 보고서는 읽되 같다고 하지 않는다.
            old = json.loads(baseline.read_bytes())
            for tree in old["trees"].values():
                del tree["ownership"]
                for row in tree["manifest"]:
                    for key in ("uid", "gid", "mode"):
                        row.pop(key, None)
            baseline.write_text(json.dumps(old))
            unverified = check_transition(self.root, tenant="team", baseline=baseline)
            self.assertEqual(unverified["baseline"], {"status": "ownership_unverified", "unchanged": None})
            self.assertEqual(unverified["blockers"], ["baseline_ownership_unverified"])
            path.write_text("changed")
            self.assertEqual(check_transition(self.root, tenant="team", baseline=baseline)["baseline"]["status"], "changed")

    def test_transition_checks_current_graphs_reviews_and_legacy_conflicts(self):
        for name, plain in (("a.md", False), ("b.md", True)):
            self.document(name, plain=plain)
            self.generate(name)
            self.accept(name)
        report = check_transition(self.root, tenant="team")
        self.assertTrue(report["inspection_passed"], report["blockers"])
        self.assertEqual(report["source"]["graphs"], 2)
        self.assertEqual(report["source"]["reviews"], 2)
        self.assertEqual(report["source"]["reader_states"], {"document_ready": 2})
        self.assertEqual(report["source"]["actor_events"], 2)
        self.assertIn("source:tenant_mismatch", check_transition(self.root, tenant="other")["blockers"])
        for owner, folder in ((self.ontology, "_ontology"), (self.reviews, "_reviews")):
            with self.subTest(folder=folder):
                current = owner._path("a.md")
                old = self.root / folder / (sha256(b"a.md").hexdigest() + ".json")
                old.parent.mkdir()
                old.write_bytes(current.read_bytes())
                self.assertIn("source:storage_identity_mismatch",
                              check_transition(self.root, tenant="team")["blockers"])
                current.unlink()
                self.assertTrue(check_transition(self.root, tenant="team")["inspection_passed"])

    def test_transition_rejects_misbound_document_id(self):
        self.document()
        self.generate()
        path = self.ontology._path("a.md")
        path.rename(path.with_name(uuid4().hex + ".json"))
        self.assertIn("source:storage_identity_mismatch",
                      check_transition(self.root, tenant="team")["blockers"])

    @patch("core.modules.ontology.constants.MAX_ONTOLOGY_BYTES", 4096)
    def test_generated_evidence_at_and_beyond_graph_byte_limit_reopens_for_review(self):
        from core.modules.ontology.constants import MAX_ONTOLOGY_BYTES
        source = self.document(plain=True, body="\n" * (MAX_ONTOLOGY_BYTES - 1) + "A\nB")
        entities = [dict(entity, evidence=entity["label"]) for entity in ENTITIES]
        generated = self.ontology.generate("a.md", source.revision, entities, [])
        self.assertTrue(generated["changed"])
        graph = self.ontology.query("a.md")
        review = self.reviews.query("a.md")
        self.assertEqual(graph["status"], "ready")
        self.assertEqual(review["status"], "ready")
        for snapshot in (graph, review["machine_graph"]):
            self.assertEqual([entity["evidence"] for entity in snapshot["entities"]],
                             [dict(quote=quote, start_line=line, end_line=line)
                              for line, quote in enumerate("AB", MAX_ONTOLOGY_BYTES)])

    # 작은 그래프 한도로 같은 경계를 재현해 매번 수백만 줄을 다시 읽지 않는다.
    @patch("core.modules.ontology.constants.MAX_ONTOLOGY_BYTES", 4096)
    def test_review_edit_at_and_beyond_graph_byte_limit_reopens_and_undoes(self):
        from core.modules.ontology.constants import MAX_ONTOLOGY_BYTES
        quotes = ("A also uses B.", "A still uses B.")
        self.document(plain=True, body=BODY + "\n" * (MAX_ONTOLOGY_BYTES - 2) + "\n".join(quotes))
        self.generate()
        for line, quote in enumerate(quotes, MAX_ONTOLOGY_BYTES):
            with self.subTest(line=line):
                current = self.reviews.query("a.md")
                claim = current["claims"][0]
                replacement = dict(_input(claim["value"]), evidence=quote)
                edited = self.reviews.review("a.md", action="edit", claim_id=claim["claim_id"],
                    expected_state_revision=current["state_revision"], reason="인용 수정", actor=ACTOR,
                    replacement=replacement)
                reopened = ReviewStore(WikiStore(self.root))
                saved = reopened.query("a.md")
                self.assertEqual(saved["status"], "ready")
                self.assertEqual(saved["claims"][0]["reviewed_value"]["evidence"],
                                 dict(quote=quote, start_line=line, end_line=line))
                reopened.undo("a.md", event_id=edited["event_id"], expected_state_revision=saved["state_revision"],
                              reason="수정 취소", actor=ACTOR)
                self.assertEqual(self.reviews.query("a.md")["claims"][0]["reviewed_value"], claim["value"])

    def test_unreadable_new_event_preserves_previous_ledger(self):
        self.document()
        self.generate()
        accepted = self.accept()
        before = self.reviews._read_bytes("a.md")
        with patch("core.modules.reviews.commands._hash", return_value="0" * 64):
            with self.assertRaises(ReviewCorruptError):
                self.reviews.undo("a.md", event_id=accepted["event_id"], expected_state_revision=accepted["state_revision"],
                                  reason="수정 취소", actor=ACTOR)
        self.assertEqual(self.reviews._read_bytes("a.md"), before)

    def test_active_review_reuses_validated_target_but_checks_changed_values(self):
        """이미 검증한 기계 주장만 재사용하고 편집값·다른 대상의 손상은 거부한다."""
        self.document()
        self.generate()
        self.accept()
        current = self.reviews.query("a.md")
        event = self.reviews._ledger(self.reviews._read_bytes("a.md"), "a.md")["events"][0]
        source = self.wiki.read("a.md")
        before = self.tree()
        with patch("core.modules.reviews.validation._graph", side_effect=AssertionError("duplicate target validation")):
            self.reviews._validate_active_event(source, current["machine_graph"], event)
        changed = deepcopy(event)
        changed["after"]["value"]["evidence"]["quote"] = "Absent source evidence."
        with self.assertRaises(ReviewCorruptError):
            self.reviews._validate_active_event(source, current["machine_graph"], changed)
        changed = deepcopy(event)
        changed["target"]["claim"]["evidence"]["start_line"] += 1
        with self.assertRaises(ReviewCorruptError):
            self.reviews._validate_active_event(source, current["machine_graph"], changed)
        self.assertEqual(self.tree(), before)

    def test_new_layout_body_evidence_and_full_file_coordinates(self):
        source = self.document()
        parsed = parse_document(source.content)
        self.generate()
        graph = self.ontology.query("a.md")
        self.assertTrue((self.root / "_knowledge/graphs" / (parsed.document_id + ".json")).is_file())
        self.assertEqual(graph["relations"][0]["evidence"]["start_line"], parsed.body_start_line)
        self.assertEqual(graph["body_revision"], parsed.body_revision)
        self.assertEqual(graph["source_revision"], source.revision)
        self.assertEqual(graph["evidence_scope"], "body")
        self.assertFalse((self.root / "_ontology").exists())
        self.accept()
        self.assertTrue((self.root / "_knowledge/reviews" / (parsed.document_id + ".json")).is_file())

    def test_metadata_cannot_supply_new_graph_evidence(self):
        self.document(title="MetadataOnly")
        with self.assertRaises(OntologyValidationError):
            self.ontology.generate("a.md", self.wiki.read("a.md").revision,
                [{"id": "x", "label": "MetadataOnly", "type": "concept", "evidence": "MetadataOnly"}], [])
        self.assertFalse((self.root / "_knowledge").exists())

    def test_metadata_and_body_edits_stale_and_keep_full_history(self):
        original = self.document()
        self.generate()
        accepted = self.accept()
        ledger_path = self.reviews._path("a.md")
        ledger_bytes = ledger_path.read_bytes()
        changed = self.wiki.save("a.md", original.content.replace('title: "A uses B."', 'title: "Renamed"'),
                                 expected_revision=original.revision)
        stale = self.ontology.query("a.md")
        self.assertEqual(stale["status"], "stale")
        self.assertEqual(stale["body_revision"], stale["indexed_body_revision"])
        self.assertEqual(stale["relations"], [])
        self.assertEqual(changed.history_path.read_text(), original.content)
        self.assertIn(accepted["event_id"], self.reviews.query("a.md")["pending_history"])
        with self.assertRaises(ReviewConflictError):
            self.generate()
        current = self.reviews.query("a.md")
        self.generate(expected_state_revision=current["state_revision"])
        self.assertEqual(ledger_path.read_bytes(), ledger_bytes)
        self.assertEqual(self.reviews.query("a.md")["claims"][0]["decision"], "unreviewed")
        now = self.wiki.read("a.md")
        self.wiki.save("a.md", now.content + "B stops.\n", expected_revision=now.revision)
        latest = self.ontology.query("a.md")
        self.assertEqual(latest["status"], "stale")
        self.assertNotEqual(latest["body_revision"], latest["indexed_body_revision"])

    def test_old_schema_envelopes_are_read_without_rewriting(self):
        for version in range(1, 7):
            with self.subTest(version=version):
                name = f"v{version}.md"
                source = self.document(name, plain=True)
                graph = _graph(name, source.revision, ENTITIES, RELATIONS, source.content, schema_version=version)
                graph["generation_id"] = uuid4().hex
                path = self.root / "_ontology" / (sha256(name.encode()).hexdigest() + ".json")
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(canonical_json_bytes(graph))
                before = self.tree()
                result = self.ontology.query(name)
                self.assertEqual(result["status"], "ready")
                self.assertEqual(result["schema_version"], version)
                self.assertEqual(result["generation_id"], graph["generation_id"])
                self.assertEqual(self.tree(), before)

    def test_idless_document_read_has_no_content_or_history_side_effect(self):
        self.document(plain=True)
        self.generate()
        self.assertEqual(self.ontology._path("a.md").name, legacy_key("a.md") + ".json")
        before = self.tree()
        self.ontology.context(["a.md"])
        self.reviews.query("a.md")
        self.assertEqual(self.tree(), before)
        self.assertIsNone(parse_document(self.wiki.read("a.md").content).document_id)

    def test_legacy_ledger_preserves_events_and_actor_on_append(self):
        self.document(plain=True)
        self.generate()
        accepted = self.accept(actor=OLD_ACTOR)
        current_path = self.reviews._path("a.md")
        ledger = json.loads(current_path.read_bytes())
        ledger.pop("document_id")
        old_path = self.root / "_reviews" / (sha256(b"a.md").hexdigest() + ".json")
        old_path.parent.mkdir(exist_ok=True)
        old_bytes = canonical_json_bytes(ledger)
        old_path.write_bytes(old_bytes)
        current_path.unlink()  # Fixture: place a genuine old-format envelope in isolation.
        before = self.tree()
        current = self.reviews.query("a.md")
        self.assertEqual(current["history"], accepted["history"])
        self.assertEqual(self.tree(), before)
        self.reviews.undo("a.md", event_id=accepted["event_id"], expected_state_revision=current["state_revision"], reason="test undo", actor=ACTOR)
        updated = json.loads(old_path.read_bytes())
        self.assertEqual(updated["events"][0], ledger["events"][0])
        self.assertNotIn("access_revision", updated["events"][0]["actor"])
        self.assertIn("access_revision", updated["events"][1]["actor"])
        self.assertEqual(_review_prefix(updated, sha256(old_bytes).hexdigest()), 1)
        self.assertFalse(current_path.exists())

    def test_new_ledger_prefix_survives_append(self):
        self.document()
        self.generate()
        first = self.accept()
        prefix = self.reviews._path("a.md").read_bytes()
        self.reviews.undo("a.md", event_id=first["event_id"], expected_state_revision=first["state_revision"], reason="undo", actor=ACTOR)
        ledger = json.loads(self.reviews._path("a.md").read_bytes())
        self.assertEqual(_review_prefix(ledger, sha256(prefix).hexdigest()), 1)

    def test_impact_restores_body_quote_in_new_review_history(self):
        self.document()
        self.generate()
        initial = self.reviews.query("a.md")
        baseline = {name: initial[name] for name in ("source_revision", "graph_revision", "review_revision", "history_revision")}
        self.accept()
        result = ImpactStore(self.wiki).query("a.md", baseline=baseline)
        self.assertFalse(any(row.get("code") == "event_source_unverified" for row in result["skipped"]))
        self.assertTrue(result["restoration"]["complete"])

    def test_dual_layout_conflicts_preserve_graph_and_ledger(self):
        self.document()
        self.generate()
        self.accept()
        for owner, old_folder, operation in ((self.ontology, "_ontology", self.generate),
                                             (self.reviews, "_reviews", lambda: self.reviews.query("a.md"))):
            with self.subTest(folder=old_folder):
                path = owner._path("a.md")
                old = self.root / old_folder / (sha256(b"a.md").hexdigest() + ".json")
                old.parent.mkdir(exist_ok=True)
                old.write_bytes(path.read_bytes())
                before = self.tree()
                with self.assertRaises(KnowledgeStorageConflict):
                    operation()
                self.assertEqual(self.tree(), before)
                old.unlink()

    def test_document_id_path_binding_cannot_overwrite_other_graph(self):
        self.document()
        self.generate()
        self.document("b.md")
        bpath = self.ontology._path("b.md")
        bpath.write_bytes(self.ontology._path("a.md").read_bytes())
        before = self.tree()
        with self.assertRaises(KnowledgeStorageConflict):
            self.generate("b.md")
        self.assertEqual(self.tree(), before)
        with self.assertRaises(DocumentMetadataError):
            self.wiki.save("duplicate.md", self.wiki.read("a.md").content, expected_revision=None)

    def test_source_and_body_revision_cannot_bypass_full_file_cas(self):
        old = self.document()
        self.generate()
        self.wiki.save("a.md", old.content + "Changed.\n", expected_revision=old.revision)
        before = self.tree()
        for revision in (old.revision, parse_document(self.wiki.read("a.md").content).body_revision):
            with self.assertRaises(RevisionConflictError):
                self.ontology.generate("a.md", revision, ENTITIES, RELATIONS)
        self.assertEqual(self.tree(), before)

    def test_full_file_anchor_and_stale_anchor_relabel_rejected(self):
        source = self.document()
        line = parse_document(source.content).body_start_line
        anchor = dict(kind="source_anchor", document="a.md", source_revision=source.revision,
                      quote="B", start_line=line, end_line=line, occurrence=0)
        relation = {**RELATIONS[0], "object": anchor}
        self.ontology.generate("a.md", source.revision, ENTITIES, [relation], schema_version=4)
        bad = deepcopy(relation)
        bad["object"].update(start_line=1, end_line=1)
        with self.assertRaises(OntologyValidationError):
            self.ontology.generate("a.md", source.revision, ENTITIES, [bad], schema_version=4)
        changed = self.wiki.save("a.md", source.content + "Changed.\n", expected_revision=source.revision)
        before = self.tree()
        with self.assertRaises(OntologyValidationError):
            self.ontology.generate("a.md", changed.revision, ENTITIES, [relation], schema_version=4)
        self.assertEqual(self.tree(), before)

    def test_new_generation_never_inherits_human_acceptance(self):
        self.document()
        self.generate()
        accepted = self.accept()
        with self.assertRaises(ReviewConflictError):
            self.generate(force_generation=True)
        result = self.generate(force_generation=True, expected_state_revision=accepted["state_revision"])
        after = self.reviews.query("a.md")
        self.assertNotEqual(result["graph_revision"], accepted["graph_revision"])
        self.assertIn(accepted["event_id"], after["pending_history"])
        self.assertEqual(after["claims"][0]["decision"], "unreviewed")

    def test_relabeling_saved_source_revision_does_not_make_graph_current(self):
        source = self.document()
        self.generate()
        path = self.ontology._path("a.md")
        graph = json.loads(path.read_bytes())
        current = self.wiki.save("a.md", source.content + "Changed.\n", expected_revision=source.revision)
        graph["source_revision"] = current.revision
        path.write_bytes(canonical_json_bytes(graph))  # Tampered-cache fixture.
        before = self.tree()
        with self.assertRaises(OntologyCorruptError):
            self.ontology.query("a.md")
        self.assertEqual(self.reviews.query("a.md")["status"], "unavailable")
        self.assertEqual(self.tree(), before)

    def test_expert_policy_is_preserved_as_pending_after_regeneration(self):
        self.document()
        self.generate()
        initial = self.reviews.query("a.md")
        claim = initial["claims"][0]
        replacement = {key: deepcopy(value) for key, value in claim["value"].items()
                       if key not in {"evidence", "provenance"}}
        replacement["predicate"] = "depends_on"
        policy = self.reviews.policy("a.md", claim_id=claim["claim_id"], replacement=replacement,
            expected_state_revision=initial["state_revision"], reason="simulated expert contract test", actor=ACTOR)
        self.assertEqual(policy["policies"][0]["status"], "active")
        self.assertIsNone(policy["policies"][0]["value"]["evidence"])
        ledger = self.reviews._path("a.md").read_bytes()
        self.generate(force_generation=True, expected_state_revision=policy["state_revision"])
        current = self.reviews.query("a.md")
        self.assertEqual(current["policies"][0]["status"], "pending")
        self.assertEqual(current["effective_graph"]["relations"][0]["predicate"], "uses")
        self.assertEqual(self.reviews._path("a.md").read_bytes(), ledger)

    def test_knowledge_symlink_is_refused_without_touching_target(self):
        self.document()
        path = self.ontology._path("a.md")
        path.parent.mkdir(parents=True)
        target = self.root / "unrelated.json"
        target.write_bytes(b"preserve")
        path.symlink_to(target)
        with self.assertRaises(ValueError):
            self.generate()
        self.assertEqual(target.read_bytes(), b"preserve")

    def test_concurrent_review_cas_has_one_winner(self):
        self.document()
        self.generate()
        initial = self.reviews.query("a.md")
        barrier = Barrier(2)
        def attempt(action):
            barrier.wait()
            try:
                ReviewStore(WikiStore(self.root)).review("a.md", action=action, actor=ACTOR, reason="race",
                    claim_id=initial["claims"][0]["claim_id"], expected_state_revision=initial["state_revision"])
                return "saved"
            except ReviewConflictError:
                return "conflict"
        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertCountEqual(executor.map(attempt, ["accept", "reject"]), ["saved", "conflict"])
        self.assertEqual(len(self.reviews.query("a.md")["history"]), 1)

    def test_failed_graph_and_review_publication_preserve_previous_bytes(self):
        self.document()
        self.generate()
        accepted = self.accept()
        before = self.tree()
        def fail(_src, _dest):
            raise OSError("injected publication failure")
        with patch("core.modules.documents.store.os.replace", side_effect=fail):
            with self.assertRaises(OSError):
                self.generate(force_generation=True, expected_state_revision=accepted["state_revision"])
        self.assertEqual(self.tree(), before)
        with patch("core.modules.documents.store.os.replace", side_effect=fail):
            with self.assertRaises(OSError):
                self.reviews.undo("a.md", event_id=accepted["event_id"], expected_state_revision=accepted["state_revision"], reason="undo", actor=ACTOR)
        self.assertEqual(self.tree(), before)

    def test_orphan_new_review_is_discovered_without_rewriting(self):
        self.document()
        self.generate()
        accepted = self.accept()
        (self.wiki.wiki_dir / "a.md").unlink()  # Missing-source fixture, never real user data.
        before = self.tree()
        with self.wiki._write_lock():
            capture = ConceptCapture(self.wiki, actor=ACTOR, mode="find")
            self.assertIn("a.md", capture.scan_documents())
            entry = capture.document("a.md")
        self.assertEqual(entry["history"][0]["id"], accepted["event_id"])
        self.assertIsNone(entry["effective_graph"])
        self.assertEqual(self.tree(), before)

    def test_links_ignore_front_matter_and_keep_full_file_line_numbers(self):
        text = render_document("[B](b.md)\n", title="[Wrong](wrong.md)")
        links = list(_source_links(parse_document(text)))
        self.assertEqual(len(links), 1)
        self.assertEqual(links[0][0], "b.md")
        self.assertEqual(links[0][1]["start_line"], parse_document(text).body_start_line)

    def test_oversized_link_filename_does_not_hide_a_valid_incoming_link(self):
        self.document()
        target = "x" * 300 + ".md"
        self.document("b.md", body=f"[긴 이름]({target}) [정상](a.md)\n")
        for query in (self.ontology.connections, ImpactStore(self.wiki).query):
            with self.subTest(query=query.__qualname__):
                result = query("a.md")
                self.assertTrue(result["truncated"])
                self.assertIn(("b.md", "storage_error"),
                              [(item["document"], item["code"]) for item in result["skipped"]])
                self.assertEqual([(link["source_document"], link["target_document"], link["target_status"])
                                  for link in result["explicit_links"]], [("b.md", "a.md", "resolved")])

    def test_other_document_bad_metadata_is_reported_as_incomplete(self):
        self.document()
        self.generate()
        (self.wiki.wiki_dir / "broken.md").write_text("---\nbroken metadata\n")
        result = self.ontology.connections("a.md")
        self.assertTrue(any(item["document"] == "broken.md" for item in result["skipped"]))

    def test_context_skips_only_the_source_with_bad_metadata_in_either_order(self):
        self.document()
        self.generate()
        (self.wiki.wiki_dir / "broken.md").write_text("---\nbroken metadata\n")
        valid = self.ontology.context(["a.md"])
        self.assertTrue(valid["complete"])
        for names in (["broken.md", "a.md"], ["a.md", "broken.md"]):
            with self.subTest(names=names):
                result = self.ontology.context(names)
                self.assertEqual(result["documents"], valid["documents"])
                self.assertEqual(result["requested_documents"], names)
                self.assertFalse(result["complete"])
                self.assertTrue(result["truncated"])
                self.assertEqual(result["skipped"], [
                    {"document": "broken.md", "component": "source", "code": "invalid_document_metadata"}])

    def test_bad_metadata_only_excludes_the_unreadable_source_from_workspace_queries(self):
        self.document()
        self.generate()
        (self.wiki.wiki_dir / "broken.md").write_text("---\nbroken metadata\n")
        concepts = ConceptStore(self.wiki, ACTOR)
        found = concepts.find("uses")
        self.assertEqual(found["matches"], concepts.find("uses", documents=["a.md"])["matches"])
        self.assertTrue(found["matches"])
        self.assertFalse(found["complete"])
        self.assertTrue(any(item.get("document") == "broken.md" and item["component"] == "source"
                            and item["phase"] == "validation" for item in found["skipped"]))
        page = concepts.explore_search(kind="document", document="a.md")
        self.assertEqual(page["total"], 1)
        self.assertFalse(page["coverage"]["complete"])
        for retrieval in (
            discover(self.wiki, ACTOR, "uses", [], []),
            lookup_question(self.wiki, ACTOR, question="uses", documents=[], max_documents=1)["retrieval"],
            prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
                             retrieval_scope="workspace", lookup_question="uses")["retrieval"],
        ):
            self.assertEqual(retrieval["selected_documents"], ["a.md"])
            self.assertEqual(retrieval["left_out"], ["documents_unreadable"])
            self.assertFalse(retrieval["complete"])
        with self.wiki._write_lock():
            capture = ConceptCapture(self.wiki, actor=ACTOR)
            self.assertIsNone(capture.document("broken.md", full=False)["source"])
            with self.assertRaises(DocumentMetadataError):
                capture.document("broken.md", root=True)

    def test_find_by_path_skips_blank_lines_and_unusable_bounded_quotes(self):
        self.document(plain=True, body="   \n본문\n" + " " * 1000 + "끝\n")
        concepts = ConceptStore(self.wiki, ACTOR)
        found = concepts.find("a.md", limit=1)
        target = found["matches"][0]["target_ref"]
        self.assertEqual(target["anchor"]["quote"], "본문")
        self.assertEqual(concepts.query(target)["target"]["status"], "current")
        self.assertIn("match_exceeds_anchor_limit", [item["reason"] for item in found["skipped"]])

    def test_find_omits_lines_beyond_the_query_anchor_limit(self):
        last = 1024 * 1024
        self.document(plain=True, body="\n" * (last - 1) + "경계 안\n경계 밖\n")
        concepts = ConceptStore(self.wiki, ACTOR)
        found = concepts.find("경계")
        self.assertEqual([item["original_text"] for item in found["matches"]], ["경계 안"])
        self.assertEqual(concepts.query(found["matches"][0]["target_ref"])["target"]["status"], "current")
        self.assertTrue(found["truncated"])
        self.assertFalse(found["completeness"]["output"]["complete"])
        self.assertIn("match_exceeds_anchor_limit", [item["reason"] for item in found["skipped"]])

    def test_impact_limits_documents_by_best_candidate_after_explicit_links(self):
        for name, kind in (("root.md", "system"), ("a.md", "concept"), ("z.md", "system")):
            source = self.document(name, body="대시보드\n")
            self.ontology.generate(name, source.revision, [
                {"id": "board", "label": "대시보드", "type": kind, "evidence": "대시보드"}], [])
        impact = ImpactStore(self.wiki)
        result = impact.query("root.md", limit=1)
        self.assertEqual([item["document"] for item in result["documents"]], ["z.md"])
        self.assertEqual(result["candidates"][0]["reason"], "same_type_and_normalized_label")
        self.assertIn("document_limit", [item["code"] for item in result["skipped"]])
        self.document("link.md", body="[직접 연결](root.md)\n")
        linked = impact.query("root.md", limit=1)
        self.assertEqual([item["document"] for item in linked["documents"]], ["link.md"])

    def test_candidates_include_other_types_and_separator_spelling_after_exact_matches(self):
        # D-197: 유형이나 구분 기호만 다른 이름도 후보로 보이되, 이름·유형이 같은 후보가 먼저다.
        def add(name, *labels):
            body = ", ".join(label for label, _ in labels) + ".\n"
            self.document(name, body=body)
            self.ontology.generate(name, self.wiki.read(name).revision, [
                {"id": f"e{n}", "label": label, "type": kind, "evidence": body.strip()}
                for n, (label, kind) in enumerate(labels)], [])
        add("a.md", ("access-context", "system"), ("Clean Up", "concept"), ("Rule 1-2", "concept"), ("Same", "system"))
        add("b.md", ("access_context", "concept"), ("clean up", "process"), ("Rule 12", "concept"), ("same", "system"))
        expected = [("Same", "same", "same_type_and_normalized_label"),
                    ("Clean Up", "clean up", "same_normalized_label"),
                    ("access-context", "access_context", "same_label_except_separators")]
        def found(items):
            return [(c["source_entity"]["label"], c["target_entity"]["label"], c["reason"]) for c in items]
        result = self.ontology.connections("a.md")
        self.assertEqual(found(result["candidates"]), expected)
        self.assertFalse(result["truncated"])
        limited = self.ontology.connections("a.md", 1)
        self.assertEqual(found(limited["candidates"]), expected[:1])
        self.assertTrue(limited["truncated"])
        impact = ImpactStore(self.wiki).query("a.md")
        self.assertEqual(found(impact["candidates"]), expected)
        self.assertTrue(all(c["identity_confirmed"] is False for c in impact["candidates"]))

    def test_numeric_separator_runs_do_not_match_a_joined_number(self):
        for name, labels in (("a.md", ["Rule 12", "access-context"]),
                             ("b.md", ["Rule 1 - 2", "Rule 1--2", "Rule 1_– 2", "access_context"])):
            source = self.document(name, body=", ".join(labels))
            self.ontology.generate(name, source.revision, [
                {"id": f"e{index}", "label": label, "type": "concept", "evidence": label}
                for index, label in enumerate(labels)], [])
        for query in (self.ontology.connections, ImpactStore(self.wiki).query):
            with self.subTest(query=query.__qualname__):
                result = query("a.md")
                self.assertFalse(result["truncated"])
                self.assertEqual([(item["target_entity"]["label"], item["reason"])
                                  for item in result["candidates"]],
                                 [("access_context", "same_label_except_separators")])

    def test_catalogue_matches_document_metadata_and_authorship(self):
        source = SourceStore(self.wiki)
        staged = source.stage(BytesIO(BODY.encode()), kind="file", title="Original", format="txt", filename="original.txt")
        registered = source.commit(staged, tenant="team", user_id="alice", request_id=uuid4().hex, authorize=lambda: ACTOR)
        text = render_document(BODY, title="Current", source={"id": registered["source_id"], "version": registered["source_version"]})
        self.wiki.save("a.md", text, expected_revision=None, actor=ACTOR, origin={"kind": "ai", "provider": "test"})
        direct = list_documents(self.wiki, tenant="team", scope_key="test")["items"][0]
        catalogue = list_catalogue(self.wiki, tenant="team", scope_key="test")["items"]
        entry = next(item for item in catalogue if item.get("document") == "a.md")
        for name in ("metadata", "document_id", "body_revision", "authorship"):
            self.assertEqual(entry[name], direct[name])
        self.assertEqual(entry["source_status"], "linked")
        self.assertEqual(entry["authorship"]["created"]["actor"]["user_id"], "alice")
        self.assertEqual(entry["authorship"]["created"]["origin"]["kind"], "ai")

    def test_access_revision_drives_concept_and_queue_currentness(self):
        for name in ("a.md", "b.md"):
            source = self.document(name)
            self.ontology.generate(name, source.revision, deepcopy(ENTITIES), deepcopy(RELATIONS), deepcopy(CANDIDATES))
        def find(actor):
            return ConceptStore(self.wiki, actor=actor).find("A", documents=["a.md"], as_of="2026-10-28T00:00:00+00:00")
        other_signup = {**ACTOR, "policy_revision": "2" * 64}
        revoked = {**ACTOR, "access_revision": "3" * 64}
        self.assertEqual(find(ACTOR)["snapshot_revision"], find(other_signup)["snapshot_revision"])
        self.assertNotEqual(find(ACTOR)["snapshot_revision"], find(revoked)["snapshot_revision"])
        arguments = dict(documents=["a.md", "b.md"], correspondence_ids=[], states=["unreviewed"], limit=1)
        first = review_queue(self.wiki, ACTOR, **arguments)
        self.assertIsNotNone(first["next_cursor"])
        review_queue(self.wiki, other_signup, cursor=first["next_cursor"], **arguments)
        with self.assertRaises(InvalidCursorError):
            review_queue(self.wiki, revoked, cursor=first["next_cursor"], **arguments)


class CorrespondenceStorageTests(KnowledgeFixture, unittest.TestCase):
    def test_transition_rejects_corrupt_current_ledger_even_without_documents(self):
        path = self.root / "_knowledge/correspondences" / (uuid4().hex + ".json")
        path.parent.mkdir(parents=True)
        path.write_bytes(b"{")
        report = check_transition(self.root, tenant="team")
        self.assertEqual(report["source"]["correspondences"], 1)
        self.assertIn("source:correspondence_reader_invalid", report["blockers"])
        self.assertFalse(report["source"]["reader_valid"])
        self.assertEqual(report["data_reuse_verified"], "unverified")

    def test_transition_rejects_foreign_correspondence_without_other_records(self):
        owner, saved = self.propose()
        ledger = owner._path(saved["correspondence_id"])
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            copy = root / ledger.relative_to(self.root)
            copy.parent.mkdir(parents=True)
            copy.write_bytes(ledger.read_bytes())
            report = check_transition(root, tenant="other")
        self.assertIn("source:tenant_mismatch", report["blockers"])
        self.assertFalse(report["source"]["tenant_match"])
        self.assertEqual(report["source"]["actor_events"], 1)
        self.assertEqual(report["source"]["unknown_files"], 0)
        self.assertEqual(report["data_reuse_verified"], "unverified")

    def test_transition_resolves_captured_dependencies_and_checks_closure_budget(self):
        draft = self.draft()
        self.generate("left.md")
        accepted = self.accept("left.md")
        draft["references"].append(dict(kind="review", document="left.md", scope=None,
            event_id=accepted["event_id"], state_revision=accepted["state_revision"],
            snapshot=accepted["history"][0]["after"]))
        owner, saved = self.propose(draft)
        path = owner._path(saved["correspondence_id"])
        before = self.tree()
        with patch("core.modules.ontology.storage._envelope", side_effect=AssertionError("원장 재조회")):
            report = check_transition(self.root, tenant="team")
        self.assertTrue(report["inspection_passed"], report["blockers"])
        self.assertEqual(report["source"]["correspondences"], 1)
        self.assertEqual(report["source"]["actor_events"], 2)
        self.assertEqual(self.tree(), before)
        with patch("core.modules.correspondences.contracts.MAX_CAPTURE_BYTES", path.stat().st_size):
            blocked = check_transition(self.root, tenant="team")
        self.assertIn("source:closure_byte_limit", blocked["blockers"])
        old = self.root / "_reviews/correspondences" / path.name
        old.parent.mkdir(parents=True)
        old.write_bytes(path.read_bytes())
        self.assertIn("source:storage_identity_mismatch", check_transition(self.root, tenant="team")["blockers"])
        path.unlink()
        self.assertTrue(check_transition(self.root, tenant="team")["inspection_passed"])

    def draft(self):
        anchors = []
        for name in ("left.md", "right.md"):
            source = self.document(name)
            line = parse_document(source.content).body_start_line
            anchors.append(dict(document=name, source_revision=source.revision, quote=BODY.strip(), start_line=line, end_line=line))
        return dict(condition=anchors[0], concept=anchors[1], statement="A possible correspondence", direction="condition_to_concept",
            qualifiers=dict(quantity=dict(status="not_applicable", expression="none"), conditions=dict(status="none", items=[]), exceptions=dict(status="none", items=[])),
            business_scope=dict(axes=[dict(name="domain", status="unrestricted", value=None, source="test")], validity=dict(status="unrestricted", source="test")),
            basis=dict(kind="candidate", reason="test candidate", link_evidence=[]), references=[], questions=["Same meaning?"], related_to=[])

    def source_draft(self):
        draft = self.draft()
        draft.update(questions=[], basis=dict(kind="source", reason="원문 연결", link_evidence=[draft["condition"]]))
        draft["qualifiers"]["quantity"] = dict(status="specified", expression="1~5개", subject="재고", unit="개",
            lower="1", upper="5", lower_inclusive=True, upper_inclusive=True)
        return draft

    def propose(self, draft=None):
        owner = CorrespondenceStore(self.wiki, ACTOR)
        if draft is None:
            draft = self.draft()
        prepared = owner.query(draft=draft)
        saved = owner.propose(prepared["correspondence_id"], draft, prepared["state_revision"], "test proposal")
        return owner, saved

    def change(self, owner, cid, operation, **change):
        change["reason"] = "판단 변경"
        prepared = owner.prepare(cid, operation, change)
        return getattr(owner, operation)(cid, expected_state_revision=prepared["state_revision"], **change)

    def policy_value(self, draft, upper):
        value = deepcopy(draft)
        value["basis"] = dict(kind="expert", reason="전문가 기준", link_evidence=[])
        value["qualifiers"]["quantity"].update(upper=upper, expression=f"1~{upper}개")
        return value

    def expanded_events(self, draft):
        anchor = draft["condition"]
        target = dict(kind="anchor", anchor=anchor, observation=dict(source_revision=anchor["source_revision"],
            history_revision=self.reviews._history_revision(anchor["document"])))
        result = ConceptStore(self.wiki, actor=ACTOR).query(target, expansion="direct_confirmed")
        return [item["event_id"] for item in result["scope"]["expanded_via"]]

    def test_reviewed_entity_retained_by_updated_policy(self):
        draft = self.source_draft()
        self.generate("left.md")
        initial = self.reviews.query("left.md")
        claim = initial["claims"][0]
        replacement = {key: value for key, value in claim["value"].items() if key not in {"evidence", "provenance"}}
        first = self.reviews.policy("left.md", claim_id=claim["claim_id"], replacement={**replacement, "object": "c"},
            entities=[dict(id="c", label="C", type="system")], expected_state_revision=initial["state_revision"],
            reason="개체 추가", actor=ACTOR)
        entity = first["policies"][0]["entities"][0]
        updated = self.reviews.policy("left.md", claim_id=claim["claim_id"],
            replacement={**replacement, "object": entity["id"], "predicate": "depends_on"},
            expected_state_revision=first["state_revision"], reason="개체 유지", actor=ACTOR)
        draft["references"] = [dict(kind="graph", document="left.md", graph_ref=dict(layer="reviewed",
            collection="entities", entity_id=entity["id"], snapshot=entity,
            graph_revision=updated["graph_revision"], state_revision=updated["state_revision"]))]
        owner, saved = self.propose(draft)
        accepted = self.change(owner, saved["correspondence_id"], "review", action="accept")
        self.assertEqual(accepted["source_proposal"]["applicability"], "applicable")
        other = CorrespondenceStore(self.wiki, {**ACTOR, "domain": "other"})
        self.assertEqual(other.query(saved["correspondence_id"])["source_proposal"]["applicability"], "other_scope")

    def test_undo_restores_origin_revision_in_detail_and_knowledge_capture(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        accepted = self.change(owner, cid, "review", action="accept")
        deferred = self.change(owner, cid, "review", action="defer")
        undone = self.change(owner, cid, "review_undo", event_id=deferred["event_id"])
        detail = owner.query(cid)
        self.assertEqual(detail["history"][-1]["id"], undone["event_id"])
        fallback = ConceptCapture(self.wiki, actor=ACTOR).correspondence(cid, evaluate=False)
        for result in (undone, detail, fallback):
            with self.subTest(evaluation=result.get("evaluation"), receipt="history" not in result):
                self.assertEqual(result["source_proposal"]["event_id"], undone["event_id"])
                self.assertEqual(result["source_proposal"]["provenance"], accepted["source_proposal"]["provenance"])
        policy = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "3"),
                             supersedes_event_id=undone["event_id"])
        inactive = self.change(owner, cid, "policy_undo", event_id=policy["event_id"])
        self.assertEqual(inactive["policies"][0]["provenance"], dict(kind="action_log", event_id=None, state_revision=None))

    def test_stale_policy_edit_and_undo_conflict_only_on_mutation(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        first = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "3"))
        edit = dict(replacement=self.policy_value(draft, "4"), judgment_id=first["policies"][0]["judgment_id"],
                    supersedes_event_id=first["event_id"], reason="수정")
        source = self.change(owner, cid, "review", action="defer")
        changes = [("policy", edit), ("policy_undo", dict(event_id=first["event_id"], reason="철회")),
                   ("review_undo", dict(event_id=source["event_id"], reason="복원"))]
        tokens = [owner.prepare(cid, operation, change)["state_revision"] for operation, change in changes]
        self.change(owner, cid, "policy", **{**edit, "replacement": self.policy_value(draft, "2")})
        self.change(owner, cid, "review", action="reject")
        before = owner.query(cid)["history"]
        for (operation, change), token in zip(changes, tokens):
            with self.subTest(operation=operation):
                with self.assertRaises(CorrespondenceValidationError):
                    owner.prepare(cid, operation, change)
                with self.assertRaises(CorrespondenceConflictError):
                    getattr(owner, operation)(cid, expected_state_revision=token, **change)
        with self.assertRaises(CorrespondenceValidationError):
            owner.policy(cid, expected_state_revision=tokens[0], **{**edit, "supersedes_event_id": source["event_id"]})
        with self.assertRaises(CorrespondenceValidationError):
            owner.review_undo(cid, first["event_id"], tokens[2], "다른 계층")
        other = CorrespondenceStore(self.wiki, {**ACTOR, "domain": "other"})
        with self.assertRaises(CorrespondenceValidationError):
            other.policy_undo(cid, first["event_id"], tokens[1], "다른 범위")
        self.assertEqual(owner.query(cid)["history"], before)

    def test_multiline_anchor_uses_source_line_boundaries_in_both_queries(self):
        draft = self.source_draft()
        owner = CorrespondenceStore(self.wiki, ACTOR)
        concepts = ConceptStore(self.wiki, actor=ACTOR)
        for index, separator in enumerate(("\n", "\r\n", "\r", "\u2028", "\u2029")):
            quote = "첫째" + separator + "둘째"
            name = f"quote-{index}.md"
            source = self.document(name, body="앞앞앞" + separator + quote + separator + "뒤", plain=True)
            anchor = dict(document=name, source_revision=source.revision, quote=quote, start_line=2, end_line=3)
            draft["condition"] = anchor
            target = dict(kind="anchor", anchor=anchor, observation=dict(source_revision=source.revision,
                          history_revision=self.reviews._history_revision(name)))
            with self.subTest(separator=separator, query="knowledge"):
                self.assertEqual(concepts.query(target)["target"]["status"], "current")
            with self.subTest(separator=separator, query="correspondence"):
                self.assertTrue(owner.query(draft=draft)["complete"])
                anchor["start_line"] = 1
                with self.assertRaises(CorrespondenceValidationError):
                    owner.query(draft=draft)
        anchor.update(start_line=1, end_line=1, quote="앞앞")
        self.assertEqual(concepts.query(target)["target"]["status"], "ambiguous")
        with self.assertRaises(CorrespondenceValidationError):
            owner.query(draft=draft)
        anchor["occurrence"] = 1
        self.assertTrue(owner.query(draft=draft)["complete"])
        self.assertEqual(concepts.query(target)["target"]["status"], "current")

    def test_find_includes_documents_of_bound_judgment_even_after_later_review(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        child = saved["correspondence_id"]
        accepted = self.change(owner, child, "review", action="accept")
        snapshot = owner.query(child)["history"][-1]["after"]
        for endpoint, name in (("condition", "c.md"), ("concept", "d.md")):
            source = self.document(name, plain=True)
            draft[endpoint] = dict(document=name, source_revision=source.revision, quote=BODY.strip(), start_line=1, end_line=1)
        draft["basis"]["link_evidence"] = [draft["condition"]]
        draft["references"] = [dict(kind="correspondence", correspondence_id=child, event_id=accepted["event_id"],
            correspondence_revision=accepted["correspondence_revision"], scope=None, snapshot=snapshot)]
        _, parent = self.propose(draft)
        cid = parent["correspondence_id"]
        self.change(owner, cid, "review", action="accept")
        for changed in (False, True):
            if changed:
                replacement = deepcopy(snapshot["value"])
                extra = self.document("extra.md", plain=True)
                replacement["basis"]["link_evidence"].append(dict(document="extra.md", source_revision=extra.revision,
                    quote=BODY.strip(), start_line=1, end_line=1))
                self.change(owner, child, "review", action="edit", replacement=replacement, decision="accepted")
                self.assertEqual([row["correspondence_id"] for row in owner.find(["extra.md"])["results"]], [child])
            with self.subTest(changed=changed):
                found = owner.find(["left.md"])
                self.assertTrue(found["complete"])
                self.assertEqual({row["correspondence_id"] for row in found["results"]}, {child, cid})
        path = owner._path
        with patch.object(owner, "_path", side_effect=lambda key: self.root / "missing.json" if key == child else path(key)):
            missing = owner.find(["left.md"])
        self.assertFalse(missing["complete"])
        self.assertTrue(any(row.get("correspondence_id") == cid for row in missing["skipped"]))

    def test_find_stops_before_repeated_over_budget_dependency_reads(self):
        draft = self.source_draft()
        for _ in range(3):
            owner, saved = self.propose(draft)
        for name in ("left.md", "right.md"):
            source = self.wiki.read(name)
            self.wiki.save(name, source.content + "x" * 16384, expected_revision=source.revision)
        budget = owner._path(saved["correspondence_id"]).stat().st_size + 24576
        fdopen = os.fdopen
        sizes = []

        @contextmanager
        def measured(*args, **kwargs):
            with fdopen(*args, **kwargs) as stream:
                yield stream
                sizes.append(stream.tell())

        with patch("core.modules.correspondences.contracts.MAX_FIND_BYTES", budget), patch("os.fdopen", measured):
            result = owner.find(["left.md"])
        self.assertFalse(result["complete"])
        self.assertTrue(result["truncated"])
        self.assertLessEqual(sum(sizes), budget)
        self.assertEqual(sizes[1:], [len(self.wiki.read("left.md").content.encode())])
        self.assertEqual([item["reason"] for item in result["skipped"]], ["CorrespondenceLimitError"])

    def test_policy_update_and_undo_keep_source_superseded(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        source = self.change(owner, cid, "review", action="accept")
        first = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "3"),
                            supersedes_event_id=source["event_id"])
        judgment = first["policies"][0]["judgment_id"]
        edited = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "4"),
                             judgment_id=judgment, supersedes_event_id=first["event_id"])
        self.assertEqual(self.expanded_events(draft), [edited["event_id"]])
        undone = self.change(owner, cid, "policy_undo", event_id=edited["event_id"])
        self.assertEqual(undone["policies"][0]["origin_event_id"], first["event_id"])
        self.assertEqual(self.expanded_events(draft), [undone["event_id"]])
        revised = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "2"),
                              judgment_id=judgment, supersedes_event_id=undone["event_id"])
        self.assertEqual(self.expanded_events(draft), [revised["event_id"]])

    def test_edit_of_superseded_expert_conflicts_until_undo(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        first = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "3"))
        second = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "6"),
                             supersedes_event_id=first["event_id"])
        edited = self.change(owner, cid, "policy", replacement=self.policy_value(draft, "4"),
                             judgment_id=first["policies"][0]["judgment_id"], supersedes_event_id=first["event_id"])
        left, right = owner.query(cid)["policies"]
        self.assertEqual([left["applicability"], right["applicability"]], ["conflicting", "conflicting"])
        self.assertEqual(left["conflict_refs"], [second["event_id"]])
        self.assertEqual(right["conflict_refs"], [edited["event_id"]])
        self.assertEqual(self.expanded_events(draft), [])
        self.change(owner, cid, "policy_undo", event_id=edited["event_id"])
        self.assertEqual(self.expanded_events(draft), [second["event_id"]])

    def test_supersession_only_hides_original_source_event_and_its_restoration(self):
        draft = self.source_draft()
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        source = self.change(owner, cid, "review", action="accept")
        self.change(owner, cid, "policy", replacement=self.policy_value(draft, "3"),
                    supersedes_event_id=source["event_id"])
        draft["business_scope"]["axes"] = [dict(name="region", status="specified", value="KR", source="업무 범위")]
        edited = self.change(owner, cid, "review", action="edit", decision="accepted", replacement=draft)
        for region, expected in (("KR", "applicable"), ("US", "other_scope")):
            detail = owner.query(cid, application_context={"region": region})
            self.assertEqual(detail["source_proposal"]["applicability"], expected)
        restored = self.change(owner, cid, "review_undo", event_id=edited["event_id"])
        self.assertEqual(restored["source_proposal"]["applicability"], "inactive")
        accepted = self.change(owner, cid, "review", action="accept")
        self.assertEqual(accepted["source_proposal"]["applicability"], "applicable")

    def test_capture_budget_includes_new_ledger_before_publication(self):
        owner = CorrespondenceStore(self.wiki, ACTOR)
        draft = self.source_draft()
        prepared = owner.query(draft=draft)
        cid = prepared["correspondence_id"]
        size = sum(len(self.wiki.read(name).content.encode()) for name in ("left.md", "right.md"))
        with patch("core.modules.correspondences.contracts.MAX_CAPTURE_BYTES", size):
            with self.assertRaises(CorrespondenceLimitError):
                owner.propose(cid, draft, prepared["state_revision"], "제안")
            self.assertFalse(owner._path(cid).exists())
        saved = owner.propose(cid, draft, prepared["state_revision"], "제안")
        before = owner._path(cid).read_bytes()
        with patch("core.modules.correspondences.contracts.MAX_CAPTURE_BYTES", size + len(before)):
            with self.assertRaises(CorrespondenceLimitError):
                owner.review(cid, "accept", saved["state_revision"], "수용")
            self.assertEqual(owner._path(cid).read_bytes(), before)
            self.assertEqual(owner.query(cid)["state_revision"], saved["state_revision"])

    def test_capture_budget_excludes_replaced_evidence_and_old_ledger(self):
        draft = self.source_draft()
        extra = self.document("extra.md", body=BODY + "x" * 32768, plain=True)
        draft["basis"]["link_evidence"].append(dict(document="extra.md", source_revision=extra.revision,
            quote=BODY.strip(), start_line=1, end_line=1))
        owner, saved = self.propose(draft)
        cid = saved["correspondence_id"]
        size = sum(len(self.wiki.read(name).content.encode()) for name in ("left.md", "right.md", "extra.md"))
        draft["basis"]["link_evidence"].pop()
        with patch("core.modules.correspondences.contracts.MAX_CAPTURE_BYTES", size + owner._path(cid).stat().st_size):
            edited = self.change(owner, cid, "review", action="edit", decision="accepted", replacement=draft)
            self.assertEqual(owner.query(cid)["state_revision"], edited["state_revision"])

    def test_correspondence_new_old_layouts_and_dual_conflict(self):
        owner, saved = self.propose()
        cid = saved["correspondence_id"]
        current = owner._path(cid)
        self.assertEqual(current.parent, self.root / "_knowledge/correspondences")
        old = self.root / "_reviews/correspondences" / current.name
        old.parent.mkdir(parents=True)
        old.write_bytes(current.read_bytes())
        before = self.tree()
        with self.assertRaises(KnowledgeStorageConflict):
            owner.query(cid)
        self.assertFalse(owner.find(["left.md"])["complete"])
        self.assertEqual(self.tree(), before)
        current.unlink()
        detail = owner.query(cid)
        self.assertEqual(len(owner.find(["left.md"])["results"]), 1)
        owner.review(cid, "defer", detail["state_revision"], "needs context")
        self.assertEqual(len(owner.query(cid)["history"]), 2)
        self.assertFalse(current.exists())

    def test_correspondence_access_revision_cas_and_failed_write(self):
        owner, saved = self.propose()
        cid = saved["correspondence_id"]
        detail = owner.query(cid)
        updated = CorrespondenceStore(self.wiki, {**ACTOR, "policy_revision": "2" * 64})
        self.assertEqual(updated.query(cid)["state_revision"], detail["state_revision"])
        revoked = CorrespondenceStore(self.wiki, {**ACTOR, "access_revision": "3" * 64})
        with self.assertRaises(CorrespondenceConflictError):
            revoked.review(cid, "defer", detail["state_revision"], "changed access")
        before = self.tree()
        with patch("core.modules.documents.store.os.replace", side_effect=OSError("injected failure")):
            with self.assertRaises(OSError):
                owner.review(cid, "defer", detail["state_revision"], "test")
        self.assertEqual(self.tree(), before)
        source = self.wiki.read("left.md")
        self.wiki.save("left.md", source.content + "Changed.\n", expected_revision=source.revision)
        with self.assertRaises(CorrespondenceConflictError):
            owner.review(cid, "defer", detail["state_revision"], "old basis")

    def test_correspondence_success_and_cleanup_warning_are_separate(self):
        owner = CorrespondenceStore(self.wiki, ACTOR)
        draft = self.draft()
        prepared = owner.query(draft=draft)
        unlink = Path.unlink
        def fail_temp(path, *args, **kwargs):
            if path.name.startswith(".wiki-"):
                raise OSError("injected cleanup failure")
            return unlink(path, *args, **kwargs)
        with patch.object(Path, "unlink", fail_temp):
            result = owner.propose(prepared["correspondence_id"], draft, prepared["state_revision"], "test")
        self.assertTrue(result["changed"])
        self.assertEqual(len(result["cleanup_failures"]), 1)
        self.assertEqual(len(owner.query(prepared["correspondence_id"])["history"]), 1)
