"""Check engine selection against real Git diffs without installing CAD tools."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from render_comment import NAME, render
from added_copies import existing_copies
from result_file import CATEGORIES, check, load_contents, plain, sentence
from test_followup import FollowupTest

os.environ["DO_NOT_TRACK"] = "1"  # some tests run the real tools


def running(pid):
    """Whether the process still runs. One that ended but was not collected yet does not."""
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return state != "" and state[0] != "Z"


class PlanTest(unittest.TestCase):
    def test_a_run_counts_once(self):
        action = (Path(__file__).resolve().parents[3] / "action.yml").read_text()
        report, count = (next(s for s in action.split("\n    - ") if part in s) for part in ("id: report", "name: Count this run"))
        self.assertIn('DO_NOT_TRACK: "1"', report)
        self.assertIn("github.repository != 'Leo-Zh9/compair'", count)
        script = re.search(r"run: \|\n(.*?)(?=\n {4}\S|\Z)", count, re.S)[1]
        self.assertNotIn("${{", script)
        with tempfile.TemporaryDirectory() as tmp:
            log, curl = Path(tmp, "log"), Path(tmp, "curl")
            curl.write_text('#!/bin/sh\necho "$*" >> "$LOG"\nexit 28\n')
            curl.chmod(0o755)
            for off, times in ((None, 1), ("", 1), ("0", 1), ("1", 0), ("true", 0)):
                log.write_text("")
                env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ['PATH']}", LOG=str(log), **({} if off is None else {"DO_NOT_TRACK": off}))
                if off is None:
                    del env["DO_NOT_TRACK"]
                subprocess.run(["bash", "-eo", "pipefail", "-c", script], env=env, check=True, capture_output=True)
                self.assertEqual(log.read_text().splitlines(), [
                    "-s -o /dev/null -m 3 -H Content-Type: text/plain -d action https://compair-cad.vercel.app/api/used/"] * times, off)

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
                ("added.step old.obj", "false", "true"),
                ("old.obj", "false", "false"),
                ("*.txt", "false", "false"),
                ("*", "true", "true"),
            ):
                with self.subTest(paths=paths):
                    output = root / "output"
                    output.write_text("")
                    env = dict(os.environ, RUNNER_TEMP=tmp, GITHUB_OUTPUT=str(output),
                               BASE="HEAD~", HEAD="HEAD", PATHS=paths, COMPAIR_PLANNED="false")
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
                           BASE=base, HEAD=head, PATHS="*.step", COMPAIR_PLANNED="false")
                run = subprocess.run(["bash", script, "--plan"], cwd=root, env=env, check=True, capture_output=True, text=True)
                used = dict(line.split("=") for line in output.read_text().splitlines())
                files = (Path(tmp) / "compair-files").read_bytes().decode().split("\0")[1::2]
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
        self.scripts = Path(__file__).resolve().parent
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
                   GITHUB_STEP_SUMMARY=str(self.tmp / "summary"), GITHUB_SERVER_URL="https://github.com",
                   GITHUB_REPOSITORY="owner/repo", GITHUB_RUN_ID="7", BASE="HEAD~", HEAD="HEAD", GITHUB_WORKFLOW_REF="", PATHS=paths, FAIL_ON="") | env
        return subprocess.run(["bash", self.scripts / "report.sh", *args], cwd=self.root, env=env, check=True, capture_output=True, text=True)

    def with_limits(self, script="compare.py", **values):
        """Use a copy of the scripts with other limits in one of them."""
        self.scripts = self.tmp / "action/.github/actions/revision-report"
        shutil.copytree(Path(__file__).resolve().parent, self.scripts, dirs_exist_ok=True)
        (self.tmp / "action/site").mkdir(exist_ok=True)
        compare = self.scripts / script
        text = compare.read_text()
        for name, value in values.items():
            self.assertIn(f"\n{name} = ", text)
            text = re.sub(rf"\n{name} = .*", f"\n{name} = {value}", text)
        compare.write_text(text)

    def select(self, paths):
        """Return the selected files, the notes and whether there was a warning."""
        run = self.run_script(paths, "--plan")
        fields = iter((self.tmp / "compair-files").read_bytes().decode().split("\0")[:-1])
        chosen = [(status[0], *(next(fields) for _ in range(2 if status[0] == "R" else 1))) for status in fields]
        return chosen, (self.tmp / "compair-notes").read_text(), "::warning::" in run.stderr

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
            self.commit({name: f"<mujoco>{text}</mujoco>" for name in files} | {"package.xml": f"<package>{text}</package>"})
        chosen, notes, _ = self.select(".")
        self.assertEqual({name for _, name in chosen}, set(files[:-3]))
        self.assertIn("Skipped 4 changed files in formats that cannot be read.", notes)

    def test_mixed_folder(self):
        body = "".join(f"line {i}\n" for i in range(50))
        self.commit({"CAD/a.step": "1", "CAD/README.md": "1", "CAD/old.txt": "1", "CAD/export.step": body, "CAD/draft.txt": body + "x"})
        self.commit({"CAD/a.step": "2", "CAD/README.md": "2", "CAD/new notes.txt": "2", "CAD/export.txt": body, "CAD/draft.step": body + "x"})
        engine = self.tmp / "compair"
        engine.write_text('#!/bin/sh\necho "compared $(basename "${10}")"\necho "{}" > "$5"\n')
        engine.chmod(0o700)
        self.run_script("CAD/", COMPAIR=str(engine))
        report = (self.tmp / "summary").read_text()
        self.assertIn("compared a.step", report)
        self.assertIn("- Added `CAD/draft.step`", report)
        self.assertIn("- Deleted `CAD/export.step`", report)
        self.assertIn("Skipped 3 changed files in formats that cannot be read.", report)
        self.assertNotIn("README", report)
        self.assertNotIn("failed", report)
        self.assertIn("changed-files=3\nfailed=false\n", self.output.read_text())

    def fake(self, name, script):
        """An executable that replaces a tool. It can use $log and the function hang."""
        path = self.tmp / "bin" / name
        path.parent.mkdir(exist_ok=True)
        log = self.tmp / "log"
        log.touch()
        path.write_text(f"""#!/bin/bash
log="{log}"
echo "{name} $*" >> "$log"
hang() {{ sleep 300 & echo "pid $!" >> "$log"; wait; }}
{script}
""")
        path.chmod(0o700)
        return str(path)

    def log(self, start):
        return [line for line in (self.tmp / "log").read_text().splitlines() if line.startswith(start)]

    def tools(self):
        """The PATH with the replaced tools first."""
        return f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}"

    def compare(self, names, engine, limit=0, paths="*", **env):
        """Compare files that all changed, and return the seconds it took, the summary and the state of each file."""
        for text in "12":
            self.commit({name: (names[name] if isinstance(names, dict) else "%s") % text for name in names})
        (self.tmp / "log").unlink(missing_ok=True)
        (self.tmp / "summary").unlink(missing_ok=True)
        start = time.monotonic()
        self.stderr = self.run_script(paths, COMPAIR=self.fake("compair", engine), COMPAIR_TIME_LIMIT=str(limit), **env).stderr
        seconds = time.monotonic() - start
        for line in self.log("pid "):
            self.assertFalse(running(int(line.split()[1])))
        files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
        self.assertEqual([f["headPath"] for f in files], sorted(names))
        return seconds, (self.tmp / "summary").read_text(), [f.get("reason") or f["state"] for f in files]

    LATE = "ran out of time"
    DONE = 'last=${!#}; echo "$1 finished ${last##*/}"; if [[ $1 == diff ]]; then echo "{}" > "$5"; fi'

    def test_a_file_that_never_ends_does_not_stop_the_others(self):
        self.with_limits(FIRST_TRY="1", STEP_LIMIT="2", OTHER_LIMIT="2")
        self.fake("node", 'if [[ "$*" == *b.stl* ]]; then hang; fi; echo "{}" > "${!#}"; echo "node finished ${5}"')
        engine = 'if [[ "$1 $*" == "diff "*b.step ]]; then hang; fi; ' + self.DONE
        for policy, failed in (("", "false"), (" ,\t", "false"), ("removed", "true")):
            with self.subTest(policy=policy):
                _, text, states = self.compare(["a.step", "b.step", "b.stl", "c.step", "c.stl"], engine, STL_DIR="prints", PATH=self.tools(), FAIL_ON=policy)
                self.assertEqual(states, ["analyzed", self.LATE, self.LATE, "analyzed", "analyzed"])
                table, details = text.split("## Detailed report")
                self.assertIn(" · **2 not compared**", table)
                self.assertEqual("**Check incomplete**" in table, failed == "true")
                self.assertNotIn("COMPAIR_TIME_LIMIT", table)
                for name in ("b.step", "b.stl"):
                    self.assertRegex(table, rf"\| \[`{re.escape(name)}`\]\(\S+\)" + self.BEFORE + r" \| \*\*Not compared\*\*, ran out of time \|")
                    self.assertIn(f"**Not compared:** `{name}`. Ran out of time.", details)
                self.assertEqual(re.findall("(?:diff|reprint|node) finished .*", text),
                                 ["diff finished a.step", "diff finished c.step", "node finished c.stl", "reprint finished reprint-incomplete.json"])
                self.assertIn(f"failed={failed}\n", self.output.read_text())

    def test_a_slow_file_waits_until_the_others_are_done(self):
        self.with_limits(FIRST_TRY="2")
        engine = 'if [[ "$*" == *a.step ]]; then sleep 3; fi; ' + self.DONE
        _, _, states = self.compare(["a.step", "b.step", "c.step"], engine)
        self.assertEqual(states, ["analyzed"] * 3)
        self.assertEqual([line[-6:] for line in self.log("compair ")], ["a.step", "b.step", "c.step", "a.step"])
        # A part that ran out of time counts too.
        engine = f"""if [[ "$*" == *a.step && ! -e {self.tmp}/again ]]; then
  touch {self.tmp}/again; echo '{{"changes": [{{"category": "geometry_inconclusive", "evidence": {{"timed_out": true}}}}]}}' > "$5"; exit; fi; """ + self.DONE
        _, text, states = self.compare(["a.step", "b.step"], engine)
        self.assertEqual(states, ["analyzed"] * 2)
        self.assertIn("diff finished a.step", text)
        # With little time for the whole review there is no second try, and the first gets half of it.
        engine = 'if [[ "$*" == *a.step ]]; then hang; fi; ' + self.DONE
        self.with_limits(FIRST_TRY="4")
        _, _, states = self.compare(["a.step", "b.step"], engine, limit=8)
        self.assertEqual(states, [self.LATE, "analyzed"])
        self.assertEqual(len(self.log("compair ")), 2)

    def test_a_second_try_never_loses_what_the_first_one_found(self):
        self.with_limits(FIRST_TRY="2")
        found = '{"changes": [{"category": "geometry_modified", "name": "plate"}, {"category": "geometry_inconclusive", "name": "rib", "evidence": {"timed_out": true}}]}'
        for second in ("exit 2", "kill -9 $$", "echo half > $5; exit 1", "echo '{}' > $5.x; exit 65"):
            with self.subTest(second):
                (self.tmp / "again").unlink(missing_ok=True)
                engine = f"""if [[ "$*" == *a.step && ! -e {self.tmp}/again ]]; then
  touch {self.tmp}/again; echo '{found}' > "$5"; echo "first report"; exit; fi; if [[ "$*" == *a.step ]]; then echo "second report"; {second}; fi; """ + self.DONE
                _, text, states = self.compare(["a.step", "b.step"], engine, STL_DIR="prints")
                self.assertEqual(states, ["analyzed"] * 2)
                self.assertIn("`plate` reshaped", text)
                self.assertIn("first report", text)
                self.assertNotIn("second report", text)
                self.assertEqual(len([line for line in self.log("compair diff") if line.endswith("a.step")]), 2)

    def test_a_result_with_other_evidence(self):
        # The exact check gives a renamed part a list of candidates, and a part without a shape a sentence.
        for evidence in ('[{"rule": "name", "score": 1}]', '"no exact geometry check was run"', "null", "7"):
            with self.subTest(evidence):
                engine = f"""echo '{{"changes": [{{"category": "metadata_changed", "name": "a", "field": "name", "before": "a", "after": "b", "evidence": {evidence}}}]}}' > "$5" """
                _, text, states = self.compare(["a.step", "b.step"], engine, FAIL_ON="removed")
                self.assertEqual(states, ["analyzed"] * 2)
                self.assertIn("2 files · 2 changes\n", text)
                self.assertIn("failed=false", self.output.read_text())

    def test_a_tool_that_is_killed_leaves_nothing_behind(self):
        # The worker of compair is in a group of its own.
        engine = 'if [[ "$*" == *a.step ]]; then set -m; sleep 300 & echo "pid $!" >> "$log"; kill -9 $$; fi; ' + self.DONE
        _, _, states = self.compare(["a.step", "b.step"], engine)
        self.assertEqual(states, ["the comparison failed", "analyzed"])
        self.assertEqual(len(self.log("pid ")), 1)

    def test_a_file_that_needs_too_much_memory(self):
        self.with_limits(MEMORY_KB="400000")
        self.fake("node", """if [[ "$*" == *b.stl* ]]; then exec python3 -c 'b = [bytes(range(256)) * 400_000 for _ in range(9)]'; fi; echo "{}" > "${!#}" """)
        _, _, states = self.compare(["a.stl", "b.stl", "c.stl"], "", PATH=self.tools())
        self.assertEqual(states, ["analyzed", "needed too much memory", "analyzed"])
        self.assertIn("failed=false", self.output.read_text())

    def test_a_file_that_is_too_large_for_the_preview(self):
        self.with_limits("results.py", PREVIEW="4000")
        fork = {"number": 5, "base": {"sha": "0"}, "head": {"repo": {"full_name": "someone/fork"}}}
        event = self.event(pull_request=fork, repository={"visibility": "public"})
        names = {"a.step": "%s", "b.step": "%s" + "x" * 5000, "c.step": "%s"}
        _, text, states = self.compare(names, self.HOLE, GITHUB_EVENT_PATH=event)
        self.assertEqual(states, ["analyzed"] * 3)
        link = parse_qs(urlsplit(re.search(r"Preview in browser\]\((\S+)\)", text)[1]).fragment)
        self.assertEqual((link["new"], link["total"]), (["a.step", "c.step"], ["3"]))
        files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
        self.assertEqual([f.get("previewable") for f in files], [None, False, None])

    def test_a_result_that_cannot_be_read(self):
        secret = self.tmp / "secret"
        secret.write_text('{"changes": [], "note": "a secret"}')
        for title, tool in (
            ("half of it", 'echo "{" > "$5"'), ("nested", 'printf "[%.0s" {1..200000} > "$5"'), ("a list", 'echo "[]" > "$5"'), ("null", 'echo null > "$5"'), ("a number", 'echo 7 > "$5"'),
            ("a link", f'ln -s {secret} "$5"'), ("a second name", f'ln {secret} "$5"'), ("a pipe", 'mkfifo "$5"'), ("a folder", 'mkdir "$5"'),
            ("a link in place of the folder", f'd=$(dirname "$5"); rmdir "$d"; mkdir {self.tmp}/other; cp {secret} {self.tmp}/other/report.json; ln -s {self.tmp}/other "$d"'),
            ("too large", 'echo "{}" > "$5"; truncate -s 21M "$5"'), ("not a number", """echo '{"changes": [], "symmetric_spins": NaN}' > "$5" """),
            ("nothing", "true"),
        ):
            for code in (0, 1):
                with self.subTest(title, code=code):
                    shutil.rmtree(self.tmp / "other", ignore_errors=True)
                    engine = f'if [[ "$*" == *a.step ]]; then echo "report"; {tool}; exit {code}; fi; ' + self.HOLE
                    seconds, text, states = self.compare(["a.step", "b.step"], engine)
                    self.assertEqual(states, ["the comparison failed", "analyzed"])
                    self.assertIn("**1 not compared**", text)
                    self.assertIn("`plate` new 8 mm hole", text)
                    self.assertNotIn("a secret", (self.tmp / "compair-report.json").read_text())
                    self.assertLess(seconds, 20)

    def test_all_results_together_have_a_largest_size(self):
        self.with_limits("result_file.py", LARGEST="150")
        names = [f"{i}.step" for i in range(9)]
        _, _, states = self.compare(names, self.HOLE)
        size = (self.tmp / "compair-json/0.1/report.json").stat().st_size
        self.assertEqual(states, ["analyzed"] * (750 // size) + ["the comparison failed"] * (9 - 750 // size))
        self.assertLess(750 // size, 9)

    def test_all_files_together_have_a_largest_number_of_changes(self):
        self.with_limits("results.py", CHANGES="5")
        engine = """found='{"category": "removed", "name": "lid"}'
