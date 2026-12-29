"""결과물 초안이 큰 근거를 통째로 싣지 않고 판본을 가리키는지 확인한다."""

from types import SimpleNamespace
import unittest
from unittest.mock import patch

from core.modules.knowledge.aggregation import prepare_question
from core.modules.personal import drafts
from core.modules.personal.question_basis import QuestionBasisStore
from core.tests.poc_knowledge.test_storage import KnowledgeFixture, ACTOR


class DraftBasisTests(KnowledgeFixture, unittest.TestCase):
    def test_large_frozen_basis_is_named_instead_of_embedded(self):
        self.document()
        self.generate()
        scope = SimpleNamespace(store=self.wiki, **ACTOR)
        basis = prepare_question(self.wiki, ACTOR, documents=["a.md"], required_documents=[], claims=[], source_refs=[])
        reference = QuestionBasisStore(scope).freeze(basis)
        record = {"id": "1" * 32, "events": [], "data": {"title": "제목", "content": "본문", "basis": reference,
            "source_result_id": "2" * 32, "original_generated_content": "본문"}}
        store = drafts.DraftStore(scope)
        self.assertIn('"frozen_basis":{', store._render(record))
        with patch.object(drafts, "MAX_EMBEDDED_BASIS_BYTES", 100):
            rendered = store._render(record)
        self.assertNotIn('"frozen_basis":{', rendered)
        self.assertIn(reference["basis_id"], rendered)


if __name__ == "__main__":
    unittest.main()
