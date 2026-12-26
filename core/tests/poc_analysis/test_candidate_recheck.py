"""후보를 문서 전체와 다시 대조하는 단계: 인용 확인, 엇갈림, 적용, 실패 규칙을 확인한다(D-205)."""

from copy import deepcopy
import unittest

from core.client.ai import candidate_recheck as recheck, part_links
from core.client.transport import AnalysisClientError
from core.tests.poc_analysis.test_part_links import GRAPH, Q, SOURCE, check

SAME = "Notification은 알림 서비스이다."
USES = "장애가 나면 알림 서비스는 Kafka를 쓴다."


def candidate(identifier, subject, predicate, target, evidence=None, **qualifiers):
    return {"id": identifier, "subject": subject, "predicate": predicate, "object": target, "reason": "r", "question": "q",
            "qualifiers": {**Q, **qualifiers}, **({"evidence": evidence} if evidence else {})}


CANDIDATES = [candidate("link-000", "s00-notify", "same_as", "s02-notification"),
              candidate("link-001", "s00-notify", "uses", "s01-kafka", USES, condition="장애가 나면"),
              candidate("link-002", "s01-kafka", "same_as", "s02-notification")]
START = {**GRAPH, "relation_candidates": CANDIDATES}


def row(identifier, verdict, *quotes, against=()):
    return {"id": identifier, "verdict": verdict, "quotes": list(quotes), "against": list(against), "why": "이유"}


