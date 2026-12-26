"""묶음 사이 연결: 원문 인용 확인, 관계/후보 구분, 실패·재사용 규칙을 확인한다(D-194)."""
from copy import deepcopy
import unittest

from jsonschema import Draft202012Validator

from core.client.ai import part_links as links, segmented_input as inputs
from core.client.transport import AnalysisClientError
from core.modules.ontology.validation import _graph

Q = {"polarity": "positive", "modality": "asserted", "condition": None, "scope": None, "time": None}
SOURCE = ("## 하나\n알림 서비스는 메일을 보낸다.\n## 둘\nKafka는 이벤트를 전달한다.\n"
          "## 셋\n장애가 나면 알림 서비스는 Kafka를 쓴다. Notification은 알림 서비스이다.\n")


def entity(identifier, label, evidence):
    return {"id": identifier, "type": "system", "label": label, "evidence": evidence}


GRAPH = {"schema_version": 3, "relations": [], "relation_candidates": [], "attributes": [], "entities": [
    entity("s00-notify", "알림 서비스", "알림 서비스는 메일을 보낸다."),
    entity("s01-kafka", "Kafka", "Kafka는 이벤트를 전달한다."),
    entity("s02-notification", "Notification", "Notification은 알림 서비스이다.")]}


def check(graph, source=SOURCE):
    try:
        _graph("a.md", "0" * 64, source=source, **graph)
        return {"passed": True}
    except Exception as error:
        return {"passed": False, "errors": [{"path": f"/relations/{len(graph['relations']) - 1}", "message": str(error)}]}


def verdict(number, kind, quotes, **qualifiers):
    return {"number": number, "verdict": kind, "quotes": quotes, "qualifiers": {**Q, **qualifiers}, "why": "확인"}


class PartLinksTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        starts = [0, SOURCE.index("## 둘"), SOURCE.index("## 셋"), len(SOURCE)]
        self.parts = [inputs.part_range(SOURCE, n, *bounds) for n, bounds in enumerate(zip(starts, starts[1:]))]
        self.calls = []
        self.answers = {"links": {"links": [
                {"subject": "s00-notify", "predicate": "uses", "object": "s01-kafka", "reason": "r"},
                {"subject": "s00-notify", "predicate": "uses", "object": "s00-notify", "reason": "같은 묶음"},
                {"subject": "s00-notify", "predicate": "uses", "object": "s09-none", "reason": "없는 개체"}]},
            "same": {"same": [{"ids": ["s02-notification", "s00-notify"], "reason": "같은 서비스"}], "different": []},
            "check-00": {"checks": [verdict(0, "direct", ["장애가 나면 알림 서비스는 Kafka를 쓴다."], condition="장애가 나면")]}}

    async def call(self, name, prompt, schema):
        self.calls.append((name, prompt))
        answer = self.answers[name]
        if isinstance(answer, Exception):
            raise answer
        return deepcopy(answer)

    async def find(self, source=SOURCE, graph=GRAPH, **options):
        return await links.find(graph, source=source, parts=self.parts, call=self.call, check=check, **options)

    async def test_direct_is_a_relation_and_same_is_only_a_candidate(self):
        before = deepcopy(GRAPH)
        graph, saved, warnings = await self.find()
        self.assertEqual((GRAPH, warnings), (before, []))
        self.assertEqual(graph["entities"], GRAPH["entities"])
        [relation] = graph["relations"]
        self.assertEqual((relation["subject"], relation["predicate"], relation["object"]), ("s00-notify", "uses", "s01-kafka"))
        self.assertEqual(relation["qualifiers"]["condition"], "장애가 나면")
        [candidate] = graph["relation_candidates"]
        self.assertEqual((candidate["subject"], candidate["predicate"], candidate["object"]),
                         ("s00-notify", "same_as", "s02-notification"))
        self.assertEqual(links.counts(saved), {"direct": 1, "combined": 0, "same": 1})
        prompt = dict(self.calls)["check-00"]
        self.assertIn("알림 서비스는 메일을 보낸다.", prompt)
        self.assertNotIn("## 셋", prompt)
        self.assertNotIn("s09-none", prompt)

    async def test_two_places_or_a_condition_outside_the_quote_need_confirmation(self):
        two = ["알림 서비스는 메일을 보낸다.", "Kafka는 이벤트를 전달한다."]
        for row in (verdict(0, "combined", two), verdict(0, "direct", two[:1], condition="다른 말로 쓴 조건")):
            self.answers["check-00"] = {"checks": [row]}
            graph, _, _ = await self.find()
            self.assertEqual(graph["relations"], [])
            found = graph["relation_candidates"][0]
            self.assertEqual((found["predicate"], found["evidence"]), ("uses", two[0]))
            self.assertIn(two[1] if len(row["quotes"]) == 2 else "다른 말로 쓴 조건", found["reason"])

    def test_integral_check_numbers_refer_to_the_same_link(self):
        selected = self.answers["links"]["links"][:1]
        check = self.answers["check-00"]["checks"][0]
        validator = Draft202012Validator(links.CHECK_SCHEMA)
        for number in (0, 0.0, 0.5, -1, False):
            with self.subTest(number=number):
                value = {"checks": [{**check, "number": number}]}
                valid = type(number) is not bool and number == 0
                self.assertEqual(validator.is_valid(value), valid)
                self.assertEqual(len(links.accept_checks(value, selected, SOURCE)), int(valid))
        both = {"checks": [{**check, "number": 0.0}, check]}
        self.assertEqual(len(links.accept_checks(both, selected, SOURCE)), 1)

    async def test_changed_quotes_and_wrong_counts_are_dropped(self):
        for row in (verdict(0, "direct", ["알림 서비스가 Kafka를 쓴다."]), verdict(0, "combined", ["Kafka는 이벤트를 전달한다."]),
                    verdict(7, "direct", ["Kafka는 이벤트를 전달한다."]), verdict(0, "unsupported", [])):
            self.answers["check-00"] = {"checks": [row]}
            graph, _, _ = await self.find()
            self.assertEqual(graph["relations"], [])
            self.assertEqual(len(graph["relation_candidates"]), 1)

    async def test_ai_failure_keeps_the_rest_but_lost_access_stops(self):
        self.answers["links"] = AnalysisClientError("ai_timeout")
        graph, _, warnings = await self.find()
        self.assertEqual((len(graph["relation_candidates"]), len(warnings)), (1, 1))
        for code in ("analysis_lease_lost", "ai_cancelled", "ai_rate_limited"):
            self.answers["links"] = AnalysisClientError(code)
            with self.assertRaisesRegex(AnalysisClientError, code):
                await self.find()

    async def test_found_links_follow_an_edit_while_their_evidence_stays(self):
        _, saved, _ = await self.find()
        self.answers.update(links={"links": []}, same={"same": [], "different": []})
        graph, again, _ = await self.find(saved=saved)
        self.assertEqual((len(graph["relations"]), len(graph["relation_candidates"]), again), (1, 1, saved))
        self.assertIn("s00-notify uses s01-kafka", self.calls[-1][1])
        edited = SOURCE.replace("장애가 나면", "평소에")
        graph, again, _ = await self.find(source=edited, saved=saved)
        self.assertEqual((graph["relations"], len(again)), ([], 1))
        renamed = deepcopy(GRAPH)
        renamed["entities"][0]["label"] = "새 알림 서비스"
        _, again, _ = await self.find(graph=renamed, saved=saved)
        self.assertEqual(again, [])

    async def test_new_candidates_do_not_reuse_carried_ids(self):
        self.answers["links"] = {"links": []}
        _, saved, _ = await self.find()
        self.answers["same"]["same"] = [{"ids": ["s00-notify", "s01-kafka", "s02-notification"], "reason": "확인"},
                                        {"ids": ["s01-kafka", "s02-notification"], "reason": "확인"}]
        graph, again, warnings = await self.find(saved=saved)
        candidates = graph["relation_candidates"]
        self.assertEqual([(item["subject"], item["object"]) for item in candidates],
                         [("s00-notify", "s02-notification"), ("s00-notify", "s01-kafka"),
                          ("s01-kafka", "s02-notification")])
        self.assertEqual((len({item["id"] for item in candidates}), len(again), warnings), (3, 3, []))
        replay, _ = links.add(GRAPH, links._carried(again, GRAPH, SOURCE), check)
        self.assertEqual(replay, graph)

    async def test_item_failing_the_full_check_does_not_remove_the_others(self):
        found = [{"subject": "s00-notify", "predicate": "uses", "object": "s01-kafka", "kind": "direct",
                  "quotes": [quote], "qualifiers": {**Q, "condition": condition}, "why": "w"}
                 for quote, condition in (("장애가 나면 알림 서비스는 Kafka를 쓴다.", "장애가 나면"), ("원문에 없는 말", None))]
        graph, added = links.add(GRAPH, found, check)
        self.assertEqual((len(graph["relations"]), added), (1, found[:1]))

    def test_links_need_entities_from_two_parts(self):
        self.assertTrue(links.crosses(GRAPH))
        self.assertFalse(links.crosses({"entities": GRAPH["entities"][:1]}))


if __name__ == "__main__":
    unittest.main()
