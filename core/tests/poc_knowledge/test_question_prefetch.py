"""실제 격리 저장/HTTP와 합성 어댑터로 질문 전 조회를 검사한다. AI는 호출하지 않는다."""

from copy import deepcopy
import json
import asyncio
from datetime import datetime, timezone, timedelta
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from core.client.question_ai import assemble_question
from core.client.question_grounding import run_grounded_model
from core.common.json_codec import canonical_json_bytes, canonical_json_hash
from core.common.read_index import read_index, CanonicalIndexUnavailable
from core.modules.documents.store import StorageBusyError, WikiStore
from core.modules.knowledge.aggregation import lookup_question, prepare_question
from core.modules.knowledge.question_evidence import initial_evidence, read_evidence, resolve_evidence_ids, MAX_RESPONSE_BYTES
from core.modules.knowledge.question_index import discover, NAMESPACE, _scope
from core.modules.ontology.store import OntologyStore
from core.modules.personal.question_runs import QuestionRunStore
from core.modules.personal.workflow_io import observe_basis
from core.modules.reviews.store import ReviewStore
from core.modules.sources.store import SourceStore
from core.tests.poc_knowledge.test_storage import KnowledgeFixture, ACTOR, ENTITIES, RELATIONS
from core.tests.poc_knowledge import test_question_grounding as grounding_tests
from core.tests.poc_knowledge.test_question_grounding_client import FakeAdapter, FakeOwner, step
from core.tests.poc_mcp.test_server_integration import ServerFixture


