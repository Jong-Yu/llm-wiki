"""목록 행의 관계 추출 상태(graph_status)를 요청할 때만 함께 주는지 검사한다."""

import unittest

from core.modules.knowledge.catalogue import list_catalogue
from core.tests.poc_knowledge.test_storage import BODY, KnowledgeFixture


class ListGraphStatusTests(KnowledgeFixture, unittest.TestCase):
    def statuses(self, **kwargs):
        page = list_catalogue(self.wiki, tenant="team", scope_key="scope", **kwargs)
        return {item["document"]: item.get("graph_status") for item in page["items"]}

    def test_status_follows_graph_and_is_opt_in(self):
        self.document("a.md")
        self.document("b.md")
        self.generate("a.md")
        self.assertEqual(self.statuses(), {"a.md": None, "b.md": None})
        self.assertEqual(self.statuses(include_status=True), {"a.md": "ready", "b.md": "missing"})
        snapshot = self.wiki.read("a.md")
        self.wiki.save("a.md", snapshot.content.replace(BODY.strip(), "A uses C."), expected_revision=snapshot.revision)
        self.assertEqual(self.statuses(include_status=True)["a.md"], "stale")

    def test_version_count_is_opt_in_and_counts_kept_versions(self):
        self.document("a.md")
        page = list_catalogue(self.wiki, tenant="team", scope_key="scope")
        self.assertNotIn("version_count", page["items"][0])
        first = list_catalogue(self.wiki, tenant="team", scope_key="scope", include_status=True)["items"][0]
        snapshot = self.wiki.read("a.md")
        self.wiki.save("a.md", snapshot.content.replace(BODY.strip(), "A uses C."), expected_revision=snapshot.revision)
        second = list_catalogue(self.wiki, tenant="team", scope_key="scope", include_status=True)["items"][0]
        self.assertEqual(second["version_count"], first["version_count"] + 1)

    def test_unreadable_graph_is_unknown_not_missing(self):
        self.document("a.md")
        self.generate("a.md")
        path = self.ontology._path("a.md")
        path.write_bytes(b"{broken")
        self.assertEqual(self.statuses(include_status=True)["a.md"], "unknown")


if __name__ == "__main__":
    unittest.main()
