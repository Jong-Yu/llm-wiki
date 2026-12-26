"""문서가 서로 다르게 적은 관계를 확정하지 않고 양쪽 모두 사람의 승인으로 넘기는지 확인한다(D-210)."""

from copy import deepcopy
import unittest

from core.client.ai import candidate_recheck, conflicts
from core.client.transport import AnalysisClientError
from core.modules.ontology import constants

ONE, TWO, OTHER = "배포 승인은 운영팀만 한다.", "배포 승인은 품질팀만 한다.", "운영팀은 매주 점검한다."
SOURCE = f"# 기준\n\n## 배포\n{ONE}\n{OTHER}\n\n## 장애\n{TWO}\n"
Q = {"polarity": "positive", "modality": "asserted", "condition": None, "scope": None, "time": None}


def relation(subject, target, evidence):
    return {"subject": subject, "predicate": "responsible_for", "object": target, "qualifiers": Q, "evidence": evidence}


GRAPH = {"entities": [{"id": key, "label": label} for key, label in
                      (("ops", "운영팀"), ("qa", "품질팀"), ("approve", "배포 승인"), ("inspect", "점검"))],
         "relations": [relation("ops", "approve", ONE), relation("ops", "inspect", OTHER), relation("qa", "approve", TWO)],
         "relation_candidates": [{"id": "old"}], "attributes": []}


def row(relations, *quotes):
    return {"conflicts": [{"relations": list(relations), "quotes": list(quotes), "why": "승인하는 팀이 다르다."}]}


def diagnosed(index, reason, verdict="contradicted", collection="relations"):
    return {"warnings": [], "findings": [{"verdict": verdict, "reason": reason, "source": None,
                                          "target": {"collection": collection, "index": index}}]}


def passed(value, places):
    return {"passed": True}


class SinglePassTests(unittest.IsolatedAsyncioTestCase):
    """나누지 않고 한 번에 추출한 결과는 어긋남의 흔적이 있을 때만 AI를 한 번 더 부른다."""

    async def separate(self, graph, diagnostics, ok=True):
        calls = []

        async def call(name, prompt, schema):
            calls.append(name)
            return row([0, 2], ONE, TWO)

        value = await conflicts.separate({"submission": graph, "diagnostics": diagnostics}, source=SOURCE, call=call,
                                         inspect=lambda value: {"passed": ok})
        return value, calls

    async def test_reported_conflict_moves_both_sides_and_the_finding_follows(self):
        for verdict in ("contradicted", "ambiguous"):
            with self.subTest(verdict=verdict):
                value, calls = await self.separate(GRAPH, diagnosed(2, f"6행 '{ONE}'와 승인하는 팀이 다르다.", verdict))
                self.assertEqual(calls, ["conflicts"])
                self.assertEqual([item["evidence"] for item in value["submission"]["relations"]], [OTHER])
                self.assertEqual([item["id"] for item in value["submission"]["relation_candidates"]],
                                 ["old", "conflict-0000", "conflict-0002"])
                self.assertEqual(value["diagnostics"]["findings"][0]["target"],
                                 {"collection": "relation_candidates", "index": 2})

    async def test_no_sign_of_a_conflict_costs_no_call(self):
        for diagnostics in ({"warnings": [], "findings": []}, diagnosed(2, "범위가 분명하지 않다.", "ambiguous"),
                            diagnosed(2, ONE, "schema_limit")):
            value, calls = await self.separate(GRAPH, diagnostics)
            self.assertEqual((value["submission"], calls), (GRAPH, []))

    async def test_opposite_direction_or_polarity_is_a_sign(self):
        negative = {**relation("ops", "approve", TWO), "qualifiers": {**Q, "polarity": "negative"}}
        nothing = {"warnings": [], "findings": []}
        for other, expected in ((relation("approve", "ops", TWO), True), (negative, True),
                                (relation("ops", "approve", TWO), False)):
            graph = {**GRAPH, "relations": [GRAPH["relations"][0], other]}
            self.assertEqual(conflicts.suspected(graph, nothing), expected)

    async def test_failed_check_keeps_the_result_with_a_warning(self):
        value, _ = await self.separate(GRAPH, diagnosed(2, ONE), ok=False)
        self.assertEqual((value["submission"], value["diagnostics"]["warnings"]), (GRAPH, [conflicts.NOT_MOVED]))


class ConflictTests(unittest.IsolatedAsyncioTestCase):
    def test_both_sides_wait_for_a_person_with_both_passages(self):
        before = deepcopy(GRAPH)
        found = conflicts.accept(row([0, 2], ONE, TWO), GRAPH["relations"], SOURCE)
        graph, moved, places = conflicts.apply(GRAPH, found, passed)
        self.assertEqual((GRAPH, moved), (before, [0, 2]))
        self.assertEqual(graph["relations"], [GRAPH["relations"][1]])
        self.assertEqual([item["id"] for item in graph["relation_candidates"]], ["old", "conflict-0000", "conflict-0002"])
        for item, evidence in zip(graph["relation_candidates"][1:], (ONE, TWO)):
            self.assertEqual(item["evidence"], evidence)
            self.assertTrue(ONE in item["reason"] and TWO in item["reason"])
        findings = [{"target": {"collection": "relations", "index": at}} for at in range(3)]
        after = candidate_recheck.retarget({"findings": findings}, places)["findings"]
        self.assertEqual([(item["target"]["collection"], item["target"]["index"]) for item in after],
                         [("relation_candidates", 1), ("relations", 0), ("relation_candidates", 2)])

    def test_only_two_real_passages_that_touch_the_relation_count(self):
        for value in (row([0], ONE, "문서에 없는 말"), row([0], ONE, ONE), row([0], ONE, "배포 승인은"), row([1], ONE, TWO), row([9], ONE, TWO)):
            self.assertEqual(conflicts.accept(value, GRAPH["relations"], SOURCE), {})

    def test_nothing_moves_when_the_graph_would_be_refused_or_too_large(self):
        found = conflicts.accept(row([0, 2], ONE, TWO), GRAPH["relations"], SOURCE)
        self.assertEqual(conflicts.apply(GRAPH, found, lambda value, places: {"passed": False}), (GRAPH, [], {}))
        full = {**GRAPH, "relation_candidates": [{"id": str(at)} for at in range(constants.MAX_RELATION_CANDIDATES - 1)]}
        self.assertEqual(conflicts.apply(full, found, passed), (full, [], {}))

    async def test_a_lost_answer_is_a_warning_but_a_usage_limit_stops(self):
        async def call(name, prompt, schema):
            raise AnalysisClientError(code)

        code = "ai_timeout"
        found, warnings = await conflicts.find(GRAPH, source=SOURCE, call=call)
        self.assertEqual((found, len(warnings)), ({}, 1))
        for code in ("ai_rate_limited", "ai_cancelled", "analysis_lease_lost"):
            with self.assertRaisesRegex(AnalysisClientError, code):
                await conflicts.find(GRAPH, source=SOURCE, call=call)

    async def test_an_answer_cut_short_is_asked_once_more(self):
        names = []

        async def call(name, prompt, schema):
            names.append(name)
            if len(names) == 1:
                raise AnalysisClientError("ai_incomplete_turn")
            return row([0, 2], ONE, TWO)

        found, warnings = await conflicts.find(GRAPH, source=SOURCE, call=call)
        self.assertEqual((sorted(found), warnings, names), ([0, 2], [], ["conflicts", "conflicts-again"]))


if __name__ == "__main__":
    unittest.main()
