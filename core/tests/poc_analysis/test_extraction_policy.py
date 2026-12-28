"""Published prompt boundaries and synthetic example contracts, not semantic accuracy."""
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import tomllib
import unittest
from unittest.mock import patch

from jsonschema import Draft202012Validator

from core.modules.extraction_rules import content
from core.modules.extraction_rules.administration import RulesetAdministration
from core.modules.extraction_rules.contracts import RulesetCompatibilityError, RulesetConflictError, RulesetCorruptError
from core.modules.extraction_rules.publish import publish
from core.modules.extraction_rules.store import RulesetRegistry, read_release, reference
from core.modules.ontology.validation import _graph
from core.modules.ontology.submission import build_submission_schema


class ExtractionPolicyContracts(unittest.TestCase):
    def test_validator_upgrade_retains_old_release_without_allowing_execution_or_rollback(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            rules, policy, tenants = root / "rules", root / "policy.json", root / "tenants"
            tenants.mkdir()
            schema = build_submission_schema()
            args = dict(tenant_root=tenants, reason="검증기 교체", schema=schema, expected_schema=schema)
            old = dict(ruleset_id="common", ruleset_version="v1")
            new = dict(ruleset_id="common", ruleset_version="v2")
            with patch.object(content, "validator_fingerprint", return_value="a" * 64):
                first = publish(rules, **old, **args)
                admin = RulesetAdministration(RulesetRegistry(rules, policy, tenants, expected_schema=schema))
                installed = admin.apply(admin.plan(tenant="team", key=old, expected_revision="absent", reason="설치"))

            second = publish(rules, **new, **args)
            registry = RulesetRegistry(rules, policy, tenants, expected_schema=schema)
            admin = RulesetAdministration(registry)
            plan = admin.plan(tenant="team", key=new, expected_revision=installed["policy_revision"], reason="허용")
            self.assertEqual(plan["releases"], [reference(first), reference(second)])
            allowed = admin.apply(plan)
            with self.assertRaises(RulesetCompatibilityError):
                registry.read("team")
            switch = admin.plan(tenant="team", key=new, expected_revision=allowed["policy_revision"],
                                reason="기본 규약 교체", make_default=True)
            component = rules / "common/v1/ontology.md"
            original = component.read_bytes()
            component.write_bytes(original + b"!")
            with self.assertRaises(RulesetCorruptError):
                admin.apply(switch)
            component.write_bytes(original)
            applied = admin.apply(switch)
            self.assertEqual(reference(registry.read("team")), reference(second))
            with self.assertRaises(RulesetCompatibilityError):
                registry.read("team", **old)
            with self.assertRaises(RulesetCompatibilityError):
                admin.rollback_plan(event_id=applied["event_id"], expected_revision=applied["policy_revision"],
                                    reason="이전 기본 규약 복원")

    def test_release_has_semantics_without_operational_tool_instructions(self):
        schema = build_submission_schema()
        packaged = content.components(schema)
        self.assertEqual(packaged["ontology.md"], content.SEMANTICS.read_bytes())
        role = tomllib.loads((content.SEMANTICS.parent / "wiki_ontology.toml").read_text())
        instructions = role["developer_instructions"]
        # Actual CLI assembly forbids tool calls; operational commands belong only to the role.
        for command in ("wiki_read", "ontology_generate", "ontology_query", "expected_revision", "save=false"):
            with self.subTest(command=command):
                self.assertNotIn(command, packaged["ontology.md"].decode())
                self.assertIn(command, instructions)

    def test_all_packaged_examples_validate_against_schema_and_exact_source(self):
        schema = build_submission_schema()
        validator = Draft202012Validator(schema)
        examples = json.loads(content.components(schema)["examples.json"])["examples"]
        self.assertEqual({item["submission"]["schema_version"] for item in examples}, {3, 4, 5, 6})
        self.assertTrue(any(item["submission"]["relation_candidates"] for item in examples))
        for example in examples:
            with self.subTest(version=example["submission"]["schema_version"], source=example["source"]):
                self.assertEqual(example["source_revision"], sha256(example["source"].encode()).hexdigest())
                validator.validate(example["submission"])
                normalized = _graph(document=example["document"], revision=example["source_revision"],
                                    source=example["source"], **example["submission"])
                self.assertEqual(len(normalized["relations"]), len(example["submission"]["relations"]))
                self.assertEqual(len(normalized["relation_candidates"]), len(example["submission"]["relation_candidates"]))

    def test_invalid_semantics_does_not_consume_the_release_version(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            rules, tenants, prompt = root / "rules", root / "tenants", root / "semantics.md"
            tenants.mkdir()
            schema = build_submission_schema()
            arguments = dict(tenant_root=tenants, ruleset_id="common", ruleset_version="v1",
                             reason="인코딩 수정", schema=schema, expected_schema=schema)
            with patch.object(content, "SEMANTICS", prompt):
                prompt.write_bytes(b"\xff")
                with self.assertRaises(RulesetCorruptError):
                    publish(rules, **arguments)
                self.assertFalse((rules / "common/v1").exists())
                self.assertEqual(list(rules.glob(".ruleset-*")), [])
                prompt.write_text("수정한 규약", encoding="utf-8")
                release = publish(rules, **arguments)
            self.assertEqual(release["components"]["ontology.md"]["content"], "수정한 규약")
            self.assertEqual(release, read_release(rules, "common", "v1", expected_schema=schema,
                                                   validator_revision=content.validator_fingerprint()))

    def test_prompt_edit_requires_new_immutable_release(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / "data").mkdir()
            prompt_path = root / "semantics.md"
            first = content.SEMANTICS.read_bytes()
            prompt_path.write_bytes(first)
            schema = build_submission_schema()
            fingerprint = content.validator_fingerprint()
            arguments = dict(tenant_root=root / "data", ruleset_id="policy", reason="isolated prompt contract",
                             schema=schema, expected_schema=schema)
            with patch.object(content, "SEMANTICS", prompt_path):
                original = publish(root / "rules", ruleset_version="v1", **arguments)
                original_manifest = (root / "rules/policy/v1/manifest.json").read_bytes()
                changed = first + b"\nSynthetic publication boundary check.\n"
                prompt_path.write_bytes(changed)
                with self.assertRaises(RulesetConflictError):
                    publish(root / "rules", ruleset_version="v1", **arguments)
                updated = publish(root / "rules", ruleset_version="v2", **arguments)
                reread = read_release(root / "rules", "policy", "v1", expected_schema=schema,
                                      validator_revision=fingerprint)
            self.assertEqual(reread["components"]["ontology.md"]["content"].encode(), first)
            self.assertEqual(updated["components"]["ontology.md"]["content"].encode(), changed)
            self.assertEqual((root / "rules/policy/v1/manifest.json").read_bytes(), original_manifest)
            self.assertEqual(original["manifest"]["validator_revision"], updated["manifest"]["validator_revision"])
            self.assertNotEqual(original["manifest"]["components"]["ontology.md"]["sha256"],
                                updated["manifest"]["components"]["ontology.md"]["sha256"])


if __name__ == "__main__":
    unittest.main()
