"""대조의 실제 검색·개인 보관·5회·충돌·응답 유실 경계를 격리 자료에서 검증한다."""

import asyncio
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from threading import Barrier
import json
import unittest
from uuid import uuid4
from unittest.mock import patch

import httpx2
from jsonschema import Draft202012Validator
from core.api.dependencies import access_value
from core.client.ai.codex import _strict_schema
from core.client.comparison import run_comparison, comparison_schema
from core.common.json_codec import canonical_json_hash
from core.modules.personal.comparisons import ComparisonStore, KIND
from core.modules.personal.store import PersonalStore, PersonalConflictError, PersonalLimitError
from core.modules.access.policy import AccessDenied, AccessPolicy
from core.modules.access.auth import initialize_auth
from core.tests.poc_access.fixtures import grant_test_membership
from core.modules.documents.store import WikiStore, StorageBusyError
from core.modules.ontology.store import OntologyStore
from core.modules.reviews.store import ReviewStore
from core.modules.reviews.values import _input
from core.tests.poc_knowledge.test_storage import KnowledgeFixture, ACTOR, ENTITIES, RELATIONS
from core.runtime.application import create_application


class ComparisonSchemaTests(unittest.TestCase):
    def test_lookup_candidates_and_exclusions_share_one_allowlist(self):
        refs = ["a" * 64, "b" * 64]
        for final_only in (False, True):
            source = comparison_schema(refs, final_only=final_only)
            for schema in (source, _strict_schema(source)):
                Draft202012Validator.check_schema(schema)
                self.assertEqual(schema["$defs"]["ReferenceId"]["enum"], refs)
                self.assertEqual(json.dumps(schema).count(refs[0]), 1)
                validator = Draft202012Validator(schema)
                finish = dict(action="finish", terms=[], reference_id=None, status="complete",
                              candidates=[], excluded=[], unconfirmed=[])
                self.assertTrue(validator.is_valid(finish))
                read = dict(finish, action="read", reference_id=refs[0])
                self.assertEqual(validator.is_valid(read), not final_only)
                self.assertFalse(validator.is_valid(dict(read, reference_id="f" * 64)))
                for field in ("candidates", "excluded"):
                    for ref in (*refs, "f" * 64, None):
                        row = dict(reference_id=ref, reason="Check scope", unconfirmed=[])
                        self.assertEqual(validator.is_valid({**finish, field: [row]}), ref in refs)

    def test_no_references_keeps_pattern_and_disallows_result_items(self):
        source = comparison_schema([])
        for schema in (source, _strict_schema(source)):
            self.assertNotIn("$defs", schema)
            validator = Draft202012Validator(schema)
            finish = dict(action="finish", terms=[], reference_id=None, status="complete",
                          candidates=[], excluded=[], unconfirmed=[])
            self.assertTrue(validator.is_valid(finish))
            self.assertFalse(validator.is_valid(dict(finish, reference_id="bad")))
            for field in ("candidates", "excluded"):
                row = dict(reference_id="a" * 64, reason="Unseen", unconfirmed=[])
                self.assertFalse(validator.is_valid({**finish, field: [row]}))


class ComparisonFixture(KnowledgeFixture):
    documents = ("a.md", "b.md")

    def setUp(self):
        super().setUp()
        for document in self.documents:
            self.document(document)
            self.generate(document)
        self.scope = SimpleNamespace(**ACTOR, store=self.wiki)
        self.comparisons = ComparisonStore(self.scope)

    def create(self, **changes):
        state = self.reviews.query("a.md")
        return self.comparisons.create(**{**dict(request_id=uuid4().hex, document="a.md",
            source_revision=state["source_revision"], graph_revision=state["graph_revision"],
            session_id="actual-session-id", provider="codex", before_commit=lambda: None), **changes})

    def step(self, state, **changes):
        return self.comparisons.step(state["record"]["id"], **{**dict(request_id=uuid4().hex,
            expected_revision=state["revision"], operation="search", terms=["A", "uses"],
            reference_id=None, before_commit=lambda: None), **changes})

    def finish(self, state, **changes):
        return self.comparisons.finish(state["record"]["id"], **{**dict(request_id=uuid4().hex,
            expected_revision=state["revision"], status="complete", candidates=[], excluded=[],
            unconfirmed=["Semantic identity has not been confirmed"], failure=None, before_commit=lambda: None), **changes})