class QuestionIndexTests(KnowledgeFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.document()
        self.generate()
        self.wiki = WikiStore(self.root, tracked_reads=True)
        self.reviews = ReviewStore(self.wiki)

    def basis(self, question="Does A use B?", documents=None):
        return prepare_question(self.wiki, ACTOR, documents=documents or ["a.md"], required_documents=[],
            claims=[], source_refs=[], retrieval_scope="workspace", lookup_question=question)

    def exception(self):
        quote = "A does not use B during drydock."
        source = self.document("exception.md", body=quote + "\n")
        entities = [{**e, "evidence": quote} for e in ENTITIES]
        OntologyStore(self.wiki).generate("exception.md", source.revision, entities,
            [{**RELATIONS[0], "evidence": quote, "qualifiers": {"polarity": "negative", "condition": "during drydock"}}])

    def test_initial_and_lookup_use_validated_body_lines_when_title_repeats_quote(self):
        question = "Does A use B?"
        basis = self.basis(question)
        evidence = basis["documents"][0]["knowledge"]["claims"][0]["value"]["evidence"]
        expected = f"s1:{evidence['start_line']}:{evidence['end_line']}"
        lookup = lookup_question(self.wiki, ACTOR, question=question, documents=["a.md"], max_documents=1)
        for result in (initial_evidence(basis, question), lookup["evidence"]["knowledge"]):
            claim = next(item for item in result["items"] if item["kind"] == "claim")
            self.assertEqual(claim["source_evidence_ids"], [expected])
            self.assertEqual(resolve_evidence_ids(basis, [expected])[0]["quote"], "A uses B.")

    def test_other_document_negative_and_condition_are_served_with_exact_citations(self):
        self.exception()
        before = self.tree()
        basis = self.basis()
        self.assertEqual({d["document"] for d in basis["documents"]}, {"a.md", "exception.md"})
        self.assertGreater(basis["retrieval"]["relation_lookup_rows"], 0)
        result = initial_evidence(basis, "Does A use B?")
        negative = [i for i in result["items"] if i["kind"] == "claim" and
                    i["source_value"].get("qualifiers", {}).get("polarity") == "negative"]
        self.assertEqual(len(negative), 1)
        self.assertEqual(negative[0]["source_value"]["qualifiers"]["condition"], "during drydock")
        self.assertTrue(any("does not use" in i.get("text", "") for i in result["items"]))
        self.assertEqual([i["citation"] for i in result["citations"]], resolve_evidence_ids(basis, result["evidence_ids"]))
        self.assertEqual(self.tree(), before)
        self.assertLessEqual(len(canonical_json_bytes(result)), MAX_RESPONSE_BYTES)

    def test_unchanged_material_is_checked_once_and_every_change_is_noticed(self):
        basis = self.basis()
        self.assertEqual(observe_basis(self.wiki, basis, ACTOR)["status"], "current")
        with patch.object(ReviewStore, "_query_captured", side_effect=AssertionError("unchanged material was validated again")):
            self.assertEqual(observe_basis(self.wiki, basis, ACTOR)["status"], "current")
        # 검토 판단, 그래프, 원문을 차례로 바꾼다. 각각 바뀐 판본이 바로 보여야 한다.
        seen = [observe_basis(self.wiki, basis, ACTOR)["documents"][0]]
        state = self.reviews.query("a.md")
        self.reviews.review("a.md", action="reject", claim_id=state["claims"][0]["claim_id"],
            expected_state_revision=state["state_revision"], reason="Recheck", actor=ACTOR)
        seen.append(observe_basis(self.wiki, basis, ACTOR)["documents"][0])
        graph = next((self.root / "_knowledge/graphs").glob("*.json"))
        original = graph.read_bytes()
        graph.write_bytes(original + b"\n")
        seen.append(observe_basis(self.wiki, basis, ACTOR)["documents"][0])
        graph.write_bytes(b"{broken")
        self.assertEqual(observe_basis(self.wiki, basis, ACTOR)["documents"][0]["status"], "unavailable")
        graph.write_bytes(original)
        source = self.wiki.read("a.md")
        self.wiki.save("a.md", source.content + "More.\n", expected_revision=source.revision)
        seen.append(observe_basis(self.wiki, basis, ACTOR)["documents"][0])
        self.assertEqual([row["status"] for row in seen], ["current", "changed", "changed", "changed"])
        self.assertEqual(len({row["state_revision"] for row in seen}), 4)
        (self.root / "wiki/a.md").unlink()
        self.assertEqual(observe_basis(self.wiki, basis, ACTOR)["documents"][0]["status"], "unavailable")

    def test_busy_storage_is_not_reported_as_changed_material(self):
        basis = self.basis()
        waiting = WikiStore(self.root, lock_timeout_seconds=0)
        with self.wiki._write_lock(), self.assertRaises(StorageBusyError):
            observe_basis(waiting, basis, ACTOR)

    def test_rejection_remains_a_judgment_not_negative_and_refreshes_only_changed_document(self):
        self.exception()
        self.basis()
        state = self.reviews.query("a.md")
        self.reviews.review("a.md", action="reject", claim_id=state["claims"][0]["claim_id"],
            expected_state_revision=state["state_revision"], reason="Source direction requires review", actor=ACTOR)
        from core.modules.knowledge import question_index
        with patch.object(question_index, "_project", wraps=question_index._project) as projected:
            basis = self.basis()
        self.assertEqual([c.args[1] for c in projected.call_args_list], ["a.md"])
        result = initial_evidence(basis, "Does A use B?")
        rejected = next(i for i in result["items"] if i["kind"] == "claim" and i.get("decision") == "reject")
        self.assertEqual(rejected["source_value"]["qualifiers"]["polarity"], "positive")
        self.assertTrue(any(i.get("event", {}).get("reason") == "Source direction requires review" for i in result["items"]))
        with self.wiki._write_lock(), read_index(self.wiki) as index:
            rows = index.lookup(NAMESPACE, _scope(ACTOR), filters={"state": "claim"})
        self.assertTrue(any(v[1]["item"].get("decision") == "reject" for v in rows.values()))

    def test_warm_query_does_not_recapture_and_projection_does_not_copy_source_quotes(self):
        self.exception()
        self.basis()
        before = self.tree()
        with patch("core.modules.knowledge.question_index._project", side_effect=AssertionError("warm capture")):
            self.basis()
        with self.wiki._write_lock(), read_index(self.wiki) as index:
            rows = index.lookup(NAMESPACE, _scope(ACTOR))
        self.assertNotIn("A does not use B during drydock.", json.dumps(rows))
        self.assertEqual(before, self.tree())

    def test_source_only_document_is_found_and_not_claimed_as_extracted(self):
        self.document("unanalysed.md", body="The drydock exception disables B for A.\n")
        basis = self.basis("drydock exception")
        result = initial_evidence(basis, "drydock exception")
        self.assertIn("unanalysed.md", [d["document"] for d in basis["documents"]])
        self.assertTrue(any("disables" in i.get("text", "") for i in result["items"]))
        self.assertFalse(result["scope"]["absence_proven"])
        self.assertFalse(result["scope"]["retrieval"]["complete"])

    def test_selected_scope_preserved_and_workspace_limit_is_explicit(self):
        self.exception()
        basis = prepare_question(self.wiki, ACTOR, documents=["a.md"], required_documents=[], claims=[],
            source_refs=[], retrieval_scope="selected", lookup_question="A B")
        self.assertEqual([d["document"] for d in basis["documents"]], ["a.md"])
        for n in range(9):
            self.document(f"extra-{n}.md", body="A uses B.\n")
        result = discover(self.wiki, ACTOR, "A B", ["a.md"], [])
        self.assertEqual(len(result["documents"]), 8)
        self.assertTrue(result["truncated"])
        self.assertFalse(result["complete"])

    def test_search_terms_rank_documents_and_workspace_question_takes_every_match(self):
        # D-182: 일상어 질문은 문서와 겹치는 말이 없어도 AI 검색어로 정답 문서를 고른다.
        self.document("trash.md", body="Trash retention purges items after thirty days.\n")
        plain = self.basis("how long do deleted things stay?")
        self.assertNotIn("trash.md", plain["scope"]["documents"])
        rewritten = prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
            retrieval_scope="workspace", lookup_question="how long do deleted things stay?",
            search_terms="trash retention purge")
        self.assertIn("trash.md", rewritten["scope"]["documents"])
        self.assertEqual(len(rewritten["retrieval"]["search_terms_sha256"]), 64)
        for n in range(20):
            self.document(f"extra-{n}.md", body="A uses B.\n")
        wide = prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
            retrieval_scope="workspace", lookup_question="A B", stored=True)
        self.assertEqual(len(wide["scope"]["documents"]), 21)
        self.assertTrue(wide["complete"])
        self.assertEqual(len(discover(self.wiki, ACTOR, "A B", [], [])["documents"]), 8)
        for bad in ("", " ", "x" * 2001):
            with self.assertRaises(ValueError):
                prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
                    retrieval_scope="workspace", lookup_question="A B", search_terms=bad)
        with self.assertRaises(ValueError):
            prepare_question(self.wiki, ACTOR, documents=["a.md"], required_documents=[], claims=[], source_refs=[],
                retrieval_scope="selected", lookup_question="A B", search_terms="A")

    def test_lookup_reports_both_preparation_and_discovery_limits(self):
        for n in range(9):
            name = f"match-{n}.md"
            self.document(name, body="A uses B.\n대시보드\n")
            self.generate(name)
            if n not in (1, 8):
                continue
            with self.subTest(limit=n):
                result = lookup_question(self.wiki, ACTOR, question="대시보드", documents=[], max_documents=n)
                retrieval = result["retrieval"]
                self.assertEqual(retrieval["matched_documents"], n + 1)
                self.assertEqual(retrieval["candidates_not_prepared"], ["match-1.md"] if n == 1 else [])
                self.assertEqual(retrieval["left_out"], [])
                for part in (retrieval, result["evidence"], result):
                    self.assertFalse(part["complete"])
                    self.assertTrue(part["truncated"])

    def test_workspace_reserves_selected_original_before_extra_matches(self):
        sources = SourceStore(self.wiki)
        staged = sources.stage(BytesIO(b"x" * 20000), kind="file", title="원본", format="txt", filename="a.txt")
        saved = sources.commit(staged, tenant="team", user_id="alice", request_id=uuid4().hex, authorize=lambda: ACTOR)
        source = {key: saved[key] for key in ("source_id", "source_version", "source_sha256")}
        for n in range(9):
            name = f"match-{n}.md"
            self.document(name, body="A uses B.\n대시보드\n" + "x" * 10000)
            self.generate(name)
        args = dict(documents=[], required_documents=["a.md"], claims=[], source_refs=[source],
                    retrieval_scope="workspace", lookup_question="대시보드")
        full = prepare_question(self.wiki, ACTOR, **args)
        # 상위 8개와 원본만 정확히 들어가는 경계에서 확인한다.
        limit = sum(len(canonical_json_bytes(item)) for item in full["documents"][:8] + full["originals"])
        with patch("core.modules.knowledge.aggregation.MAX_AGGREGATE_BYTES", limit):
            basis = prepare_question(self.wiki, ACTOR, **args)
        self.assertTrue(basis["can_prepare"], basis["skipped"])
        self.assertEqual(basis["originals"], full["originals"])
        self.assertEqual(basis["documents"], full["documents"][:8])
        self.assertEqual(basis["scope"]["documents"], full["scope"]["documents"][:8])
        self.assertEqual(basis["retrieval"]["not_prepared_over_budget"], ["match-7.md", "match-8.md"])
        self.assertEqual(basis["retrieval"]["left_out"], ["size_budget"])
        with patch("core.modules.knowledge.aggregation.MAX_AGGREGATE_BYTES", limit - 1):
            self.assertFalse(prepare_question(self.wiki, ACTOR, **args)["can_prepare"])

    def stored(self, documents=(), **values):
        return prepare_question(self.wiki, ACTOR, **{"documents": list(documents), "required_documents": [], "claims": [],
            "source_refs": [], "allow_empty": True, "retrieval_scope": "workspace", "lookup_question": "A B",
            "stored": True, **values})

    def test_stored_question_leaves_out_only_the_documents_that_do_not_fit(self):
        # 앞 순위의 큰 문서가 한도를 넘어도 질문을 거절하지 않고, 뒤의 작은 문서는 그대로 쓴다.
        from core.modules.knowledge import aggregation
        for n in range(10):
            self.document(f"small-{n}.md", body="A uses B.\n")
        self.document("big.md", body="A uses B. " * 20000 + "\n")
        with patch.object(aggregation, "MAX_QUESTION_BYTES", 100000):
            basis = self.stored()
            chosen = self.stored(["big.md"])
        self.assertTrue(basis["can_prepare"], basis["skipped"])
        self.assertEqual(basis["retrieval"]["not_prepared_over_budget"], ["big.md"])
        self.assertEqual(len(basis["scope"]["documents"]), 11)
        self.assertEqual(basis["retrieval"]["left_out"], ["size_budget"])
        # 사용자가 직접 고른 문서는 말없이 빼지 않는다.
        self.assertFalse(chosen["can_prepare"])
        self.assertEqual([(item["reference"], item["code"]) for item in chosen["skipped"]], [("big.md", "capture_limit")])

    def test_stored_question_counts_repeated_knowledge_once(self):
        from core.common.knowledge_pack import pack_knowledge
        from core.modules.knowledge import aggregation
        full = self.basis()["documents"][0]
        packed = len(canonical_json_bytes(pack_knowledge(full["knowledge"])))
        size = packed + len(canonical_json_bytes({key: value for key, value in full.items() if key != "knowledge"}))
        self.assertLess(size, len(canonical_json_bytes(full)))
        with patch.object(aggregation, "MAX_QUESTION_BYTES", size):
            self.assertEqual(self.stored(["a.md"])["documents"], [full])
        with patch.object(aggregation, "MAX_QUESTION_BYTES", size - 1):
            self.assertFalse(self.stored(["a.md"])["can_prepare"])

    def test_registered_template_takes_only_documents_it_can_read_through(self):
        from core.modules.knowledge import aggregation
        for n in range(4):
            self.document(f"long-{n}.md", body=("A uses B. " * 10 + "\n") * 200)
        basis = self.stored(source_pages=9)
        self.assertTrue(basis["can_prepare"])
        self.assertEqual(len(basis["retrieval"]["not_prepared_over_budget"]), 2)
        self.assertIn("a.md", basis["scope"]["documents"])
        # 짧은 단락이 많으면 크기가 작아도 여러 번 읽어야 하고, 한 자료뿐이면 어림값으로 빼지 않는다.
        for body, pages in (("A uses B.\n\n" * 100, 5), (("A " + ",".join(['"AB"'] * 57) + "\n\n") * 20, 2)):
            item = {"document": "a.md", "source_revision": "0" * 64, "content": body, "knowledge": {"status": "ready"}}
            self.assertEqual(aggregation._source_pages(60, documents=[item]), pages)
        self.assertEqual(len(self.stored(source_pages=0)["scope"]["documents"]), 1)

    def test_whole_response_question_keeps_the_smaller_document_count(self):
        for n in range(20):
            self.document(f"extra-{n}.md", body="A uses B.\n")
        self.assertEqual(len(self.stored(stored=False)["scope"]["documents"]), 16)
        self.assertEqual(len(self.stored()["scope"]["documents"]), 21)
        # 등록 양식은 고른 원문을 모두 AI 입력에 싣는다.
        self.assertEqual(len(self.stored(source_pages=60)["scope"]["documents"]), 16)

    def test_first_evidence_fits_when_many_documents_share_matching_groups(self):
        for n in range(40):
            self.document(f"{'long-name-' * 15}{n}.md", body="A uses B.\n")
            self.generate(f"{'long-name-' * 15}{n}.md")
        result = initial_evidence(self.stored(), "A B")
        self.assertLessEqual(len(canonical_json_bytes(result)), 24 * 1024)
        self.assertTrue(result["truncated"])

    def test_extra_candidates_over_size_budget_are_left_out_not_failed(self):
        from core.modules.knowledge import aggregation
        for n in range(15):
            self.document(f"extra-{n}.md", body="A uses B. " * 50 + "\n")
        with patch.object(aggregation, "MAX_AGGREGATE_BYTES", 40000):
            basis = prepare_question(self.wiki, ACTOR, documents=[], required_documents=[], claims=[], source_refs=[],
                retrieval_scope="workspace", lookup_question="A B", allow_empty=True)
        self.assertTrue(basis["can_prepare"])
        self.assertEqual(basis["skipped"], [])
        dropped = basis["retrieval"]["not_prepared_over_budget"]
        self.assertTrue(dropped)
        self.assertFalse(set(dropped) & set(basis["scope"]["documents"]))
        self.assertFalse(basis["retrieval"]["complete"])
        self.assertEqual(basis["retrieval"]["left_out"], ["size_budget"])

    def test_left_out_marks_only_real_omissions_not_ranking(self):
        # D-196: 관련 문서가 고르는 수보다 많은 것은 빠진 자료가 아니다.
        from core.modules.knowledge import question_index
        for n in range(20):
            self.document(f"extra-{n}.md", body="A uses B.\n")
        result = discover(self.wiki, ACTOR, "A B", [], [], limit=16)
        self.assertTrue(result["truncated"])
        self.assertFalse(result["complete"])
        self.assertEqual(result["left_out"], [])
        with patch.object(question_index, "MAX_QUERY_TERMS", 1):
            self.assertEqual(discover(self.wiki, ACTOR, "A B", [], [], limit=16)["left_out"], ["search_limit"])
        actual = question_index.ensure_locked
        def unreadable(*args, **kwargs):
            observed, manifests = actual(*args, **kwargs)
            return {**observed, "skipped": [{"document": "a.md", "code": "read_error"}]}, manifests
        with patch.object(question_index, "ensure_locked", side_effect=unreadable):
            self.assertEqual(discover(self.wiki, ACTOR, "A B", [], [], limit=16)["left_out"], ["documents_unreadable"])

    def test_index_failure_is_not_empty_success_and_actor_scopes_are_separate(self):
        self.basis()
        with self.wiki._write_lock(), read_index(self.wiki) as index:
            self.assertFalse(index.lookup(NAMESPACE, _scope({**ACTOR, "profile_id": "other"})))
        with patch("core.modules.knowledge.question_index.read_index", side_effect=CanonicalIndexUnavailable("isolated")):
            with self.assertRaises(CanonicalIndexUnavailable):
                self.basis()

    def test_oversize_conflict_group_is_not_partially_served(self):
        self.exception()
        basis = self.basis()
        with patch("core.modules.knowledge.question_evidence.MAX_RESPONSE_BYTES", 5000):
            result = initial_evidence(basis, "Does A use B?")
        claims = [i for i in result["items"] if i["kind"] == "claim"]
        self.assertEqual(claims, [])
        self.assertTrue(result["truncated"])
        self.assertTrue(any(s["code"] == "initial_group_byte_limit" for s in result["skipped"]))

    def test_archived_rejection_and_reason_remain_searchable(self):
        from core.modules.reviews.cleanup import CleanupStore
        state = self.reviews.query("a.md")
        self.reviews.review("a.md", action="reject", claim_id=state["claims"][0]["claim_id"],
            expected_state_revision=state["state_revision"], reason="simulation archived judgment", actor=ACTOR)
        cleanup = CleanupStore(self.wiki, ACTOR)
        preview = cleanup.preview("a.md")
        cleanup.apply("a.md", request_id=uuid4().hex, preview_revision=preview["preview_revision"],
            item_ids=[i["item_id"] for i in preview["items"]], reason="simulation cleanup")
        self.assertEqual(self.reviews.query("a.md")["current_claims"], [])
        result = initial_evidence(self.basis(), "Does A use B?")
        self.assertTrue(any(i.get("archived") and i.get("decision") == "reject" for i in result["items"]))
        self.assertTrue(any(i.get("event", {}).get("reason") == "simulation archived judgment" for i in result["items"]))

    def test_policy_event_and_undo_are_not_source_negation(self):
        state = self.reviews.query("a.md")
        claim = state["claims"][0]
        replacement = {k: deepcopy(v) for k, v in claim["value"].items() if k not in {"evidence", "provenance"}}
        replacement["predicate"] = "depends_on"
        policy = self.reviews.policy("a.md", claim_id=claim["claim_id"], replacement=replacement,
            expected_state_revision=state["state_revision"], reason="simulation policy", actor=ACTOR)
        result = initial_evidence(self.basis(), "Does A use B?")
        self.assertTrue(any(c["citation"]["kind"] == "policy" and "quote" not in c["citation"] for c in result["citations"]))
        self.reviews.policy_undo("a.md", event_id=policy["policies"][0]["event_id"],
            expected_state_revision=policy["state_revision"], reason="simulation undo", actor=ACTOR)
        result = initial_evidence(self.basis(), "Does A use B?")
        self.assertFalse(any(c["citation"]["kind"] == "policy" for c in result["citations"]))
        self.assertTrue(any(i.get("value", {}).get("status") == "inactive" for i in result["items"]))

    def test_source_anchor_quotes_are_not_copied_into_index(self):
        from core.tests.poc_knowledge import test_ontology_exploration as exploration_tests
        _, _, quote = exploration_tests.OntologyExplorationTests.anchor_graph(self)
        discover(self.wiki, ACTOR, "A B", [], [])
        with self.wiki._write_lock(), read_index(self.wiki) as index:
            rows = index.lookup(NAMESPACE, _scope(ACTOR), filters={"owner": "anchors.md"})
        data = json.dumps(rows)
        self.assertNotIn('"quote"', data)
        self.assertNotIn(quote, data)

    def test_old_generation_policy_is_pending_not_an_active_policy_citation(self):
        state = self.reviews.query("a.md")
        claim = state["claims"][0]
        replacement = {k: deepcopy(v) for k, v in claim["value"].items() if k not in {"evidence", "provenance"}}
        replacement["predicate"] = "depends_on"
        policy = self.reviews.policy("a.md", claim_id=claim["claim_id"], replacement=replacement,
            expected_state_revision=state["state_revision"], reason="simulation prior generation", actor=ACTOR)
        self.generate(force_generation=True, expected_state_revision=policy["state_revision"])
        result = initial_evidence(self.basis(), "Does A use B?")
        self.assertTrue(any(i.get("value", {}).get("status") == "pending" for i in result["items"]))
        self.assertFalse(any(c["citation"]["kind"] == "policy" for c in result["citations"]))

    def test_pending_additions_keep_original_entities_when_ids_are_reused(self):
        from core.modules.reviews.relations import RelationStore
        from core.modules.reviews.values import _input
        source = self.document("cities.md", body="A uses B.\nB depends on A.\n")
        self.generate("cities.md")
        for kind in ("source", "policy"):
            state = self.reviews.query("cities.md")
            replacement = _input(state["machine_graph"]["relations"][0])
            replacement.update(subject="b", object="a", predicate="depends_on", evidence="B depends on A.")
            if kind == "policy":
                replacement.pop("evidence")
                replacement.pop("provenance")
            RelationStore(self.wiki, ACTOR).create("cities.md", kind=kind, replacement=replacement,
                request_id=uuid4().hex, expected_state_revision=state["state_revision"], reason="관계 추가")
        updated = source.content.replace("A uses B.\nB depends on A.", "서울과 부산")
        saved = self.wiki.save("cities.md", updated, expected_revision=source.revision)
        entities = [dict(id=key, label=name, type="place", evidence="서울과 부산")
                    for key, name in (("a", "서울"), ("b", "부산"))]
        self.ontology.generate("cities.md", saved.revision, entities, [],
            expected_state_revision=self.reviews.query("cities.md")["state_revision"])
        basis = self.basis("서울", ["cities.md"])
        additions = [row for row in read_evidence(basis, {"action": "claims"})["items"]
                     if row["kind"] == "authored_relation"]
        self.assertEqual({row["value"]["kind"] for row in additions}, {"source", "policy"})
        for row in additions:
            self.assertEqual(row["value"]["status"], "pending")
            self.assertEqual({e["id"]: e["label"] for e in row["entities"]}, {"a": "A", "b": "B"})
        self.assertEqual(basis["retrieval"]["relation_lookup_rows"], 0)
        self.assertFalse(any(i["kind"] == "authored_relation" for i in initial_evidence(basis, "서울")["items"]))
        # a.md의 현재 관계 하나와 cities.md의 과거 추가 두 건 모두 A에 연결된다.
        self.assertEqual(discover(self.wiki, ACTOR, "A", [], [])["relation_lookup_rows"], 3)
        old = initial_evidence(basis, "A")
        self.assertEqual(sum(i["kind"] == "authored_relation" for i in old["items"]), 2)

    def test_independent_source_relation_and_undo_keep_ledger_and_applicability(self):
        from core.modules.reviews.relations import RelationStore
        from core.modules.reviews.values import _input
        self.document("independent.md", body="A uses B.\nB depends on A.\n")
        self.generate("independent.md")
        state = self.reviews.query("independent.md")
        replacement = _input(state["machine_graph"]["relations"][0])
        replacement.update(subject="b", object="a", predicate="depends_on", evidence="B depends on A.")
        relations = RelationStore(self.wiki, ACTOR)
        created = relations.create("independent.md", kind="source", replacement=replacement,
            request_id=uuid4().hex, expected_state_revision=state["state_revision"], reason="simulation independent")
        result = initial_evidence(self.basis(documents=["independent.md"]), "Does A use B?")
        self.assertTrue(any(c["citation"].get("ledger") == "relation" for c in result["citations"]))
        state = self.reviews.query("independent.md")
        relations.undo("independent.md", kind="source", event_id=created["event_id"], request_id=uuid4().hex,
            expected_state_revision=state["state_revision"], reason="simulation undo")
        result = initial_evidence(self.basis(documents=["independent.md"]), "Does A use B?")
        self.assertTrue(any(i.get("value", {}).get("status") == "inactive" for i in result["items"]))
        self.assertTrue(any(i.get("event", {}).get("action") == "relation_undo" for i in result["items"]))


