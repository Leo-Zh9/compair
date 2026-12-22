"""Check engine selection against real Git diffs without installing CAD tools."""

import hashlib
import json
import os
from pathlib import Path
import re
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


class SelectionTest(unittest.TestCase):
    """Which files report.sh compares, from real repositories."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tmp = Path(folder.name)
        self.root = self.tmp / "repo"
        self.root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")

    def git(self, *args):
        subprocess.run(["git", *args], cwd=self.root, check=True)

    def commit(self, files):
        """Commit exactly these files."""
        self.git("rm", "-rqf", "--ignore-unmatch", ".")
        for name, text in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-qm", "Next")

    def run_script(self, paths, *args, **env):
        self.output = self.tmp / "output"
        self.output.write_text("")
        env = dict(os.environ, RUNNER_TEMP=str(self.tmp), GITHUB_OUTPUT=str(self.output), GITHUB_EVENT_PATH="",
                   GITHUB_STEP_SUMMARY=str(self.tmp / "summary"), BASE="HEAD~", HEAD="HEAD", PATHS=paths, FAIL_ON="", **env)
        script = Path(__file__).resolve().with_name("report.sh")
        return subprocess.run(["bash", script, *args], cwd=self.root, env=env, check=True, capture_output=True, text=True)

    def select(self, paths):
        """Return the selected files, the notes and whether there was a warning."""
        run = self.run_script(paths, "--plan")
        fields = iter((self.tmp / "datum-files").read_bytes().decode().split("\0")[:-1])
        chosen = [(status[0], *(next(fields) for _ in range(2 if status[0] == "R" else 1))) for status in fields]
        return chosen, (self.tmp / "datum-notes").read_text(), "::warning::" in run.stderr

    def test_paths(self):
        names = ["CAD files/arm.step", "CAD files/old/arm.step", "a.step", "b.stl", "tab\there.step", 'quote"d\'s.step', "Gehäuse/Träger.stp", "größe.STEP"]
        self.commit({name: "1" for name in names})
        self.commit({name: "2" for name in names})
        default = re.search(r'paths:\n.*\n\s+default: "(.*)"', (Path(__file__).resolve().parents[3] / "action.yml").read_text())[1]
        for paths, want in (
            (default, names),
            ("*.stl :(icase)*.step", [n for n in names if not n.endswith(".stp")]),
            ("a.step\nb.stl\n", ["a.step", "b.stl"]),
            ("a.step b.stl\nGehäuse", ["a.step", "b.stl", "Gehäuse/Träger.stp"]),
            ("CAD files/", names[:2]),
            ("CAD files/*.step\n", names[:2]),
            ("  CAD files\n\n  *.stl\n  :!CAD?files/old/*\n", ["CAD files/arm.step", "b.stl"]),
            (":!CAD?files/* *.step *.iges", ["a.step", "tab\there.step", 'quote"d\'s.step']),
            ("tab\there.step", ["tab\there.step"]),
            ("quote\"d's.step", ['quote"d\'s.step']),
        ):
            with self.subTest(paths=paths):
                chosen, notes, warned = self.select(paths)
                self.assertEqual(sorted(chosen), sorted(("M", name) for name in want))
                self.assertEqual((notes, warned), ("", False))

    def test_file_names_cannot_hide_a_change(self):
        # Each name turns the whole value into one path that exists.
        for paths, name in (("*.step *.stl", "*.step *.stl"), ("CAD/ parts/", "CAD/ parts/n.txt"), ("CAD parts", "CAD parts/n.step"),
                            ("CAD parts", "CAD parts"), ("*.step *.dxf *.igs", "x.step y.dxf w.igs")):
            with self.subTest(paths=paths, name=name):
                self.commit({"CAD/plate.step": "1"})
                self.commit({"CAD/plate.step": "2", name: "1"})
                self.assertIn(("M", "CAD/plate.step"), self.select(paths)[0])

    def test_paths_that_match_nothing(self):
        self.commit({"a.step": "1", "gone.step": "1", "same.stl": "1"})
        self.commit({"a.step": "2", "same.stl": "1"})
        for paths in ("CAD/", "no such folder/", "*.igs\n*.iges"):
            chosen, notes, warned = self.select(paths)
            self.assertEqual((chosen, warned), ([], True))
            self.assertIn("matches no file", notes)
        # A file that did not change, or that this change deletes, is a match.
        self.assertEqual(self.select("same.stl"), ([], "", False))
        self.assertEqual(self.select("gone.step"), ([("D", "gone.step")], "", False))

    def test_every_default_format_is_readable(self):
        action = (Path(__file__).resolve().parents[3] / "action.yml").read_text()
        formats = re.findall(r":\(icase\)\*\.(\w+)", action)
        self.assertGreater(len(formats), 10)
        files = [f"part.{f}" for f in formats] + ["part.sldprt", "step", "partstep"]
        for text in "12":
            self.commit({name: text for name in files})
        chosen, notes, _ = self.select(".")
        self.assertEqual({name for _, name in chosen}, set(files[:-3]))
        self.assertIn("Skipped 3 changed files that Datum cannot read.", notes)

    def test_mixed_folder(self):
        body = "".join(f"line {i}\n" for i in range(50))
        self.commit({"CAD/a.step": "1", "CAD/README.md": "1", "CAD/old.txt": "1", "CAD/export.step": body, "CAD/draft.txt": body + "x"})
        self.commit({"CAD/a.step": "2", "CAD/README.md": "2", "CAD/new notes.txt": "2", "CAD/export.txt": body, "CAD/draft.step": body + "x"})
        engine = self.tmp / "datum"
        engine.write_text('#!/bin/sh\necho "compared $8"\necho "{}" > "$3"\n')
        engine.chmod(0o700)
        self.run_script("CAD/", DATUM=str(engine))
        report = (self.tmp / "summary").read_text()
        self.assertIn("compared CAD/a.step", report)
        self.assertIn("- Added `CAD/draft.step`", report)
        self.assertIn("- Deleted `CAD/export.step`", report)
        self.assertIn("Skipped 3 changed files that Datum cannot read.", report)
        self.assertNotIn("README", report)
        self.assertNotIn("failed", report)
        self.assertIn("changed-files=3\nfailed=false\n", self.output.read_text())

    def test_renamed_and_edited_lfs_files(self):
        def pointer(content, size):
            return f"version https://git-lfs.github.com/spec/v1\noid sha256:{hashlib.sha256(content.encode()).hexdigest()}\nsize {size}\n"
        listed = "stored with Git LFS"
        for title, before, after, want, note in (
            ("same name", {"a/arm.step": 9000}, {"b c/arm.step": 9500}, [("R", "a/arm.step", "b c/arm.step")], False),
            ("same size", {"arm.step": 9000}, {"Träger\t2.STEP": 9000}, [("R", "arm.step", "Träger\t2.STEP")], False),
            ("nothing in common", {"arm.step": 9000}, {"leg.step": 9500}, [("A", "leg.step"), ("D", "arm.step")], True),
            ("same name, far apart in size", {"a/arm.step": 9000}, {"b/arm.step": 900}, [("A", "b/arm.step"), ("D", "a/arm.step")], True),
            ("two files with the name", {"a/arm.step": 9000}, {"b/arm.step": 9100, "c/arm.step": 9200},
             [("A", "b/arm.step"), ("A", "c/arm.step"), ("D", "a/arm.step")], True),
            ("two files with the size", {"arm.step": 9000}, {"b.step": 9000, "c.step": 9000},
             [("A", "b.step"), ("A", "c.step"), ("D", "arm.step")], True),
            ("name and size disagree", {"a/arm.step": 9000}, {"b/arm.step": 9100, "b/leg.step": 9000},
             [("A", "b/arm.step"), ("A", "b/leg.step"), ("D", "a/arm.step")], True),
            ("meshes with as many triangles", {"arm.stl": 684}, {"leg.stl": 684}, [("A", "leg.stl"), ("D", "arm.stl")], True),
            ("other format", {"arm.step": 9000}, {"arm.iges": 9000}, [("A", "arm.iges"), ("D", "arm.step")], True),
            ("deleted only", {"arm.step": 9000, "leg.step": 1}, {"leg.step": 1}, [("D", "arm.step")], False),
        ):
            with self.subTest(title):
                self.commit({name: pointer(name + ("" if name in after else " before"), size) for name, size in before.items()})
                self.commit({name: pointer(name, size) for name, size in after.items()})
                chosen, notes, _ = self.select(".")
                self.assertEqual(sorted(chosen), want)
                self.assertEqual(listed in notes, note)

    def test_nothing_runs_from_the_repository(self):
        self.commit({"a.step": "1"})
        trap = "raise SystemExit('ran code from the pull request')"
        self.commit({"a.step": "2", "re.py": trap, "collections.py": trap, "subprocess.py": trap, "select_files.py": trap})
        self.assertEqual(self.select("*.step")[0], [("M", "a.step")])


if __name__ == "__main__":
    unittest.main()