class SingleDocumentComparisonTests(ComparisonFixture, unittest.TestCase):
    documents = ("a.md",)

    def read_both(self, state, ref):
        for operation in ("read", "document"):
            state = self.step(state, operation=operation, terms=None, reference_id=ref["reference_id"])
            yield state["lookup_result"]

    def test_source_without_ontology_retains_content_and_missing_coverage(self):
        source = self.document("b.md", body="문서 지침\n")
        state = self.step(self.create(), terms=["문서 지침"])
        ref, = state["references"]
        for result in self.read_both(state, ref):
            document, = result["documents"]
            self.assertEqual(document["entities"], [])
            self.assertEqual(result["snapshot"]["quote"], "문서 지침")
            self.assertFalse(result["complete"])
            self.assertIn("ontology_missing", [item["reason"] for item in result["skipped"]])
        self.assertEqual(document["content"], source.content)

    def test_source_anchor_endpoint_is_retained_without_an_entity(self):
        source = self.document("b.md", plain=True)
        anchor = dict(kind="source_anchor", document="b.md", source_revision=source.revision,
                      quote="B", start_line=1, end_line=1, occurrence=0)
        self.ontology.generate("b.md", source.revision, deepcopy(ENTITIES),
                               [dict(RELATIONS[0], object=anchor)], schema_version=4)
        state = self.step(self.create(), terms=["uses"])
        ref = next(item for item in state["references"] if item["match_origin"] == "machine")
        for result in self.read_both(state, ref):
            document, = result["documents"]
            self.assertEqual(result["snapshot"]["object"], anchor)
            self.assertEqual(document["claims"][0]["value"]["object"], anchor)
            self.assertEqual([item["id"] for item in document["entities"]], ["a"])

    def test_reviewed_endpoint_includes_original_and_edited_entities(self):
        source = self.document("b.md", body="A uses B.\nA uses C.\n")
        self.ontology.generate("b.md", source.revision,
            [*deepcopy(ENTITIES), dict(id="c", label="C", type="system", evidence="A uses C.")], deepcopy(RELATIONS))
        current = self.reviews.query("b.md")
        claim, = current["claims"]
        replacement = dict(_input(claim["value"]), object="c", evidence="A uses C.")
        self.reviews.review("b.md", action="edit", claim_id=claim["claim_id"], replacement=replacement,
            expected_state_revision=current["state_revision"], reason="관계 대상 수정", actor=ACTOR)
        state = self.step(self.create(), terms=["uses"])
        ref = next(item for item in state["references"] if item["match_origin"] == "reviewed")
        for result in self.read_both(state, ref):
            document, = result["documents"]
            self.assertEqual(result["snapshot"]["object"], "c")
            self.assertEqual(document["claims"][0]["value"]["object"], "b")
            self.assertEqual(document["claims"][0]["reviewed_value"]["object"], "c")
            self.assertCountEqual([item["id"] for item in document["entities"]], ["a", "b", "c"])

    def test_complete_scope_proof_survives_new_document_and_receipt_replay(self):
        self.accept("a.md")
        initial = self.create()
        store = self.comparisons
        snapshot = store.concepts.find("A", limit=100, **store._arguments())["snapshot_revision"]
        proof = {"document": "a.md", "snapshot_revision": snapshot}
        request_id = uuid4().hex
        with patch.object(store.concepts, "find", wraps=store.concepts.find) as find:
            state = self.step(initial, request_id=request_id)
        self.assertEqual(find.call_count, 1)
        self.assertEqual(state["step"]["terms"], ["A", "uses"])
        self.assertEqual(state["lookup_result"]["searched_terms"], ["A"])
        self.assertEqual(state["lookup_result"]["empty_peer_scope"], proof)
        self.assertEqual(state["references"], [])
        self.document("b.md")
        self.generate("b.md")
        replayed = self.step(initial, request_id=request_id)
        self.assertTrue(replayed["replayed"])
        self.assertEqual(replayed["lookup_result"], state["lookup_result"])
        finished = self.finish(replayed, unconfirmed=[])
        self.assertEqual(finished["result"]["empty_peer_scope"], proof)
        self.assertEqual(finished["result"]["origin"], "client_reported")
        self.assertFalse(finished["human_approval"])
        new_run = self.step(self.create(), terms=["no such term"])
        self.assertEqual(new_run["references"], [])
        self.assertNotIn("empty_peer_scope", new_run["lookup_result"])

    def test_incomplete_or_unknown_capture_never_certifies_an_empty_scope(self):
        initial = self.create()
        store = self.comparisons
        found = store.concepts.find("unknown", limit=100, **store._arguments())
        manifest = found["resource_manifest"]
        changes = [
            {"complete": False}, {"skipped": [{"reason": "unavailable"}]}, {"truncated": True},
            {"revision_scope": "partial_manifest"}, {"scope": {"discovery_scope": "explicit_documents"}},
            {"resource_manifest": []}, {"resource_manifest": manifest[:-1]}, {"snapshot_revision": None},
            {"resource_manifest": [*manifest, {"key": "other.md", "kind": "review", "status": "ready"}]},
            {"resource_manifest": [*manifest, {"key": "pair", "kind": "correspondence", "status": "ready"}]},
            {"resource_manifest": [*manifest[1:], {"key": "a.md", "kind": "unknown", "status": "ready"}]},
        ]
        for change in changes:
            with self.subTest(fields=list(change)), patch.object(store.concepts, "find", return_value={**found, **change}):
                result = store._search(["unknown"], "a.md", first_lookup=True)
                self.assertNotIn("empty_peer_scope", result)
        self.assertNotIn("empty_peer_scope", store._search(["unknown"], "a.md", first_lookup=False))
        self.assertEqual(store.read(initial["record"]["id"])["lookup_count"], 0)


