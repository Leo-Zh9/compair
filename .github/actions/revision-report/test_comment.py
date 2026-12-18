import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest

from render_comment import describe, render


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
        links = re.findall(r"https://datum-diff[^)]+", body)
        self.assertEqual(len(links), 3)
        for i, link in enumerate(links):
            self.assertTrue(link.endswith(f"&index={i}"))
            self.assertEqual(link.count("&old="), 3)
            self.assertLessEqual(len(link), 1800)
        brief = render(data, "brief", "url", **args)
        self.assertIn("Preview 3 files", brief)
        self.assertNotIn("| File |", brief)
        for item in data["files"]:
            item["state"] = "comparison_failed"
        self.assertNotIn("preview=1", render(data, "standard", "url", **args))

    def test_modes(self):
        data = report(file())
        before = json.dumps(data)
        self.assertNotIn("arm.step", render(data, "brief", "url"))
        self.assertIn("| `Joint` placement | 5 mm |", render(data, "standard", "url"))
        self.assertNotIn("<details>", render(data, "full", "url"))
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
        self.assertIn("</details>", body)
        self.assertIn("[Full report](url)", body)
        self.assertIn("more changes](url)", body)

    def test_source_links(self):
        renamed = {"fileStatus": "R100", "basePath": "a (1).stp", "headPath": "new#1.step", "state": "analyzed"}
        data = dict(report(renamed), baseCommit="123abc")
        body = render(data, "standard", "url", repo="https://github.com/owner/repo")
        self.assertIn("/blob/123abc/a%20%281%29.stp", body)
        self.assertIn("/blob/abc123/new%231.step", body)

    def test_robot_highlights(self):
        item = file()
        item["report"]["changes"] = [
            dict(name="arm", category="property_changed", field=field, before=a, after=b)
            for field, a, b in [
                ("mass (kg)", "0.6", "0.82"),
                ("visual origin xyz (m)", "0.1 0 0", "0.14 0 0"),
                ("collision geometry box size (m)", "0.2 0.045 0.045", "0.28 0.045 0.045"),
                ("visual geometry box size (m)", "0.2 0.045 0.045", "0.28 0.045 0.045"),
                ("limit upper (rad)", "1.57", "1.2"),
            ]
        ]
        body = render(report(item), "standard", "url")
        visible, hidden = body.split("<details>")
        self.assertIn("| File | Change | Result |", visible)
        self.assertIn("upper limit | 1.57 → 1.2 rad", visible)
        self.assertIn("mass | 0.6 → 0.82 kg", visible)
        self.assertIn("visual size | **200** x 45 x 45 → **280** x 45 x 45 mm", visible)
        self.assertIn("2 more changes", hidden)
        self.assertIn("collision size", hidden)
        self.assertIn("`0.1 0 0` → `0.14 0 0` m", hidden)

    def test_exact_and_sampled_results(self):
        shape = dict(category="geometry_modified", name="Plate",
                     before={"dims_mm": [1, 2, 3]}, after={"dims_mm": [1, 2, 3.125]})
        self.assertEqual(describe(shape)[1], "1 x 2 x **3** → 1 x 2 x **3.125** mm")
        sampled = dict(shape, name="Mesh", evidence={"max_sample_mm": 3.656412})
        self.assertEqual(describe(sampled), ("Peak surface difference", "3.656 mm (sampled)"))
        self.assertIn("inconclusive", describe(dict(sampled, category="geometry_inconclusive"))[1])
        self.assertEqual(describe(dict(shape, category="position_modified",
                                       evidence={"translation_mm": 2, "rotation_deg": 45}))[1], "2 mm · 45°")

    def test_pipes_and_missing_fields(self):
        item = dict(file(), headPath="angle|arm.urdf")
        item["report"]["changes"] = [dict(name="A|B", category="property_changed",
                                          field="mesh filename", after="a|b.stl")]
        body = render(report(item), "standard", "url")
        self.assertIn(r"| `angle\|arm.urdf` | `A\|B` `mesh filename` | — → `a\|b.stl` |", body)

    def test_full_table_has_no_duplicates(self):
        data = report(*[dict(file(), headPath=str(i) + ".step") for i in range(5)])
        full = render(data, "full", "url")
        self.assertEqual(full.count("placement | 5 mm"), 5)
        self.assertIn("2 more changes", full)
        self.assertEqual(render(data, "standard", "url").count("placement | 5 mm"), 3)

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