class CandidateRecheckTests(unittest.IsolatedAsyncioTestCase):
    def verdicts(self, *rows):
        return {key: value["verdict"] for key, value in recheck.accept({"checks": list(rows)}, CANDIDATES, SOURCE).items()}

    def test_only_exact_quotes_settle_a_candidate(self):
        self.assertEqual(self.verdicts(row("link-000", "confirmed", SAME), row("link-001", "confirmed", USES, "없는 문장"),
                                       row("link-002", "rejected"), row("link-999", "confirmed", SAME)),
                         {"link-000": "confirmed", "link-001": "unresolved", "link-002": "unresolved"})

    def test_a_passage_that_says_otherwise_keeps_the_question_open(self):
        self.assertEqual(self.verdicts(row("link-000", "confirmed", SAME, against=["Kafka는 이벤트를 전달한다."])),
                         {"link-000": "unresolved"})
        # 제 근거 구절이 있는 후보는 다른 곳을 근거로 버리지 않는다(D-210).
        self.assertEqual(self.verdicts(row("link-001", "rejected", SAME), row("link-002", "rejected", SAME)),
                         {"link-001": "unresolved", "link-002": "rejected"})

    def test_confirmed_becomes_a_relation_and_rejected_leaves(self):
        before = deepcopy(START)
        checks = recheck.accept({"checks": [row("link-000", "confirmed", SAME), row("link-001", "confirmed", SAME),
                                            row("link-002", "rejected", SAME)]}, CANDIDATES, SOURCE)
        graph, applied, places = recheck.apply(START, checks, lambda value, places: check(value))
        self.assertEqual(START, before)
        self.assertEqual(graph["relation_candidates"], [])
        self.assertEqual([(item["predicate"], item["evidence"]) for item in graph["relations"]],
                         [("same_as", SAME), ("uses", USES)])
        self.assertEqual(graph["relations"][1]["qualifiers"]["condition"], "장애가 나면")
        self.assertEqual(recheck.counts(applied), {"confirmed": 2, "rejected": 1})
        self.assertEqual(places, {("relation_candidates", 0): ("relations", 0),
                                  ("relation_candidates", 1): ("relations", 1), ("relation_candidates", 2): None})

    def test_confirmation_needs_one_quote_with_all_original_qualifiers(self):
        short = "알림 서비스는 Kafka를 쓴다."
        full = "야간에 " + USES
        source = SOURCE + full
        qualifiers = {**Q, "condition": "장애가 나면", "scope": "알림 서비스", "time": "야간에"}
        link = {"subject": "s00-notify", "predicate": "uses", "object": "s01-kafka", "kind": "combined",
                "quotes": [short, "야간에 장애가 나면"], "qualifiers": qualifiers, "why": "확인"}
        displaced = {}
        graph, _ = part_links.add(GRAPH, [link], lambda value: check(value, source), displaced=displaced)
        [item] = graph["relation_candidates"]
        before = deepcopy(graph)

        def confirm(*quotes):
            checks = recheck.accept({"checks": [row(item["id"], "confirmed", *quotes)]}, [item], source)
            return recheck.apply(graph, checks, lambda value, places: check(value, source), displaced=displaced)

        settled, applied, _ = confirm(short, full)
        [relation] = settled["relations"]
        self.assertEqual((relation["qualifiers"], relation["evidence"]), (qualifiers, full))
        self.assertEqual(list(applied), [item["id"]])
        pending, applied, _ = confirm(USES, "야간에 장애가 나면")
        self.assertEqual((pending, applied, graph), (before, {}, before))

    def test_diagnostics_follow_the_candidates_they_point_at(self):
        """후보가 빠지면 번호가 밀린다. 진단이 없는 번호나 다른 후보를 가리키면 재대조 전체가 버려지거나 뜻이 바뀐다."""
        def target(index, collection="relation_candidates"):
            return {"collection": collection, "index": index}

        diagnostics = {"warnings": [], "findings": [{"target": value} for value in
                       (target(0), target(1), target(2), target(2, "entities"), None)]}
        seen = []
        checks = recheck.accept({"checks": [row("link-000", "confirmed", SAME), row("link-002", "rejected", SAME)]},
                                CANDIDATES, SOURCE)

        def inspect(value, places):
            seen.append(recheck.retarget(diagnostics, places))
            return check(value)

        graph, _, places = recheck.apply(START, checks, inspect)
        moved = recheck.retarget(diagnostics, places)
        self.assertEqual(seen, [moved])
        self.assertEqual([item["target"] for item in moved["findings"]],
                         [target(0, "relations"), target(0), None, target(2, "entities"), None])
        self.assertEqual(graph["relation_candidates"][0]["id"], "link-001")
        self.assertEqual(diagnostics["findings"][2]["target"], target(2))

    def test_an_item_the_server_would_refuse_stays_a_candidate(self):
        start = {**START, "relation_candidates": [CANDIDATES[0], {**CANDIDATES[1], "evidence": "없는 문장"}]}
        checks = recheck.accept({"checks": [row("link-000", "confirmed", SAME), row("link-001", "confirmed", SAME)]},
                                start["relation_candidates"], SOURCE)
        graph, applied, _ = recheck.apply(start, checks, lambda value, places: check({**value, "relation_candidates": []}))
        self.assertEqual([item["id"] for item in graph["relation_candidates"]], ["link-001"])
        self.assertEqual(list(applied), ["link-000"])

    async def test_failed_or_too_long_leaves_every_candidate_for_a_person(self):
        async def broken(name, prompt, schema):
            raise AnalysisClientError("ai_timeout")

        checks, warnings = await recheck.find(START, source=SOURCE, call=broken)
        self.assertEqual((checks, len(warnings)), ({}, 1))
        checks, warnings = await recheck.find(START, source="가" * (recheck.MAX_SOURCE_CHARACTERS + 1), call=None)
        self.assertEqual((checks, len(warnings)), ({}, 1))

        # 사용량이 다 되면 후보를 모두 사람에게 넘기지 않고 멈춘다. 끝난 묶음은 남아 있어 이 단계부터 잇는다.
        for code in ("ai_cancelled", "ai_rate_limited"):
            async def stopped(name, prompt, schema):
                raise AnalysisClientError(code)

            with self.assertRaisesRegex(AnalysisClientError, code):
                await recheck.find(START, source=SOURCE, call=stopped)

    async def test_timeout_in_second_batch_discards_first_batch_verdicts(self):
        many = [{**CANDIDATES[0], "id": f"link-{number:03}"} for number in range(recheck.BATCH + 1)]

        async def call(name, prompt, schema):
            if name == "recheck-01":
                raise AnalysisClientError("ai_timeout")
            return {"checks": [row(item["id"], "rejected", SAME) for item in many[:recheck.BATCH]]}

        checks, warnings = await recheck.find({**START, "relation_candidates": many}, source=SOURCE, call=call)
        self.assertEqual((checks, len(warnings)), ({}, 1))

    async def test_whole_document_goes_with_every_batch(self):
        seen = []

        async def call(name, prompt, schema):
            seen.append((name, SOURCE in prompt, prompt.count('"question": "q"')))
            return {"checks": []}

        many = [{**CANDIDATES[0], "id": f"link-{number:03}"} for number in range(recheck.BATCH + 1)]
        checks, warnings = await recheck.find({**START, "relation_candidates": many}, source=SOURCE, call=call)
        self.assertEqual((sorted(seen), checks, warnings),
                         ([("recheck-00", True, recheck.BATCH), ("recheck-01", True, 1)], {}, []))


if __name__ == "__main__":
    unittest.main()
