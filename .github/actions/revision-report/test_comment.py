import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from render_comment import render


def file(state="analyzed", category="position_modified"):
    return {"fileStatus": "M", "headPath": "arm.step", "state": state,
            "report": {"changes": [{"name": "Joint", "category": category,
                                    "evidence": {"translation_mm": 5}}]}}


def report(*items):
    return {"headCommit": "abc123", "files": list(items)}


class CommentTest(unittest.TestCase):
    def test_public_preview(self):
        data = report(dict(file(), basePath="arm v1.step", headPath="arm#2.step", fileStatus="R90"))
        data.update(baseCommit="a" * 40, headCommit="b" * 40)
        repo = "https://github.com/owner/repo"
        url = repo + "/actions/runs/1"
        args = dict(repo=repo, pr="6", run="1", artifact=url + "/artifacts/123")
        for mode in ("brief", "standard", "full"):
            body = render(data, mode, url, public=True, **args)
            for expected in ("**Datum**", "[Preview in Datum]", "old=arm+v1.step", "new=arm%232.step",
                             "[JSON]", "base=" + data["baseCommit"], "head=" + data["headCommit"]):
                self.assertIn(expected, body)
            private = render(data, mode, url, **args)
            self.assertNotIn("preview=1", private)
            self.assertIn("Compare local files", private)

    def test_bounded_preview(self):
        data = report(*[dict(file(), basePath="x.stp", headPath=str(i) + ".stp") for i in range(6)])
        data.update(baseCommit="a" * 40, headCommit="b" * 40)
        args = dict(repo="https://github.com/owner/repo", public=True, pr="6", run="1")
        body = render(data, "standard", "url", **args)
        self.assertEqual(body.count("&old="), 3)
        for item in data["files"]:
            item["state"] = "comparison_failed"
        self.assertNotIn("preview=1", render(data, "standard", "url", **args))

    def test_modes(self):
        data = report(file())
        before = json.dumps(data)
        self.assertNotIn("arm.step", render(data, "brief", "url"))
        self.assertIn("moved 5 mm", render(data, "standard", "url"))
        self.assertIn("<details>", render(data, "full", "url"))
        self.assertEqual(json.dumps(data), before)

    def test_exceptions_in_all_modes(self):
        data = report(file(), file(), file(), file("review_required", "geometry_inconclusive"),
                      {"fileStatus": "M", "headPath": "broken.step", "state": "comparison_failed"})
        for mode in ("brief", "standard", "full"):
            body = render(data, mode, "url", True)
            for expected in ("Policy matched", "inconclusive", "failed to compare", "[Full report]"):
                self.assertIn(expected, body)

    def test_only_additions(self):
        body = render(report({"fileStatus": "A", "headPath": "arm.step", "state": "added"}), "brief", "url")
        self.assertIn("without comparison", body)
        self.assertNotIn("no change", body)

    def test_bounds_and_markdown(self):
        item = file()
        item["headPath"] = "gear`\n@review"
        item["report"]["changes"] *= 2000
        body = render(report(item), "full", "url")
        self.assertNotIn("\n@review", body)
        self.assertLess(len(body.encode()), 65000)
        self.assertTrue(body.endswith("</details>"))

    def test_source_links(self):
        renamed = {"fileStatus": "R100", "basePath": "a (1).stp", "headPath": "new#1.step", "state": "analyzed"}
        data = dict(report(renamed), baseCommit="123abc")
        body = render(data, "standard", "url", repo="https://github.com/owner/repo")
        self.assertIn("/blob/123abc/a%20%281%29.stp", body)
        self.assertIn("/blob/abc123/new%231.step", body)

    def test_robot_highlights(self):
        item = file()
        item["report"]["changes"] = [
            dict(name="arm", category="property_changed", field=field, before="1.57", after="1.2")
            for field in ("visual geometry", "collision geometry", "limit upper (rad)")
        ]
        body = render(report(item), "standard", "url")
        self.assertIn("upper limit `1.57` → `1.2` rad", body)
        self.assertIn("[1 more]", body)

    def test_fallback_and_older_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "datum-report.json").write_text(json.dumps(report(file())))
            gh = root / "gh"
            gh.write_text("""#!/bin/bash
case "$2" in
  */pulls/*) echo "$CURRENT" ;;
  */comments) echo "$*" >> "$RUNNER_TEMP/queries"; echo "$EXISTING" ;;
  -X) echo "$3" >> "$RUNNER_TEMP/posted" ;;
esac
""")
            gh.chmod(0o700)
            env = dict(PATH=f"{tmp}:{os.environ['PATH']}", COMMENT_DETAIL="standard", RUNNER_TEMP=tmp,
                       REPORT_FAILED="false", REPORT_HEAD="abc123", CHANGED_FILES="1",
                       GITHUB_SERVER_URL="https://github.com", REPO="owner/repo", PR="5", GITHUB_RUN_ID="1")
            def run(**settings):
                subprocess.run(["bash", Path(__file__).with_name("comment.sh")],
                               env={**env, **settings}, check=True)
            run(CURRENT="newer")
            run(CURRENT="abc123", CHANGED_FILES="0")
            self.assertFalse((root / "posted").exists())
            run(CURRENT="abc123")
            run(CURRENT="abc123", EXISTING="123")
            self.assertEqual((root / "posted").read_text(), "POST\nPATCH\n")
            run(CURRENT="abc123", EXISTING="124", APP_SLUG="datum-cad-review")
            queries = (root / "queries").read_text().splitlines()
            self.assertIn("github-actions[bot]", queries[0])
            self.assertIn("datum-cad-review[bot]", queries[-1])
            self.assertNotIn("github-actions[bot]", queries[-1])


if __name__ == "__main__":
    unittest.main()
