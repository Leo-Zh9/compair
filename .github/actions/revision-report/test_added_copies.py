"""Test the draft addition identity check on real Git commits."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from added_copies import existing_copies


class AddedCopiesTest(unittest.TestCase):
    def test_existing_regular_blob_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            oldcwd = Path.cwd()
            os.chdir(root)
            try:
                def git(*args):
                    subprocess.run(["git", *args], check=True, stdout=subprocess.DEVNULL)
                git("init", "-q")
                git("config", "user.name", "Test")
                git("config", "user.email", "test@example.invalid")
                (root / "original.step").write_text("same")
                (root / "a-source.step").write_text("same")
                (root / "modified.step").write_text("old")
                (root / "old-link.step").symlink_to("original.step")
                (root / "pointer.step").write_text("version https://git-lfs.github.com/spec/v1\noid sha256:" + "a"*64 + "\nsize 8000\n")
                (root / "gone.step").write_text("gone")
                git("add", "-A")
                git("commit", "-qm", "Base")
                (root / "with space.step").write_text("same")
                (root / "modified.step").write_text("same")
                (root / "old-link.step").unlink()
                (root / "old-link.step").write_text("same")
                (root / "changed.step").write_text("samy")
                (root / "pointer-copy.step").write_bytes((root / "pointer.step").read_bytes())
                (root / "renamed.step").write_text("gone")
                (root / "gone.step").unlink()
                (root / "link.step").symlink_to("original.step")
                git("add", "-A")
                git("commit", "-qm", "Head")
                base = subprocess.check_output(["git","rev-parse","HEAD~"], text=True).strip()
                head = subprocess.check_output(["git","rev-parse","HEAD"], text=True).strip()
                self.assertEqual(existing_copies(base, head, [
                    "with space.step", "changed.step", "pointer-copy.step", "renamed.step", "link.step", "modified.step", "old-link.step"
                ]), {"with space.step": "a-source.step"})
                self.assertEqual(existing_copies("--help", head, ["with space.step"]), {})
                tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], text=True).strip()
                self.assertEqual(existing_copies(tree, head, ["with space.step"]), {})
                git("replace", base, head)
                self.assertEqual(existing_copies(base, head, ["with space.step"]),
                                 {"with space.step": "a-source.step"})
            finally:
                os.chdir(oldcwd)
