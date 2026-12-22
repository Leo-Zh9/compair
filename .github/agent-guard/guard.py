"""Reject agent pull requests that take a shortcut. Reads GitHub's file list as JSON on stdin.
With --revert, only protected files are checked: the workflow has proved the change undoes a commit on main.

Runs from main under pull_request_target, so a pull request cannot change these rules.
There is no override: protected changes are made by the owner on a branch outside claude/.
"""
import json
import re
import sys
from pathlib import Path

PROTECTED = re.compile(
    r"^(\.github/(workflows|agent-guard)/|\.claude/|CLAUDE\.md$|action\.yml$|LICENSE$|docs/(agents|evaluation)\.md$"
    r"|fixtures/|results/|scripts/(ci-checks\.sh|fresh_pairs\.py)$|site/vercel\.json$"
    r"|site/tsconfig\.json$|site/scripts/quality(\.mjs|-facts\.json)$)")
TEST = re.compile(r"(^|/)tests?/|(^|/)test_[^/]+$|[._]test\.[^/]+$|(^|/)(check-review|eval-fixtures)\.")
CODE = re.compile(r"\.(py|go|ts|tsx|js|mjs|cjs|sh|css|sql|ya?ml)$")
GENERATED = re.compile(r"(^|/)(package-lock\.json|pnpm-lock\.yaml|go\.sum|requirements\.lock)$")
SKIP = re.compile(r"\b(test|it|describe)\.(skip|only|todo)\b|\bt\.Skip|@(pytest\.mark|unittest)\.(skip|xfail|expectedFailure)|pytest\.skip")
SILENCE = re.compile(
    r"@ts-(?:ignore|expect-error|nocheck)|eslint-disable|#\s*(?:type:\s*ignore|noqa)|//\s*nolint|continue-on-error"
    r"|\|\|\s*true\b|\bset \+e\b|\b_\s*=\s*err\b|except[^\n:]*:\s*pass\b|catch\s*(?:\([^)]*\))?\s*\{\s*\}")
# The commands CI calls. Dependencies in the same file stay editable.
COMMAND = re.compile(r'"(?:vendor|build|typecheck|test|test:browser|eval)"\s*:')
FIXTURES = [p.name for p in (Path(__file__).parents[2] / "fixtures/controlled").glob("*_*")]
PARTS = ["carriage_plate", "linear_rail", "rail_bearing", "motor_mount", "nema17_motor", "foot_pad", "leg_tube"]
EXAM = re.compile(r"fixtures/controlled|truth\.json|quality-facts|fresh_pairs|\b(?:" + "|".join(FIXTURES) + r")\b"
                  + r"|[\"'`](?:" + "|".join(PARTS) + r")[\"'`]")
MAX_ADDED = 600


def check(files, revert=False):
    problems = []
    added = test_added = test_removed = 0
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
        if GENERATED.search(name):
            continue
        if is_test:
            test_added += f["additions"]
            test_removed += f["deletions"]
            if f["status"] == "removed":
                problems.append(f"{name}: deletes a test file")
        elif CODE.search(name):
            added += f["additions"]
        if not CODE.search(name) and not name.endswith("package.json"):
            continue
        patch = f.get("patch") or ""
        if f["additions"] and not patch:
            problems.append(f"{name}: change is too large to inspect")
        if name.endswith("package.json"):
            if any(line[:1] in "+-" and COMMAND.search(line) for line in patch.splitlines()):
                problems.append(f"{name}: changes a command that CI runs")
            continue
        # Join the added lines, because formatters put an empty catch on two lines.
        text = "\n".join(line[1:] if line.startswith("+") else "\0" for line in patch.splitlines() if line[:1] != "-")
        rules = [(SKIP, "skips or narrows a test"), (SILENCE, "silences an error")]
        if not is_test:
            rules.append((EXAM, "product code mentions test data"))
        for rule, why in rules:
            for hit in rule.finditer(text):
                problems.append(f"{name}: {why}: {' '.join(hit.group().split())[:80]}")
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
