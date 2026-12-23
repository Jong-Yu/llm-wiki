"""문서를 고친 뒤 글이 그대로인 묶음만 다시 쓰는지, 줄 번호와 회차 규칙을 확인한다(D-193)."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from core.client.ai import segmented_input as inputs
from core.client.ai.part_reuse import PartStore, rebase

SIZE = 600


def document(count=20):
    return "# 제목\n\n" + "".join(f"## 슬라이드 {n}\n\n" + f"본문{n} " * 25 + "\n\n" for n in range(1, count + 1))


def revision(source):
    return sha256(source.encode()).hexdigest()


def payload(line):
    return {"submission": {"schema_version": 5, "entities": [], "relation_candidates": [], "attributes": [],
                "relations": [{"subject": {"kind": "source_anchor", "document": "a.md", "source_revision": "0" * 64,
                                           "quote": "본문", "start_line": line, "end_line": line, "occurrence": 0}}]},
            "diagnostics": {"warnings": [], "unread_ranges": [], "omissions": [f"{line}–{line + 1}행의 표와 9000행 자료"],
                "reviewed_ranges": [{"start_line": line, "end_line": line + 2}],
                "findings": [{"source": {"quote": "본문", "start_line": line, "end_line": line}, "reason": f"{line}행 확인",
                              "recommendation": None, "question": None}, {"source": None, "reason": "r"}]},
            "segment": {}}


class PartReuseTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "cache"

    def store(self, source, key="k"):
        return PartStore(self.root, {"key": key}).open(revision(source))

    def plan(self, store, source):
        return store.plan(source, part_characters=SIZE, coordinates=inputs.source_coordinates(source))

    def fill(self, store, source, only=None):
        parts = self.plan(store, source)
        coordinates = inputs.source_coordinates(source)
        for part in parts if only is None else parts[:only]:
            line = inputs._line_view(source, part, coordinates)[0]["number"]
            store.save(part, source=source, coordinates=coordinates, payload=payload(line), execution={"provider": "codex"})
        return parts

    def reusable(self, store, source):
        return [store.find(part, source=source, coordinates=inputs.source_coordinates(source),
                           identity={"index": part["index"], "sha256": part["sha256"], "source_revision": revision(source)})
                for part in self.plan(store, source)]

    def assert_covers(self, parts, source):
        self.assertEqual("".join(source[p["start"]:p["end"]] for p in parts), source)
        self.assertEqual([p["index"] for p in parts], list(range(len(parts))))

    def test_edit_reruns_only_the_changed_part_even_when_boundaries_would_move(self):
        old = document()
        first = self.store(old)
        before = self.fill(first, old)
        first.complete()
        for heading in ("## 슬라이드 1\n", "## 슬라이드 9\n", "## 슬라이드 20\n"):
            new = old.replace(heading, heading + "\n추가 문장. " + "늘어난 글 " * 60 + "\n")
            store = self.store(new, key="k")
            parts = self.plan(store, new)
            self.assert_covers(parts, new)
            found = self.reusable(store, new)
            self.assertEqual(sum(item is not None for item in found), len(before) - 1, heading)

    def test_deleted_part_and_moved_part_do_not_break_coverage(self):
        old = document()
        store = self.store(old)
        parts = self.fill(store, old)
        store.complete()
        first, second = (old[parts[i]["start"]:parts[i]["end"]] for i in (1, 2))
        for new in (old.replace(first, ""), old.replace(first + second, second + first)):
            reopened = self.store(new)
            self.assert_covers(self.plan(reopened, new), new)
            self.assertTrue(all(self.reusable(reopened, new)))

    def test_line_numbers_follow_the_new_version_and_other_numbers_stay(self):
        entry = {"payload": payload(40), "lines": {"number": 40, "last": 60, "anchor": 38}}
        kept = deepcopy(entry)
        identity = {"index": 3, "sha256": "a" * 64, "source_revision": "b" * 64}
        value = rebase(entry, identity=identity, lines={"number": 45, "last": 65, "anchor": 43})
        anchor = value["submission"]["relations"][0]["subject"]
        self.assertEqual((anchor["start_line"], anchor["end_line"], anchor["source_revision"]), (45, 45, "b" * 64))
        report = value["diagnostics"]
        self.assertEqual(report["reviewed_ranges"], [{"start_line": 45, "end_line": 47}])
        self.assertEqual(report["findings"][0]["source"]["start_line"], 45)
        self.assertEqual(report["omissions"], ["45–46행의 표와 9000행 자료"])
        self.assertEqual(report["findings"][0]["reason"], "45행 확인")
        self.assertEqual(value["segment"], identity)
        self.assertEqual(entry, kept)

    def test_failed_run_continues_but_finished_version_is_extracted_again(self):
        source = document()
        parts = self.fill(self.store(source), source, only=2)
        again = self.store(source)
        self.assertEqual(sum(item is not None for item in self.reusable(again, source)), 2)
        self.assertEqual(self.plan(again, source), parts)
        again.complete()
        # 저장까지 끝난 같은 판본을 다시 추출하면 사용자가 새 결과를 원한 것이다.
        self.assertFalse(any(self.reusable(self.store(source), source)))

    def test_edit_after_a_failed_run_keeps_the_older_finished_parts(self):
        old = document()
        store = self.store(old)
        before = self.fill(store, old)
        store.complete()
        middle = old.replace("## 슬라이드 9\n", "## 슬라이드 9\n\n하나\n")
        self.store(middle)
        last = middle.replace("하나\n", "하나 둘\n")
        self.assertEqual(sum(item is not None for item in self.reusable(self.store(last), last)), len(before) - 1)

    def test_other_conditions_or_damaged_files_are_not_reused(self):
        source = document()
        store = self.store(source)
        parts = self.fill(store, source)
        self.assertFalse(any(self.reusable(self.store(source, key="other"), source)))
        (store.round / f"part-{parts[0]['sha256']}.json").write_bytes(b"{")
        self.assertEqual(sum(item is not None for item in self.reusable(self.store(source), source)), len(parts) - 1)
        (store.round / "round.json").write_bytes(b"{")
        self.assertFalse(any(self.reusable(self.store(source), source)))


if __name__ == "__main__":
    unittest.main()
