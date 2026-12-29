"""Exercise selected report pins and actual commit ancestry without a network."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from result_file import EARLIER_REPORT_TOOL, REPORT_TOOL_V1


SCRIPT = Path(__file__).with_name("followup.py").resolve()


class FollowupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        self.repo = self.folder / "repo"
        self.repo.mkdir()
        self.git("init", "-qb", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.base = self.commit("original")
        self.git("switch", "-qc", "feature")
        self.previous = self.commit("changed")
        self.head = self.commit("original")  # a revert invisible to overall B -> H
        self.event = self.folder / "event.json"
        self.old_report = self.folder / "previous.json"
        self.current = self.folder / "overall.json"
        self.old_sidecar = self.folder / "previous-pin.json"
        self.repo_identity = {"id": 42, "full_name": "Owner/Repo"}
        self.args = {"engine-sha256": "1" * 64, "paths": "*.step", "unit": "mm",
                     "threshold": "0.15", "time-limit": "220", "stl-dir": "",
                     "fail-on": "geometry_modified"}
        self.event_at(self.previous)
        self.write_report(self.old_report, self.base, self.previous,
                          [{"fileStatus": "M", "basePath": "model.step", "headPath": "model.step",
                            "state": "review_required", "report": {"changes": [{"category": "geometry_modified"}]}}])
        result = self.invoke("record", self.old_report)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.old_sidecar.write_text(result.stdout)
        self.event_at(self.head)
        self.write_report(self.current, self.base, self.head, [])

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.repo, text=True).strip()

    def commit(self, text):
        (self.repo / "model.step").write_text(text)
        self.git("add", ".")
        self.git("commit", "-qm", text)
        return self.git("rev-parse", "HEAD")

    def event_at(self, head_sha, target=None, **changes):
        repo = self.repo_identity
        data = {"number": 7, "repository": repo,
                "pull_request": {"number": 7, "head": {"repo": repo, "sha": head_sha},
                                 "base": {"repo": repo, "sha": target or self.base}}}
        data["pull_request"].update(changes)
        self.event.write_text(json.dumps(data))

    def write_report(self, path, base, head, files):
        path.write_text(json.dumps({"schemaVersion": 1, "tool": REPORT_TOOL_V1,
                                    "baseCommit": base, "headCommit": head, "files": files}))

    def sha(self, path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def invoke(self, mode, report=None, cwd=None, event_name="pull_request", **changes):
        args = {**self.args, "event": str(self.event), "report": str(report or self.current)}
        if mode == "plan":
            args.update({"previous-head": self.previous, "previous-report": str(self.old_report),
                         "previous-report-sha256": self.sha(self.old_report),
                         "previous-sidecar": str(self.old_sidecar),
                         "previous-sidecar-sha256": self.sha(self.old_sidecar)})
        args.update(changes)
        return subprocess.run([sys.executable, "-I", str(SCRIPT), mode,
                               *[f"--{key}={value}" for key, value in args.items()]],
                              cwd=cwd or self.repo, capture_output=True, text=True,
                              env={**os.environ, "GITHUB_EVENT_NAME": event_name,
                                   "GITHUB_REPOSITORY": "Owner/Repo"})

    def rejected(self, **kwargs):
        result = self.invoke("plan", **kwargs)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Follow-up unavailable: report, selection, settings or Git context not verified.\n")

    def test_plans_exact_delta_without_touching_overall_report(self):
        originals = {path: path.read_bytes() for path in (self.old_report, self.old_sidecar, self.current)}
        result = self.invoke("plan")
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual((plan["state"], plan["scope"]), ("planned", "delta_only"))
        self.assertEqual((plan["overallBaseCommit"], plan["baseCommit"], plan["headCommit"]),
                         (self.base, self.previous, self.head))
        self.assertEqual((plan["repo"], plan["pr"]), ("owner/repo", 7))
        self.assertIs(plan["approvalTransferred"], False)
        self.assertEqual(plan["overallReportSha256"], self.sha(self.current))
        self.assertEqual(plan["previousReportSha256"], self.sha(self.old_report))
        self.assertEqual(self.git("diff", "--name-only", self.base, self.head), "")
        self.assertEqual(self.git("diff", "--name-only", self.previous, self.head), "model.step")
        self.assertNotIn("report", plan)
        self.assertEqual({path: path.read_bytes() for path in originals}, originals)
        self.assertEqual(self.invoke("plan").stdout, result.stdout)

    def test_pins_actual_action_reports(self):
        # Exercise the existing report pipeline with a stub STEP tool, not a
        # second implementation of the authoritative report producer.
        tool = self.folder / "compair"
        tool.write_text('#!/bin/bash\n[[ "$1" == diff ]] && echo "{}" > "$5"\n')
        tool.chmod(0o700)
        self.args["time-limit"] = "0"
        self.args["fail-on"] = ""

        def run(head, name):
            self.event_at(head)
            run_dir = self.folder / name
            run_dir.mkdir()
            env = {**os.environ, "RUNNER_TEMP": str(run_dir),
                   "GITHUB_OUTPUT": str(run_dir / "output"), "GITHUB_STEP_SUMMARY": str(run_dir / "summary"),
                   "GITHUB_EVENT_PATH": str(self.event), "GITHUB_REPOSITORY": "Owner/Repo",
                   "GITHUB_EVENT_NAME": "pull_request", "GITHUB_WORKFLOW_REF": "",
                   "GITHUB_SERVER_URL": "https://github.com", "GITHUB_RUN_ID": "7",
                   "BASE": self.base, "HEAD": head, "PATHS": "*.step", "TIME_LIMIT": "0",
                   "COMPAIR_PLANNED": "false", "COMPAIR": str(tool), "FAIL_ON": "", "STL_DIR": ""}
            result = subprocess.run(["bash", str(SCRIPT.with_name("report.sh"))], cwd=self.repo,
                                    env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return run_dir / "compair-report.json"

        self.old_report = run(self.previous, "old-action")
        prior = self.invoke("record", self.old_report)
        self.assertEqual(prior.returncode, 0, prior.stderr)
        self.old_sidecar.write_text(prior.stdout)
        self.current = run(self.head, "current-action")
        overall = self.current.read_bytes()
        self.assertEqual(json.loads(self.old_report.read_bytes())["tool"], REPORT_TOOL_V1)
        self.assertEqual(json.loads(overall)["tool"], REPORT_TOOL_V1)
        self.assertEqual(json.loads(overall)["files"], [])
        result = self.invoke("plan")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["baseCommit"], self.previous)
        self.assertEqual(self.current.read_bytes(), overall)

    def test_report_from_before_the_rename(self):
        self.old_report.write_text(self.old_report.read_text().replace(REPORT_TOOL_V1, EARLIER_REPORT_TOOL))
        pin = json.loads(self.old_sidecar.read_text())
        self.old_sidecar.write_text(json.dumps({**pin, "reportSha256": self.sha(self.old_report)}))
        result = self.invoke("plan")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_same_head_stays_nonapproval(self):
        self.event_at(self.previous)
        result = self.invoke("plan", self.old_report)
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual(plan["state"], "same_head")
        self.assertIs(plan["approvalTransferred"], False)

    def test_selection_and_context_mismatch(self):
        for key, value in (("previous-report-sha256", "2" * 64), ("previous-sidecar-sha256", "3" * 64),
                           ("previous-head", "HEAD~"), ("previous-head", "4" * 40),
                           ("engine-sha256", "5" * 64), ("paths", "*.obj"), ("unit", "cm"),
                           ("threshold", "0.2"), ("time-limit", "221"), ("stl-dir", "prints"),
                           ("fail-on", ""), ("threshold", "nan")):
            with self.subTest(key=key, value=value):
                self.rejected(**{key: value})
        # Even when a changed sidecar is deliberately re-pinned, its context must match.
        old = json.loads(self.old_sidecar.read_text())
        for key, value in (("repo", "other/repo"), ("repositoryId", 43), ("pr", 8),
                           ("baseCommit", self.previous), ("headCommit", self.head),
                           ("schema", True), ("approval", True)):
            with self.subTest(field=key):
                self.old_sidecar.write_text(json.dumps({**old, key: value}))
                self.rejected()
        self.old_sidecar.write_text(json.dumps(old))
        self.old_report.write_text(self.old_report.read_text() + " ")
        self.rejected()

    def test_report_limit_matches_declared_limit_when_present(self):
        original = json.loads(self.current.read_text())
        self.current.write_text(json.dumps({**original, "timeLimitSeconds": 1}))
        self.rejected()
        self.assertEqual(self.invoke("record").returncode, 2)
        self.current.write_text(json.dumps({**original, "timeLimitSeconds": 220}))
        self.assertEqual(self.invoke("plan").returncode, 0)
        self.current.write_text(json.dumps(original))

        # Re-pin the prior bytes deliberately: failure is the present report
        # limit disagreeing with the caller, not stale digest or sidecar.
        old = json.loads(self.old_report.read_text())
        pin = json.loads(self.old_sidecar.read_text())
        self.old_report.write_text(json.dumps({**old, "timeLimitSeconds": 1}))
        self.old_sidecar.write_text(json.dumps({**pin, "reportSha256": self.sha(self.old_report)}))
        self.rejected()
        self.old_report.write_text(json.dumps({**old, "timeLimitSeconds": 220}))
        self.old_sidecar.write_text(json.dumps({**pin, "reportSha256": self.sha(self.old_report)}))
        self.assertEqual(self.invoke("plan").returncode, 0)

        # A report with no reported timeout has no limit field. Configured
        # unlimited is valid only when no contradictory limit was emitted.
        self.args["time-limit"] = "0"
        self.old_report.write_text(json.dumps(old))
        self.event_at(self.previous)
        result = self.invoke("record", self.old_report)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.old_sidecar.write_text(result.stdout)
        self.event_at(self.head)
        self.assertEqual(self.invoke("plan").returncode, 0)
        self.current.write_text(json.dumps({**original, "timeLimitSeconds": 1}))
        self.rejected()
        self.current.write_text(json.dumps(original))
        pin = json.loads(self.old_sidecar.read_text())
        self.old_report.write_text(json.dumps({**old, "timeLimitSeconds": 1}))
        self.old_sidecar.write_text(json.dumps({**pin, "reportSha256": self.sha(self.old_report)}))
        self.rejected()

    def test_missing_malformed_or_unsafe_local_files(self):
        self.rejected(**{"previous-report": str(self.folder / "absent")})
        self.rejected(**{"previous-sidecar": str(self.folder / "absent")})
        link = self.folder / "linked.json"
        link.symlink_to(self.old_report)
        self.rejected(**{"previous-report": str(link)})
        original = self.current.read_text()
        for raw in ("{}", original.replace(REPORT_TOOL_V1, "unknown report tool"), original.replace('"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1'),
                    original.replace('"files": []', '"files": [{"state":"analyzed"}]'),
                    original.replace('"files": []', '"files": [NaN]'),
                    original.replace('"baseCommit":', '"wrongBase":')):
            with self.subTest(raw=raw):
                self.current.write_text(raw)
                self.rejected()

    def test_event_and_shallow_context(self):
        self.rejected(event_name="pull_request_target")
        self.rejected(event_name="workflow_dispatch")
        self.event_at(self.head, head={"repo": {"id": 44, "full_name": "fork/repo"}, "sha": self.head})
        self.rejected()
        self.event_at(self.head, number=8)
        self.rejected()
        self.event_at(self.head)
        shallow = self.folder / "shallow"
        self.git("clone", "-q", "--depth=1", self.repo.as_uri(), str(shallow))
        self.rejected(cwd=shallow)
        self.event_at(self.previous)
        self.rejected()

    def test_force_push_and_base_shift_invalidate_selection(self):
        self.git("switch", "-qc", "replacement", self.base)
        replacement = self.commit("different")
        self.event_at(replacement)
        self.write_report(self.current, self.base, replacement, [])
        self.rejected()  # P is not an ancestor of current H
        self.git("switch", "-q", "main")
        target = self.commit("target changed")
        self.git("switch", "-q", "feature")
        self.event_at(self.head, target=target)
        self.write_report(self.current, self.base, self.head, [])
        self.assertEqual(self.invoke("plan").returncode, 0)  # same actual merge base
        self.git("merge", "-q", "-s", "ours", target)
        merged = self.git("rev-parse", "HEAD")
        self.event_at(merged, target=target)
        self.write_report(self.current, target, merged, [])
        self.rejected()  # actual B changed, even though P remains ancestral
