"""D-175: 휴지통 30일 경과 항목의 영구 삭제를 격리 자료로 검사한다."""

from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from core.modules.documents import trash
from core.modules.documents.metadata import render_document
from core.modules.documents.store import WikiStore
from core.modules.sources import trash as source_trash
from core.modules.sources.store import SourceStore
from core.tests.poc_knowledge.test_storage import ACTOR


class TrashPurgeTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.store = WikiStore(self.root)
        content = render_document("Body", title="A")
        first = self.store.save("folder/a.md", content, expected_revision=None)
        self.saved = self.store.save("folder/a.md", content.replace("Body", "Body 2"), expected_revision=first.revision)
        self.keep = render_document("Keep", title="Keep")
        self.store.save("keep.md", self.keep, expected_revision=None)
        self.sources = SourceStore(self.store)

    def later(self, days):
        return datetime.now(timezone.utc) + timedelta(days=days)

    def test_document_kept_before_thirty_days_and_purged_after_with_history(self):
        trash.move_to_trash(self.store, "folder/a.md", self.saved.revision, actor=ACTOR)
        history = self.store.history_dir / "folder/a.md"
        page = trash.list_trash(self.store)
        self.assertEqual(len(page["items"]), 1)
        deleted = datetime.fromisoformat(page["items"][0]["deleted_at"])
        self.assertEqual(datetime.fromisoformat(page["items"][0]["purge_at"]), deleted + timedelta(days=30))
        self.assertEqual(trash.purge_expired(self.store, self.later(29))["purged"], [])
        self.assertTrue(history.exists())
        with self.store._write_lock():
            result = trash.purge_expired(self.store, self.later(31))
        self.assertEqual(result, {"purged": ["folder/a.md"], "failed": []})
        self.assertFalse(history.exists())
        self.assertEqual(trash.list_trash(self.store)["items"], [])
        self.assertTrue(trash.is_deleted(self.store, "folder/a.md"))
        self.assertFalse(trash.is_trashed(self.store, "folder/a.md"))
        self.assertEqual(self.store.read("keep.md").content, self.keep)
        log = (self.root / "_trash" / "purge-log.jsonl").read_text(encoding="utf-8").splitlines()
        entry = json.loads(log[0])
        self.assertEqual((entry["document"], entry["history_removed"]), ("folder/a.md", True))
        self.assertNotIn("Body", log[0])
        # 같은 이름으로 다시 만들 수 있고, 새 문서는 삭제된 것으로 보이지 않는다.
        self.store.save("folder/a.md", render_document("New", title="A"), expected_revision=None)
        self.assertFalse(trash.is_deleted(self.store, "folder/a.md"))

    def test_list_trash_purges_expired_items(self):
        trash.move_to_trash(self.store, "folder/a.md", self.saved.revision, actor=ACTOR)
        with patch.object(trash, "PURGE_AFTER", timedelta(seconds=-1)):
            page = trash.list_trash(self.store)
        self.assertEqual((page["items"], page["purged"], page["purge_failures"]), ([], 1, []))

    def test_failed_removal_keeps_item_and_reports(self):
        trash.move_to_trash(self.store, "folder/a.md", self.saved.revision, actor=ACTOR)
        with patch.object(trash.os, "rename", side_effect=OSError("busy")):
            with self.store._write_lock():
                result = trash.purge_expired(self.store, self.later(31))
        self.assertEqual(result["purged"], [])
        self.assertEqual(result["failed"], [{"code": "purge_failed", "detail": "OSError"}])
        self.assertEqual(len(trash.list_trash(self.store)["items"]), 1)
        self.assertTrue((self.store.history_dir / "folder/a.md").exists())

    def test_interrupted_purge_is_finished_next_time(self):
        trash.move_to_trash(self.store, "folder/a.md", self.saved.revision, actor=ACTOR)
        with patch.object(trash.shutil, "rmtree", side_effect=OSError("stuck")):
            with self.store._write_lock():
                trash.purge_expired(self.store, self.later(31))
        pending = self.root / "_trash" / "_purging"
        self.assertTrue(any(pending.iterdir()))
        trash.list_trash(self.store)
        self.assertEqual(list(pending.iterdir()), [])

    def source(self):
        staged = self.sources.stage(BytesIO(b"Exact original.\r\n"), kind="text", title="Source", format="txt")
        return self.sources.commit(staged, tenant=ACTOR["tenant"], user_id=ACTOR["user_id"],
            request_id=uuid4().hex, authorize=lambda: dict(ACTOR))

    def test_source_purge_removes_versions_and_record(self):
        kept = self.source()
        removed = self.source()
        source_trash.set_state(self.sources, removed["source_id"], removed["registration_revision"], authorize=lambda: ACTOR)
        page = source_trash.list_trash(self.sources)
        self.assertIn("purge_at", page["items"][0])
        with self.sources._coordination_lock():
            self.assertEqual(source_trash.purge_expired(self.sources, self.later(29))["purged"], [])
            result = source_trash.purge_expired(self.sources, self.later(31))
        self.assertEqual(result, {"purged": [removed["source_id"]], "failed": []})
        self.assertFalse((self.sources.sources_dir / removed["source_id"]).exists())
        self.assertFalse(source_trash.path(self.sources, removed["source_id"]).exists())
        self.assertEqual(source_trash.list_trash(self.sources)["items"], [])
        with self.assertRaises(FileNotFoundError):
            self.sources.get_source(removed["source_id"])
        self.assertEqual(self.sources.get_source(kept["source_id"])["source_id"], kept["source_id"])
        self.assertEqual(len(self.sources.list_sources(tenant="team", scope_key="scope")["items"]), 1)

    def test_restored_source_is_never_purged(self):
        source = self.source()
        source_trash.set_state(self.sources, source["source_id"], source["registration_revision"], authorize=lambda: ACTOR)
        source_trash.set_state(self.sources, source["source_id"], source["registration_revision"], restore=True, authorize=lambda: ACTOR)
        with self.sources._coordination_lock():
            self.assertEqual(source_trash.purge_expired(self.sources, self.later(60))["purged"], [])
        self.assertEqual(self.sources.get_source(source["source_id"])["source_id"], source["source_id"])


if __name__ == "__main__":
    unittest.main()
