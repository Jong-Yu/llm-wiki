"""Lossless citation references, bounded admission and real receipt compatibility."""

from copy import deepcopy
import unittest
from unittest.mock import patch

from core.common.evidence_transport import INITIAL_CITATION_ENCODING, compact_initial_citations, expand_initial_citations
from core.common.json_codec import canonical_json_bytes
from core.modules.knowledge.aggregation import prepare_question
from core.modules.knowledge.question_evidence import initial_evidence, resolve_evidence_ids
from core.tests.poc_knowledge.test_storage import ACTOR, KnowledgeFixture, ENTITIES, RELATIONS


def response_fixture(text=None):
    text = text or "앞말😀e\u0301\u2028" + "exact 조건 and exceptions remain verbatim. " * 15
    citation = {"kind": "document", "document": "source.md", "source_revision": "a" * 64, "quote": text}
    source = {"kind": "source", "material_id": "d1", "evidence_id": "s1:2:2", "document": "source.md",
        "source_revision": "a" * 64, "start_line": 2, "end_line": 2, "text": text, "context_limited": False}
    claim_quote = text[7:]
    claim = {"kind": "claim", "document": "source.md", "source_revision": "a" * 64,
        "state_revision": "b" * 64, "graph_revision": "c" * 64, "claim_id": "d" * 64, "quote": claim_quote}
    return {"kind": "question_evidence", "action": "initial", "items": [source,
        {"kind": "claim", "item_id": "c1:1", "evidence_id": "c1:1", "source_evidence_ids": ["s1:2:2"],
         "source_value": {"condition": "Preserve the exact condition."}}],
        "evidence_ids": ["s1:2:2", "c1:1"],
        "citations": [{"evidence_id": "s1:2:2", "citation": citation}, {"evidence_id": "c1:1", "citation": claim}],
        "scope": {"absence_proven": False}, "complete": False, "truncated": True,
        "skipped": [{"code": "fixture_incomplete"}], "omitted_count": 1}