class ComparisonStoreTests(ComparisonFixture, unittest.TestCase):
    def test_completed_anchor_lookup_detects_policy_only_change(self):
        state = self.step(self.create(), terms=["b.md"])
        ref, = state["references"]
        self.assertEqual(ref["target_ref"]["kind"], "anchor")
        opened = self.step(state, operation="document", terms=None, reference_id=ref["reference_id"])
        finished = self.finish(opened)
        self.assertEqual(finished["currentness"]["status"], "current")
        current = self.reviews.query("b.md")
        claim, = current["claims"]
        replacement = dict(_input(claim["value"]), predicate="depends_on")
        replacement.pop("evidence")
        replacement.pop("provenance")
        self.reviews.policy("b.md", claim_id=claim["claim_id"], replacement=replacement,
            expected_state_revision=current["state_revision"], reason="의존 관계 판단", actor=ACTOR)
        read = self.comparisons.read(finished["record"]["id"])
        self.assertEqual(read["currentness"]["status"], "needs_recheck")
        self.assertEqual(read["currentness"]["changed"], ["b.md"])
        self.assertEqual(read["record"], finished["record"])

    def test_create_returns_validated_target_when_review_follows_publication(self):
        personal = self.comparisons.personal
        create = personal.create
        def publish(*args, **kwargs):
            made = create(*args, **kwargs)
            self.accept("a.md")
            return made
        with patch.object(personal, "create", publish):
            state = self.create()
        self.assertEqual(state["target_input"]["basis"], state["record"]["data"]["basis"])
        self.assertEqual(state["target_input"]["claims"][0]["decision"], "unreviewed")
        self.assertEqual(state["currentness"]["status"], "needs_recheck")
        with self.assertRaises(PersonalConflictError):
            self.step(state)

    def test_batch_search_deduplicates_exact_item_and_preserves_review_status(self):
        before = {p: raw for p, raw in self.tree().items() if not p.startswith("_personal/")}
        initial = self.create()
        state = self.step(initial)
        self.assertEqual(state["lookup_count"], 1)
        refs = state["references"]
        self.assertTrue(refs)
        self.assertEqual(len({item["reference_id"] for item in refs}), len(refs))
        self.assertTrue(all(item["document"] != "a.md" for item in refs))
        claims = [item for item in refs if item["target_ref"]["kind"] == "document_claim"]
        self.assertTrue(claims)
        self.assertEqual(claims[0]["review_status"], "unreviewed")
        self.assertIn("uses", claims[0]["matched_terms"])
        after = self.tree()
        self.assertTrue(all(after[path] == raw for path, raw in before.items()))

    def test_five_steps_and_replay_do_not_create_sixth_lookup(self):
        state = self.create()
        first = None
        for index in range(5):
            request_id = uuid4().hex
            old = state
            state = self.step(state, request_id=request_id)
            if index == 0:
                first = (request_id, old["revision"])
        with self.assertRaises(PersonalLimitError):
            self.step(state)
        again = self.step(state, request_id=first[0], expected_revision=first[1])
        self.assertTrue(again["replayed"])
        self.assertEqual(again["lookup_count"], 5)
        self.assertEqual(again["revision"], state["revision"])
        with self.assertRaises(PersonalConflictError):
            self.step(state, request_id=first[0], terms=["different"])

    def test_reference_read_and_exact_document_history_preserve_context(self):
        state = self.step(self.create())
        ref = next(item for item in state["references"] if item["target_ref"]["kind"] == "document_claim")
        detail = self.step(state, operation="read", terms=None, reference_id=ref["reference_id"])
        self.assertTrue(detail["lookup_result"]["unread_context"])
        self.assertIn("evidence", detail["lookup_result"]["snapshot"])
        whole = self.step(detail, operation="document", terms=None, reference_id=ref["reference_id"])
        original = self.wiki.read("b.md")
        self.assertEqual(whole["lookup_result"]["documents"][0]["content"], original.content)
        stored = whole["step"]["result"]["documents"][0]
        self.assertNotIn("content", stored)
        self.wiki.save("b.md", original.content + "New exception.\n", expected_revision=original.revision)
        replay = self.comparisons.read(whole["record"]["id"], step_id=whole["step"]["id"])
        self.assertEqual(replay["lookup_result"]["documents"][0]["content"], original.content)
        self.assertEqual(replay["currentness"]["status"], "needs_recheck")
        self.assertIn("b.md", replay["currentness"]["changed"])
        self.assertEqual(replay["revision"], whole["revision"])

    def test_unobserved_reference_and_duplicate_candidate_are_rejected(self):
        state = self.step(self.create())
        with self.assertRaises(ValueError):
            self.step(state, operation="read", terms=None, reference_id="f" * 64)
        with self.assertRaises(ValueError):
            self.finish(state, candidates=[dict(reference_id="f" * 64, reason="invented", unconfirmed=[])])
        candidate = dict(reference_id=state["references"][0]["reference_id"], reason="Related, unconfirmed", unconfirmed=["Scope"])
        with self.assertRaises(ValueError):
            self.finish(state, candidates=[candidate], excluded=[candidate])
        result = self.finish(state, candidates=[candidate])
        self.assertFalse(result["human_approval"])
        self.assertFalse(result["result"]["semantic_identity_confirmed"])
        self.assertEqual(result["result"]["candidates"], [candidate])

    def test_failed_attempt_and_previous_runs_are_preserved_new_run_resets_budget(self):
        first = self.step(self.create())
        failed = self.finish(first, status="incomplete", failure="model_failed")
        second = self.create()
        self.assertEqual(second["lookup_count"], 0)
        page = self.comparisons.list(document="a.md")
        self.assertEqual(page["latest_id"], second["record"]["id"])
        self.assertEqual(len(page["items"]), 2)
        self.assertEqual(self.comparisons.read(first["record"]["id"])["revision"], failed["revision"])
        self.assertEqual(failed["lookup_count"], 1)

    def test_listing_continues_with_cursor_without_gaps_or_duplicates(self):
        # 진행 중인 실행이 있으면 새 실행을 만들 수 없으므로 하나씩 끝낸 뒤 만든다.
        made = [self.finish(self.create(), status="incomplete", failure="model_failed")["record"]["id"]
                for _ in range(3)]
        first = self.comparisons.list(document="a.md", limit=2)
        self.assertEqual(len(first["items"]), 2)
        self.assertTrue(first["truncated"])
        self.assertIsNotNone(first["next_cursor"])
        # 이어 읽는 사이에 새 기록이 생겨도 이미 본 항목이 다시 나오지 않는다.
        self.finish(self.create(), status="incomplete", failure="model_failed")
        rest = self.comparisons.list(document="a.md", limit=2, cursor=first["next_cursor"])
        seen = [item["id"] for item in first["items"]] + [item["id"] for item in rest["items"]]
        self.assertEqual(len(seen), len(set(seen)))
        self.assertTrue(set(made) <= set(seen))
        self.assertIsNone(rest["next_cursor"])
        with self.assertRaises(ValueError):
            self.comparisons.list(document="a.md", cursor="not-a-cursor")

    def test_owner_scope_and_concurrent_cas(self):
        state = self.create()
        other = ComparisonStore(SimpleNamespace(**{**ACTOR, "user_id": "bob"}, store=self.wiki))
        with self.assertRaises(FileNotFoundError):
            other.read(state["record"]["id"])
        changed = ComparisonStore(SimpleNamespace(**{**ACTOR, "access_revision": "2" * 64}, store=self.wiki))
        with self.assertRaises(AccessDenied):
            changed.step(state["record"]["id"], request_id=uuid4().hex, expected_revision=state["revision"],
                operation="search", terms=["A"], before_commit=lambda: None)
        barrier = Barrier(2)
        def attempt():
            barrier.wait()
            try:
                return self.step(state)["lookup_count"]
            except PersonalConflictError:
                return "conflict"
        with ThreadPoolExecutor(2) as pool:
            outcomes = list(pool.map(lambda _: attempt(), range(2)))
        self.assertCountEqual(outcomes, [1, "conflict"])

    def test_source_change_blocks_lookup_but_can_record_incomplete(self):
        state = self.create()
        source = self.wiki.read("a.md")
        self.wiki.save("a.md", source.content + "changed\n", expected_revision=source.revision)
        with self.assertRaises(PersonalConflictError):
            self.step(state)
        failed = self.finish(state, status="incomplete", failure="basis_changed")
        self.assertEqual(failed["status"], "incomplete")
        self.assertEqual(failed["currentness"]["status"], "needs_recheck")

    def test_commit_denial_and_storage_failure_do_not_erase_old_state(self):
        state = self.create()
        def denied():
            raise AccessDenied()
        with self.assertRaises(AccessDenied):
            self.step(state, before_commit=denied)
        with patch("core.modules.personal.store.files.write_json", side_effect=OSError("disk failure")):
            with self.assertRaises(OSError):
                self.step(state)
        self.assertEqual(self.comparisons.read(state["record"]["id"])["revision"], state["revision"])

    def test_automatic_and_manual_resume_share_one_atomic_session_guard(self):
        barrier = Barrier(2)
        def create_one():
            barrier.wait()
            try:
                return self.create()
            except PersonalConflictError:
                return "conflict"
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda _: create_one(), range(2)))
        self.assertEqual(results.count("conflict"), 1)
        running = next(item for item in results if isinstance(item, dict))
        with self.assertRaises(PersonalConflictError):
            self.create()
        self.finish(running, status="incomplete", failure="explicit_stop")
        next_run = self.create()
        self.assertEqual(next_run["lookup_count"], 0)
        self.assertNotEqual(next_run["record"]["id"], running["record"]["id"])

    def test_new_attempt_target_input_has_latest_source_and_expert_decision(self):
        state = self.step(self.create())
        self.finish(state)
        old = self.wiki.read("a.md")
        self.wiki.save("a.md", old.content + "A new exception is pending.\n", expected_revision=old.revision)
        with self.assertRaises(PersonalConflictError):
            self.create()
        self.generate("a.md", expected_state_revision=self.reviews.query("a.md")["state_revision"])
        self.accept("a.md")
        current = self.create()
        target = current["target_input"]
        self.assertIn("A new exception", target["source"]["content"])
        self.assertEqual(target["claims"][0]["decision"], "accept")
        self.assertTrue(target["replaces_prior_session_memory"])


class ComparisonHttpTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        (self.root / "data").mkdir()
        (self.root / "tenancy").mkdir()
        config = self.root / "tenancy/policy.json"
        config.write_text(json.dumps(dict(version=1, tenants={}, users={})))
        self.policy = AccessPolicy(config, self.root / "data")
        self.auth = initialize_auth(self.policy)
        self.user = self.auth.signup("comparison test")
        self.user = grant_test_membership(self.policy, self.user)
        self.tenant = self.user["default_tenant"]
        self.scope = self.policy.authorize(self.user["token"], self.tenant, "read")
        for name in ("a.md", "b.md"):
            self.scope.store.save(name, "A uses B.\n", expected_revision=None)
            OntologyStore(self.scope.store).generate(name, self.scope.store.read(name).revision, deepcopy(ENTITIES), deepcopy(RELATIONS))
        self.state = ReviewStore(self.scope.store).query("a.md")
        self.app = create_application(self.policy, auth=self.auth)
        self.base = "http://127.0.0.1:8766"

    def arguments(self):
        return dict(base_url=self.base, tenant=self.tenant, profile=self.scope.profile_id, document="a.md",
                    source_revision=self.state["source_revision"], graph_revision=self.state["graph_revision"],
                    session_id="same-stored-id", provider="codex", directory=self.root / uuid4().hex)

    async def completion(self, documents):
        """지정 문서의 첫 주장을 같은 주장으로 대응시켜 완료 요청을 준비한다."""
        http = await self.enterAsyncContext(httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app),
            base_url=f"{self.base}/api/v1/tenants/{self.tenant}/",
            headers={"Authorization": "Bearer " + self.user["token"]}))
        context = {"documents": documents}
        baseline = await http.post("saved-results", json=dict(request_id=uuid4().hex, title="기준",
            content="기존 결과", context_request=context))
        self.assertEqual(baseline.status_code, 201, baseline.text)
        references, mappings = [], []
        for name in documents:
            state = ReviewStore(self.scope.store).query(name)
            claim_id = state["claims"][0]["claim_id"]
            references.append(dict(document=name, claim_id=claim_id, state_revision=state["state_revision"]))
            mappings.append(dict(document=name, old_claim_id=claim_id, new_claim_id=claim_id,
                                 disposition="same", reason="같은 주장"))
        made = await http.post("comparisons", json=dict(request_id=uuid4().hex, title="비교", mappings=mappings,
            context_request=context, baseline_result_id=baseline.json()["data"]["record"]["id"]))
        self.assertEqual(made.status_code, 201, made.text)
        data = made.json()["data"]
        return http, f"comparisons/{data['record']['id']}/completions", dict(request_id=uuid4().hex,
            expected_revision=data["revision"], outcome="reviewed", reason="검토 완료", reviewed_claims=references)

    def accept(self, name):
        reviews = ReviewStore(self.scope.store)
        state = reviews.query(name)
        return reviews.review(name, action="accept", claim_id=state["claims"][0]["claim_id"],
            expected_state_revision=state["state_revision"], actor=access_value(self.scope), reason="원문 확인")

    async def test_completion_preserves_source_review_under_policy(self):
        claim = self.state["claims"][0]
        replacement = {k: v for k, v in claim["value"].items() if k not in {"evidence", "provenance"}}
        ReviewStore(self.scope.store).policy("a.md", claim_id=claim["claim_id"],
            replacement={**replacement, "predicate": "depends_on"}, expected_state_revision=self.state["state_revision"],
            actor=access_value(self.scope), reason="업무 판단")
        async with self.app.router.lifespan_context(self.app):
            http, path, body = await self.completion(["a.md"])
            self.assertEqual((await http.post(path, json=body)).status_code, 422)
            accepted = self.accept("a.md")
            body["reviewed_claims"][0]["state_revision"] = accepted["state_revision"]
            response = await http.post(path, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            event, = response.json()["data"]["record"]["events"]
            self.assertEqual(event["verified_reviews"][0]["decision"], "accept")

    async def test_completion_blocks_undo_until_publication(self):
        accepted = self.accept("a.md")
        async with self.app.router.lifespan_context(self.app):
            http, path, body = await self.completion(["a.md"])
            competing = ReviewStore(WikiStore(self.scope.store.data_dir, lock_timeout_seconds=0))
            def undo():
                competing.undo("a.md", event_id=accepted["event_id"], expected_state_revision=accepted["state_revision"],
                               reason="승인 취소", actor=access_value(self.scope))
            publish = PersonalStore._publish
            def during_publish(store, *args):
                with self.assertRaises(StorageBusyError):
                    undo()
                publish(store, *args)
            with patch.object(PersonalStore, "_publish", during_publish):
                response = await http.post(path, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            undo()
            self.assertTrue((await http.post(path, json=body)).json()["data"]["replayed"])
            stale = {**body, "request_id": uuid4().hex, "expected_revision": response.json()["data"]["revision"]}
            self.assertEqual((await http.post(path, json=stale)).status_code, 409)

    async def test_completion_does_not_release_first_document_before_second_review(self):
        accepted = self.accept("a.md")
        self.accept("b.md")
        async with self.app.router.lifespan_context(self.app):
            http, path, body = await self.completion(["a.md", "b.md"])
            lock = WikiStore._write_lock
            observed = []
            @contextmanager
            def undo_at_first_unlock(store):
                with lock(store):
                    yield
                if not observed:
                    record = PersonalStore(self.scope)._read("comparisons", path.split("/")[1])
                    observed.append(len(record["events"]))
                    ReviewStore(self.scope.store).undo("a.md", event_id=accepted["event_id"],
                        expected_state_revision=accepted["state_revision"], reason="승인 취소", actor=access_value(self.scope))
            with patch.object(WikiStore, "_write_lock", undo_at_first_unlock):
                response = await http.post(path, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(observed, [1])

    async def exercise(self, adapter, *, lose=None, refresh_target=False, request_id=None):
        async with self.app.router.lifespan_context(self.app):
            async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app), base_url=self.base,
                headers={"Authorization": "Bearer " + self.user["token"]}) as http:
                if lose:
                    original = http.request
                    async def request(method, path, **kwargs):
                        response = await original(method, path, **kwargs)
                        if method == "POST" and path.endswith(lose) and response.status_code in {200, 201}:
                            raise OSError("response loss after actual commit")
                        return response
                    http.request = request
                return await run_comparison(http, adapter, **self.arguments(), refresh_target=refresh_target,
                                            request_id=request_id)

    async def test_running_creation_replay_skips_search_and_model(self):
        store = ComparisonStore(self.scope)
        request_id = uuid4().hex
        args = self.arguments()
        original = store.create(request_id=request_id, before_commit=lambda: None, **{
            key: args[key] for key in ("document", "source_revision", "graph_revision", "session_id", "provider")})
        calls = []
        async def adapter(**kwargs):
            calls.append(1)
            return {}
        replay = await self.exercise(adapter, request_id=request_id, refresh_target=True)
        self.assertEqual(calls, [])
        self.assertTrue(replay["replayed"])
        self.assertEqual(replay["status"], "running")
        self.assertEqual(store.read(original["record"]["id"])["revision"], original["revision"])

    async def test_lost_create_response_after_review_releases_session(self):
        create = PersonalStore.create
        def publish(store, *args, **kwargs):
            made = create(store, *args, **kwargs)
            ReviewStore(self.scope.store).review("a.md", action="accept", claim_id=self.state["claims"][0]["claim_id"],
                expected_state_revision=self.state["state_revision"], reason="대조 시작 직후 검토", actor=made["record"]["actor"])
            return made
        calls = []
        async def adapter(**kwargs):
            calls.append(1)
            return dict(action="finish", terms=[], reference_id=None, status="complete",
                        candidates=[], excluded=[], unconfirmed=[])
        with patch.object(PersonalStore, "create", publish):
            result = await self.exercise(adapter, lose="/knowledge-comparisons", refresh_target=True)
        self.assertEqual(calls, [])
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["lookup_count"], 0)
        self.assertEqual(result["currentness"]["status"], "needs_recheck")
        args = self.arguments()
        next_run = ComparisonStore(self.scope).create(request_id=uuid4().hex, before_commit=lambda: None, **{
            key: args[key] for key in ("document", "source_revision", "graph_revision", "session_id", "provider")})
        self.assertEqual(next_run["status"], "running")
        self.assertNotEqual(next_run["record"]["id"], result["record"]["id"])

    async def test_result_conflict_does_not_finalize_another_lookup(self):
        store = ComparisonStore(self.scope)
        async def adapter(*, prompt, **kwargs):
            record_id = json.loads(prompt.split("\n", 1)[1])["comparison_id"]
            state = store.read(record_id)
            store.step(record_id, request_id=uuid4().hex, expected_revision=state["revision"],
                       operation="search", terms=["B"], before_commit=lambda: None)
            return dict(action="finish", terms=[], reference_id=None, status="complete",
                        candidates=[], excluded=[], unconfirmed=[])
        result = await self.exercise(adapter)
        self.assertEqual(result["status"], "running")
        self.assertEqual(result["lookup_count"], 2)
        self.assertIsNone(store.read(result["record"]["id"])["result"])

    async def test_lookup_during_failure_submission_is_only_observed(self):
        finish = ComparisonStore.finish
        def advance(store, record_id, **fields):
            store.step(record_id, request_id=uuid4().hex, expected_revision=fields["expected_revision"],
                       operation="search", terms=["B"], before_commit=lambda: None)
            return finish(store, record_id, **fields)

        async def invalid(**kwargs):
            return {}
        with patch.object(ComparisonStore, "finish", advance):
            result = await self.exercise(invalid)
        self.assertEqual(result["status"], "running")
        self.assertEqual(result["lookup_count"], 2)
        self.assertIsNone(result["result"])

    async def test_real_http_loop_search_read_research_finish_and_references(self):
        calls = []
        async def adapter(*, prompt, output_schema, directory):
            calls.append(json.loads(prompt.split("\n", 1)[1]))
            refs = output_schema["$defs"]["ReferenceId"]["enum"]
            value = dict(action="finish", terms=[], reference_id=None, status="complete",
                candidates=[dict(reference_id=refs[0], reason="A shared expression, meaning unresolved", unconfirmed=["Scope and exceptions"])],
                excluded=[], unconfirmed=["Not every document was read"])
            if len(calls) == 1:
                value.update(action="read", reference_id=refs[0], candidates=[])
            elif len(calls) == 2:
                value.update(action="search", terms=["B"], candidates=[])
            return {"value": value, "execution": {"session_id": "same-stored-id"}}
        result = await self.exercise(adapter)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["lookup_count"], 3)
        self.assertEqual(len(calls), 3)
        self.assertEqual(result["record"]["data"]["provider"], "codex")
        self.assertEqual(len(result["result"]["candidates"]), 1)

    async def test_invalid_model_output_and_failure_are_preserved_without_retry(self):
        calls = []
        async def adapter(**kwargs):
            calls.append(1)
            return {"invented": True}
        result = await self.exercise(adapter)
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["lookup_count"], 1)
        self.assertEqual(result["result"]["failure"], "comparison_invalid_model_result")
        self.assertTrue(result["references"])

    async def test_lost_step_response_recovers_by_receipt_and_read_only(self):
        async def adapter(**kwargs):
            return dict(action="finish", terms=[], reference_id=None, status="complete", candidates=[], excluded=[], unconfirmed=[])
        result = await self.exercise(adapter, lose="/steps")
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["lookup_count"], 1)
        self.assertEqual(len(result["record"]["events"]), 2)

    async def test_fifth_lookup_forces_final_response(self):
        calls = []
        async def adapter(*, output_schema, **kwargs):
            actions = output_schema["properties"]["action"]["enum"]
            calls.append(actions)
            return dict(action="finish" if actions == ["finish"] else "search", terms=[] if actions == ["finish"] else ["A"],
                reference_id=None, status="incomplete", candidates=[], excluded=[], unconfirmed=["Lookup limit reached"])
        result = await self.exercise(adapter)
        self.assertEqual(result["lookup_count"], 5)
        self.assertEqual(len(calls), 5)
        self.assertEqual(calls[-1], ["finish"])
        self.assertEqual(result["status"], "incomplete")
        self.assertTrue(result["coverage"]["lookup_limit_reached"])

    async def test_http_owner_boundary_invalid_contract_and_missing_read_permission(self):
        other = self.auth.signup("other comparison owner")
        other = grant_test_membership(self.policy, other)
        async with self.app.router.lifespan_context(self.app):
            async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app), base_url=self.base,
                headers={"Authorization": "Bearer " + self.user["token"]}) as http:
                root = f"/api/v1/tenants/{self.tenant}"
                payload = dict(request_id=uuid4().hex, document="a.md", source_revision=self.state["source_revision"],
                    graph_revision=self.state["graph_revision"], session_id="actual-session-id", provider="codex")
                invalid = await http.post(root + "/knowledge-comparisons", json={**payload, "user_id": other["user_id"]})
                self.assertEqual(invalid.status_code, 422)
                made = await http.post(root + "/knowledge-comparisons", json=payload)
                self.assertEqual(made.status_code, 201, made.text)
                record_id = made.json()["data"]["record"]["id"]
                hidden = await http.get(root + "/knowledge-comparisons/" + record_id,
                    headers={"Authorization": "Bearer " + other["token"]})
                self.assertEqual(hidden.status_code, 404)
                bad = await http.post(root + "/knowledge-comparisons/" + record_id + "/steps",
                    json=dict(request_id=uuid4().hex, expected_revision=made.json()["data"]["revision"],
                              operation="document", reference_id="f" * 64))
                self.assertEqual(bad.status_code, 422, bad.text)

    async def test_manual_recomparison_delivers_current_target_once(self):
        values = []
        async def adapter(*, prompt, **kwargs):
            value = json.loads(prompt.split("\n", 1)[1])
            values.append(value)
            return dict(action="search" if len(values) == 1 else "finish", terms=["B"] if len(values) == 1 else [],
                reference_id=None, status="complete", candidates=[], excluded=[], unconfirmed=[])
        result = await self.exercise(adapter, refresh_target=True)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(values[0]["current_target_input"]["basis"]["source_revision"], self.state["source_revision"])
        self.assertIn("A uses B.", values[0]["current_target_input"]["source"]["content"])
        self.assertIsNone(values[1]["current_target_input"])


if __name__ == "__main__":
    unittest.main()