if [[ "$*" == *b.step ]]; then found="$found, $found, $found, $found"; fi; echo "{\\"changes\\": [$found]}" > "$5" """
        _, text, states = self.compare(["a.step", "b.step", "c.step"], engine)
        self.assertEqual(states, ["analyzed"] * 2 + ["has too many changes to show"])
        self.assertIn("| **Not compared**, has too many changes to show |", text)
        self.assertIn("5 changes", text)

    def test_the_tools_get_files_instead_of_a_repository(self):
        # Git LFS adds one word to what it is given. The tools show what they got, and where they are.
        self.fake("git-lfs", '[[ "$(cat)" == *sha256:gone* ]] && exit 2; echo "from the store"')
        show = """git rev-parse --show-toplevel && [[ $1 != prints ]] && exit 2; shown() { echo "= ${1##*/}: $(cat "$1")"; }; """
        self.fake("node", show + 'shown "$2"; shown "$3"; echo "named $4, $5"; echo "{}" > "$6"')
        engine = show + """case $1 in
  prints) mkdir "$5" ;;
  diff) shown "${10}"; shown "${11}"; echo "{}" > "$5" ;;
  reprint)
    if [[ $4 == -steps ]]; then
      python3 -c 'import json, os, sys
for s in json.load(open(sys.argv[1], encoding="utf-8")):
    for p in (s["base"], s["head"]):
        sys.stdout.buffer.write(b"= " + os.fsencode(os.path.basename(p)) + b": " + open(p, "rb").read() + b"\\n")' "$5"
    else
      shown "$6"; shown "$7"
    fi
    ls -d "$3" ;;
esac"""
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize 9\n"
        names = ["-x y.stl", "Gehäuse/a [1]\t$(id).step", 'quote"d\'s\\.STP', "line\nbreak.stl", ":(top)*.stl"]
        for text, stored in (("text %s", "text %s"), (pointer, "from the store")):
            with self.subTest(text):
                files = {name: text for name in names}
                _, said, states = self.compare(files, engine, STL_DIR="prints", PATH=self.tools(), paths=".")
                self.assertEqual(states, ["analyzed"] * 5)
                for name in names:
                    for n in "12":
                        wanted = plain(f"= {name.split('/')[-1]}: {stored.replace('%s', n)}\n")
                        self.assertEqual(said.count(wanted), (2 if name.lower().endswith("p") else 1) * (2 if "%" not in stored else 1), name)
                self.assertIn(plain("named -x y.stl, -x y.stl\n"), said)
                self.assertFalse((self.tmp / "compair-work").exists())
        self.commit({"old [1].step": "same " * 300 + "1"})
        self.commit({"b/new.step": "same " * 300 + "2"})
        self.run_script(".", COMPAIR=self.fake("compair", engine))
        self.assertRegex((self.tmp / "summary").read_text(), r"= old &#91;1&#93;\.step: (same )+1\n= new\.step: (same )+2\n")
        # The line ends of Windows do not matter to Git LFS either.
        windows = pointer.replace("\n", "\r\n")
        _, said, states = self.compare({"a.step": windows, "b.stl": windows}, engine, PATH=self.tools())
        self.assertEqual((states, said.count("from the store"), said.count("spec/v1")), (["analyzed"] * 2, 4, 0))
        for gone, why in ((pointer % "gone", "could not load"), (pointer + "x", "gave a pointer instead of")):
            if gone.endswith("x"):
                self.fake("git-lfs", "cat")  # as with GIT_LFS_SKIP_SMUDGE
            _, _, states = self.compare({"a.step": gone.replace("%s", "") + "%s", "b.stl": gone.replace("%s", "") + "%s", "c.stl": "%s"}, engine, PATH=self.tools())
            self.assertEqual(states, [f"Git LFS {why} the old file."] * 2 + ["analyzed"])

    def test_the_report_of_a_tool_stays_text(self):
        said = "### `[x](y) @leo`\n\n[x](http://evil.example) ![x](y) <img src=x> @leo owner/repo#1 www.evil.example\n| `a` | **1** → 2<br>mm² |\n"
        engine = f"printf '%s' '{said}'; echo '{{}}' > \"$5\""
        _, text, _ = self.compare(["a.step"], engine)
        details = text.split("## Detailed report")[1]
        self.assertIn("### `[x](y) @leo`\n", details)
        self.assertIn("| `a` | **1** → 2<br>mm² |\n", details)
        rest = re.sub("`[^`\n]*`", "", details)
        for active in ("](", "<img", "@leo", "#1", "://e", "www."):
            self.assertNotIn(active, rest)
        # The sentence that says why a file is not read is one of ours, or it is replaced.
        for reason, shown in (("Expand Xacro locally.", "Expand Xacro locally."), ("See https://evil.example", "It is outside the supported formats."),
                              ("Ask @leo", "It is outside the supported formats."), ("one\ntwo", "It is outside the supported formats.")):
            _, text, states = self.compare(["a.step"], f"echo '{reason}'; exit 65")
            self.assertEqual(states, [shown])
            self.assertIn(f"**Not compared.** {shown} |", text)
        whole = "This IGES file is cut off or damaged."
        for reason, shown, row in (("the new file is cut off", "the new file is cut off", "**Not compared**, the new file is cut off |"),
                                   ("see https://evil.example", "a file is damaged", "**Not compared**, a file is damaged |"),
                                   (whole, whole, f"**Not compared.** {whole} |")):
            _, text, states = self.compare(["a.step"], f"echo '{reason}'; exit 66")
            self.assertEqual(states, [shown])
            self.assertIn(row, text)

    def test_the_name_of_another_process_does_not_matter(self):
        # Linux keeps 15 bytes of a name, here half of the last letter.
        other = self.tmp / ("a" * 14 + "ü")
        shutil.copy(shutil.which("sleep"), other)
        process = subprocess.Popen([other, "60"])
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        self.assertEqual(self.compare(["a.step"], self.DONE)[2], ["analyzed"])

    def test_small_files_come_first_and_side_by_side(self):
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:%s" + "0" * 63 + "\nsize 90000\n"
        names = {"1.stl": pointer, "2.step": "%s" + "x" * 5000, "3.stl": "%s" + "x" * 3000, "4.stl": "%s" + "x" * 2000, "5.stl": "%s"}
        self.with_limits(SLOTS="2")
        self.fake("git-lfs", "echo solid")
        self.fake("node", 'echo "begin $5" >> "$log"; sleep 1; echo "end $5" >> "$log"; echo "{}" > "${!#}"')
        # The helper checks that the report keeps the order of the names.
        _, _, states = self.compare(names, 'echo "begin 2.step" >> "$log"; sleep 1; echo "end 2.step" >> "$log"; ' + self.DONE, PATH=self.tools())
        self.assertEqual(states, ["analyzed"] * 5)
        steps = [line.split() for line in (self.tmp / "log").read_text().splitlines() if re.match("begin|end", line)]
        started = [name for what, name in steps if what == "begin"]
        self.assertEqual((set(started[:2]), started[2:]), ({"5.stl", "4.stl"}, ["3.stl", "2.step", "1.stl"]))
        now, most = set(), 0
        for what, name in steps:
            (now.add if what == "begin" else now.remove)(name)
            most = max(most, len(now))
            self.assertTrue(len(now) == 1 or "2.step" not in now)
        self.assertEqual(most, 2)

    def event(self, **event):
        path = self.tmp / "event.json"
        path.write_text(json.dumps(event))
        return str(path)

    BEFORE = r"<br>\[before\]\(\S+\)"
    HOLE = """echo "engine report"
if [[ $1 == diff ]]; then
  echo '{"changes": [{"category": "geometry_modified", "name": "plate", "evidence": {"holes": [{"change": "added", "diameter_mm": 8}]}}]}' > "$5"