class CitationCodecTests(unittest.TestCase):
    def test_unicode_round_trip_preserves_every_nontransport_value_without_mutation(self):
        original = response_fixture()
        before = deepcopy(original)
        wire = compact_initial_citations(original)
        self.assertEqual(original, before)
        self.assertEqual(wire["citation_encoding"], INITIAL_CITATION_ENCODING)
        self.assertEqual(wire["citations"][1]["citation"]["quote_ref"]["start"], 7)
        self.assertEqual(expand_initial_citations(wire, expected_encoding=INITIAL_CITATION_ENCODING), original)
        self.assertLess(len(canonical_json_bytes(wire)), len(canonical_json_bytes(original)))
        self.assertEqual(wire["items"], original["items"])

    def test_short_response_keeps_legacy_wire_even_with_negotiated_policy(self):
        original = response_fixture("A uses B.")
        wire = compact_initial_citations(original)
        self.assertEqual(wire, original)
        self.assertEqual(expand_initial_citations(wire, expected_encoding=INITIAL_CITATION_ENCODING), original)

    def test_nonexact_or_other_document_revision_claim_quote_stays_literal(self):
        for changed in [{"quote": "not in source"}, {"document": "other.md"}, {"source_revision": "f" * 64}]:
            with self.subTest(changed=changed):
                original = response_fixture()
                original["citations"][1]["citation"].update(changed)
                wire = compact_initial_citations(original)
                self.assertEqual(wire["citations"][1], original["citations"][1])
                self.assertEqual(expand_initial_citations(wire, expected_encoding=INITIAL_CITATION_ENCODING), original)

    def test_policy_review_original_and_web_quotes_are_not_reference_targets(self):
        original = response_fixture()
        for index, kind in enumerate(["policy", "review", "source", "web"], 1):
            identifier = f"p1:{index}"
            citation = {"kind": kind, "document": "source.md", "source_revision": "a" * 64,
                        "quote": original["items"][0]["text"]}
            original["citations"].append({"evidence_id": identifier, "citation": citation})
            original["evidence_ids"].append(identifier)
        wire = compact_initial_citations(original)
        self.assertEqual(wire["citations"][2:], original["citations"][2:])

    def test_unknown_policy_encoding_and_unnegotiated_refs_reject(self):
        wire = compact_initial_citations(response_fixture())
        for encoding in [None, "future", False]:
            with self.subTest(encoding=encoding), self.assertRaises(ValueError):
                expand_initial_citations(wire, expected_encoding=encoding)
        unknown = deepcopy(wire); unknown["citation_encoding"] = "future"
        with self.assertRaises(ValueError):
            expand_initial_citations(unknown, expected_encoding=INITIAL_CITATION_ENCODING)
        missing = deepcopy(wire); missing.pop("citation_encoding")
        with self.assertRaises(ValueError):
            expand_initial_citations(missing, expected_encoding=INITIAL_CITATION_ENCODING)

    def test_bad_ranges_cross_source_nested_and_dual_references_reject(self):
        wire = compact_initial_citations(response_fixture())
        changes = [lambda r: r.update(start=True), lambda r: r.update(end=1.5),
            lambda r: r.update(start=-1), lambda r: r.update(end=100000), lambda r: r.update(end=0),
            lambda r: r.update(evidence_id="s2:2:2"), lambda r: r.update(evidence_id="c1:1"),
            lambda r: r.update(extra="unknown"), lambda r: r.update(evidence_id={"quote_ref": "s1:2:2"})]
        for change in changes:
            bad = deepcopy(wire); change(bad["citations"][1]["citation"]["quote_ref"])
            with self.subTest(change=change), self.assertRaises(ValueError):
                expand_initial_citations(bad, expected_encoding=INITIAL_CITATION_ENCODING)
        for change in [lambda c: c.update(document="other.md"), lambda c: c.update(source_revision="f" * 64),
                       lambda c: c.update(quote="literal and reference"), lambda c: c.update(kind="web")]:
            bad = deepcopy(wire); change(bad["citations"][1]["citation"])
            with self.assertRaises(ValueError):
                expand_initial_citations(bad, expected_encoding=INITIAL_CITATION_ENCODING)

    def test_missing_duplicate_mismatched_source_items_and_citations_reject(self):
        wire = compact_initial_citations(response_fixture())
        changes = [lambda r: r["items"].pop(0), lambda r: r["items"].append(deepcopy(r["items"][0])),
            lambda r: r["evidence_ids"].append(r["evidence_ids"][0]), lambda r: r["citations"].reverse(),
            lambda r: r["items"][0].update(material_id="d2"), lambda r: r["items"][0].update(start_line=True),
            lambda r: r["items"][0].update(text="short"),
            lambda r: r["citations"][0]["citation"]["quote_ref"].update(start=1),
            lambda r: r.update(action="read")]
        for change in changes:
            bad = deepcopy(wire); change(bad)
            with self.subTest(change=change), self.assertRaises(ValueError):
                expand_initial_citations(bad, expected_encoding=INITIAL_CITATION_ENCODING)


