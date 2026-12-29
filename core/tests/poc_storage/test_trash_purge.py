"""D-175: 휴지통 30일 경과 항목의 영구 삭제를 격리 자료로 검사한다."""

from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from core.modules.documents import changes, history, trash
from core.modules.documents.metadata import DocumentMetadataError, render_document
from core.modules.documents.store import RevisionConflictError, WikiStore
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
        self.assertFalse((trash.directory(self.store, "folder/a.md") / "content.md").exists())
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
        document = "folder/a.md"
        moved = trash.move_to_trash(self.store, document, self.saved.revision, actor=ACTOR)
        with patch.object(trash.shutil, "rmtree", side_effect=OSError("stuck")):
            with self.store._write_lock():
                trash.purge_expired(self.store, self.later(31))
        pending = self.root / "_trash" / "_purging"
        self.assertTrue(any(pending.iterdir()))
        self.store = WikiStore(self.root)
        with self.assertRaises(RevisionConflictError):
            self.store.save(document, "새 문서", expected_revision=None)
        page = trash.list_trash(self.store)
        self.assertEqual(list(pending.iterdir()), [])
        self.assertEqual((page["purged"], page["purge_failures"]), (1, []))
        self.assertTrue(trash.is_deleted(self.store, document))
        self.assertFalse((self.store.history_dir / document).exists())
        log = (self.root / "_trash/purge-log.jsonl").read_text().splitlines()
        self.assertEqual(len(log), 1)
        self.assertTrue(json.loads(log[0])["history_removed"])
        bob = dict(ACTOR, user_id="bob")
        new = self.store.save(document, render_document("새 문서", title="새 제목"), expected_revision=None, actor=bob)
        self.assertEqual(changes.authorship(self.store, document, new.revision)["created"]["actor"], bob)
        self.assertEqual(history.list_versions(self.store, document, tenant="team", scope_key="scope")["items"], [])
        for version in (self.saved.history_path.name, moved["history_id"]):
            with self.assertRaises(FileNotFoundError):
                history.read_version(self.store, document, version)

    def test_purge_log_retry_keeps_reservation_and_does_not_duplicate_entry(self):
        document = "folder/a.md"
        trash.move_to_trash(self.store, document, self.saved.revision)
        append = trash.log_purge
        def interrupted(*args):
            append(*args)
            raise OSError("기록 직후 중단")
        with patch.object(trash, "log_purge", side_effect=interrupted), self.store._write_lock():
            self.assertTrue(trash.purge_expired(self.store, self.later(31))["failed"])
        self.assertTrue((trash.directory(self.store, document) / "content.md").exists())
        self.assertEqual(trash.list_trash(WikiStore(self.root))["purged"], 1)
        self.assertEqual(len((self.root / "_trash/purge-log.jsonl").read_text().splitlines()), 1)

    def test_previously_detached_trash_record_finishes_without_removing_live_history(self):
        for document in ("folder/a.md", "keep.md"):
            revision = self.store.read(document).revision
            trash.move_to_trash(self.store, document, revision)
            location = trash.directory(self.store, document)
            pending = self.root / "_trash/_purging"
            pending.mkdir(exist_ok=True)
            location.rename(pending / uuid4().hex)
        # 이전 버전에서 경로를 재사용한 경우 현재 문서의 이력은 보존한다.
        self.store.save("keep.md", "새 문서", expected_revision=None)
        ledger = self.store.history_dir / "keep.md/changes.json"
        before = ledger.read_bytes()
        with self.store._write_lock():
            result = trash.purge_expired(self.store, self.later(31))
        self.assertEqual(sorted(result["purged"]), ["folder/a.md", "keep.md"])
        self.assertTrue(trash.is_deleted(self.store, "folder/a.md"))
        self.assertFalse((self.store.history_dir / "folder/a.md").exists())
        self.assertFalse(trash.is_deleted(self.store, "keep.md"))
        self.assertEqual(ledger.read_bytes(), before)

    def test_trashed_ancestor_reserved_and_old_collision_preserves_child_history(self):
        document = "folder/a.md"
        child = document + "/b.md"
        moved = trash.move_to_trash(self.store, document, self.saved.revision)
        with self.assertRaises(RevisionConflictError):
            self.store.save(child, "하위 문서", expected_revision=None)
        self.assertFalse((self.store.wiki_dir / document).exists())
        # 기존 버전에서 이미 하위 문서를 만들고 휴지통으로 옮긴 상태를 재현한다.
        location = trash.directory(self.store, document)
        location.rename(self.root / "reserved")
        first = self.store.save(child, "이전", expected_revision=None)
        last = self.store.save(child, "현재", expected_revision=first.revision)
        trash.move_to_trash(self.store, child, last.revision)
        (self.root / "reserved").rename(location)
        with self.assertRaises(RevisionConflictError):
            trash.restore(self.store, document, self.saved.revision)
        with self.store._write_lock():
            result = trash.purge_expired(self.store, datetime.fromisoformat(moved["deleted_at"]) + timedelta(days=30))
        self.assertEqual(result, {"purged": [document], "failed": []})
        self.assertTrue(trash.is_deleted(self.store, document))
        self.assertEqual(list((self.store.history_dir / document).iterdir()), [self.store.history_dir / child])
        trash.restore(self.store, child, last.revision)
        self.assertEqual(history.read_version(self.store, child, last.history_path.name)["content"], "이전")

    def test_purged_source_only_allows_existing_unchanged_lineage(self):
        source = self.source()
        sid = source["source_id"]
        linked = render_document("본문", title="제목", source={"id": sid, "version": source["source_version"]})
        saved = self.store.save("linked.md", linked, expected_revision=None)
        catalog = self.sources._catalog_path(sid)
        catalog.rename(self.root / "catalog")
        with self.assertRaises(FileNotFoundError):
            self.store.save("linked.md", linked + "수정", expected_revision=saved.revision)
        (self.root / "catalog").rename(catalog)
        source_trash.set_state(self.sources, sid, source["registration_revision"], authorize=lambda: ACTOR)
        with self.sources._coordination_lock():
            self.assertEqual(source_trash.purge_expired(self.sources, self.later(31))["purged"], [sid])
        edit = history.save_content(self.store, "linked.md", linked + "수정", saved.revision, prepare_metadata=True)
        trash.move_to_trash(self.store, "linked.md", edit["revision"])
        trash.restore(self.store, "linked.md", edit["revision"])
        self.assertEqual(self.store.read("linked.md").content, linked + "수정")
        changed = linked.replace(source["source_version"], uuid4().hex)
        with self.assertRaises(DocumentMetadataError):
            history.save_content(self.store, "linked.md", changed, edit["revision"], prepare_metadata=True)
        with self.assertRaises(FileNotFoundError):
            self.store.save("linked.md", changed, expected_revision=edit["revision"])
        with self.assertRaises(FileNotFoundError):
            self.store.save("new.md", render_document("새 문서", title="제목",
                source={"id": sid, "version": source["source_version"]}), expected_revision=None)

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

    def test_interrupted_source_removal_resumes_on_reopen(self):
        source = self.source()
        sid = source["source_id"]
        source_trash.set_state(self.sources, sid, source["registration_revision"], authorize=lambda: ACTOR)
        with patch.object(trash.shutil, "rmtree", side_effect=OSError("삭제 중단")), self.sources._coordination_lock():
            self.assertTrue(source_trash.purge_expired(self.sources, self.later(31))["failed"])
        pending = self.root / "_trash/_purging-sources"
        self.assertTrue(any(pending.iterdir()))
        self.assertFalse((self.sources.sources_dir / sid).exists())
        self.sources = SourceStore(WikiStore(self.root))
        with patch.object(source_trash, "PURGE_AFTER", timedelta(0)):
            page = source_trash.list_trash(self.sources)
        self.assertEqual((page["complete"], page["purged"], page["purge_failures"]), (True, 1, []))
        self.assertTrue(source_trash.was_purged(self.sources, sid))
        self.assertEqual(list(pending.iterdir()), [])
        self.assertEqual(source_trash.list_trash(self.sources)["purged"], 0)
        self.assertEqual(len((self.root / "_trash/purge-log-sources.jsonl").read_text().splitlines()), 1)

    def test_previously_detached_source_requires_matching_trash_revision(self):
        source = self.source()
        sid = source["source_id"]
        source_trash.set_state(self.sources, sid, source["registration_revision"], authorize=lambda: ACTOR)
        pending = self.root / "_trash/_purging-sources" / uuid4().hex
        pending.parent.mkdir()
        (self.sources.sources_dir / sid).rename(pending)
        marker = source_trash.path(self.sources, sid)
        record = json.loads(marker.read_bytes())
        with patch.object(source_trash, "PURGE_AFTER", timedelta(0)):
            marker.write_text(json.dumps(dict(record, registration_revision="0" * 64)))
            self.assertTrue(source_trash.list_trash(self.sources)["purge_failures"])
            self.assertTrue((pending / "catalog.json").exists())
            marker.write_text(json.dumps(record))
            page = source_trash.list_trash(SourceStore(WikiStore(self.root)))
        self.assertEqual((page["complete"], page["purged"], page["purge_failures"]), (True, 1, []))
        self.assertFalse(pending.exists())
        self.assertTrue(source_trash.was_purged(self.sources, sid))

    def test_source_purge_retries_after_log_without_duplicate(self):
        source = self.source()
        sid = source["source_id"]
        source_trash.set_state(self.sources, sid, source["registration_revision"], authorize=lambda: ACTOR)
        append = source_trash.log_purge

        def interrupted(*args):
            append(*args)
            raise OSError("기록 직후 중단")

        with patch.object(source_trash, "log_purge", side_effect=interrupted), self.sources._coordination_lock():
            self.assertTrue(source_trash.purge_expired(self.sources, self.later(31))["failed"])
        self.assertTrue(source_trash.is_trashed(self.sources, sid))
        with self.sources._coordination_lock():
            self.assertEqual(source_trash.purge_expired(self.sources, self.later(31)), {"purged": [sid], "failed": []})
        self.assertTrue(source_trash.was_purged(self.sources, sid))
        self.assertEqual(len((self.root / "_trash/purge-log-sources.jsonl").read_text().splitlines()), 1)

    def test_detached_legacy_versions_and_cleanup_after_marker_removal(self):
        source = self.source()
        sid, version = source["source_id"], source["source_version"]
        base = self.sources.sources_dir / sid
        self.sources.registrations_dir.mkdir()
        (base / "catalog.json").rename(self.sources.registrations_dir / (sid + ".json"))
        (base / "versions" / version).rename(base / version)
        (base / "versions").rmdir()
        source_trash.set_state(self.sources, sid, source["registration_revision"], authorize=lambda: ACTOR)
        pending = self.root / "_trash/_purging-sources" / uuid4().hex
        pending.parent.mkdir()
        base.rename(pending)
        unlink = source_trash.os.unlink

        def interrupted(path, *args, **kwargs):
            if path == pending / "catalog.json":
                raise OSError("표식 삭제 직후 중단")
            unlink(path, *args, **kwargs)

        with patch.object(source_trash.os, "unlink", side_effect=interrupted), self.sources._coordination_lock():
            self.assertTrue(source_trash.purge_expired(self.sources, self.later(31))["failed"])
        self.assertTrue(source_trash.was_purged(self.sources, sid))
        self.assertTrue((pending / "catalog.json").exists())
        page = source_trash.list_trash(SourceStore(WikiStore(self.root)))
        self.assertEqual((page["complete"], page["purge_failures"]), (True, []))
        self.assertFalse(pending.exists())
        self.assertEqual(len((self.root / "_trash/purge-log-sources.jsonl").read_text().splitlines()), 1)

    def test_restored_source_is_never_purged(self):
        source = self.source()
        source_trash.set_state(self.sources, source["source_id"], source["registration_revision"], authorize=lambda: ACTOR)
        source_trash.set_state(self.sources, source["source_id"], source["registration_revision"], restore=True, authorize=lambda: ACTOR)
        with self.sources._coordination_lock():
            self.assertEqual(source_trash.purge_expired(self.sources, self.later(60))["purged"], [])
        self.assertEqual(self.sources.get_source(source["source_id"])["source_id"], source["source_id"])


if __name__ == "__main__":
    unittest.main()