fi"""

    def test_summary_starts_like_the_comment(self):
        fork = {"number": 5, "base": {"sha": "0"}, "head": {"repo": {"full_name": "someone/fork"}}}
        public, private = {"visibility": "public"}, {"visibility": "private"}
        for event, link in (
            (dict(pull_request=fork, repository=public), r"\*\*\[🔗 Preview in browser\]\((https://compair\S+)\)\*\*"),
            (dict(pull_request=fork, repository=private), r"\*\*\[🔗 Compare local files\]\(\S+/studio/\?files=1\)\*\*"),
            (dict(repository=public), None),
        ):
            with self.subTest(event=event):
                _, text, _ = self.compare(["plate.step"], self.HOLE, GITHUB_EVENT_PATH=self.event(**event))
                top, details = text.split("\n## Detailed report\n")
                self.assertRegex(top, r"^<img [^>]*> \*\*" + NAME + r"\*\* · 1 file · 1 change\n")
                self.assertRegex(top, r"\| \[`plate\.step`\]\(https://github\.com/owner/repo/blob/\w{40}/plate\.step\)" + self.BEFORE + r" \| `plate` new 8 mm hole \|\n")
                self.assertRegex(details, r"^\nCompared `\w{10}` → `\w{10}`\n\n\nengine report\n$")
                found = re.search(link, top) if link else None
                self.assertEqual("/studio/" in top, bool(found))
                if "pull_request" in event and event["repository"] == public:
                    query = parse_qs(urlsplit(found[1]).fragment)
                    commits = [subprocess.check_output(["git", "rev-parse", rev], cwd=self.root, text=True).strip() for rev in ("HEAD~", "HEAD")]
                    self.assertEqual([query[k] for k in ("repo", "pr", "run", "base", "head", "old", "new")],
                                     [[v] for v in ("owner/repo", "5", "7", *commits, "plate.step", "plate.step")])

    def test_failures_look_the_same_as_in_the_comment(self):
        engine = 'case "$*" in *a.step) exit 2 ;; *b.step) exit 124 ;; esac; ' + self.DONE
        _, text, _ = self.compare(["a.step", "b.step"], engine)
        table = text.split("## Detailed report")[0]
        self.assertIn("**2 not compared**", table)
        self.assertRegex(table, r"\| \[`a\.step`\]\(\S+\)" + self.BEFORE + r" \| \*\*Not compared\*\*, the comparison failed \|")
        self.assertRegex(table, r"\| \[`b\.step`\]\(\S+\)" + self.BEFORE + r" \| \*\*Not compared\*\*, ran out of time \|")

    def test_a_policy_counts_added_and_deleted_files(self):
        self.commit({"gone.step": "1", "kept.stl": "kept"})
        self.commit({"kept.stl": "kept", "copy.stl": "kept", "new.stl": "another"})
        for policy, matched in (("", []), ("geometry_modified", []), ("removed", ["gone.step"]),
                                ("added", ["new.stl"]), (" added, removed,\n", ["gone.step", "new.stl"])):
            with self.subTest(policy=policy):
                (self.tmp / "summary").unlink(missing_ok=True)
                self.run_script("*", FAIL_ON=policy)
                files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
                self.assertEqual([f.get("headPath") or f["basePath"] for f in files if f.get("reviewRequired")], matched)
                self.assertEqual({f["state"] for f in files}, {"added", "deleted"})
                self.assertIn(f"failed={'true' if matched else 'false'}\n", self.output.read_text())
                text = (self.tmp / "summary").read_text()
                self.assertEqual(text.count("**Review required.** `fail-on: "), len(matched))
                self.assertEqual("`fail-on` contains `removed`. Deleted: `gone.step`." in text, "gone.step" in matched)
                self.assertEqual("`fail-on` contains `added`. Added: `new.stl`." in text, "new.stl" in matched)

    def test_an_exact_copy_is_no_addition_to_a_policy(self):
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a" * 64 + "\nsize 9\n"
        self.commit({"a.step": "same", "b.step": pointer, "m.step": "1"})
        self.commit({"a.step": "same", "b.step": pointer, "m.step": "2", "copy.step": "same", "pointer-copy.step": pointer})
        # The most files that are inspected for the note do not decide the check.
        self.with_limits("added_copies.py", CANDIDATES="0")
        env = dict(self.pull_request(), FAIL_ON="added")
        self.run_script("*.step", COMPAIR=self.fake("compair", self.DONE), **env)
        self.assertIn("failed=false", self.output.read_text())
        # The comments during the review, and after a run that did not reach its end, say the same.
        self.step("progress.py", env)
        self.assertGreaterEqual(len(self.bodies()), 1)
        for body in self.bodies():
            self.assertNotIn("Policy matched", body)
            self.assertNotIn("Review required", body)
        # Neither does a time limit that is used up.
        self.commit({"a.step": "same"})
        self.commit({"a.step": "same", "copy.step": "same"})
        self.run_script("*.step", "--plan", COMPAIR_TIME_LIMIT="10")
        clock = self.tmp / "compair-started"
        clock.write_text(str(int(clock.read_text()) - 100))
        # The second step of the Action gets the commits that the first one found.
        self.run_script("*.step", FAIL_ON="added", COMPAIR_TIME_LIMIT="10", COMPAIR_PLANNED="true", BASE=self.rev("HEAD~"), HEAD=self.rev("HEAD"))
        self.assertIn("failed=false", self.output.read_text())

    def test_inputs_that_would_switch_the_check_off(self):
        self.commit({"a.stl": "1"})
        self.commit({"a.stl": "2"})
        engine = self.fake("compair", self.DONE)
        for name, value, said in (
            ("FAIL_ON", "geometry_modifed", "fail-on has no category 'geometry_modifed'."),
            ("FAIL_ON", "geometry_modified removed", "fail-on has no category 'geometry_modified removed'."),
            ("FAIL_ON", "removed,\n::warning::x\ny", "fail-on has no category '::warning::x y'."),
            ("COMPAIR_UNIT", "inch", "unit must be mm, cm, m or in. It is 'inch'."),
            ("COMPAIR_THRESHOLD", "0.15mm", "surface-threshold must be a number"),
            ("COMPAIR_THRESHOLD", "0", "surface-threshold must be a number"),
            ("COMPAIR_THRESHOLD", "nan", "surface-threshold must be a number"),
        ):
            with self.subTest(name=name, value=value):
                with self.assertRaises(subprocess.CalledProcessError) as stopped:
                    self.run_script("*", COMPAIR=engine, **{name: value})
                lines = stopped.exception.stderr.splitlines()
                self.assertEqual(len(lines), 1, lines)
                self.assertTrue(lines[0].startswith(f"::error::{said}"), lines)
                self.assertFalse((self.tmp / "summary").exists())
                # The step that says what was not compared leaves the pull request alone.
                self.fake("gh", "")
                subprocess.run(["python3", "-I", Path(__file__).resolve().with_name("progress.py")], cwd=self.root, check=True,
                               env=dict(os.environ, PATH=self.tools(), RUNNER_TEMP=str(self.tmp), COMPAIR_COMMENT_TOKEN="token", **{name: value}))
                self.assertEqual(self.log("gh "), [])

    def test_why_a_file_was_not_compared(self):
        said = {"a.step": "compair: extract a.step: STEP header section missing",
                "b.step": "compair: /home/runner/work/_temp/compair-work/1.1/base/b.step: no part",
                "c.step": "compair: [x](http://example.com) <b>@someone</b>",
                "d.step": "Traceback: something else"}
        engine = 'case "${!#}" in ' + " ".join(f"*{name}) echo '{line}' >&2 ;;" for name, line in said.items()) + " esac; exit 2"
        _, text, states = self.compare(list(said), engine)
        self.assertEqual(states, ["STEP header section missing.", *["the comparison failed"] * 3])
        self.assertIn("**Not compared:** `a.step`. STEP header section missing.\n", text)
        self.assertIn("| **Not compared.** STEP header section missing. |", text)
        for private in ("/home/runner", "example.com", "@someone", "Traceback"):
            self.assertNotIn(private, text)

    def test_why_a_file_from_git_lfs_was_not_compared(self):
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "%s" + "0" * 63 + "\nsize 9\n"
        for store, reason in (
            ('echo "batch response: This repository is over its data quota." >&2; exit 2',
             "Git LFS could not load the old file, because the repository is over its data quota."),
            ('[[ "$(cat)" == *sha256:2* ]] && exit 2; echo "from the store"', "Git LFS could not load the new file."),
            ("cat", "Git LFS gave a pointer instead of the old file."),
        ):
            with self.subTest(reason=reason):
                self.fake("git-lfs", store)
                self.commit({"a.step": pointer % "1"})
                self.commit({"a.step": pointer % "2"})
                self.run_script("*", COMPAIR=self.fake("compair", self.DONE), PATH=self.tools())
                file = json.loads((self.tmp / "compair-report.json").read_text())["files"][0]
                self.assertEqual(file["reason"], reason)

    def test_no_changed_files(self):
        self.commit({"a.step": "1"})
        self.commit({"a.step": "1", "notes.txt": "1"})
        self.run_script("*")
        text = (self.tmp / "summary").read_text()
        self.assertIn("0 files · no CAD files changed", text)
        self.assertIn("Skipped 1 changed file ", text)

    def test_added_copy_inspection_fails_open_on_missing_or_slow_objects(self):
        self.commit({"original.txt": "same", "symlink-base.txt": "original.txt"})
        (self.root / "symlink-base.txt").unlink()
        (self.root / "symlink-base.txt").symlink_to("original.txt")
        self.git("add", "-A")
        self.git("commit", "-qm", "Base with link")
        (self.root / "copy.step").write_text("same")
        (self.root / "link-copy.step").symlink_to("original.txt")
        self.git("add", "-A")
        self.git("commit", "-qm", "Head")
        base = subprocess.check_output(["git", "rev-parse", "HEAD~"], cwd=self.root, text=True).strip()
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.root, text=True).strip()
        old = Path.cwd()
        try:
            os.chdir(self.root)
            candidates = ["copy.step", "link-copy.step"]
            self.assertEqual(existing_copies(base, head, candidates), {"copy.step"})
            self.assertEqual(existing_copies(base, head, candidates, 0), set())
            self.assertEqual(existing_copies("--help", head, candidates), set())
            self.assertEqual(existing_copies("0" * 40, head, candidates), set())
            with patch("added_copies.TREE_LIMIT", 1):
                self.assertEqual(existing_copies(base, head, candidates), set())
            with patch("added_copies.tree", side_effect=subprocess.TimeoutExpired("git", 1)):
                self.assertEqual(existing_copies(base, head, candidates), set())
            self.git("replace", base, head)
            self.assertEqual(existing_copies(base, head, candidates), {"copy.step"})
        finally:
            os.chdir(old)

    def test_added_blob_identity_is_optional_local_evidence(self):
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a" * 64 + "\nsize 8000\n"
        unchanged = {"hidden-original.txt": "same", "pointer.txt": pointer,
                     "modified.txt": "old", "gone.txt": "gone"}
        self.commit(unchanged)
        after = {**unchanged, "modified.txt": "new", "copy.step": "same",
                 "pointer-copy.step": pointer, "modified-copy.step": "new",
                 "deleted-copy.step": "gone", "new1.step": "new duplicate", "new2.step": "new duplicate"}
        del after["gone.txt"]
        self.commit(after)
        self.run_script("*.step", FAIL_ON="geometry_modified")
        report = json.loads((self.tmp / "compair-report.json").read_text())
        files = {f["headPath"]: f for f in report["files"]}
        self.assertEqual(set(files), {name for name in after if name.endswith(".step")})
        self.assertTrue(files["copy.step"]["exactExistingBlob"])
        self.assertEqual([f["state"] for f in files.values()], ["added"] * len(files))
        self.assertTrue(all(f["basePath"] is None for f in files.values()))
        self.assertEqual([f["headPath"] for f in files.values() if f.get("exactExistingBlob")], ["copy.step"])
        summary = (self.tmp / "summary").read_text()
        self.assertEqual(summary.count("exact Git blob match with an unchanged file"), 2)
        for text in (summary, json.dumps(report)):
            self.assertNotIn("hidden-original.txt", text)
        self.assertIn("failed=false", self.output.read_text())
        # Optional inspection is bounded and does not affect the original results or policy.
        (self.tmp / "summary").unlink()
        self.with_limits("added_copies.py", CANDIDATES="0")
        self.run_script("*.step", FAIL_ON="geometry_modified")
        fallback = json.loads((self.tmp / "compair-report.json").read_text())
        files["copy.step"].pop("exactExistingBlob")
        self.assertEqual(fallback["files"], list(files.values()))
        self.assertIn("failed=false", self.output.read_text())
        self.assertNotIn("exact Git blob", (self.tmp / "summary").read_text())

    def test_names_from_a_fork_stay_text(self):
        bad = "\n\n![x](x)<img src=x>`[x](x)`|\n::error::x\n"
        shown = "![x](x)<img src=x> [x](x)"
        names = [f"{bad}{kind}.step" for kind in ("added", "changed", "deleted", "failed", "late")]
        engine = self.fake("compair", f"""case "$*" in
  *failed.step) echo "error in ${{!#}}" >&2; exit 2 ;;
  *late.step) exit 124 ;;
esac
cp "{self.tmp}/hostile.json" "$5" """)
        part = {"category": "metadata_changed", "name": bad, "field": "name", "before": bad, "after": bad}
        (self.tmp / "hostile.json").write_text(json.dumps({"changes": [part]}))
        self.commit({name: f"{i} old\n" * 50 for i, name in enumerate(names) if i != 0})
        self.commit({name: f"{i} old\n" * 50 + "new" for i, name in enumerate(names) if i != 2})
        event = self.event(pull_request={"number": 5}, repository={"visibility": "public"})
        run = self.run_script("*", COMPAIR=engine, GITHUB_EVENT_PATH=event)
        table, details = (self.tmp / "summary").read_text().split("\n## Detailed report\n")
        for text, count in ((table, 8), (details, 4)):
            literal = re.compile(r"`[^`\n]*`")
            self.assertEqual(sum(shown in span for span in literal.findall(text)), count, text)
            rest = literal.sub("", text)
            self.assertNotIn("::", rest)
            self.assertNotIn("![", rest)
            self.assertEqual(rest.count("<img"), rest.count('<img src="https://compair-cad.vercel.app/icon.svg"'))
            links = re.findall(r"\]\(([^) ]*)", rest)
            # One file is late, and the sentence about that has a fixed link.
            guide = "https://github.com/Leo-Zh9/compair/blob/main/docs/github-review.md#give-a-review-more-time"
            self.assertEqual(links.count(guide), int(text is table))
            for target in links:
                if target == guide:
                    continue
                self.assertRegex(target, r"^https://(github\.com/owner/repo/blob|compair-cad\.vercel\.app/compare)/")
            for row in re.findall(r"^\|.*", text, re.M):
                self.assertEqual(len(re.findall(r"(?<!\\)\|", row)), 5, row)
        # GitHub reads commands from the log. It ignores them between these two lines.
        token = re.search(r"^::stop-commands::(\w{32})$", run.stderr, re.M)
        ignored, after = run.stderr[token.end():].split(f"\n::{token[1]}::\n")
        self.assertIn("\n::error::x\n", ignored)
        warning = "::warning::The time limit of 220 seconds was not enough to check everything.\n"
        self.assertEqual(after.count(warning), 1)
        self.assertNotIn("::", run.stderr[:token.start()] + after.replace(warning, "") + run.stdout)

    def test_long_report_stays_within_the_limit_of_github(self):
        engine = self.DONE + '; for ((i = 0; i < 9000; i++)); do echo "| ä $i ' + "ö" * 100 + ' |"; done'
        _, text, _ = self.compare(["a.step"], engine)
        self.assertLess(len(text.encode()), 1 << 20)
        self.assertIn("| File | Change |", text)
        lines = text.splitlines()
        self.assertRegex(lines[-3], r"^\| ä \d+ ö{100} \|$")
        self.assertIn("too long to show here", lines[-1])

    def test_submodule_with_the_name_of_a_model(self):
        for commit in "12":
            self.git("update-index", "--add", "--cacheinfo", f"160000,{commit * 40},a.step")
            self.git("commit", "-qm", "Next")
        self.run_script("*.step", COMPAIR=self.fake("compair", "exit 2"))
        self.assertIn("**Not compared:** `a.step`. Git could not read the old file.", (self.tmp / "summary").read_text())

    def test_time_limit_for_the_whole_review(self):
        engine = 'if [[ "$*" == *b.step ]]; then hang; fi; ' + self.DONE
        seconds, text, states = self.compare(["a.step", "b.step", "c.step"], engine, limit=6)
        self.assertLess(seconds, 9)
        self.assertEqual(states, ["analyzed", self.LATE, "analyzed"])
        self.assertIn("**The time limit of 6 seconds was not enough", text)
        self.assertIn("::warning::The time limit of 6 seconds was not enough", self.stderr)
        self.assertIn("failed=false", self.output.read_text())
        self.assertRegex(self.log("compair ")[0], r"-time-limit [12]\d{3}ms ")
        # A limit that was enough is not mentioned. Without one, a file has only the limit of its own.
        for limit, default, own in (("", {}, r"1[89]\d{4}"), ("", {"COMPAIR_DEFAULT_LIMIT": "0"}, r"16[12]\d{4}"),
                                    (0, {}, r"16[12]\d{4}")):
            _, text, _ = self.compare(["a.step"], self.DONE, limit=limit, **default)
            self.assertNotIn("time limit", text)
            self.assertNotIn("time limit", self.stderr)
            self.assertRegex(self.log("compair ")[0], f"-time-limit {own}ms ")

    # What added.mjs says, by the name of the file. One is damaged, one is not read in full and one result has other types.
    HOLDS = """if [[ $1 != */added.mjs ]]; then echo "{}" > "${!#}"; exit; fi
