"""여러 미발견 관계 판단을 한 번에 보내는 missing-decisions/batch를 격리 서버에서 검사한다."""
from copy import deepcopy
from itertools import permutations
from unittest.mock import patch
from uuid import uuid4

from core.api.dependencies import access_value
from core.common.json_codec import canonical_json_hash
from core.modules.analysis_inputs.contracts import InputConflictError, InputCorruptError, InputLimitError
from core.modules.analysis_proposals import store as proposals
from core.modules.analysis_proposals.store import ProposalStore
from core.modules.documents.store import StorageBusyError, WikiStore
from core.modules.ontology.store import OntologyStore
from core.modules.reviews.store import ReviewStore
from core.modules.sources import files as source_files
from core.tests.poc_mcp.test_server_integration import ServerFixture

BODY = "A uses B. A depends on C.\n"
ENTITIES = [{"id": char.lower(), "label": char, "type": "system", "evidence": BODY.strip()} for char in "ABC"]
RELATIONS = [{"subject": "a", "predicate": "uses", "object": "b", "evidence": "A uses B."},
             {"subject": "a", "predicate": "depends_on", "object": "c", "evidence": "A depends on C."}]


class MissingDecisionBatchTests(ServerFixture):
    def setUp(self):
        super().setUp()
        self.write(BODY)
        self.prepare_missing("example.md", ENTITIES, RELATIONS)

    def prepare_missing(self, document, entities, relations):
        scope = self.policy.authorize(self.token, self.tenant, "read")
        store = scope.store
        OntologyStore(store).generate(document, store.read(document).revision, deepcopy(entities), deepcopy(relations))
        self.proposals = ProposalStore(store, access_value(scope))
        target = self.proposals._capture(document, [])
        target = next(item for item in target["documents"] if item["document"] == document)
        response = self.client.post(f"/api/v1/tenants/{self.tenant}/analysis-proposals", headers=self.headers(), json={
            "request_id": uuid4().hex, "document": document,
            "expected_source_revision": target["source"]["revision"],
            "expected_state_revision": target["review"]["state_revision"],
            "submission": {"schema_version": 3, "entities": deepcopy(entities), "relations": [],
                           "relation_candidates": [], "attributes": []}})
        self.assertIn(response.status_code, (200, 201), response.text)
        self.proposal = response.json()["data"]
        self.path = f"/api/v1/tenants/{self.tenant}/analysis-proposals/{self.proposal['proposal_id']}"

    def missing(self):
        previous = self.proposal["basis"]["previous"]["claims"]
        return [claim["claim_id"] for claim in previous if claim["collection"] == "relations"]

    def test_prior_graph_source_after_twenty_history_pages(self):
        store = self.proposals.store
        original = store.read("example.md")
        saved = store.save("example.md", original.content + "1", expected_revision=original.revision)
        kept = saved.history_path
        # 이력은 이름이 뒤인 것부터 한 쪽에 50개씩 읽는다. 찾는 판본이 20쪽의 끝에 오게 앞을 채운다.
        for edit in range(999):
            (kept.parent / f"99999999T000000000000Z-{edit:032x}.md").write_text(f"later {edit}\n")
        for pages in (20, 21):
            with self.subTest(pages=pages), patch.object(
                    proposals, "list_versions", side_effect=proposals.list_versions) as listed:
                prior = self.proposals._capture("example.md", [])["previous"]
                self.assertEqual(prior["source_restoration"], "restored_history")
                self.assertEqual(prior["source"]["revision"], original.revision)
                self.assertEqual(prior["source"]["content"], original.content)
                self.assertEqual(listed.call_count, pages)
            # 실제로 한 번 더 고치면 찾는 판본이 21쪽의 처음으로 밀린다.
            saved = store.save("example.md", original.content + "2", expected_revision=saved.revision)

    def test_optional_context_absence_is_part_of_the_basis(self):
        target = self.proposal["basis"]["documents"][0]
        context = dict(document="optional.md", required=False, reason="참고")
        args = ("example.md", target["source"]["revision"], target["review"]["state_revision"])
        with self.assertRaises(FileNotFoundError):
            self.proposals.prepare(uuid4().hex, *args, [dict(context, required=True)], before_commit=self.fail)
        saved = self.proposals.prepare(uuid4().hex, *args, [context], before_commit=lambda: None)
        self.assertEqual(saved["basis_status"], "current")
        self.assertEqual(saved["basis"]["dependencies"][-1]["status"], "not_found")
        self.proposals.store.save("optional.md", "참고", expected_revision=None)
        with self.assertRaises(InputConflictError) as error:
            self.proposals.submit(saved["proposal_id"], uuid4().hex, saved["state_revision"],
                                  self.proposal["submission"], [], before_commit=self.fail)
        self.assertEqual(error.exception.code, "proposal_basis_changed")

    def test_incomplete_history_or_changed_version_cannot_supply_prior_source(self):
        store = self.proposals.store
        original = store.read("example.md")
        store.save("example.md", original.content + "수정", expected_revision=original.revision)
        page = dict(items=[], skipped=[], truncated=False, next_cursor=None)
        for changed, status in (({}, "captured"), (dict(truncated=True), "unavailable"),
                                (dict(skipped=[{"code": "read_failed"}]), "unavailable")):
            with self.subTest(changed=changed), patch("core.modules.analysis_proposals.store.list_versions",
                                                      return_value={**page, **changed}):
                prior = self.proposals._capture("example.md", [])["previous"]
                self.assertEqual(prior["status"], status)
                self.assertEqual(prior["source_restoration"], "unavailable")
        with patch("core.modules.analysis_proposals.store.read_version", return_value=dict(revision="0" * 64)):
            prior = self.proposals._capture("example.md", [])["previous"]
            self.assertIsNone(prior["source"])
            self.assertEqual(prior["source_restoration"], "unavailable")

    def test_unlinked_candidate_blocks_single_and_batch_decisions_until_exact_retry(self):
        proposal_id = self.proposal["proposal_id"]
        revision = self.proposal["state_revision"]
        candidate = self.proposal["candidate_ref"]["candidate_revision"]
        request = uuid4().hex
        args = (proposal_id, request, revision, self.proposal["submission"], [])
        with patch.object(self.proposals, "_write", side_effect=OSError("상태 저장 중단")):
            with self.assertRaises(OSError):
                self.proposals.submit(*args, before_commit=lambda: None)
        receipt = self.proposals.receipt(proposal_id, request)
        self.assertEqual(receipt["state"], "published_unlinked")
        old = self.missing()[0]
        for method, values in (
            (self.proposals.decide, (old, "exclude", "확인", True, None, None)),
            (self.proposals.decide_many, ("exclude", "확인", True,
                [dict(decision_id=uuid4().hex, old_claim_id=old, evidence=None)])),
        ):
            with self.subTest(method=method.__name__):
                with self.assertRaises(InputConflictError) as error:
                    method(proposal_id, uuid4().hex, revision, candidate, *values, before_commit=lambda: None)
                self.assertEqual(error.exception.code, "proposal_candidate_unlinked")
        self.assertEqual(self.proposals.read(proposal_id)["state_revision"], revision)
        changed = deepcopy(self.proposal["submission"])
        changed["entities"].reverse()
        with self.assertRaises(InputConflictError) as error:
            self.proposals.submit(proposal_id, request, revision, changed, [], before_commit=lambda: None)
        self.assertEqual(error.exception.code, "proposal_request_conflict")
        linked = self.proposals.submit(*args, before_commit=lambda: None)
        self.assertEqual(linked["candidate_ref"], receipt["candidate_ref"])
        self.assertEqual(self.proposals.receipt(proposal_id, request)["state"], "complete")

    def test_exact_retry_keeps_decisions_already_recorded_by_older_versions(self):
        proposal_id = self.proposal["proposal_id"]
        revision = self.proposal["state_revision"]
        candidate = self.proposal["candidate_ref"]["candidate_revision"]
        request = uuid4().hex
        args = (proposal_id, request, revision, self.proposal["submission"], [])
        with patch.object(self.proposals, "_write", side_effect=OSError("상태 저장 중단")):
            with self.assertRaises(OSError):
                self.proposals.submit(*args, before_commit=lambda: None)
        first, second = self.missing()
        # 연결되지 않은 후보를 검사하지 않던 이전 버전으로 판단을 기록한 상태를 재현한다.
        with patch.object(self.proposals, "_candidate_names", return_value=[]):
            one = self.proposals.decide(proposal_id, uuid4().hex, revision, candidate, first,
                "exclude", "첫째", True, None, None, before_commit=lambda: None)
            two = self.proposals.decide_many(proposal_id, uuid4().hex, one["state_revision"], candidate,
                "exclude", "둘째", True, [dict(decision_id=uuid4().hex, old_claim_id=second, evidence=None)],
                before_commit=lambda: None)
        with self.assertRaises(InputConflictError) as error:
            self.proposals.submit(proposal_id, request, two["state_revision"], self.proposal["submission"], [],
                                  before_commit=self.fail)
        self.assertEqual(error.exception.code, "proposal_request_conflict")
        linked = self.proposals.submit(*args, before_commit=lambda: None)
        self.assertEqual(linked["candidate_ref"]["candidate_id"], request)
        self.assertEqual(linked["decisions"], two["decisions"])
        self.assertEqual(linked["events"][:-1], two["events"])

    def test_apply_needs_room_for_both_events_before_graph_save(self):
        proposal_id = self.proposal["proposal_id"]
        revision = self.proposal["state_revision"]
        candidate = self.proposal["candidate_ref"]["candidate_revision"]
        before = ReviewStore(self.proposals.store).query("example.md")
        with patch("core.modules.analysis_proposals.store.MAX_EVENTS", len(self.proposal["events"]) + 1):
            with self.assertRaises(InputLimitError):
                self.proposals.apply(proposal_id, uuid4().hex, revision, candidate, before_commit=lambda: None)
        self.assertEqual(self.proposals.read(proposal_id)["state_revision"], revision)
        self.assertEqual(ReviewStore(self.proposals.store).query("example.md")["graph_revision"], before["graph_revision"])

    def test_receipt_write_failure_keeps_the_confirmed_result_and_durable_revision(self):
        proposal_id = self.proposal["proposal_id"]
        request = uuid4().hex
        args = (proposal_id, request, self.proposal["state_revision"], self.proposal["candidate_ref"]["candidate_revision"])
        write = source_files.write_json

        def interrupt(store, path, value, **kwargs):
            if path.parent.name == "receipts":
                raise OSError("영수증 저장 중단")
            return write(store, path, value, **kwargs)

        with patch.object(source_files, "write_json", side_effect=interrupt):
            result = self.proposals.apply(*args, before_commit=lambda: None)
        self.assertTrue(result["saved"])
        self.assertEqual(result["state"], "pending_reconcile")
        self.assertEqual(result["state_revision"], self.proposals.read(proposal_id)["state_revision"])
        with patch.object(OntologyStore, "generate", side_effect=AssertionError("중복 저장")):
            self.assertIsNone(self.proposals.apply(*args, before_commit=self.fail)["saved"])

    def test_saved_receipt_survives_failed_final_state_write(self):
        proposal_id = self.proposal["proposal_id"]
        candidate = self.proposal["candidate_ref"]["candidate_revision"]
        items = [dict(decision_id=uuid4().hex, old_claim_id=old, evidence=None) for old in self.missing()]
        decided = self.proposals.decide_many(proposal_id, uuid4().hex, self.proposal["state_revision"], candidate,
                                              "exclude", "확인", True, items, before_commit=lambda: None)
        request = uuid4().hex
        args = (proposal_id, request, decided["state_revision"], candidate)
        write = self.proposals._write

        def interrupt(path, state):
            if state["events"][-1]["kind"] == "applied":
                raise OSError("상태 저장 중단")
            write(path, state)

        with patch.object(self.proposals, "_write", side_effect=interrupt):
            result = self.proposals.apply(*args, before_commit=lambda: None)
        receipt = self.proposals.receipt(proposal_id, request)
        view = self.proposals.read(proposal_id)
        self.assertEqual(result["state_revision"], receipt["state_revision"])
        self.assertEqual(result["state_revision"], view["state_revision"])
        self.assertEqual(view["events"][-1]["kind"], "apply_started")
        self.assertEqual(view["applications"][request]["receipt"], result["receipt"])
        self.assertTrue(view["applications"][request]["saved"])
        self.assertEqual(view["required_action"], "review_current_generation")
        with patch.object(OntologyStore, "generate", side_effect=AssertionError("중복 저장")):
            self.assertTrue(self.proposals.apply(*args, before_commit=self.fail)["saved"])
            completed = self.proposals.complete(proposal_id, uuid4().hex, result["state_revision"],
                result["current_output"]["state_revision"], [], "확인", before_commit=lambda: None)
        self.assertEqual(completed["events"][-1]["kind"], "comparison_completed")

    def test_completion_rechecks_review_after_concurrent_undo(self):
        proposal_id = self.proposal["proposal_id"]
        qualifiers = dict(polarity="positive", modality="asserted", condition=None, scope=None, time=None)
        submission = dict(self.proposal["submission"], relations=[dict(row, qualifiers=qualifiers) for row in RELATIONS])
        submitted = self.proposals.submit(proposal_id, uuid4().hex, self.proposal["state_revision"],
            submission, [], before_commit=lambda: None)
        applied = self.proposals.apply(proposal_id, uuid4().hex, submitted["state_revision"],
            submitted["candidate_ref"]["candidate_revision"], before_commit=lambda: None)
        reviews = ReviewStore(WikiStore(self.proposals.store.data_dir, lock_timeout_seconds=0))
        claim = submitted["preview_claims"][0]["claim_id"]
        accepted = reviews.review("example.md", action="accept", claim_id=claim,
            expected_state_revision=applied["current_output"]["state_revision"], reason="확인", actor=self.proposals.actor)
        bindings = self.proposals._recovery_bindings

        def undo_during_comparison(*args):
            reviews.undo("example.md", event_id=accepted["event_id"], expected_state_revision=accepted["state_revision"],
                         reason="승인 취소", actor=self.proposals.actor)
            return bindings(*args)

        with patch.object(self.proposals, "_recovery_bindings", side_effect=undo_during_comparison):
            with self.assertRaises(InputConflictError) as conflict:
                self.proposals.complete(proposal_id, uuid4().hex, applied["state_revision"],
                    accepted["state_revision"], [claim], "확인", before_commit=lambda: None)
        self.assertEqual(conflict.exception.code, "proposal_applied_basis_changed")
        self.assertEqual(self.proposals.read(proposal_id)["state_revision"], applied["state_revision"])

        # 재승인 후에는 마지막 대조와 상태 파일 쓰기 사이에도 취소가 끼어들 수 없다.
        accepted = reviews.review("example.md", action="accept", claim_id=claim,
            expected_state_revision=reviews.query("example.md")["state_revision"], reason="재확인", actor=self.proposals.actor)
        write = self.proposals._write

        def check_lock(path, state):
            with self.assertRaises(StorageBusyError):
                reviews.undo("example.md", event_id=accepted["event_id"], expected_state_revision=accepted["state_revision"],
                             reason="승인 취소", actor=self.proposals.actor)
            write(path, state)

        with patch.object(self.proposals, "_write", side_effect=check_lock):
            completed = self.proposals.complete(proposal_id, uuid4().hex, applied["state_revision"],
                accepted["state_revision"], [claim], "확인", before_commit=lambda: None)
        self.assertEqual(completed["events"][-1]["review_state_revision"], accepted["state_revision"])

    def body(self, items, **changes):
        return {"request_id": uuid4().hex, "expected_state_revision": self.proposal["state_revision"],
                "candidate_revision": self.proposal["candidate_ref"]["candidate_revision"], "action": "reextract",
                "reason": "다시 추출해 확인", "items": items, **changes}

    def test_batch_records_all_decisions_and_replays(self):
        ids = self.missing()
        self.assertEqual(len(ids), 2)
        items = [{"decision_id": uuid4().hex, "old_claim_id": ids[0], "evidence": "A uses B."},
                 {"decision_id": uuid4().hex, "old_claim_id": ids[1]}]
        body = self.body(items)
        response = self.client.post(self.path + "/missing-decisions/batch", json=body, headers=self.headers())
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()["data"]
        self.assertEqual([(item["decision_id"], item["old_claim_id"], item["action"]) for item in data["decisions"]],
                         [(item["decision_id"], item["old_claim_id"], "reextract") for item in items])
        self.assertEqual(data["decisions"][0]["evidence"], "A uses B.")
        replay = self.client.post(self.path + "/missing-decisions/batch", json=body, headers=self.headers())
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(len(replay.json()["data"]["decisions"]), 2)
        changed = self.client.post(self.path + "/missing-decisions/batch", json={**body, "reason": "다른 이유"},
                                   headers=self.headers())
        self.assertEqual(changed.status_code, 409, changed.text)

    def test_single_decision_cannot_reuse_batch_item_id(self):
        first, second = self.missing()
        identifier = uuid4().hex
        route = self.path + "/missing-decisions"
        batch = self.body([{"decision_id": identifier, "old_claim_id": first}])
        saved = self.client.post(route + "/batch", json=batch, headers=self.headers()).json()["data"]
        single = {**batch, "request_id": identifier, "expected_state_revision": saved["state_revision"],
                  "old_claim_id": second}
        del single["items"]
        rejected = self.client.post(route, json=single, headers=self.headers())
        self.assertEqual(rejected.status_code, 409)
        current = self.client.get(self.path, headers=self.headers()).json()["data"]
        self.assertEqual(current["state_revision"], saved["state_revision"])
        single["request_id"] = uuid4().hex
        accepted = self.client.post(route, json=single, headers=self.headers()).json()["data"]
        replay = self.client.post(route, json=single, headers=self.headers()).json()["data"]
        self.assertEqual(len(accepted["decisions"]), 2)
        self.assertEqual(replay["state_revision"], accepted["state_revision"])

    def test_ambiguous_existing_decisions_block_resolution_and_completion(self):
        scope = self.policy.authorize(self.token, self.tenant, "read")
        proposals = ProposalStore(scope.store, access_value(scope))
        proposal_id = self.proposal["proposal_id"]
        path, manifest, basis, state = proposals._load(proposal_id)
        identifier = uuid4().hex
        state["decisions"] = [dict(decision_id=identifier, old_claim_id=claim, action="reextract")
                              for claim in self.missing()]
        revision = canonical_json_hash(state)
        with patch.object(proposals, "_load", return_value=(path, manifest, basis, state)):
            with self.assertRaises(InputCorruptError):
                proposals.submit(proposal_id, uuid4().hex, revision, self.proposal["submission"], [identifier],
                                 before_commit=self.fail)
            with self.assertRaises(InputCorruptError):
                proposals.complete(proposal_id, uuid4().hex, revision, "0" * 64, [], "확인", before_commit=self.fail)

    def test_hundred_decisions_use_one_event_then_continue_from_confirmed_revision(self):
        entities = [{"id": f"s{i}", "label": f"System{i}", "type": "system", "evidence": f"System{i}"}
                    for i in range(12)]
        relations = [{"subject": left["id"], "predicate": "uses", "object": right["id"],
                      "evidence": f'{left["label"]} uses {right["label"]}.'}
                     for left, right in permutations(entities, 2)][:101]
        store = self.policy.authorize(self.token, self.tenant, "read").store
        store.save("large.md", "\n".join(r["evidence"] for r in relations), expected_revision=None)
        self.prepare_missing("large.md", entities, relations)
        items = [{"decision_id": uuid4().hex, "old_claim_id": claim} for claim in self.missing()]
        route = self.path + "/missing-decisions/batch"
        self.assertEqual(self.client.post(route, json=self.body(items), headers=self.headers()).status_code, 422)
        first = self.body(items[:100])
        first["items"][0]["evidence"] = "System0"
        sent = self.client.post(route, json=first, headers=self.headers())
        self.assertEqual(sent.status_code, 200, sent.text)
        confirmed = sent.json()["data"]
        self.assertEqual(len(confirmed["decisions"]), 100)
        self.assertEqual(confirmed["events"][:-1], self.proposal["events"])
        self.assertEqual(confirmed["events"][-1]["decision_ids"], [item["decision_id"] for item in items[:100]])
        replay = self.client.post(route, json=first, headers=self.headers()).json()["data"]
        self.assertEqual(replay["state_revision"], confirmed["state_revision"])
        second = self.body(items[100:])
        self.assertEqual(self.client.post(route, json=second, headers=self.headers()).status_code, 409)
        self.assertEqual(self.client.get(self.path, headers=self.headers()).json()["data"]["decisions"], confirmed["decisions"])
        second["expected_state_revision"] = confirmed["state_revision"]
        sent = self.client.post(route, json=second, headers=self.headers())
        self.assertEqual(sent.status_code, 200, sent.text)
        final = self.client.get(self.path, headers=self.headers()).json()["data"]
        self.assertEqual([d["decision_id"] for d in final["decisions"]], [item["decision_id"] for item in items])
        self.assertEqual([d["evidence"] for d in final["decisions"] if d["evidence"]], ["System0"])
        self.assertEqual(final["events"][:-1], confirmed["events"])

    def test_invalid_batch_records_nothing(self):
        ids = self.missing()
        good = {"decision_id": uuid4().hex, "old_claim_id": ids[0]}
        cases = [
            ([good, {"decision_id": uuid4().hex, "old_claim_id": "0" * 64}], {}),  # 사라지지 않은 관계
            ([good, {"decision_id": uuid4().hex, "old_claim_id": ids[1], "evidence": "없는 문장"}], {}),
            ([good, {"decision_id": good["decision_id"], "old_claim_id": ids[1]}], {}),  # 같은 판단 ID
            ([good, {"decision_id": uuid4().hex, "old_claim_id": ids[0]}], {}),  # 같은 관계 두 번
            ([good], {"action": "exclude"}),  # 전체 원문 확인 없음
        ]
        for items, changes in cases:
            with self.subTest(changes=changes, count=len(items)):
                response = self.client.post(self.path + "/missing-decisions/batch", json=self.body(items, **changes),
                                            headers=self.headers())
                self.assertIn(response.status_code, (400, 409, 422), response.text)
        for body in (self.body([], ), self.body([good], action="keep"), self.body([good], reason="")):
            self.assertEqual(self.client.post(self.path + "/missing-decisions/batch", json=body,
                                              headers=self.headers()).status_code, 422)
        current = self.client.get(self.path, headers=self.headers()).json()["data"]
        self.assertEqual(current["decisions"], [])
        self.assertEqual(current["state_revision"], self.proposal["state_revision"])
        stale = self.client.post(self.path + "/missing-decisions/batch",
            json=self.body([good], expected_state_revision="0" * 64), headers=self.headers())
        self.assertEqual(stale.status_code, 409, stale.text)
