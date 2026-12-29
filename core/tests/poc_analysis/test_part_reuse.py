"""문서를 고친 뒤 글이 그대로인 묶음만 다시 쓰는지, 줄 번호와 회차 규칙을 확인한다(D-193)."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from core.client.ai import segmented_input as inputs
from core.client.ai.part_reuse import PartStore, complete_bound, rebase, scope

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

    def reuse_key(self, source, *, glossary="terms.md", meaning="서비스", reason="용어", review=None, config="v1"):
        review = review or {}
        manifest = {"tenant": "test", "actor": {"user_id": "user"}, "ruleset_ref": {"ruleset_revision": "v1"},
            "selection": [{"document": glossary, "required": True, "reason": reason},
                          {"document": "a.md", "required": True, "reason": "target_document"}],
            "dependency": {"documents": [
                {"document": glossary, "status": "captured", "source_revision": revision(meaning)},
                {"document": "a.md", "source_revision": revision(source), "state_revision": revision(source),
                 "review_revision": review.get("review_revision")}]}}
        context = {"documents": [{"document": glossary, "source": {"content": meaning}},
                                 {"document": "a.md", "source": {"content": source}, "review": review}]}
        return scope(manifest, document="a.md", adapter=object(), part_characters=SIZE,
                     input_view="full", rules_view="full", components={"data/context.json": json.dumps(context)},
                     execution_config_sha256=revision(config))

    def test_changed_context_does_not_reuse_unchanged_parts(self):
        old = document()
        first = self.store(old, self.reuse_key(old))
        before = self.fill(first, old)
        first.complete()
        new = old.replace("본문20", "수정20")
        same = self.store(new, self.reuse_key(new))
        self.assertEqual(sum(bool(item) for item in self.reusable(same, new)), len(before) - 1)
        for change in ({"glossary": "other.md"}, {"meaning": "팀"}, {"reason": "조직명"}, {"config": "v2"}):
            with self.subTest(change=change):
                store = self.store(new, self.reuse_key(new, **change))
                self.assertFalse(any(self.reusable(store, new)))

    def test_review_history_and_current_decisions_change_reuse_scope(self):
        old = document()
        new = old.replace("본문20", "수정20")
        review = {"review_revision": "r1", "history": [{"id": "e1"}], "policies": [],
                  "claims": [{"decision": "accept", "review_event_id": "e1"}]}
        key = self.reuse_key(old, review=review)
        machine = {"decision": "unreviewed", "review_event_id": None}
        self.assertEqual(key, self.reuse_key(new, review={**review, "claims": [*review["claims"], machine]}))
        for change in ({"review_revision": "r2"}, {"history": [{"id": "e1"}, {"id": "e2"}]},
                       {"policies": [{"event_id": "e1", "status": "pending"}]}, {"claims": []}):
            with self.subTest(change=change):
                self.assertNotEqual(key, self.reuse_key(new, review={**review, **change}))

    def test_appended_negation_is_extracted_with_the_original_sentence(self):
        old = "앞" * SIZE + "장비는 부품을 사용한다"
        first = self.store(old)
        self.fill(first, old)
        first.complete()
        new = old + "는 주장은 거짓이다."
        store = self.store(new)
        self.assertEqual(self.plan(store, new), inputs.plan_parts(new, part_characters=SIZE))
        self.assertEqual([bool(item) for item in self.reusable(store, new)], [True, False])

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

    def test_recovered_draft_seals_only_its_original_round(self):
        source = document()
        first = self.store(source)
        path = self.root / "part-round.json"
        first.bind(path, revision(source), "draft")
        self.store(source + "수정")
        latest = self.store(source)
        self.assertNotEqual(first.round, latest.round)
        self.assertFalse((first.round / "complete.json").exists())
        for _ in range(2):
            complete_bound(self.root, path, revision(source), "draft")
        self.assertTrue((first.round / "complete.json").exists())
        self.assertFalse((latest.round / "complete.json").exists())
        self.assertEqual(self.store(source).round, latest.round)

    def test_missing_moved_or_invalid_binding_never_seals_a_round(self):
        source = document()
        store = self.store(source)
        path = self.root / "part-round.json"
        args = revision(source), "draft"
        store.bind(path, *args)
        raw = path.read_bytes()
        other = self.store(source, key="other")
        moved = path.rename(self.root / "moved.json")
        complete_bound(self.root, path, *args)
        complete_bound(self.root, moved, *args)
        moved.rename(path)
        complete_bound(self.root, path, revision("수정"), "draft")
        complete_bound(self.root, path, revision(source), "other")
        with patch("core.client.ai.part_reuse.save_auxiliary", side_effect=OSError()):
            complete_bound(self.root, path, *args)
        for change in ({"scope_sha256": other.round.parent.name}, {"round": "../round-0000"},
                       {"scope_sha256": "../other"}, {"source_revision": revision("수정")}, {"round": None}):
            path.write_text(json.dumps({**json.loads(raw), **change}))
            complete_bound(self.root, path, *args)
        path.write_bytes(b"{")
        complete_bound(self.root, path, *args)
        path.write_bytes(raw)
        outside = store.round.rename(self.root.parent / "outside")
        store.round.symlink_to(outside, target_is_directory=True)
        complete_bound(self.root, path, *args)
        self.assertFalse(list(self.root.parent.rglob("complete.json")))

    def test_table_dimensions_within_the_part_are_not_line_numbers(self):
        value = payload(1)
        value["diagnostics"]["warnings"] = ["1~3행의 표는 2행 3열이다.", "표는 총 2행이다.",
                                            "원문 2행에 설명이 있다.", "원문 2행 × 3열 표"]
        entry = {"payload": value, "lines": {"number": 1, "last": 3, "anchor": 1}}
        moved = rebase(entry, identity={"source_revision": "b" * 64}, lines={"number": 5, "last": 7, "anchor": 5})
        self.assertEqual(moved["diagnostics"]["warnings"],
                         ["5~7행의 표는 2행 3열이다.", "표는 총 2행이다.", "원문 6행에 설명이 있다.", "원문 2행 × 3열 표"])
        self.assertEqual(moved["diagnostics"]["reviewed_ranges"], [{"start_line": 5, "end_line": 7}])

    def test_row_counts_and_ambiguous_references_when_a_part_moves(self):
        source = "본문\n" * 100
        moved = "추가\n" * 5 + source
        part = inputs.part_range(moved, 1, len(moved) - len(source), len(moved))
        store = self.store(source)
        value = payload(42)
        value["diagnostics"]["warnings"] = ["표에는 30행이 있습니다.", "표에는 30~40행이 있습니다.",
                                            "원문 42행에 9000행 자료가 있다."]
        store.save(self.plan(store, source)[0], source=source, coordinates=inputs.source_coordinates(source),
                   payload=value, execution={})
        store.complete()
        current = self.store(moved)

        def find():
            return current.find(part, source=moved, coordinates=inputs.source_coordinates(moved),
                                identity={"source_revision": revision(moved)})

        report = find()["payload"]["diagnostics"]
        self.assertEqual(report["warnings"], ["표에는 30행이 있습니다.", "표에는 30~40행이 있습니다.",
                                              "원문 47행에 9000행 자료가 있다."])
        self.assertEqual(report["findings"][0]["source"]["start_line"], 47)
        current.entries[part["sha256"]]["payload"]["diagnostics"]["warnings"] = ["42행에 설명이 있다."]
        self.assertEqual(find()["payload"]["diagnostics"]["warnings"], ["47행에 설명이 있다."])
        for text in ("데이터 42행에 설명이 있다.", "42행의 표를 읽지 못했다.", "42행 자료를 읽었다.", "900, 42행의 값이다.", "42행을 읽었다."):
            with self.subTest(text=text):
                current.entries[part["sha256"]]["payload"]["diagnostics"]["warnings"] = [text]
                self.assertIsNone(find())

    def test_line_notes_as_the_ai_writes_them_move_with_the_part(self):
        value = payload(1)
        # 실제 Codex가 100장 문서에 남긴 안내문의 모양이다.
        value["diagnostics"]["warnings"] = [
            "11~19행, 30~36행의 화면 예시를 옮기지 못했다.", "11~19, 30~36, 47~57행의 도형을 옮기지 못했다.",
            "이번 결과는 1~90행의 중간 추출이다.", "81, 62행의 단독 I에는 뜻을 두지 않았다.",
            "65행은 서비스가 규칙을 실행한다고 하고 51행은 애그리거트가 한다고 한다.",
            "50–78행 개발 표와 80–90행 등 도식 일부가 빠졌다.", "16행 ship.jar와 73행 vessel.jar는 다르다.",
            "59~70행의 서비스와 40행 이후의 서비스를 구별했다.", "값은 1,200행이다."]
        entry = {"payload": value, "lines": {"number": 1, "last": 90, "anchor": 1}}
        moved = rebase(entry, identity={"source_revision": "b" * 64}, lines={"number": 101, "last": 190, "anchor": 101})
        self.assertEqual(moved["diagnostics"]["warnings"], [
            "111~119행, 130~136행의 화면 예시를 옮기지 못했다.", "111~119, 130~136, 147~157행의 도형을 옮기지 못했다.",
            "이번 결과는 101~190행의 중간 추출이다.", "181, 162행의 단독 I에는 뜻을 두지 않았다.",
            "165행은 서비스가 규칙을 실행한다고 하고 151행은 애그리거트가 한다고 한다.",
            "150–178행 개발 표와 180–190행 등 도식 일부가 빠졌다.", "116행 ship.jar와 173행 vessel.jar는 다르다.",
            "159~170행의 서비스와 140행 이후의 서비스를 구별했다.", "값은 1,200행이다."])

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

    def test_link_cache_preserves_original_and_quarantines_invalid_record(self):
        source = document()
        store = self.store(source)
        self.fill(store, source)
        value = {"basis_sha256": "a" * 64, "items": []}
        store.save_links(value)
        store.save_links({**value, "basis_sha256": "b" * 64})
        self.assertEqual(self.store(source).links(), value)
        path = store.round / "links.json"
        path.write_bytes(b"{")
        resumed = self.store(source)
        self.assertIsNone(resumed.links())
        self.assertTrue(all(self.reusable(resumed, source)))
        resumed.save_links(value)
        self.assertEqual(self.store(source).links(), value)
        self.assertEqual([item.read_bytes() for item in store.round.glob("links.json.*")], [b"{"])


if __name__ == "__main__":
    unittest.main()