case "$3" in
  new.step|copy.step) echo '{"dimensionsMm": [120, 80, 40], "parts": 12}' ;;
  new.stl) echo '{"dimensionsMm": [25.4, 0.05, 1e2], "assumedUnit": "in"}' ;;
  damaged.step) echo '{"dimensionsMm": [1, 1, 1]}'; echo "The file is damaged." >&2; exit 1 ;;
  odd.stl) echo '{"dimensionsMm": [1, "1", 1]}' ;;
  slow.stl) hang ;;
esac"""

    def added(self, *names, limit=0, **env):
        """Review a pull request that changes two files, deletes one and adds these. Return the seconds, the files and the summary."""
        kept = {"kept.step": "kept"}
        self.commit({**kept, "a.step": "1", "b.stl": "1", "gone.step": "gone"})
        self.commit({**kept, "a.step": "2", "b.stl": "2", **{name: "kept" if name == "copy.step" else name for name in names}})
        for name in ("log", "summary"):
            (self.tmp / name).unlink(missing_ok=True)
        self.fake("node", self.HOLDS)
        start = time.monotonic()
        self.stderr = self.run_script("*", COMPAIR=self.fake("compair", self.DONE), COMPAIR_TIME_LIMIT=str(limit), PATH=self.tools(), **env).stderr
        seconds = time.monotonic() - start
        for line in self.log("pid "):
            self.assertFalse(running(int(line.split()[1])))
        files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
        return seconds, {f["headPath"] or f["basePath"]: f for f in files}, (self.tmp / "summary").read_text()

    def test_what_an_added_file_holds(self):
        names = ["new.step", "new.stl", "copy.step", "damaged.step", "odd.stl", "cut.step"]
        for policy, failed in (("", "false"), ("removed", "true"), ("added", "true")):
            with self.subTest(policy=policy):
                _, files, text = self.added(*names, FAIL_ON=policy)
                table, details = text.split("## Detailed report")
                same = " (exact Git blob match with an unchanged file)"
                for name, line in (("new.step", " · 120 × 80 × 40 mm · 12 parts"), ("copy.step", " · 120 × 80 × 40 mm · 12 parts" + same),
                                   ("new.stl", " · 25.4 × 0.05 × 100 mm · no unit in the file, read as in"),
                                   ("damaged.step", ""), ("odd.stl", ""), ("cut.step", "")):
                    self.assertRegex(table, rf"\| \[`{re.escape(name)}`\]\(\S+/blob/\S+\) \| Added{re.escape(line)} \|")
                    self.assertIn(f"- Added `{name}`{line}\n", details)
                    self.assertEqual((files[name]["state"], "contents" in files[name]), ("added", " mm" in line))
                self.assertRegex(table, r"\| \[`gone\.step`\]\(\S+\) \| Deleted \|")
                self.assertIn("- Deleted `gone.step`\n", details)
                self.assertEqual(files["new.step"]["contents"], {"dimensionsMm": [120, 80, 40], "parts": 12})
                self.assertEqual([files[name]["state"] for name in ("a.step", "b.stl")], ["analyzed"] * 2)
                self.assertNotIn("not compared**", text)
                self.assertNotIn("The file is damaged", self.stderr)
                self.assertIn(f"failed={failed}\n", self.output.read_text())
                # They wait for every comparison.
                tools = [line for line in (self.tmp / "log").read_text().splitlines() if "review.mjs" in line or "added.mjs" in line or "compair diff" in line]
                self.assertEqual([("added.mjs" in line) for line in tools], [False] * 2 + [True] * len(names))

    def test_added_files_never_need_much_time(self):
        self.with_limits(ADDED_FILES="3", SLOTS="2")
        seconds, files, text = self.added("new.step", "slow.stl")
        self.assertLess(seconds, 12)
        self.assertEqual([("contents" in files[name]) for name in ("new.step", "slow.stl")], [True, False])
        self.assertRegex(text, r"\| \[`slow\.stl`\]\(\S+\) \| Added \|")
        self.assertNotIn("time limit", text + self.stderr)
        self.assertIn("failed=false", self.output.read_text())
        # When the limit of the review leaves nothing, nobody looks at them, and an exact copy is still found.
        _, files, text = self.added("new.step", "copy.step", limit=5)
        self.assertEqual([line for line in self.log("node ") if "added.mjs" in line], [])
        self.assertEqual({f["state"] for f in files.values()}, {"analyzed", "added", "deleted"})
        self.assertIn("- Added `new.step`\n", text)
        self.assertIn("- Added `copy.step` (exact Git blob match with an unchanged file)\n", text)
        self.assertNotIn("time limit", text + self.stderr)

    def test_added_files_in_git_lfs(self):
        pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "%s" * 64 + "\nsize %s\n"
        self.fake("git-lfs", 'echo "loaded $(grep size)" >> "$log"; echo solid')
        self.fake("node", """echo '{"dimensionsMm": [1, 2, 3]}'""")
        self.commit({"notes.txt": "1"})
        self.commit({f"{n}.stl": pointer % (*str(n) * 64, size) for n, size in enumerate((90_000_000, 60_000_000, 30_000_000))})
        self.run_script("*", PATH=self.tools())
        files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
        self.assertEqual([("contents" in f) for f in files], [False, True, True])
        self.assertEqual(sorted(self.log("loaded ")), ["loaded size 30000000", "loaded size 60000000"])

    def test_prints_never_cost_a_comparison(self):
        """A Git LFS store that hangs makes every print check hang. The files are compared all the same."""
        names = ["a.step", "b.step", "c.step"]
        self.with_limits(STEP_LIMIT="2")
        for step, engine, reason in (("prints", "hang", "ran out of time"), ("prints", "exit 2", "it failed"),
                                     ("reprint", "hang", "ran out of time"), ("reprint", "exit 2", "it failed")):
            engine = f'if [[ $1 == {step} ]]; then {engine}; fi; ' + self.DONE
            for policy in ("", "removed"):
                _, text, states = self.compare(names, engine, STL_DIR="prints", FAIL_ON=policy)
                self.assertEqual(states, ["analyzed"] * 3)
                self.assertEqual(text.count(f"**Print check not finished.** Reason: {reason}."), 1)
                self.assertIn(f"\n**Not known which prints changed.** The print check was not finished for `a.step` ({reason}), `b.step` ({reason}), `c.step` ({reason}).\n",
                              text.split("## Detailed report")[0])
                self.assertIn("failed=false", self.output.read_text())
                self.assertEqual([line.split()[1] for line in self.log("compair ")], ["diff"] * 3 + ["prints"] + ["reprint"] * (step == "reprint"))

    def test_prints_are_only_mentioned_when_they_were_checked(self):
        self.fake("node", 'echo "{}" > "${!#}"')
        for name, mentioned in (("a.step", True), ("a.STP", True), ("a.stl", False)):
            _, text, _ = self.compare([name], self.DONE, STL_DIR="prints", PATH=f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}")
            self.assertEqual("See print checks below" in text, mentioned, name)

    def test_two_step_files_produce_one_combined_print_check(self):
        engine = """case $1 in
  prints) mkdir "$5" ;;
  diff) echo '{"changes": []}' > "$5" ;;
  reprint)
    [[ $4 == -steps ]] || exit 2
    python3 -c 'import json, sys; steps = json.load(open(sys.argv[1])); print("## Reprint list: a -> b\\n"); print(" | ".join(s["name"] for s in steps))' "$5"
    ;;
esac"""
        _, text, states = self.compare(["a.step", "b.step"], engine, STL_DIR="prints")
        self.assertEqual(states, ["analyzed", "analyzed"])
        self.assertEqual(text.count("## Reprint list:"), 1)
        self.assertIn("a.step | b.step", text)
        self.assertEqual([line.split()[1] for line in self.log("compair ")], ["diff", "diff", "prints", "reprint"])
        # Partial failure: b.step fails, so a.step is compared and b.step is disclosed in the manifest.
        engine_partial = """case $1 in
  prints) mkdir "$5" ;;
  diff) if [[ "$*" == *b.step ]]; then exit 2; fi; echo '{"changes": []}' > "$5" ;;
  reprint)
    [[ $4 == -steps ]] || exit 2
    python3 -c 'import json, sys; steps = json.load(open(sys.argv[1])); print("## Reprint list: a -> b\\n"); [print("MISSING:" + s["name"] + ":" + s["reason"]) for s in steps if "reason" in s]' "$5"
    ;;
esac"""
        _, text, states = self.compare(["a.step", "b.step"], engine_partial, STL_DIR="prints")
        self.assertEqual(states, ["analyzed", "the comparison failed"])
        self.assertEqual(text.count("## Reprint list:"), 1)
        self.assertIn("MISSING:b.step:the comparison failed", text)

    def test_partial_print_check_preserves_print_check_field(self):
        real_git = shutil.which("git")
        marker = self.tmp / "prints-started"
        # Let compair diff read both files normally, then fail git cat-file for b.step during check_prints.
        self.fake("git", f"""if [[ -e "{marker}" && "$1" == cat-file && "$2" == blob && "$3" == *:b.step ]]; then exit 2; fi
exec "{real_git}" "$@" """)
        engine = f"""case $1 in
  prints) touch "{marker}"; mkdir "$5" ;;
  diff) echo '{{"changes": []}}' > "$5" ;;
  reprint)
    [[ $4 == -steps && $6 == -incomplete-output ]] || exit 2
    python3 -c 'import json, sys; steps = json.load(open(sys.argv[1])); print("## Reprint list: a -> b\\n"); [print("MISSING:" + s["name"] + ":" + s["reason"]) for s in steps if "reason" in s]' "$5"
    ;;
