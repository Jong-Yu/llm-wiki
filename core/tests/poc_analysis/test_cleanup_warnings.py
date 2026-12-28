"""저장 결과에 붙은 정리 경고를 응답 형태로 맞추는 경로를 확인한다."""

import unittest
from pathlib import Path
from types import SimpleNamespace

from core.modules.analysis_results.store import ResultStore
from core.modules.documents.store import CleanupFailure
from core.modules.sources.validation import SourceCorruptError


class CleanupWarningsTests(unittest.TestCase):
    def setUp(self):
        self.owner = SimpleNamespace(store=SimpleNamespace(data_dir=Path("/data")))

    def warnings(self, failures):
        return ResultStore._warnings(self.owner, SimpleNamespace(cleanup_failures=failures))

    def test_both_warning_shapes_become_the_same_response(self):
        expected = [{"path": "wiki/a.tmp", "error_type": "PermissionError", "errno": 13}]
        self.assertEqual(self.warnings(expected), expected)
        self.assertEqual(self.warnings((CleanupFailure(Path("/data/wiki/a.tmp"), PermissionError(13, "x")),)), expected)
        self.assertEqual(ResultStore._warnings(self.owner, object()), [])

    def test_absolute_paths_are_not_returned(self):
        with self.assertRaises(SourceCorruptError):
            self.warnings([{"path": "/data/wiki/a.tmp", "error_type": "OSError", "errno": 1}])


if __name__ == "__main__":
    unittest.main()
