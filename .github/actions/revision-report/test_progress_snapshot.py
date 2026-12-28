"""Exercise draft allowlisted local progress envelope without posting comments."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class ProgressSnapshotTest(unittest.TestCase):
    def test_completed_limited_failed_pending_and_added_are_distinct(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            results = root / "datum-json"
            results.mkdir()
            (root / "datum-started").write_text("0")
            (root / "datum-setup.json").write_text("")
            (root / "datum-files").write_bytes(
                b"M\0a.step\0M\0bad.step\0M\0waiting.step\0A\0new.step\0D\0gone.step\0"
                b"M\0partial.step\0M\0link.step\0M\0invalid.step\0M\0report-link.step\0"
            )
            (results / "0.1").mkdir()
            (results / "0.1/report.json").write_text('{"changes":[],"extra":"do not forward"}')
            (results / "0.done").write_text("0 1")
            (results / "1.done").write_text("124 1")
            (results / "5.1").mkdir()
            (results / "5.1/report.json").write_text('{"changes":[{"category":"geometry_inconclusive","evidence":{"timed_out":true}}]}')
            (results / "5.done").write_text("0 1")
            (results / "6.done").symlink_to("0.done")
            (results / "7.done").write_text("0 ../outside")
            (results / "8.1").mkdir()
            (results / "8.1/report.json").symlink_to("../0.1/report.json")
            (results / "8.done").write_text("0 1")
            env = {**os.environ, "RUNNER_TEMP": tmp, "BASE": "a"*40, "HEAD": "b"*40}
            script = Path(__file__).with_name("progress_snapshot.py")
            subprocess.run(["python3", "-I", script], env=env, check=True)
            progress = json.loads((root / "compair-progress.json").read_text())
            self.assertEqual(progress["stage"], "running")
            self.assertEqual((progress["total"], progress["processed"], progress["analyzed"],
                              progress["analyzedWithLimits"], progress["failedComparisons"],
                              progress["unpaired"]), (9, 8, 1, 1, 4, 2))
            self.assertEqual([f["state"] for f in progress["files"]],
                             ["analyzed", "timeout", "pending", "added", "deleted",
                              "analyzed_with_limits", "invalid", "invalid", "invalid"])
            self.assertTrue(all(set(f) == {"file", "state"} for f in progress["files"]))
            self.assertNotIn("do not forward", json.dumps(progress))
            self.assertFalse((root / "compair-report.json").exists())
            (results / "1.2").mkdir()
            (results / "1.2/report.json").write_text('{"changes":[]}')
            (results / "1.next").write_text("0 2")
            (results / "1.next").replace(results / "1.done")
            subprocess.run(["python3", "-I", script], env=env, check=True)
            progress = json.loads((root / "compair-progress.json").read_text())
            self.assertEqual((progress["analyzed"], progress["failedComparisons"]), (2, 3))
            old = (root / "compair-progress.json").read_bytes()
            for malformed in (b"M\0a.step", b"M\0", b"R100\0old.step\0", b"M\0\0"):
                (root / "datum-files").write_bytes(malformed)
                run = subprocess.run(["python3", "-I", script], env=env, capture_output=True)
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(b"ValueError", run.stderr)
                self.assertEqual((root / "compair-progress.json").read_bytes(), old)

    def test_falsey_nonlist_changes_are_invalid_except_native_null(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            results = root / "datum-json"
            results.mkdir()
            (root / "datum-setup.json").write_text("")
            (root / "datum-files").write_bytes(b"M\0a.step\0" * 7)
            for i, document in enumerate(({}, {"changes": None}, {"changes": False},
                                          {"changes": {}}, {"changes": ""}, {"changes": 0}, {"changes": []})):
                (results / f"{i}.1").mkdir()
                (results / f"{i}.1/report.json").write_text(json.dumps(document))
                (results / f"{i}.done").write_text("0 1")
            env = {**os.environ, "RUNNER_TEMP": tmp, "BASE": "a"*40, "HEAD": "b"*40}
            script = Path(__file__).with_name("progress_snapshot.py")
            subprocess.run(["python3", "-I", script], env=env, check=True)
            snapshot = json.loads((root / "compair-progress.json").read_text())
            self.assertEqual([record["state"] for record in snapshot["files"]],
                             ["invalid", "analyzed"] + ["invalid"] * 4 + ["analyzed"])

    def test_report_above_progress_limit_is_not_inspected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            results = root / "datum-json"
            results.mkdir()
            (root / "datum-setup.json").write_text("")
            (root / "datum-files").write_bytes(b"M\0a.step\0")
            (results / "0.done").write_text("0 1")
            (results / "0.1").mkdir()
            (results / "0.1/report.json").write_text(json.dumps({"changes": [], "extra": "x"*1000}))
            env = {**os.environ, "RUNNER_TEMP": tmp}
            code = ("import progress_snapshot as p; p.MAX_REPORT=100; "
                    "import json; print(json.dumps(p.snapshot('a'*40, 'b'*40)))")
            run = subprocess.run(["python3", "-c", code], env=env, check=True, capture_output=True)
            snapshot = json.loads(run.stdout)
            self.assertEqual(snapshot["files"], [{"file": 0, "state": "not_inspected"}])
            self.assertEqual(snapshot["failedComparisons"], 0)

    def test_budget_does_not_mislabel_unread_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            results = root / "datum-json"
            results.mkdir()
            (root / "datum-setup.json").write_text("")
            (root / "datum-files").write_bytes(b"M\0a.step\0")
            (results / "0.done").write_text("0 1")
            env = {**os.environ, "RUNNER_TEMP": tmp}
            code = ("import progress_snapshot as p; p.MAX_SNAPSHOT_BYTES=0; "
                    "import json; print(json.dumps(p.snapshot('a'*40, 'b'*40)))")
            run = subprocess.run(["python3", "-c", code], env=env, check=True, capture_output=True)
            snapshot = json.loads(run.stdout)
            self.assertEqual(snapshot["files"], [{"file": 0, "state": "not_inspected"}])
            self.assertEqual(snapshot["notInspected"], 1)
            self.assertEqual(snapshot["failedComparisons"], 0)