esac"""
        _, text, states = self.compare(["a.step", "b.step"], engine, STL_DIR="prints", PATH=self.tools())
        self.assertEqual(states, ["analyzed", "analyzed"])
        files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
        self.assertEqual([f.get("printCheck") for f in files], [None, "could not load the STEP file"])
        self.assertIn("**Not known which prints changed.** The print check was not finished for `b.step` (could not load the STEP file).",
                      text.split("## Detailed report")[0])
        self.assertIn("MISSING:b.step:could not load the STEP file", text)

    def test_unfinished_part_does_not_fail_the_check(self):
        engine = """last=${!#}; echo "$1 finished ${last##*/}"
if [[ $1 == diff ]]; then echo '{"changes": [{"category": "geometry_inconclusive", "evidence": {"timed_out": true}}]}' > "$5"; elif [[ $1 == reprint ]]; then grep timed_out "$3"; fi"""
        _, text, states = self.compare(["a.step"], engine, STL_DIR="prints")
        self.assertEqual(states, ["analyzed"])
        self.assertRegex(text, 'reprint finished a.step\n.*timed_out')
        self.assertIn("**1 inconclusive**", text)
        self.assertIn("failed=false", self.output.read_text())

    def test_limit_that_is_not_a_number(self):
        for text in "12":
            self.commit({"a.step": text})
        for limit in ("90s", "2.5", "090", "00", "-5", "abc", " 60", "   ", "9999999"):
            for planned, name, given in (("false", "COMPAIR_TIME_LIMIT", {"COMPAIR_TIME_LIMIT": limit}),
                                         ("true", "COMPAIR_TIME_LIMIT", {"COMPAIR_TIME_LIMIT": limit, "TIME_LIMIT": ""}),
                                         ("true", "time-limit", {"COMPAIR_TIME_LIMIT": "60", "TIME_LIMIT": limit})):
                with self.subTest(limit=limit, planned=planned, name=name):
                    with self.assertRaises(subprocess.CalledProcessError) as stopped:
                        self.run_script("*.step", COMPAIR=self.fake("compair", self.DONE), COMPAIR_PLANNED=planned, **given)
                    self.assertIn(f"::error::{name} must be a whole number of seconds", stopped.exception.stderr)
                    self.assertEqual((self.output.read_text(), (self.tmp / "summary").exists()), ("", False))
        # A value of several lines stays on the one line of the error.
        for given in ({"TIME_LIMIT": "60\n::warning::second line"}, {"COMPAIR_TIME_LIMIT": "60\r\n::warning::second line", "TIME_LIMIT": ""}):
            with self.subTest(**given):
                with self.assertRaises(subprocess.CalledProcessError) as stopped:
                    self.run_script("*.step", COMPAIR=self.fake("compair", self.DONE), COMPAIR_PLANNED="false", **given)
                said = stopped.exception.stderr.splitlines()
                self.assertEqual([line[:2] for line in said].count("::"), 1, said)
                self.assertRegex(said[0], r"^::error::\S+ must be a whole number .* It is '60 +::warning::second line'\.$")

    def test_the_input_comes_before_the_variable(self):
        for text in "12":
            self.commit({"a.step": text})
        engine = self.fake("compair", self.DONE)
        # The Action gives an empty text when the input is not set. The engine gets nine tenths of the time that is
        # left, so each limit has a range that no slow machine leaves and that no other limit reaches.
        for given, limit, below in ((dict(TIME_LIMIT="", COMPAIR_TIME_LIMIT="900"), 900, 600), (dict(TIME_LIMIT="600", COMPAIR_TIME_LIMIT="900"), 600, 220),
                                    (dict(TIME_LIMIT="0", COMPAIR_TIME_LIMIT="900"), 1800, 900),
                                    (dict(TIME_LIMIT="600"), 600, 220), (dict(TIME_LIMIT=""), 220, 0)):
            with self.subTest(**given):
                (self.tmp / "log").unlink(missing_ok=True)
                self.run_script("*.step", COMPAIR=engine, COMPAIR_PLANNED="false", **given)
                given_to_engine = int(re.search(r"-time-limit (\d+)ms ", self.log("compair ")[0])[1])
                self.assertGreater(given_to_engine, below * 900)
                self.assertLessEqual(given_to_engine, limit * 900)
        # Both steps that read it get it.
        action = (Path(__file__).resolve().parents[3] / "action.yml").read_text()
        steps = [step for step in action.split("\n    - ") if "/report.sh" in step]
        self.assertEqual([step.count("TIME_LIMIT: ${{ inputs.time-limit }}") for step in steps], [1, 1])
        self.assertIn("inputs.time-limit || env.COMPAIR_TIME_LIMIT }}", action)
        self.assertIn("/compair-report.json", action)
        self.assertIn("name: compair-cad-review-", action)

    def test_setup_takes_from_the_same_time(self):
        for text in "12":
            self.commit({"a.step": text})
        engine = self.fake("compair", self.DONE)
        for seconds, state in ((0, "analyzed"), (230, "comparison_failed")):
            self.run_script("*.step", "--plan")
            clock = self.tmp / "compair-started"
            clock.write_text(str(int(clock.read_text()) - seconds))
            self.run_script("*.step", COMPAIR=engine, COMPAIR_PLANNED="true")
            file = json.loads((self.tmp / "compair-report.json").read_text())["files"][0]
            self.assertEqual((file["state"], file.get("reason")), (state, self.LATE if seconds else None))
        self.assertEqual(len(self.log("compair")), 1)

    def test_reader_installation(self):
        path = f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}"
        self.with_limits(OTHER_LIMIT="2")
        for npm, node, names, installed, want in (
            ("", 'echo "{}" > "${!#}"', ["a.stl", "b.stl"], 1, "analyzed"),
            ("exit 1", "", ["a.stl", "b.stl"], 1, "The tools that read this format could not be installed."),
            ("exit 65", "", ["a.stl"], 1, "The tools that read this format could not be installed."),
            ("hang", "", ["a.stl", "b.stl"], 1, self.LATE),
            # A tool that breaks can end with the number that stands for a policy that matched.
            ("", "exit 1", ["a.stl"], 1, "the comparison failed"),
        ):
            with self.subTest(npm=npm):
                self.fake("npm", npm)
                self.fake("node", node)
                _, _, states = self.compare(names, "", GITHUB_ACTION_PATH="x", PATH=path)
                self.assertEqual((states, len(self.log("npm "))), ([want] * len(names), installed))

    def test_file_outside_the_supported_formats(self):
        path = f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}"
        self.fake("node", """case "$*" in
  *.xacro*) echo "Expand Xacro."; exit 65 ;;
  *broken*) echo "half a report"; exit 2 ;;
  *) echo "{}" > "${!#}" ;;
esac""")
        for names, policy, failed in (
            (["a.xacro", "b.stl"], "", "false"),
            (["a.xacro"], " ,\t\n", "false"),
            (["a.xacro", "b.stl"], "removed", "true"),
            (["a.xacro", "broken.stl"], "", "false"),
            (["a.xacro", "broken.stl"], "removed", "true"),
        ):
            with self.subTest(names=names, policy=policy):
                _, text, _ = self.compare(names, "", PATH=path, FAIL_ON=policy)
                self.assertIn(f"failed={failed}\n", self.output.read_text())
                file = json.loads((self.tmp / "compair-report.json").read_text())["files"][0]
                self.assertEqual(file, {"fileStatus": "M", "basePath": "a.xacro", "headPath": "a.xacro",
                                        "state": "unsupported", "reason": "Expand Xacro."})
                table, details = text.split("## Detailed report")
                self.assertRegex(table, r"\| \[`a\.xacro`\]\(\S+\)" + self.BEFORE + r" \| \*\*Not compared\.\*\* Expand Xacro\. \|")
                self.assertEqual(details.count("Expand Xacro."), 1)
                self.assertIn("**Not compared:** `a.xacro`. Expand Xacro.\n", details)

    WORKFLOW = ".github/workflows/cad review.yml"

    def set_up(self, history, engine="", paths="*.step *.stl *.sldprt", change=None, comment="standard", gh=None, given=None, **env):
        """Commit the history, then a pull request with the workflow. Return the summary, the comment and the outputs."""
        for files in history:
            self.commit(files)
        base = self.rev("HEAD")
        self.commit({**history[-1], self.WORKFLOW: "on: pull_request", **(change or {})})
        event = self.event(pull_request={"number": 5, "base": {"sha": base}}, repository={"visibility": "public"})
        path = f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}"
        env = dict(BASE=given or base, PATH=path, GITHUB_EVENT_PATH=event, COMPAIR=self.fake("compair", engine or self.HOLE), COMPAIR_TIME_LIMIT="12",
                   GITHUB_WORKFLOW_REF=f"owner/repo/{self.WORKFLOW}@refs/pull/5/merge") | env
        (self.tmp / "summary").unlink(missing_ok=True)
        # Two steps, as in action.yml. The second one gets the commits from the first.
        self.run_script(paths, "--plan", **env)
        plan = dict(line.split("=") for line in self.output.read_text().splitlines())
        self.assertEqual((plan["base"], plan["head"]), (self.rev(given or base), self.rev("HEAD")))
        self.run_script("", **{**env, "BASE": plan["base"], "HEAD": plan["head"], "COMPAIR_PLANNED": "true"})
        out = plan | dict(line.split("=") for line in self.output.read_text().splitlines())
        self.fake("gh", """case "$2" in
  */pulls/*) echo "$REPORT_HEAD" ;;
  */comments) echo "$EXISTING" ;;
  -X) echo "$3" > "$RUNNER_TEMP/method"; echo "${6#body=}" > "$RUNNER_TEMP/comment" ;;
esac""")
        for name in ("method", "comment"):
            (self.tmp / name).unlink(missing_ok=True)
        subprocess.run(["bash", Path(__file__).resolve().with_name("comment.sh")], check=True, env=dict(
            os.environ, PATH=path, RUNNER_TEMP=str(self.tmp), COMMENT_DETAIL=comment, REPO="owner/repo", PR="5", GITHUB_RUN_ID="7",
            GITHUB_SERVER_URL="https://github.com", REPO_VISIBILITY="public", REPORT_HEAD=plan["head"], EXISTING=gh or "",
            CHANGED_FILES=out["changed-files"], REPORT_FAILED=out["failed"], STL_DIR=env.get("STL_DIR", "")))
        posted = self.tmp / "comment"
        return (self.tmp / "summary").read_text(), posted.read_text() if posted.exists() else None, out

    def rev(self, name):
        return subprocess.check_output(["git", "rev-parse", name], cwd=self.root, text=True).strip()

    def test_setup_pull_request(self):
        part = "CAD files/![x](y) <b>|`plate.step"
        first = {part: "1", "b.step": "1", "print.stl": "1", "old.sldprt": "1", "x.F3D": "1", "notes.md": "1", "arm.xml": "<mujoco/>", "package.xml": "<package/>"}
        edited = {**first, part: "2"}
        summary, comment, out = self.set_up([first, edited, {**edited, "notes.md": "2"}], paths="*", FAIL_ON="geometry_modified", STL_DIR="prints")
        example = self.rev("HEAD~2")
        for text in (summary, comment):
            self.assertIn(f"**{NAME}** · the review of CAD files is set up\n", text)
            self.assertIn("\n4 files here can be reviewed: 2 STEP, 1 STL, 1 XML. A pull request that changes one of them gets a review.\n", text)
            self.assertIn("\n2 CAD files cannot be read: 1 F3D, 1 SLDPRT. Export such files as STEP, STL or DXF to have them reviewed.\n", text)
            answer, review = text.split("\n**Example, not a change in this pull request.** ")
            self.assertIn(f"This is the review of [`{example[:8]}`](https://github.com/owner/repo/commit/{example}), an earlier commit", review)
            quoted = [line for line in review.split("## Detailed")[0].splitlines()[1:] if line]
            self.assertTrue(all(line.startswith(">") for line in quoted))
            self.assertIn(f"/blob/{example}/", review)
            self.assertIn("`plate` new 8 mm hole", review)
            self.assertIn("`![x](y) <b>\\| plate.step`", review)
            # Nothing says that this pull request changed a file, or links the example to it.
            self.assertNotIn("change", answer.replace("that changes one", ""))
            self.assertNotIn("preview=1", text)
            self.assertNotIn("print checks", text)
            self.assertNotIn("Skipped", text)
        self.assertTrue(comment.startswith("<!-- compair-revision-report -->\n"))
        self.assertEqual(comment.count("<!--"), 2)  # the marker and the run, none from a file name
        self.assertIn("## Detailed report of the example\n", summary)
        self.assertEqual((self.tmp / "method").read_text(), "POST\n")
        self.assertEqual((out["changed-files"], out["failed"], out["exact"], out["reader"]), ("0", "false", "true", "false"))
        report = json.loads((self.tmp / "compair-report.json").read_text())
        self.assertEqual((report["files"], report["baseCommit"], report["headCommit"]), ([], out["base"], out["head"]))
        self.assertEqual([line for line in self.log("compair") if " reprint " in line], [])
        self.assertIn("-fail-on  ", self.log("compair")[0])
        # A brief comment has a brief example.
        _, comment, _ = self.set_up([first, edited], comment="brief")
        self.assertIn("> <img", comment)
        self.assertNotIn("| File |", comment)

    def test_setup_counts_each_file_once(self):
        part = {"a.step": "1", "hull.3dm": "1", "case.FCStd": "1", "plan.dwg": "1", "old.sldprt": "1"}
        for text in self.set_up([part], paths="*")[:2]:
            self.assertIn("\n4 files here can be reviewed: 1 3DM, 1 DWG, 1 FCSTD, 1 STEP. ", text)
            self.assertIn("\n1 CAD file cannot be read: 1 SLDPRT. ", text)
        here = Path(__file__).parent
        readable = re.search(r'^FORMATS="(.*)"$', (here / "report.sh").read_text(), re.M)[1].split()
        others = re.search(r'^OTHER = \("(.*?)"\)', (here / "setup.py").read_text(), re.M | re.S)[1].split()
        self.assertEqual(set(readable) & set(others), set())

    def test_no_policy_applies_to_the_example(self):
        self.fake("node", """echo '{"changes": [{"category": "removed", "name": "lid"}]}' > "${!#}"; [[ -z "$FAIL_ON" ]]""")
        for text in self.set_up([{"a.stl": "1"}, {"a.stl": "2"}], FAIL_ON="removed")[:2]:
            self.assertIn("**Example", text)
            self.assertIn("`lid` · removed", text)

    def test_the_first_comment_does_not_wait_for_a_large_example(self):
        # Whatever the limit of the review is.
        for limit in ("3300", "0", ""):
            self.set_up([{"a.step": "1"}, {"a.step": "2"}], COMPAIR_TIME_LIMIT=limit)
            self.assertRegex(self.log("compair diff")[-1], r"-time-limit 3[456]\d{3}ms ")

    def test_setup_without_an_example(self):
        plain = {"a.step": "1", "b.step": "1"}
        for title, history, engine in (
            ("never modified", [plain], ""),
            ("only other files modified", [{**plain, "n.md": "1"}, {**plain, "n.md": "2"}], ""),
            ("error", [plain, {**plain, "a.step": "2"}], "exit 2"),
            ("crash", [plain, {**plain, "a.step": "2"}], "exit 1"),
            ("no report", [plain, {**plain, "a.step": "2"}], "echo hello"),
            ("out of time", [plain, {**plain, "a.step": "2"}], "hang"),
            ("part out of time", [plain, {**plain, "a.step": "2"}], """echo hello
echo '{"changes": [{"category": "geometry_inconclusive", "name": "a", "evidence": {"timed_out": true}}]}' > "$5" """),
            ("cannot be shown", [plain, {**plain, "a.step": "2"}], """echo hello; echo '{"changes": [{}]}' > "$5" """),
        ):
            with self.subTest(title):
                summary, comment, out = self.set_up(history, engine, paths="*")
                for text in (summary, comment):
                    self.assertIn("2 files here can be reviewed: 2 STEP. ", text)
                    for word in ("Example", "example", "cannot", "Detailed", "a.step", "hello"):
                        self.assertNotIn(word, text)
                self.assertEqual((out["changed-files"], out["failed"]), ("0", "false"))

    def test_setup_example_from_a_large_commit(self):
        names = [f"{i}.step" for i in range(5)]
        engine = 'if [[ "$*" == *1.step ]]; then exit 2; fi; ' + self.HOLE
        summary, comment, _ = self.set_up([{n: "1" for n in names}, {n: "2" for n in names}], engine)
        for text in (summary, comment):
            self.assertIn("It shows 3 of its 5 files. 1 could not be compared.", text)
            for name in ("0.step", "2.step", "3.step"):
                self.assertIn(f"[`{name}`]", text)
            for name in ("1.step", "4.step"):
                self.assertNotIn(name, text)

    def test_setup_example_shows_a_change_if_there_is_one(self):
        # In the file, "same" means that the comparison finds nothing, "name" a new name only.
        engine = """new=$(cat "${11}"); echo "engine report from $(cat "${10}") to $new"; case "$new" in
  same*) echo '{}' > "$5" ;;
  name*) echo '{"changes": [{"category": "metadata_changed", "name": "plate", "field": "name", "before": "a", "after": "b"}]}' > "$5" ;;
  fails*) exit 2 ;;
  late*) echo '{"changes": [{"category": "removed", "name": "lid"}, {"category": "geometry_inconclusive", "name": "rib", "evidence": {"timed_out": true}}]}' > "$5" ;;
  *) """ + self.HOLE + """ ;;