class QuestionPrefetchHTTPTests(ServerFixture):
    # 공용 HTTP 보조만 사용하며 기존 test 메서드를 상속해 반복 실행하지 않는다.
    def setUp(self):
        super().setUp()
        from core.api.dependencies import access_value
        self.scope = self.policy.authorize(self.token, self.tenant, "read")
        self.store = self.scope.store
        self.actor = access_value(self.scope)
        source = self.store.save("a.md", "A uses B.\nB is a pump.\n", expected_revision=None)
        OntologyStore(self.store).generate("a.md", source.revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        self.base_url = f"/api/v1/tenants/{self.tenant}"
        self.context = {"documents": ["a.md"], "required_documents": ["a.md"], "mode": "on_demand"}

    post = grounding_tests.QuestionGroundingHTTPTests.post
    get = grounding_tests.QuestionGroundingHTTPTests.get
    conversation = grounding_tests.QuestionGroundingHTTPTests.conversation
    append = grounding_tests.QuestionGroundingHTTPTests.append
    start = grounding_tests.QuestionGroundingHTTPTests.start
    evidence_payload = grounding_tests.QuestionGroundingHTTPTests.evidence_payload
    evidence = grounding_tests.QuestionGroundingHTTPTests.evidence
    answer_payload = grounding_tests.QuestionGroundingHTTPTests.answer_payload
    submit = grounding_tests.QuestionGroundingHTTPTests.submit

    def context_for(self, scope="workspace"):
        return {**self.context, "retrieval_scope": scope, "lookup_question": "preview is not authoritative"}

    def test_v6_handoff_prefetch_receipt_and_citation_submission(self):
        execution = self.start(context=self.context_for())
        self.assertEqual(execution["handoff"]["contract_version"], "personal-question-v6")
        record = execution["active"]["record"]
        assemble_question(execution["handoff"], record)
        payload, response = self.evidence(execution, action="initial")
        self.assertEqual(canonical_json_hash(response["evidence"]), execution["handoff"]["initial_evidence"]["sha256"])
        self.assertTrue(response["evidence"]["evidence_ids"])
        replay = self.post(f"/question-runs/{execution['run_id']}/evidence", payload)
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["evidence"], response["evidence"])
        self.submit(execution, self.answer_payload(execution, response))

    def test_unselected_new_document_invalidates_workspace_snapshot_but_not_selected_snapshot(self):
        execution = self.start(context=self.context_for())
        self.store.save("new-exception.md", "A no longer uses B.\n", expected_revision=None)
        self.post(f"/question-runs/{execution['run_id']}/evidence", self.evidence_payload(execution, action="initial"), 409)
        observation = observe_basis(self.store, execution["active"]["record"]["data"]["basis"], self.actor)
        self.assertTrue(observation["discovery_changed"])
        selected = self.start(context=self.context_for("selected"))
        self.store.save("unrelated.md", "Separate material.\n", expected_revision=None)
        self.evidence(selected, action="initial")

    def test_draft_acknowledgment_expires_on_second_workspace_change(self):
        for mode in ("on_demand", "full"):
            with self.subTest(mode=mode):
                saved = self.post("/saved-results", {"request_id": uuid4().hex, "title": "검토 결과",
                    "content": "A는 B를 사용한다.", "context_request": {**self.context_for(), "mode": mode}}, 201)
                draft = self.post("/result-drafts", {"request_id": uuid4().hex,
                    "saved_result_id": saved["record"]["id"]}, 201)
                path = f"/result-drafts/{draft['record']['id']}"
                self.store.save(f"b-{mode}.md", "추가 문서", expected_revision=None)
                first = self.get(path)["basis_observation"]
                self.assertTrue(first["discovery_changed"])
                self.store.save(f"c-{mode}.md", "다음 문서", expected_revision=None)
                apply = {"request_id": uuid4().hex, "expected_revision": draft["revision"],
                    "document": f"out-{mode}.md", "expected_document_revision": None,
                    "expected_basis_observation": first["observation_revision"], "acknowledge_changed_basis": True}
                self.post(path + "/applications", apply, 409)
                latest = self.get(path)["basis_observation"]
                self.assertNotEqual(first["observation_revision"], latest["observation_revision"])
                result = self.post(path + "/applications", {**apply, "request_id": uuid4().hex,
                    "expected_basis_observation": latest["observation_revision"]})
                self.assertTrue(result["saved"])

    def test_initial_query_is_v6_only_and_unserved_ids_are_rejected(self):
        from core.api.v1.knowledge.schemas import QuestionContextRequest
        context = QuestionContextRequest(documents=["a.md"], mode="on_demand")
        self.assertEqual(context.model_dump(exclude_unset=True), {"documents": ["a.md"], "mode": "on_demand"})
        old = self.start()
        self.assertEqual(old["handoff"]["contract_version"], "personal-question-v5")
        self.post(f"/question-runs/{old['run_id']}/evidence", self.evidence_payload(old, action="initial"), 422)
        execution = self.start(context=self.context_for())
        initial = execution["active"]["record"]["data"]["initial_evidence"]
        fake_response = {"evidence": initial}
        payload = self.answer_payload(execution, fake_response)
        self.post(f"/question-runs/{execution['run_id']}/answers", payload, 422)

    def test_prefetch_debits_one_of_six_reads(self):
        execution = self.start(context=self.context_for())
        self.evidence(execution, action="initial")
        for _ in range(5):
            self.evidence(execution)
        self.post(f"/question-runs/{execution['run_id']}/evidence", self.evidence_payload(execution), 413)

    def test_pinned_scan_has_its_own_limit_and_does_not_push_passages_back(self):
        self.store.save("long.md", "A uses B.\n\n" * 100, expected_revision=None)
        self.store.save("short.md", "A uses B.\nUNRELATED LINE\n", expected_revision=None)
        scan = {"action": "pinned_scan", "query": "", "offset": 0}
        execution = self.start(context=self.context_for())
        names = [item["document"] for item in execution["handoff"]["basis"]["documents"]]
        with patch("core.modules.knowledge.pinned_scan.MAX_SCAN_BYTES", 1):
            _, first = self.evidence(execution, **scan)
            self.assertEqual(first["evidence"]["next_offset"], 1)
        _, whole = self.evidence(execution, **scan)
        result = whole["evidence"]
        self.assertIsNone(result["next_offset"])
        self.assertEqual(result["documents_partly_read"], [f"d{names.index('long.md') + 1}"])
        self.assertIn("UNRELATED LINE", " ".join(item["text"] for item in result["items"]))
        self.assertEqual(set(result["evidence_ids"]), {row["evidence_id"] for row in result["citations"]})
        for _ in range(2):
            self.evidence(execution, **scan)
        self.post(f"/question-runs/{execution['run_id']}/evidence", self.evidence_payload(execution, **scan), 413)
        # 훑은 구절은 AI가 하는 검색의 순서와 횟수에 영향을 주지 않는다.
        search = {"action": "search", "query": "A", "material_id": None, "limit": 20}
        _, plain = self.evidence(self.start(context=self.context_for()), **search)
        _, after = self.evidence(execution, **search)
        self.assertEqual(after["evidence"]["evidence_ids"], plain["evidence"]["evidence_ids"])
        for _ in range(5):
            self.evidence(execution)
        self.post(f"/question-runs/{execution['run_id']}/evidence", self.evidence_payload(execution), 413)

    def test_reclaim_requires_new_delivery_and_revoked_write_permission_blocks_prefetch(self):
        execution = self.start(context=self.context_for())
        _, first = self.evidence(execution, action="initial")
        future = datetime.now(timezone.utc) + timedelta(seconds=301)
        with patch("core.modules.personal.question_runs._now", return_value=future):
            reclaimed = self.post(f"/question-runs/{execution['run_id']}/claim", {"request_id": uuid4().hex,
                "expected_state_revision": execution["active"]["state_revision"], "reclaim": True})
        execution["active"] = reclaimed
        self.post(f"/question-runs/{execution['run_id']}/answers", self.answer_payload(execution, first), 422)
        self.evidence(execution, action="initial")
        self.change_policy(lambda p: p["users"][self.user["user_id"]]["memberships"][self.tenant].update(permissions=["read"]))
        self.post(f"/question-runs/{execution['run_id']}/evidence", self.evidence_payload(execution, action="initial"), 403)

    def test_real_http_prefetch_reaches_first_stubbed_answer_and_validated_submission(self):
        quote = "A does not use B during drydock."
        source = self.store.save("exception.md", quote + "\n", expected_revision=None)
        OntologyStore(self.store).generate("exception.md", source.revision,
            [{**e, "evidence": quote} for e in ENTITIES],
            [{**RELATIONS[0], "evidence": quote, "qualifiers": {"polarity": "negative", "condition": "during drydock"}}])
        execution = self.start(context=self.context_for(), text="Does A use B?")
        initial = execution["active"]["record"]["data"]["initial_evidence"]
        citation_id = next(c["evidence_id"] for c in initial["citations"]
            if c["citation"].get("document") == "exception.md" and c["citation"]["kind"] == "document")
        fixture = self
        class HttpOwner(FakeOwner):
            async def query_evidence(owner, query):
                owner.queries.append(deepcopy(query))
                _, served = fixture.evidence(execution, **query)
                return served["evidence"]
        with TemporaryDirectory() as directory:
            owner = HttpOwner(directory)
            adapter = FakeAdapter([{"evidence_ids": []}, step("answer", content=f"During drydock A does not use B [[{citation_id}]].",
                                        evidence_ids=[citation_id])])
            result, _ = asyncio.run(run_grounded_model(owner, adapter, execution["handoff"], select_tools=True))
            self.assertEqual(len(adapter.calls), 2)
            self.assertIn(quote, adapter.calls[0]["prompt"])
            self.assertIn('"polarity":"negative"', adapter.calls[1]["prompt"])
            self.assertIn('"condition":"during drydock"', adapter.calls[1]["prompt"])
            payload = self.answer_payload(execution, {"evidence": initial},
                ids=result["evidence_ids"], citations=result["value"]["citations"])
            payload["content"] = result["value"]["content"]
            payload["execution"]["output_sha256"] = sha256(payload["content"].encode()).hexdigest()
            self.submit(execution, payload)

    def test_raw_question_prefix_excludes_app_format_instructions_from_discovery(self):
        text = "Does A use B?\n\n[format instructions about unrelatedkeyword]"
        context = {**self.context_for(), "lookup_question": "Does A use B?"}
        self.store.save("unrelated.md", "unrelatedkeyword\n", expected_revision=None)
        execution = self.start(context=context, text=text)
        basis = execution["handoff"]["basis"]
        self.assertNotIn("unrelated.md", [d["document"] for d in basis["documents"]])
        self.assertEqual(basis["retrieval"]["query_prefix_length"], len("Does A use B?"))

    def test_changed_receipt_cannot_replay_or_validate_submission(self):
        execution = self.start(context=self.context_for())
        request, receipt = self.evidence(execution, action="initial")
        payload = self.answer_payload(execution, receipt)
        record = deepcopy(receipt["record"])
        event = next(e for e in record["events"] if e["id"] == request["request_id"])
        event["evidence"]["citations"][0]["citation"]["quote"] += " changed"
        store = QuestionRunStore(self.policy.authorize(self.token, self.tenant, "read"))
        with self.assertRaises(ValueError):
            store._evidence_receipt(record, request["request_id"], replayed=True)
        with self.assertRaises(ValueError):
            store._grounded_citations(record, payload)


