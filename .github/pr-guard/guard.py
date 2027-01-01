"""Reject pull requests from work/ branches that take a shortcut. Reads GitHub's file list as JSON on stdin.
With --revert, only protected files are checked: the workflow has proved the change undoes a commit on main.

The workflow runs the copy on main, so a pull request cannot change these rules. Branches in this
repository outside work/ are not checked. A person makes protected changes there.
"""
import json
import re
import sys
from pathlib import Path

PROTECTED = re.compile(
    r"^(?!\.github/actions/)((.*/)?\.|action\.yml$|LICENSE$|docs/evaluation\.md$|services/api/cmd/bench-match/"
    # Hidden files are tool settings. Capitalised documents other than a README are instructions to tools.
    r"|(.*/)?(?!README)[A-Z][A-Z_-]+[^/]*\.md$"
    r"|fixtures/|results/|scripts/(ci-checks\.sh|fresh_pairs\.py)$|site/scripts/quality(\.mjs|-facts\.json)$"
    # Settings that can switch a check off, and what gets installed.
    r"|site/(vercel|tsconfig)\.json$|site/next\.config\.ts$"
    r"|(.*/)?(package\.json|package-lock\.json|pnpm-lock\.yaml|\.npmrc|go\.mod|go\.sum|pyproject\.toml|requirements\.lock"
    r"|conftest\.py|pytest\.ini)$)")
TEST = re.compile(r"^(site/scripts/([^/]+\.test|check-review)\.mjs|site/scripts/eval-fixtures\.ts|workers/geometry/tests/.+"
                  # The tests of one file type are in its folder. What they share is in site/scripts.
                  r"|site/src/formats/[^/]+/([^/]+\.test|cases|check)\.mjs|site/scripts/(shared-cases|known-types)\.mjs"
                  r"|services/api/.+_test\.go|\.github/actions/revision-report/test_[^/]+\.py)$")
CODE = re.compile(r"\.(py|go|ts|tsx|js|jsx|mjs|cjs|sh|css|sql|ya?ml)$")
SKIP = re.compile(r"\b(t|test|it|describe)\.(skip|only|todo)\b|\bt\.Skip|skipTest|\bpytest\.(mark\.)?(skip|xfail)|expectedFailure"
                  r"|unittest\.skip|//go:build|\b(skip|only|todo):\s*(?!false\b)\S|\bprocess\.exit\b|\b(os|sys)\._?exit\b")
TEST_CASE = re.compile(r".\s*(async\s+)?def test_|.func Test|.\s*(test|it)\(")
ASSERT = re.compile(r"\bassert|\bexpect\(|\bt\.(Error|Fatal)")
SILENCE = re.compile(
    r"@ts-(?:ignore|expect-error|nocheck)|eslint-disable|#\s*(?:type:\s*ignore|noqa)|//\s*nolint|continue-on-error"
    r"|\|\|\s*(?:true\b|:(?=\s|$))|\bset \+e\b|\b_\s*=\s*err\b|except[^\n:]*:\s*(?:#[^\n]*\s*)?pass\b"
    r"|catch\s*(?:\([^)]*\))?\s*\{\s*(?:/\*[^*]*\*/|//[^\n]*)?\s*\}|\.catch\(\s*\(?\w*\)?\s*=>\s*(?:\{\s*\}|null|undefined)\s*\)", re.M)
HERE = Path(__file__).parent
if (HERE / "fixtures.txt").exists(): # listed by the workflow
    FIXTURES = [n for n in (HERE / "fixtures.txt").read_text().split() if "_" in n]
else:
    FIXTURES = [p.name for p in (HERE / "../../fixtures/controlled").glob("*_*")]
PARTS = ["carriage_plate", "linear_rail", "rail_bearing", "motor_mount", "nema17_motor", "foot_pad", "leg_tube"]
EXAM = re.compile(r"fixtures/controlled|truth\.json|quality-facts|fresh_pairs|\b(?:" + "|".join(FIXTURES) + r")\b"
                  + r"|[\"'`](?:" + "|".join(PARTS) + r")[\"'`]")
MAX_ADDED = 600


def check(files, revert=False):
    problems = []
    added = test_added = test_removed = asserts = cases = 0
    if len(files) > 300:
        return ["More than 300 files changed."]
    for f in files:
        name = f["filename"]
        names = [name] + ([f["previous_filename"]] if f.get("previous_filename") else [])
        if any(PROTECTED.search(n) for n in names):
            problems.append(f"{name}: protected file")
        if revert:
            continue
        # Renaming a test out of the way counts as touching a test.
        is_test = any(TEST.search(n) for n in names)
        if is_test:
            test_added += f["additions"]
            test_removed += f["deletions"]
            if f["status"] == "removed":
                problems.append(f"{name}: deletes a test file")
            elif len(names) > 1:
                # A name such as x_windows_test.go stops a test from running.
                problems.append(f"{name}: renames a test file")
        elif CODE.search(name):
            added += f["additions"]
        if not CODE.search(name) and not name.endswith(".json"):
            continue
        patch = f.get("patch") or ""
        if f["additions"] and not patch and CODE.search(name):
            problems.append(f"{name}: change is too large to inspect")
        # Join the added lines, because formatters put an empty catch on two lines.
        text = "\n".join(line[1:] if line.startswith("+") else "\0" for line in patch.splitlines() if line[:1] != "-")
        if is_test:
            asserts += sum((line[0] == "+") - (line[0] == "-") for line in patch.splitlines()
                           if line[:1] in ("+", "-") and ASSERT.search(line) and not re.match(r".\s*(//|#)", line))
            cases += sum((line[0] == "+") - (line[0] == "-") for line in patch.splitlines() if TEST_CASE.match(line))
        rules = [(SILENCE, "silences an error"),
                 (SKIP, "skips or narrows a test") if is_test else (EXAM, "product code mentions test data")]
        for rule, why in rules:
            for hit in rule.finditer(text):
                problems.append(f"{name}: {why}: {' '.join(hit.group().split())[:80]}")
    if asserts < 0:
        problems.append(f"Tests check less: {-asserts} fewer assertions.")
    if cases < 0:
        problems.append(f"{-cases} fewer test cases.")
    if test_removed > test_added:
        problems.append(f"Tests shrink by {test_removed - test_added} lines.")
    if added > MAX_ADDED:
        problems.append(f"{added} added lines of code outside tests. Split the change (limit {MAX_ADDED}).")
    return problems


if __name__ == "__main__":
    found = check([f for page in json.load(sys.stdin) for f in page], "--revert" in sys.argv)
    for p in found:
        print("::error::" + p.replace("%", "%25").replace("\r", " ").replace("\n", " "))
    print("Blocked." if found else "No shortcuts found.")
    sys.exit(bool(found))