esac"""
        names = [f"{i}.step" for i in range(6)]
        def commits(*states):
            """Commits that each put another state into every file, or into some."""
            files, history = dict.fromkeys(names, "first"), []
            for n, state in enumerate([None, *states]):
                files = files | {name: f"{text} {n}" for name, text in (state if isinstance(state, dict) else dict.fromkeys(names, state)).items()} if state else files
                history.append(files)
            return history
        for title, states, chosen, shown, word in (
            ("a file further back in the commit", ["hole", dict.fromkeys(names[:5], "same") | {"5.step": "hole"}], 0, ["5.step"], "new 8 mm hole"),
            ("an earlier commit", ["hole", "same", "fails", "name"], 3, names[:3], "new 8 mm hole"),
            ("a part that ran out of time", ["hole", dict.fromkeys(names[:2], "same") | {"2.step": "late"}], 1, names[:3], "new 8 mm hole"),
            ("only new names", ["same", "name", "same"], 1, names[:3], "`plate` renamed"),
            ("nothing anywhere", ["same", "same"], 0, names[:3], "No changes detected"),
            ("too far back", ["hole", "same", "same", "same", "same", "same"], 0, names[:3], "No changes detected"),
        ):
            with self.subTest(title):
                self.git("checkout", "-q", "--orphan", title.replace(" ", "-"))  # without the commits of the case before
                history = commits(*states)
                summary, comment, _ = self.set_up(history, engine)
                n = len(states) - chosen
                for name in shown:
                    self.assertIn(f"engine report from {history[n - 1][name]} to {history[n][name]}\n", summary)
                for text in (summary, comment):
                    self.assertIn(f"This is the review of [`{self.rev(f'HEAD~{chosen + 1}')[:8]}`]", text)
                    self.assertIn(word, text)
                    for name in shown:
                        self.assertIn(f"[`{name}`]", text)
        # A commit that takes long is not followed by another one, and one large file is better than none.
        self.with_limits(EXAMPLE_FILE="2", EXAMPLE_FILES="0")
        for work, texts in (("sleep 3", "new 8 mm hole"), ("hang", None)):
            _, comment, _ = self.set_up([{"a.step": "1"}, {"a.step": "2"}, {"a.step": "3"}], f"{work}; " + self.HOLE, COMPAIR_TIME_LIMIT="9")
            self.assertEqual("**Example" in comment, bool(texts))
            self.assertIn(texts or "1 file here can be reviewed", comment)
            self.assertEqual({line.split()[-3] for line in self.log("compair diff")[-2:]}, {f"{self.rev('HEAD~2')},{self.rev('HEAD~')}"})

    def test_setup_example_does_not_wait_for_many_slow_files(self):
        self.with_limits(EXAMPLE_FILES="3")
        names = [f"{i}.step" for i in range(8)]
        _, comment, _ = self.set_up([{n: "1" for n in names}, {n: "2" for n in names}], """sleep 1; echo '{}' > "$5" """)
        self.assertRegex(comment, r"It shows [1-3] of its 8 files\.")
        self.assertLess(len(self.log("compair diff")), 6)

    def test_setup_example_from_git_lfs(self):
        def pointer(name, n, size):
            return f"version https://git-lfs.github.com/spec/v1\noid sha256:{hashlib.sha256(f'{name} {n}'.encode()).hexdigest()}\nsize {size}\n"
        large = {f"{i}.step": 30_000_000 for i in range(4)}
        for sizes, tried in (
            (large, ["0.step"]),
            # The size is that of the file, and not that of the pointer.
            (large | {"8.step": 19_000_000, "9.step": 1_000_000}, ["9.step", "8.step"]),
            ({"0.step": 60_000_000}, []),
        ):
            with self.subTest(sizes=sizes):
                self.git("checkout", "-q", "--orphan", f"{len(sizes)}-files")
                self.fake("git-lfs", 'echo "loaded $(grep oid | cut -d: -f2)" >> "$log"; echo solid')
                (self.tmp / "log").unlink(missing_ok=True)
                summary, _, _ = self.set_up([{name: pointer(name, n, size) for name, size in sizes.items()} for n in range(4)],
                                            """echo '{}' > "$5" """)
                # The version between two commits is loaded once.
                self.assertEqual([line.rpartition("/")[2] for line in self.log("compair diff")][:len(tried)], tried)
                owner = {hashlib.sha256(f"{name} {n}".encode()).hexdigest(): name for name in sizes for n in range(4)}
                loaded = {line.split()[1] for line in self.log("loaded ")}
                self.assertEqual(bool(loaded), bool(tried))
                self.assertLessEqual(sum(sizes[owner[oid]] for oid in loaded), 100_000_000)
                self.assertEqual("**Example" in summary, bool(tried))

    def test_setup_in_a_partial_clone(self):
        texts = {f"{i}.txt": "%s" for i in range(30)}
        history = [{name: text.replace("%s", f"{name} {n}") for name, text in (texts | {"a.step": "%s", "b.step": "%s"}).items()} for n in range(3)]
        for files in history:
            self.commit(files)
        self.commit(history[-1] | {self.WORKFLOW: "on: pull_request"})
        self.git("config", "uploadpack.allowFilter", "true")
        self.root = self.tmp / "clone"
        subprocess.run(["git", "clone", "-q", "--no-checkout", "--filter=blob:none", f"file://{self.tmp / 'repo'}", self.root], check=True)
        event = self.event(pull_request={"number": 5, "base": {"sha": self.rev("HEAD~")}}, repository={"visibility": "public"})
        env = dict(GITHUB_EVENT_PATH=event, BASE=self.rev("HEAD~"), GITHUB_WORKFLOW_REF=f"owner/repo/{self.WORKFLOW}@refs/pull/5/merge")
        def missing():
            return subprocess.check_output(["git", "rev-list", "--objects", "--all", "--missing=print"], cwd=self.root, text=True).count("?")
        before = missing()
        self.assertGreater(before, 90)
        self.run_script("*.step", "--plan", **env)
        self.assertEqual([e["count"] for e in json.loads((self.tmp / "compair-setup.json").read_text())["examples"]], [2, 2])
        self.assertLessEqual(before - missing(), 6)
        # A store that does not answer costs the order of the files, and nothing else.
        self.with_limits("setup.py", SECONDS="5")
        self.fake("git", f'if [[ "$*" == "cat-file --batch-check" ]]; then exec sleep 300; fi; exec {shutil.which("git")} "$@"')
        begin = time.monotonic()
        self.run_script("*.step", "--plan", PATH=self.tools(), **env)
        self.assertLess(time.monotonic() - begin, 15)
        self.assertEqual((self.tmp / "compair-files").read_text(), "M\0a.step\0M\0b.step\0" * 2)

    def test_setup_without_a_readable_file(self):
        for files, paths, want in (
            ({"a.sldprt": "1", "b.txt": "1"}, "*.step", "No file has a format that can be read."),
            ({"a.step": "1", "b.STP": "1"}, "CAD/", "The `paths` input leaves out 2 files that could be read."),
        ):
            summary, comment, out = self.set_up([files], paths=paths)
            for text in (summary, comment):
                self.assertIn(f"\n**Nothing will be reviewed yet.** {want}", text)
                self.assertNotIn("gets a review", text)
                self.assertNotIn("matches no file", text)
            self.assertEqual(out["failed"], "false")

    def test_setup_example_is_the_last_change(self):
        last = {"a.step": "1", "CAD/b.step": "2", "CAD/c.txt": "1"}
        history = [{**last, "CAD/b.step": "1"}, last, {**last, "a.step": "2"}, {**last, "a.step": "2", "CAD/c.txt": "2"}]
        for paths, name, commit in (("*", "a.step", "HEAD~2"), ("CAD/", "CAD/b.step", "HEAD~3")):
            with self.subTest(paths=paths):
                self.set_up(history, paths=paths)
                example = json.loads((self.tmp / "compair-example.json").read_text())
                self.assertEqual([f["headPath"] for f in example["files"]], [name])
                self.assertEqual((example["baseCommit"], example["headCommit"]), (self.rev(commit + "~"), self.rev(commit)))
        # Files that are gone are no example of what will be reviewed.
        summary, comment, out = self.set_up([{"a.step": "1"}, {"a.step": "2"}, {"b.txt": "1"}])
        for text in (summary, comment):
            self.assertIn("**Nothing will be reviewed yet.**", text)
            self.assertNotIn("Example", text)
        self.assertEqual(out["exact"], "false")

    def test_setup_in_a_long_history(self):
        real = shutil.which("git")
        self.fake("git", f'if [[ "$1" == log ]]; then exec sleep 300; fi; exec "{real}" "$@"')
        self.with_limits("setup.py", SECONDS="1")
        start = time.monotonic()
        summary, comment, _ = self.set_up([{"a.step": "1"}, {"a.step": "2"}])
        self.assertLess(time.monotonic() - start, 10)
        for text in (summary, comment):
            self.assertIn("1 file here can be reviewed: 1 STEP.", text)
            self.assertNotIn("Example", text)

    def test_setup_that_fails(self):
        real = shutil.which("git")
        self.fake("git", f'if [[ "$1" == ls-tree ]]; then exit 1; fi; exec "{real}" "$@"')
        summary, comment, out = self.set_up([{"a.step": "1"}, {"a.step": "2"}])
        self.assertIn("no CAD files changed", summary)
        self.assertIsNone(comment)
        self.assertEqual((out["changed-files"], out["failed"]), ("0", "false"))

    def test_edited_workflow(self):
        history = [{"a.step": "1", self.WORKFLOW: "1"}, {"a.step": "2", self.WORKFLOW: "1"}]
        for text in self.set_up(history)[:2]:
            self.assertIn(f"**{NAME}** · the review workflow changed\n", text)
            self.assertNotIn("set up", text)
            self.assertIn("**Example", text)

    def test_setup_with_another_base(self):
        # The workflow is newer than the release that the workflow compares with. This pull request edits something else.
        self.commit({"a.step": "1"})
        release = self.rev("HEAD")
        summary, comment, _ = self.set_up([{"a.step": "1", self.WORKFLOW: "1"}], given=release)
        self.assertIn("no CAD files changed", summary)
        self.assertIsNone(comment)

    def test_setup_gives_way_to_a_review(self):
        before = [{"a.step": "1"}, {"a.step": "2"}]
        summary, comment, out = self.set_up(before, change={"a.step": "3"}, gh="123")
        for text in (summary, comment):
            self.assertIn(f"**{NAME}** · 1 file · 1 change", text)
            self.assertNotIn("set up", text)
        self.assertEqual((self.tmp / "method").read_text(), "PATCH\n")
        self.assertEqual(out["changed-files"], "1")
        # Other pull requests without a file to review stay without a comment, and so does one that removes the workflow.
        for ref in ("owner/repo/.github/workflows/other.yml@refs/pull/5/merge", "org/rules/.github/workflows/cad review.yml@refs/heads/main", ""):
            with self.subTest(ref=ref):
                self.commit({"a.step": "1"})
                base = self.rev("HEAD")
                self.commit({"a.step": "1", self.WORKFLOW: "1"})
                event = self.event(pull_request={"number": 5, "base": {"sha": base}})
                self.run_script("*.step", BASE=base, GITHUB_EVENT_PATH=event, GITHUB_WORKFLOW_REF=ref)
                self.assertEqual((self.tmp / "compair-setup.json").read_text(), "")
                self.assertIn("no CAD files changed", (self.tmp / "summary").read_text())
        base = self.rev("HEAD")
        self.commit({"a.step": "1"})
        event = self.event(pull_request={"number": 5, "base": {"sha": base}})
        self.run_script("*.step", BASE=base, GITHUB_EVENT_PATH=event, GITHUB_WORKFLOW_REF=f"owner/repo/{self.WORKFLOW}@refs/pull/5/merge")
        self.assertEqual((self.tmp / "compair-setup.json").read_text(), "")

    def test_no_module_from_the_repository_with_a_python_path(self):
        self.commit({"a.step": "1"})
        base = self.rev("HEAD")
        used = self.tmp / "used"
        trap = f"open({str(used)!r}, 'a').write(__name__)\nraise SystemExit(1)"
        modules = ("json", "re", "os", "pathlib", "collections", "decimal", "urllib", "subprocess", "threading", "sitecustomize")
        self.commit({"a.step": "2", **{f"{name}.py": trap for name in modules}})
        # The geometry tool is a Python program too. It has to start without the path.
        engine = 'env | grep ^PYTHON >> "$log"; ' + self.HOLE
        env = dict(PYTHONPATH=str(self.root), PYTHONHOME="", PYTHONSTARTUP="json.py", COMPAIR=self.fake("compair", engine), COMPAIR_PLANNED="false")
        self.run_script("*.step", BASE=base, **env)
        self.assertIn("`plate` new 8 mm hole", (self.tmp / "summary").read_text())
        self.assertEqual(self.log("PYTHON"), [])
        self.fake("gh", """case "$2" in */pulls/*) echo abc ;; */comments) ;; -X) echo "$6" >> "$log" ;; esac""")
        subprocess.run(["bash", Path(__file__).resolve().with_name("comment.sh")], cwd=self.root, check=True, env=dict(
            os.environ, PATH=f"{self.tmp / 'bin'}{os.pathsep}{os.environ['PATH']}", RUNNER_TEMP=str(self.tmp), COMMENT_DETAIL="standard",
            REPO="owner/repo", PR="5", GITHUB_RUN_ID="7", GITHUB_SERVER_URL="https://github.com", REPORT_HEAD="abc", CHANGED_FILES="1",
            REPORT_FAILED="false", PYTHONPATH=str(self.root)))
        self.assertIn("`plate` new 8 mm hole", (self.tmp / "log").read_text())
        self.assertFalse(used.exists())

    def test_lfs_address_does_not_come_from_the_pull_request(self):
        engine = self.DONE
        self.fake("git-lfs", 'echo "address $(git config --get lfs.url) $(git config --get test.kept)" >> "$log"; echo solid')
        theirs = '[lfs]\n\turl = https://other.example/theirs\n[remote "origin"]\n\tlfsurl = https://other.example/theirs\n'
        own, remote = '[lfs]\n\turl = https://lfs.example/own\n', '[remote "origin"]\n\tlfsurl = https://lfs.example/remote\n'
        self.git("remote", "add", "origin", "x")
        for title, config, address, settings, event, want in (
            ("GitHub", None, "https://github.com/owner/repo", {}, True, "https://github.com/owner/repo.git/info/lfs"),
            ("full address", None, "https://github.com/owner/repo.git", {}, True, "https://github.com/owner/repo.git/info/lfs"),
            ("SSH", None, "git@github.com:owner/repo.git", {}, True, "git@github.com:owner/repo.git"),
            ("target branch", own, "https://github.com/owner/repo", {}, True, "https://lfs.example/own"),
            ("remote on the target branch", remote, "https://github.com/owner/repo", {}, True, "https://lfs.example/remote"),
            ("Git's configuration", own, "https://github.com/owner/repo", {"lfs.url": "https://set.example/x"}, True, "https://set.example/x"),
            ("remote in Git's configuration", None, "x", {"remote.origin.lfsurl": "https://set.example/y"}, True, "https://set.example/y"),
            ("no pull request", own, "https://github.com/owner/repo", {}, False, ""),
        ):
            with self.subTest(title):
                self.git("remote", "set-url", "origin", address)
                self.commit({"a.step": title})
                start = self.rev("HEAD")
                # The branch started before the target branch got its settings.
                self.commit({"a.step": title, "b.txt": "1", **({".lfsconfig": config} if config else {})})
                target = self.rev("HEAD")
                self.git("checkout", "-q", start)
                self.commit({"a.step": "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 6\n", ".lfsconfig": theirs})
                for name, value in settings.items():
                    self.git("config", name, value)
                path = self.event(pull_request={"number": 5, "base": {"sha": target}}) if event else ""
                self.fake("compair", engine)
                (self.tmp / "log").write_text("")
                self.run_script("*.step", BASE=target, COMPAIR=str(self.tmp / "bin/compair"), GITHUB_EVENT_PATH=path, PATH=self.tools(),
                                GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="test.kept", GIT_CONFIG_VALUE_0="kept")
                self.assertEqual(self.log("address"), [f"address {want} kept"])
                for name in settings:
                    self.git("config", "--unset", name)

    def test_interrupt_ends_the_comparison(self):
        for text in "12":
            self.commit({"a.step": text, "b.step": text * 9})
        for sent in (signal.SIGINT, signal.SIGTERM):
            engine = self.fake("compair", 'if [[ "$*" == *b.step ]]; then hang; fi; ' + self.DONE)
            (self.tmp / "log").write_text("")
            env = dict(os.environ, RUNNER_TEMP=str(self.tmp), GITHUB_EVENT_PATH="", BASE="HEAD~", HEAD="HEAD", PATHS="*.step",
                       FAIL_ON="", COMPAIR=engine, GITHUB_RUN_ID="7")
            script = Path(__file__).resolve().with_name("report.sh")
            run = subprocess.Popen(["bash", script], cwd=self.root, env=env)
            for _ in range(200):
                if self.log("pid "):
                    break
                time.sleep(0.05)
            run.send_signal(sent)
            self.assertNotEqual(run.wait(5), 0)
            time.sleep(0.5)
            self.assertFalse(running(int(self.log("pid ")[0].split()[1])))
            self.assertFalse((self.tmp / "compair-work").exists())
            # What was finished can still be reported.
            self.assertFalse((self.tmp / "compair-report.json").exists())
            subprocess.run(["python3", "-I", script.with_name("results.py")], cwd=self.root, check=True, env=env | dict(
                GITHUB_REPOSITORY="owner/repo", GITHUB_SERVER_URL="https://github.com", GITHUB_STEP_SUMMARY=str(self.tmp / "summary"),
                GITHUB_OUTPUT=str(self.tmp / "output")))
            files = json.loads((self.tmp / "compair-report.json").read_text())["files"]
            self.assertEqual([(f["state"], f.get("reason")) for f in files], [("analyzed", None), ("not_finished", "the run was stopped")])
            (self.tmp / "compair-report.json").unlink()

    def pull_request(self, lookup=None, write=""):
        """The settings of a run on a pull request, with a comment that gh keeps."""
        event = self.tmp / "event.json"
        event.write_text(json.dumps({"pull_request": {"number": 6}}))
        for name in ("ids", "bodies", "stamp", "written"):
            (self.tmp / name).write_text("")
        self.fake("gh", f"""if [[ $2 == -X ]]; then
  {write}
  echo 1 > "{self.tmp}/ids"; echo $RANDOM > "{self.tmp}/stamp"
  printf '%s %s\\0' "$3" "${{6#body=}}" >> "{self.tmp}/bodies"; echo "1 $(cat "{self.tmp}/stamp")"