class CitationAdmissionTests(KnowledgeFixture, unittest.TestCase):
    def rich_basis(self):
        quotes = [f"A uses B{n}. " + (f"detail{n} " * count) for n, count in enumerate([45, 210, 40], 1)]
        source = self.document(body="\n\n".join(quotes) + "\n", plain=True)
        entities = [{"id": "a", "label": "A", "type": "system", "evidence": quotes[0]}]
        entities += [{"id": f"b{n}", "label": f"B{n}", "type": "system", "evidence": q[:980].rstrip()} for n, q in enumerate(quotes, 1)]
        relations = [{"subject": "a", "predicate": "uses", "object": f"b{n}", "evidence": q[:980].rstrip()}
                     for n, q in enumerate(quotes, 1)]
        self.ontology.generate("a.md", source.revision, entities, relations)
        return prepare_question(self.wiki, ACTOR, documents=["a.md"], required_documents=[], claims=[],
            source_refs=[], retrieval_scope="selected", lookup_question="A B1 B2 B3")

    def test_group_admission_preserves_baseline_items_and_atomic_source_groups(self):
        basis = self.rich_basis(); before = self.tree()
        added = 0
        for limit in [7000, 9000, 11000, 13000, 17000, 24576]:
            with self.subTest(limit=limit), patch("core.modules.knowledge.question_evidence.MAX_RESPONSE_BYTES", limit):
                old = initial_evidence(basis, "A B1 B2 B3")
                wire = initial_evidence(basis, "A B1 B2 B3", compact_citations=True)
                new = expand_initial_citations(wire, expected_encoding=INITIAL_CITATION_ENCODING)
                old_items = {i.get("item_id", i.get("evidence_id")): i for i in old["items"]}
                new_items = {i.get("item_id", i.get("evidence_id")): i for i in new["items"]}
                self.assertTrue(old_items.keys() <= new_items.keys())
                for key, item in old_items.items(): self.assertEqual(item, new_items[key])
                for item in new["items"]:
                    if item["kind"] == "claim":
                        self.assertTrue(set(item["source_evidence_ids"]) <= set(new["evidence_ids"]))
                self.assertEqual([c["citation"] for c in new["citations"]], resolve_evidence_ids(basis, new["evidence_ids"]))
                self.assertLessEqual(len(canonical_json_bytes(wire)), limit)
                added += len(new_items) - len(old_items)
        self.assertGreater(added, 0)
        self.assertEqual(before, self.tree())

    def test_default_false_is_exact_and_invalid_options_reject(self):
        basis = self.rich_basis()
        self.assertEqual(initial_evidence(basis, "A"), initial_evidence(basis, "A", compact_citations=False))
        for value in [1, None, "true"]:
            with self.assertRaises(ValueError): initial_evidence(basis, "A", compact_citations=value)

    def test_new_earlier_group_must_not_displace_an_existing_later_group(self):
        from core.modules.knowledge import question_evidence as module
        basis = self.rich_basis(); proposals = []
        append = module._append_initial_group
        def capture(*args):
            result = append(*args)
            proposals.append(deepcopy(result[0]))
            return result
        with patch.object(module, "MAX_RESPONSE_BYTES", 11000):
            with patch.object(module, "_append_initial_group", side_effect=capture):
                baseline = initial_evidence(basis, "A B1 B2 B3")
            # A naive compressed greedy pass would accept this earlier pair and
            # leave too little room for baseline's third claim.
            earlier = next(r for r in proposals if [i["evidence_id"] for i in r["items"] if i["kind"] == "claim"] == ["c1:1", "c1:2"])
            self.assertLessEqual(len(canonical_json_bytes(compact_initial_citations(earlier))), 11000 - 4096)
            self.assertEqual([i["evidence_id"] for i in baseline["items"] if i["kind"] == "claim"], ["c1:1", "c1:3"])
            wire = initial_evidence(basis, "A B1 B2 B3", compact_citations=True)
            self.assertEqual([i["evidence_id"] for i in wire["items"] if i["kind"] == "claim"], ["c1:1", "c1:3"])

    def test_added_claim_keeps_existing_passage_context_limit_and_full_item(self):
        # The legacy budget omits the large claim group but admits its source
        # passage. Compaction admits the earlier claim group containing the
        # same source ID, whose raw item has a less conservative context flag.
        first_line = "A uses B. " + "x" * 9000
        source = self.document(body=first_line + "\nEXCEPTION: the following condition is not in the passage.\n", plain=True)
        quote = first_line[:980]
        self.ontology.generate("a.md", source.revision,
            [{**entity, "evidence": quote} for entity in ENTITIES], [{**RELATIONS[0], "evidence": quote}])
        basis = prepare_question(self.wiki, ACTOR, documents=["a.md"], required_documents=[], claims=[],
            source_refs=[], retrieval_scope="selected", lookup_question="A B")
        before = self.tree()
        old = initial_evidence(basis, "A B")
        self.assertEqual([(i["evidence_id"], i.get("context_limited")) for i in old["items"]], [("s1:1:1", True)])
        wire = initial_evidence(basis, "A B", compact_citations=True)
        new = expand_initial_citations(wire, expected_encoding=INITIAL_CITATION_ENCODING)
        self.assertIn("c1:1", new["evidence_ids"])
        self.assertLess(new["omitted_count"], old["omitted_count"])
        new_items = {i.get("item_id", i.get("evidence_id")): i for i in new["items"]}
        for item in old["items"]:
            self.assertEqual(item, new_items[item.get("item_id", item.get("evidence_id"))])
        new_citations = {row["evidence_id"]: row for row in new["citations"]}
        for row in old["citations"]:
            self.assertEqual(row, new_citations[row["evidence_id"]])
        self.assertTrue(new_items["s1:1:1"]["context_limited"])
        self.assertEqual(self.tree(), before)


if __name__ == "__main__":
    unittest.main()
