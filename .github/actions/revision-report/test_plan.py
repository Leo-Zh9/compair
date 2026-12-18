"""Check engine selection against real Git diffs without installing CAD tools."""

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


if __name__ == "__main__":
    unittest.main()