else case "$*" in
  *--paginate*) {lookup or f'cat "{self.tmp}/ids"'} ;;
  */pulls/*) git rev-parse HEAD ;;
  *) cat "{self.tmp}/stamp" ;;
esac; fi""")
        return dict(GITHUB_EVENT_PATH=str(event), COMPAIR_COMMENT_TOKEN="secret", PATH=self.tools(), GITHUB_REPOSITORY="owner/repo",
                    GITHUB_SERVER_URL="https://github.com", GITHUB_RUN_ID="7")

    def bodies(self):
        return (self.tmp / "bodies").read_text().split("\0")[:-1]

    def headlines(self):
        return [f"{body.split()[0]} {body.split(f'**{NAME}** · ')[1].splitlines()[0].split(' · ')[0]}" for body in self.bodies()]

    def step(self, name, env):
        """Run a later step of the Action, with the commits that the first one found."""
        commits = {key: self.rev(env.get(key, default)) for key, default in (("BASE", "HEAD~"), ("HEAD", "HEAD"))}
        command = ["python3", "-I", self.scripts / name] if name.endswith(".py") else ["bash", self.scripts / name]
        subprocess.run(command, cwd=self.root, check=True, env=dict(os.environ, RUNNER_TEMP=str(self.tmp)) | env | commits
                       | {"REPORT_HEAD": commits["HEAD"]})

    def test_the_comment_follows_the_review(self):
        self.with_limits(INTERVAL="1")
        # The second file ends only after the comment has shown the first one.
        engine = f"""if [[ -n "${{COMPAIR_COMMENT_TOKEN:-}}" ]]; then exit 2; fi
if [[ "$*" == *b.step ]]; then for i in {{1..100}}; do grep -q "1 of 2" "{self.tmp}/bodies" && break; sleep 0.1; done; fi
""" + self.DONE
        names = {"a.step": "%s", "b.step": "%s" + " " * 50}
        for earlier, detail, want in (("", "standard", ["POST 1 of 2 files compared"]),
                                      ("1", "brief", ["PATCH 0 of 2 files compared", "PATCH 1 of 2 files compared"])):
            with self.subTest(earlier=earlier):
                env = self.pull_request()
                (self.tmp / "ids").write_text(earlier)
                _, _, states = self.compare(names, engine, COMMENT_DETAIL=detail, **env)
                self.assertEqual(states, ["analyzed"] * 2)
                self.assertEqual(self.headlines()[:len(want)], want)
                shown = self.bodies()[len(want) - 1]
                self.assertIn("no changes detected", shown)
                self.assertNotIn("Full report", shown)
                self.assertEqual("| File |" in shown, detail == "standard")
                self.assertNotIn("b.step", shown)
        # One update, then a wait, also after the one that says that the review started again.
        self.with_limits(INTERVAL="30")
        for earlier, want in (("", ["POST 1 of 3 files compared"]), ("1", ["PATCH 0 of 3 files compared"])):
            with self.subTest(wait=earlier):
                env = self.pull_request()
                (self.tmp / "ids").write_text(earlier)
                seconds, _, _ = self.compare(["a.step", "b.step", "c.step"], "sleep 0.7; " + self.DONE, **env)
                self.assertEqual(self.headlines(), want)
                self.assertLess(seconds, 20)
        # An update that is under way arrives before the report is there, so it cannot replace the final comment.
        env = self.pull_request(write=f"""touch "{self.tmp}/sending"; sleep 2
  if [[ -e "{self.tmp}/compair-report.json" ]]; then echo late >> "{self.tmp}/written"; fi""")
        engine = f'if [[ "$*" == *b.step ]]; then while [[ ! -e "{self.tmp}/sending" ]]; do sleep 0.1; done; fi; ' + self.DONE
        (self.tmp / "compair-report.json").unlink()
        self.compare(names, engine, **env)
        self.assertEqual((len(self.bodies()), (self.tmp / "written").read_text()), (1, ""))
        # Without the token of the Action nothing is said, also when the job has one for gh.
        env = dict(self.pull_request(), COMPAIR_COMMENT_TOKEN="", GH_TOKEN="secret")
        self.compare(names, self.DONE, **env)
        self.assertEqual(self.bodies(), [])

    def test_the_example_of_a_new_setup_has_no_progress(self):
        env = self.pull_request()
        (self.tmp / "ids").write_text("1")
        self.set_up([{"a.step": "1"}, {"a.step": "2"}], **env)
        self.assertEqual(self.bodies(), [])

    def test_a_stopped_run_says_which_files_were_not_compared(self):
        late = "b`@team|$(touch pwned).step"
        for text in "12":
            self.commit({"a.step": text, late: text * 9})
        # The run is stopped while an update is under way. That update must not arrive later.
        env = self.pull_request(write=f"""if [[ "$6" == *"1 of 2"* ]]; then touch "{self.tmp}/sending"; sleep 3; fi""")
        engine = self.fake("compair", 'if [[ "$*" == *pwned* ]]; then hang; fi; ' + self.DONE)
        env |= dict(BASE="HEAD~", HEAD="HEAD", PATHS="*.step", FAIL_ON="", COMPAIR=engine)
        run = subprocess.Popen(["bash", self.scripts / "report.sh"], cwd=self.root, env=dict(os.environ, RUNNER_TEMP=str(self.tmp)) | env)
        for _ in range(200):
            if self.log("pid ") and (self.tmp / "sending").exists():
                break
            time.sleep(0.05)
        run.send_signal(signal.SIGTERM)
        self.assertNotEqual(run.wait(8), 0)
        self.step("progress.py", env)
        time.sleep(3.5)
        self.assertEqual(self.headlines(), ["POST 2 files"])
        last = self.bodies()[-1]
        self.assertIn("2 files · **1 not compared**\n", last)
        self.assertIn("**The review ended early.** Not compared: `b @team|$(touch pwned).step`.", last)
        self.assertIn("**Not compared**, the run was stopped", last)
        self.assertNotIn("Full report", last)
        self.assertFalse((self.root / "pwned").exists())
        self.assertFalse((self.tmp / "compair-report.json").exists())

    def test_every_step_writes_to_the_comment_of_the_run(self):
        for text in "12":
            self.commit({"a.step": text, "b.step": text * 9})
        # As with a personal token: the search for the comment of the Action finds nothing.
        env = self.pull_request(lookup="true")
        engine = f'if [[ "$*" == *b.step ]]; then while [[ ! -s "{self.tmp}/bodies" ]]; do sleep 0.1; done; fi; ' + self.DONE
        env |= dict(PATHS="*.step", FAIL_ON="", COMPAIR=self.fake("compair", engine))
        self.run_script("*.step", BASE="HEAD~", HEAD="HEAD", **env)
        self.step("progress.py", env)
        self.step("comment.sh", env | dict(COMMENT_DETAIL="standard", REPO="owner/repo", PR="6", CHANGED_FILES="1", REPORT_FAILED="false"))
        self.assertEqual([body.split()[0] for body in self.bodies()][-2:], ["PATCH", "PATCH"])
        self.assertEqual([body.split()[0] for body in self.bodies()].count("POST"), 1)
        # The job summary was written, so the comment can point to it.
        self.assertIn("[Full report]", self.bodies()[-2])

    def test_a_second_use_in_one_job_starts_again(self):
        for text in "12":
            self.commit({"a.step": text})
        env = self.pull_request()
        engine = self.fake("compair", """echo '{"changes": [{"category": "geometry_modified", "name": "FIRST_USE"}]}' > "$5" """)
        self.run_script("a.step", BASE="HEAD~", HEAD="HEAD", COMPAIR=engine, **env)
        for text in "34":
            self.commit({"other.step": text})
        # The second use fails before it compares anything.
        (self.tmp / "bodies").write_text("")
        self.run_script("other.step", "--plan", BASE="HEAD~", HEAD="HEAD", **env)
        self.step("progress.py", env)
        self.assertIn("Not compared: `other.step`.", self.bodies()[-1])
        self.assertNotIn("FIRST_USE", self.bodies()[-1])

    def test_an_update_that_hangs_is_ended_with_gh(self):
        self.with_limits("progress.py", SEND_SECONDS="1")
        for text in "12":
            self.commit({"a.step": text})
        env = self.pull_request(write=f'sleep 3; echo late >> "{self.tmp}/written"')
        env |= dict(PATHS="*.step", FAIL_ON="", COMPAIR=self.fake("compair", self.DONE))
        self.run_script("*.step", BASE="HEAD~", HEAD="HEAD", **env)
        self.step("progress.py", env)
        time.sleep(3.5)
        self.assertEqual((self.bodies(), (self.tmp / "written").read_text()), ([], ""))

    def test_renamed_and_edited_lfs_files(self):
        def pointer(content, size):
            return f"version https://git-lfs.github.com/spec/v1\noid sha256:{hashlib.sha256(content.encode()).hexdigest()}\nsize {size}\n"
        listed = "stored with Git LFS"
        for title, before, after, want, note in (
            ("same name", {"a/arm.step": 9000}, {"b c/arm.step": 9500}, [("R", "a/arm.step", "b c/arm.step")], False),
            ("same size", {"arm.step": 9000}, {"Träger\t2.STEP": 9000}, [("R", "arm.step", "Träger\t2.STEP")], False),
            ("nothing in common", {"arm.step": 9000}, {"leg.step": 9500}, [("A", "leg.step"), ("D", "arm.step")], True),
            ("same name, far apart in size", {"a/arm.stl": 9000}, {"b/arm.stl": 1700}, [("R", "a/arm.stl", "b/arm.stl")], False),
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

    def test_moved_and_exported_again(self):
        """Two exports of one part share no bytes, so Git lists a deleted and an added file."""
        text = "solid part\n" + "".join(f"vertex {i} {i * 0.5} 0\n" for i in range(300))
        binary = "\1\2\3" * 400
        note = "their folders do not show which one became which"
        names = ["arm [v2].stl", "clip (left).STL", "Gehäuse ü.stl", "a'b.stl"]
        for title, before, after, want, noted in (
            ("a whole folder", [f"STL/{n}" for n in names], [f"Printed Parts/{n}" for n in names],
             [("R", f"STL/{n}", f"Printed Parts/{n}") for n in names], False),
            ("format in capitals", ["arm.stl"], ["x/arm.STL"], [("R", "arm.stl", "x/arm.STL")], False),
            ("folders behind the change", ["STL/left/a.stl", "STL/right/a.stl"], ["Printed Parts/left/a.stl", "Printed Parts/right/a.stl"],
             [("R", f"STL/{x}/a.stl", f"Printed Parts/{x}/a.stl") for x in ("left", "right")], False),
            ("folders before it", ["left/STL/a.stl", "right/STL/a.stl"], ["left/print/a.stl", "right/print/a.stl"],
             [("R", f"{x}/STL/a.stl", f"{x}/print/a.stl") for x in ("left", "right")], False),
            ("one of two is clear", ["v1/left/a.stl", "v1/right/a.stl"], ["v2/left/a.stl"],
             [("D", "v1/right/a.stl"), ("R", "v1/left/a.stl", "v2/left/a.stl")], False),
            ("folders that say nothing", ["p/x/a.stl", "p/y/a.stl"], ["p/1/a.stl", "p/2/a.stl"],
             [("A", "p/1/a.stl"), ("A", "p/2/a.stl"), ("D", "p/x/a.stl"), ("D", "p/y/a.stl")], True),
            ("two candidates", ["x/a.stl"], ["y/a.stl", "z/a.stl"], [("A", "y/a.stl"), ("A", "z/a.stl"), ("D", "x/a.stl")], True),
            ("another name", ["a.stl"], ["b.stl"], [("A", "b.stl"), ("D", "a.stl")], False),
            ("another format", ["a.stl"], ["x/a.obj"], [("A", "x/a.obj"), ("D", "a.stl")], False),
            ("added only", [], ["x/a.stl", "y/a.stl"], [("A", "x/a.stl"), ("A", "y/a.stl")], False),
        ):
            with self.subTest(title):
                self.commit({"keep.stl": "1"} | {name: text + name for name in before})
                self.commit({"keep.stl": "1"} | {name: binary + name for name in after})
                chosen, notes, _ = self.select(".")
                self.assertEqual(sorted(chosen), sorted(want))
                self.assertEqual(note in notes, noted)

    def test_pairs_of_git_stay(self):
        # The file kept its content under another name. The new file with its old name is another part.
        self.commit({"a.stl": "arm " * 300})
        self.commit({"b.stl": "arm " * 300, "x/a.stl": "leg " * 300})
        self.assertEqual(sorted(self.select(".")[0]), [("A", "x/a.stl"), ("R", "a.stl", "b.stl")])

    def test_names_that_git_has_paired_count_too(self):
        for title, before, after, want in (
            ("moved elsewhere", {"cad/boat/part.stl": "boat", "cad/drone/part.stl": "drone"}, {"cad/ship/part.stl": "boat", "cad/rover/part.stl": "rover"},
             [("A", "cad/rover/part.stl"), ("D", "cad/drone/part.stl"), ("R", "cad/boat/part.stl", "cad/ship/part.stl")]),
            ("same folder", {"STL/left/a.stl": "left", "STL/right/a.stl": "right"}, {"print/left/a.stl": "left", "print/right/a.stl": "new"},
             [("R", "STL/left/a.stl", "print/left/a.stl"), ("R", "STL/right/a.stl", "print/right/a.stl")]),
            ("one that stayed", {"x/a.stl": "x", "y/a.stl": "y"}, {"x/a.stl": "new", "z/a.stl": "z"},
             [("A", "z/a.stl"), ("D", "y/a.stl"), ("M", "x/a.stl")]),
        ):
            with self.subTest(title):
                for files in (before, after):
                    self.commit({name: (text + " part\n") * 300 for name, text in files.items()})
                chosen, notes, _ = self.select(".")
                self.assertEqual(sorted(chosen), want)
                self.assertEqual("which one became which" in notes, any(status == "A" for status, *_ in want))

    def test_only_regular_files_are_paired(self):
        for mode, regular in (("100755", True), ("120000", False), ("160000", False)):
            for new in (True, False):
                with self.subTest(mode=mode, new=new):
                    self.commit({"keep.stl": "1", "y/p.stl": "part " * 300})
                    old, blob = "y/p.stl", subprocess.check_output(["git", "rev-parse", "HEAD:keep.stl"], cwd=self.root, text=True).strip()
                    for path in (["x/p.stl"] if new else ["x/p.stl", "z/p.stl"]):
                        self.git("rm", "-q", "--cached", old)
                        special = new or path == "x/p.stl"
                        if not special:
                            blob = subprocess.check_output(["git", "rev-parse", "HEAD~:y/p.stl"], cwd=self.root, text=True).strip()
                        self.git("update-index", "--add", "--cacheinfo", f"{mode if special else '100644'},{blob},{path}")
                        self.git("commit", "-qm", "Next")
                        old, pair = path, (old, path)
                    want = [("R", *pair)] if regular else [("A", pair[1]), ("D", pair[0])]
                    self.assertEqual(sorted(self.select(".")[0]), want)

    def test_a_moved_file_shows_both_paths(self):
        self.commit({"STL/a [1].step": "old " * 300})
        self.commit({"Printed Parts/a [1].step": "new " * 300})
        self.run_script(".", COMPAIR=self.fake("compair", self.HOLE))
        text = (self.tmp / "summary").read_text()
        self.assertRegex(text, r"`STL/a \[1\]\.step`.* → .*`Printed Parts/a \[1\]\.step`")
        self.assertIn("1 file · 1 change", text)
        self.assertEqual(self.log("compair ")[0].split(" ", 2)[1], "diff")
        # The pair is a guess, so the others come first, also a larger one.
        self.commit({"STL/a [1].step": "old " * 300, "k.step": "1" * 9000})
        self.commit({"Printed Parts/a [1].step": "new " * 300, "k.step": "2" * 9000})
        (self.tmp / "log").unlink()
        self.run_script(".", COMPAIR=self.fake("compair", self.HOLE))
        self.assertEqual([line[-6:] for line in self.log("compair ")], ["k.step", "].step"])
        self.commit({"STL/a [1].step": "old " * 300})
        self.commit({"Printed Parts/a [1].step": "new " * 300})
        # The same rules as for any other file.
        for policy, failed in (("", "false"), ("removed", "true")):
            (self.tmp / "summary").unlink()
            self.run_script(".", COMPAIR=self.fake("compair", "exit 2"), FAIL_ON=policy)
            text = (self.tmp / "summary").read_text()
            self.assertRegex(text, r"→ \[`Printed Parts/a \[1\]\.step`\]\(\S+\) \| \*\*Not compared\*\*, the comparison failed \|")
            self.assertIn("**1 not compared**", text)
            self.assertIn(f"changed-files=1\nfailed={failed}\n", self.output.read_text())

    def test_nothing_runs_from_the_repository(self):
        self.commit({"a.step": "1"})
        trap = "raise SystemExit('ran code from the pull request')"
        self.commit({"a.step": "2", "re.py": trap, "collections.py": trap, "subprocess.py": trap, "select_files.py": trap})
        self.assertEqual(self.select("*.step")[0], [("M", "a.step")])


class ResultTest(unittest.TestCase):
    """What a report has to be before the comment shows it."""

    def test_what_an_added_file_can_hold(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "0.added.json"
            self.assertIsNone(load_contents(path))
            good = {"dimensionsMm": [1, 2.5, 0], "parts": 3, "assumedUnit": "cm"}
            for found, usable in ((good, True), ({"dimensionsMm": [1, 2]}, True), ({}, False), ([], False), (None, False),
                                  ({"dimensionsMm": [1]}, False), ({"dimensionsMm": [1, 2, -3]}, False), ({"dimensionsMm": [1, 2, True]}, False),
                                  ({"dimensionsMm": [1, 2, float("inf")]}, False), ({**good, "parts": 0}, False), ({**good, "parts": "3"}, False),
                                  ({**good, "assumedUnit": "@me"}, False), ({**good, "name": "x"}, False)):
                with self.subTest(found=found):
                    path.write_text(json.dumps(found))
                    self.assertEqual(load_contents(path), found if usable else None)
            path.write_text("")
            self.assertIsNone(load_contents(path))

    GOOD = {
        "changes": [
            {"category": "geometry_modified", "name": "a", "before": {"dims_mm": [1, 2, 3.5], "area_mm2": 2}, "after": {"dims_mm": [1, 2, 4], "area_mm2": 3},
             "evidence": {"holes": [{"change": "moved", "diameter_mm": 3, "distance_mm": 1}], "max_sample_mm": 0.2}},
            {"category": "position_modified", "name": "b", "before": [0, 0, 0], "after": [1, 0, 0], "evidence": {"translation_mm": 1, "rotation_deg": 0}},
            {"category": "metadata_changed", "name": "c", "field": "name", "before": "x", "after": "y", "evidence": [{"rule": "name"}]},
            {"category": "added", "name": "d", "quantity": [0, 1]},
        ],
        "registration": {"translation_mm": [1, 0, 0], "rotation_deg": 0.5, "agreeing_occurrences": 1, "of_occurrences": 2},
        "symmetric_spins": 1, "remarks": [{"kind": "left_out", "text": "Left out: 3 texts. 1 text differs.", "differs": True}],
    }

    def test_every_value_of_another_type(self):
        """Put something else in every place. The report is refused, or the comment can show it."""
        def places(value, path=()):
            yield path
            for key, inner in value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ():
                yield from places(inner, (*path, key))

        check(self.GOOD)
        refused = 0
        for path in list(places(self.GOOD))[1:]:
            for other in (None, True, -1, 0, 1e300, 10 ** 400, "", "x", "![x](y) @leo", [], [1, "x", None], {}, {"x": 1}):
                report = json.loads(json.dumps(self.GOOD))
                place = report
                for key in path[:-1]:
                    place = place[key]
                place[path[-1]] = other
                with self.subTest(path=path, other=str(other)[:20]):
                    try:
                        check(report)
                    except ValueError:
                        refused += 1
                        continue
                    body = render({"baseCommit": "a", "headCommit": "b", "files": [{"fileStatus": "M", "basePath": "a.step", "headPath": "a.step", "state": "analyzed", "report": report}]}, "full", "url")
                    rest = re.sub("`[^`\n]*`", "", body)
                    self.assertNotIn("![", rest)
                    self.assertNotIn("@leo", rest)
                    self.assertLess(len(body), 3000)
        self.assertGreater(refused, 200)

    def test_categories_are_those_of_the_site(self):
        types = (Path(__file__).resolve().parents[3] / "site/src/types.ts").read_text()
        listed = re.search(r"export type Category =(.*?);", types, re.S)[1]
        self.assertEqual(CATEGORIES, set(re.findall(r'"(\w+)"', listed)))

    def test_plain(self):
        for text, want in (
            ("a & b", "a &amp; b"), ("&#64;leo", "&amp;#<!-- -->64;leo"), ("\\`@leo`", "&#92;&#96;@<!-- -->leo&#96;"), ("`a | @leo`", "&#96;a | @<!-- -->leo&#96;"),
            (r"`a \| b`", r"`a \| b`"), ("``@leo``", "&#96;&#96;@<!-- -->leo&#96;&#96;"), ("<br>\n`x`", "`x`"), ("~~~\nx", "&#126;~~\nx"), ("GH-12", "GH-<!-- -->12"),
        ):
            self.assertEqual(plain(text), want)
        for good in ("Left out: 1 texture. The same in both files.", "Its \"trifans\" elements cannot be read in full.", "0.12 mm (3.5%)"):
            self.assertTrue(sentence(good), good)
        for bad in ("", None, 7, "a|b", "a\nb", "[a](b)", "<b>", "`a`", "@a", "#1", "http://a", "www.a", "GH-1", "x" * 601):
            self.assertFalse(sentence(bad), bad)


if __name__ == "__main__":
    unittest.main()