class QuestionPrefetchClientTests(unittest.IsolatedAsyncioTestCase):
    async def test_first_model_input_already_has_served_evidence_and_one_answer_step_is_enough(self):
        from core.tests.poc_knowledge.test_question_grounding_client import handoff_fixture, evidence
        handoff = handoff_fixture()
        response = evidence()
        handoff["contract_version"] = "personal-question-v6"
        handoff["initial_evidence"] = {"action": "initial", "sha256": canonical_json_hash(response)}
        handoff["input_sha256"] = canonical_json_hash({k: v for k, v in handoff.items() if k != "input_sha256"})
        with TemporaryDirectory() as directory:
            owner = FakeOwner(Path(directory) / "owner", [response])
            adapter = FakeAdapter([step("answer", content="It requires a configured key [[s1:2:2]].", evidence_ids=["s1:2:2"])])
            result, _ = await run_grounded_model(owner, adapter, handoff, select_tools=True)
            self.assertEqual(len(adapter.calls), 1)
            self.assertIn("Verification is enabled", adapter.calls[0]["prompt"])
            self.assertIn("5 further evidence queries", adapter.calls[0]["prompt"])
            self.assertEqual([q["action"] for q in owner.queries], ["initial"])
            self.assertEqual(result["evidence_ids"], ["s1:2:2"])

    async def test_mismatched_prefetch_stops_before_any_adapter_call(self):
        from core.tests.poc_knowledge.test_question_grounding_client import handoff_fixture, evidence
        from core.client.ai.contracts import AIAdapterError
        handoff = handoff_fixture()
        handoff.update(contract_version="personal-question-v6", initial_evidence={"action": "initial", "sha256": "0" * 64})
        with TemporaryDirectory() as directory:
            owner = FakeOwner(directory, [evidence()])
            adapter = FakeAdapter([])
            with self.assertRaises(AIAdapterError):
                await run_grounded_model(owner, adapter, handoff)
            self.assertFalse(adapter.calls)

    async def test_cancelled_question_does_not_fetch_or_call_adapter(self):
        from core.client.question import QuestionClientError
        from core.tests.poc_knowledge.test_question_grounding_client import handoff_fixture
        handoff = handoff_fixture()
        handoff.update(contract_version="personal-question-v6", initial_evidence={"action": "initial", "sha256": "0" * 64})
        with TemporaryDirectory() as directory:
            owner = FakeOwner(directory)
            owner.cancelled = True
            adapter = FakeAdapter([])
            with self.assertRaises(QuestionClientError):
                await run_grounded_model(owner, adapter, handoff)
            self.assertFalse(owner.queries)
            self.assertFalse(adapter.calls)
