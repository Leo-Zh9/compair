"""Check engine selection against real Git diffs without installing CAD tools."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class PlanTest(unittest.TestCase):
    def test_required_engines(self):
        script = Path(__file__).resolve().with_name("report.sh")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=root, text=True).strip()

            git("init", "-q")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.invalid")
            for name in ("mount.STp", "arm link.urdf", "original.step", "old.obj"):
                (root / name).write_text(name)
            git("add", ".")
            git("commit", "-qm", "Base")
            for name in ("mount.STp", "arm link.urdf", "added.step"):
                (root / name).write_text("new")
            (root / "original.step").rename(root / "renamed.step")
            (root / "old.obj").unlink()
            git("add", "-A")
            git("commit", "-qm", "Head")
            for paths, exact, reader in (
                ("*.STp", "true", "false"),
                ("*.urdf", "false", "true"),
                ("original.step renamed.step", "true", "false"),
                ("added.step old.obj", "false", "false"),
                ("*.txt", "false", "false"),
                ("*", "true", "true"),
            ):
                with self.subTest(paths=paths):
                    output = root / "output"
                    output.write_text("")
                    env = dict(os.environ, RUNNER_TEMP=tmp, GITHUB_OUTPUT=str(output),
                               BASE="HEAD~", HEAD="HEAD", PATHS=paths, DATUM_PLANNED="false")
                    subprocess.run(["bash", script, "--plan"], cwd=root, env=env, check=True)
                    plan = dict(line.split("=") for line in output.read_text().splitlines())
                    self.assertEqual((plan["exact"], plan["reader"]), (exact, reader))

    def test_pull_request_behind_its_base(self):
        script = Path(__file__).resolve().with_name("report.sh")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=root, text=True).strip()

            def commit(message, **files):
                for name, text in files.items():
                    (root / f"{name}.step").write_text(text)
                git("add", "-A")
                git("commit", "-qm", message)
                return git("rev-parse", "HEAD")

            def plan(target, base, head):
                output = Path(tmp) / "output"
                output.write_text("")
                event = Path(tmp) / "event.json"
                event.write_text(json.dumps({"pull_request": {"base": {"sha": target}}} if target else {}))
                env = dict(os.environ, RUNNER_TEMP=tmp, GITHUB_OUTPUT=str(output), GITHUB_EVENT_PATH=str(event),
                           BASE=base, HEAD=head, PATHS="*.step", DATUM_PLANNED="false")
                run = subprocess.run(["bash", script, "--plan"], cwd=root, env=env, check=True, capture_output=True, text=True)
                used = dict(line.split("=") for line in output.read_text().splitlines())
                files = (Path(tmp) / "datum-files").read_bytes().decode().split("\0")[1::2]
                return used["base"], files, "::warning::" in run.stderr

            git("init", "-q", "-b", "main")
            git("config", "user.name", "Test")
            git("config", "user.email", "test@example.invalid")
            start = commit("Start", plate="1", rail="1")
            git("switch", "-qc", "feature")
            feature = commit("Drill the plate", plate="2")
            git("switch", "-q", "main")
            main = commit("Lengthen the rail", rail="2", bracket="1")
            self.assertEqual(plan(main, main, feature), (start, ["plate.step"], False))
            self.assertEqual(plan(start, start, feature), (start, ["plate.step"], False))
            # Two commits chosen by hand are compared as they are, on a pull request too.
            for target in (None, start):
                self.assertEqual(plan(target, main, feature), (main, ["bracket.step", "plate.step", "rail.step"], False))
            # The pull request cannot run its own code here.
            (root / "json.py").write_text("raise SystemExit('ran code from the pull request')")
            self.assertEqual(plan(main, main, feature), (start, ["plate.step"], False))
            (root / "json.py").unlink()
            git("switch", "-q", "--orphan", "other")
            other = commit("Unrelated", plate="3")
            self.assertEqual(plan(main, main, other)[0], main)
            git("clone", "-q", "--depth", "2", "--no-single-branch", root.as_uri(), str(Path(tmp) / "shallow"))
            root = Path(tmp) / "shallow"
            self.assertEqual(plan(main, main, feature)[2], True)


if __name__ == "__main__":
    unittest.main()
