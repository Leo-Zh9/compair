"""Put the results that are there into the JSON report and the job summary.

A changed file without a result was not compared, because the run was stopped. See compare.py for the results.
"""

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import added_copies
import render_comment
import result_file

FOLDER = Path(os.environ["RUNNER_TEMP"])
RESULTS = FOLDER / "compair-json"
RENDER = Path(__file__).with_name("render_comment.py")
# Workflows can stop the job after five minutes, so the review ends before that unless they set another limit.
DEFAULT = 220
# An Action that says what a stopped review did not compare turns the default off with COMPAIR_DEFAULT_LIMIT=0.
TIME_LIMIT = int(os.environ.get("COMPAIR_TIME_LIMIT") or os.environ.get("COMPAIR_DEFAULT_LIMIT") or DEFAULT)
CHANGES = 50_000  # in all files together. Every one costs time after the comparisons, which have used up theirs.
PREVIEW = 100 * 1024 * 1024  # bytes. The page does not open a larger file from GitHub.
STARTED = int((FOLDER / "compair-started").read_text())  # seconds since 1970
WHY = {"65": "It is outside the supported formats.", "66": "a file is damaged",  # unless the tool says more
       "124": "ran out of time", "137": "needed too much memory", "many": "has too many changes to show",
       "": "the run was stopped"}
SAID = re.compile(r"^(?:The files could not be compared\.|compair:) (.+)$", re.M)  # review.mjs, compare.py and compair
PATH = re.compile(r"(?<![\w.])[/\\]\w")  # the start of an absolute path


def read(path, largest=5_000_000):
    """The text of a file that this Action wrote, or nothing when it is not there."""
    if not path.is_file():
        return ""
    with path.open("rb") as file:
        return file.read(largest).decode("utf-8", "replace")


def name(path):
    """A file name as literal text on one line, whatever it contains."""
    return "`" + re.sub(r"[\x00-\x1f\x7f`]", " ", path) + "`"


def is_step(*paths):
    return all(re.search(r"\.ste?p$", path, re.I) for path in paths)


def policy():
    """The change categories that fail-on names."""
    return {name for part in os.environ.get("FAIL_ON", "").split(",") if (name := part.strip())}


def wrong_input():
    """What is wrong with fail-on, unit or surface-threshold, or nothing. Such a value would switch the policy off,
    or leave every mesh not compared, with a green check."""
    if unknown := sorted(policy() - result_file.CATEGORIES):
        return (f"fail-on has no category '{unknown[0]}'. Separate the names with commas: "
                f"{', '.join(sorted(result_file.CATEGORIES))}.")
    unit = os.environ.get("COMPAIR_UNIT") or "mm"
    if unit not in ("mm", "cm", "m", "in"):
        return f"unit must be mm, cm, m or in. It is '{unit}'."
    threshold = os.environ.get("COMPAIR_THRESHOLD") or "0.15"
    try:
        usable = 0.001 <= float(threshold) <= 100
    except ValueError:
        usable = False
    if not usable:
        return f"surface-threshold must be a number of millimetres from 0.001 to 100. It is '{threshold}'."


def tool_reason(log):
    """Why a tool failed, from the last line in which it says so, or nothing. The words can come from a file,
    so only plain ones without a path of the runner are passed on."""
    said = SAID.findall(log)
    reason = re.sub(r"^extract .*?\.ste?p: ", "", said[-1].strip(), flags=re.I) if said else ""
    if result_file.sentence(reason) and not PATH.search(reason):
        return reason[0].upper() + reason[1:].rstrip(".") + "."


def copies_among(base, head, files, fail_on):
    """The added files that are exact copies of unchanged ones. Where that decides the check, the time limit
    of the review does not end the search."""
    decides, seconds = "added" in fail_on, added_copies.TIMEOUT
    if TIME_LIMIT and not decides:
        seconds = min(seconds, STARTED + TIME_LIMIT - time.time())
    return added_copies.existing_copies(base, head, [new for status, _, new in files if status == "A"], seconds, decides)


def read_files():
    """The changed files as status, old path and new path."""
    fields = iter(os.fsdecode((FOLDER / "compair-files").read_bytes()).split("\0")[:-1])
    files = []
    for status in fields:
        old = next(fields)
        files.append((status, old, next(fields) if status.startswith("R") else old))
    return files


def collect(files, fail_on, prints, example=False, copies=()):
    """Return the record of each file, given with its number, the detailed report, and whether the check fails."""
    records, text, failed = [], [], False
    room = 5 * result_file.LARGEST  # for the reports of all files together, which are in memory at once
    left = CHANGES
    combined_done = read(RESULTS / "prints.done") if prints else ""
    combined_incomplete = {}
    if combined_done == "0":
        try:
            raw = json.loads(read(RESULTS / "prints-incomplete.json") or "{}")
            if isinstance(raw, dict):
                combined_incomplete = {str(k): str(v) for k, v in raw.items()}
        except ValueError:
            pass
    combined_steps = []
    for i, (status, old, new) in files:
        record = {"fileStatus": status, "basePath": old, "headPath": new, "state": "analyzed"}
        if status in ("A", "D"):
            word, gone = ("Added", "basePath") if status == "A" else ("Deleted", "headPath")
            evidence = status == "A" and new in copies
            note = " (exact Git blob match with an unchanged file)" if evidence else ""
            if status == "A" and (found := result_file.load_contents(RESULTS / f"{i}.added.json")):
                record["contents"] = found
            text.append(f"- {word} {name(new)}{render_comment.contents(record)}{note}\n")
            if evidence:
                record["exactExistingBlob"] = True
            # To a policy a deleted file is removed and a new one is added. A copy of a file that is there adds nothing.
            category = "added" if status == "A" else "removed"
            if category in fail_on and not evidence:
                record["reviewRequired"], failed = True, True
                text.append(f"**Review required.** `fail-on: {category}` matches this file.\n")
            records.append({**record, gone: None, "state": word.lower()})
            continue
        code, _, attempt = read(RESULTS / f"{i}.done").partition(" ")
        details = read(RESULTS / f"{i}.{attempt}.md")
        compared = code in ("0", "1")
        if (RESULTS / f"{i}.large").exists():
            record["previewable"] = False
        if compared:
            try:
                path = RESULTS / f"{i}.{attempt}/report.json"
                report = result_file.load(path, min(result_file.LARGEST, room))
                room -= path.stat().st_size
                changes = len(report.get("changes") or [])
                if changes > left:
                    code, compared = "many", False
                else:
                    left -= changes
                    record["report"] = report
                    # Whatever the comment cannot show must cost this file only, and not the comment.
                    render_comment.render({"baseCommit": "", "headCommit": "", "files": [record]}, "full", None)
            except Exception as error:
                print(f"::warning::The result of file {i + 1} cannot be used ({type(error).__name__}).", file=sys.stderr)
                record.pop("report", None)
                code, compared = "2", False
        # An example that did not work, or not in time, is not shown.
        if example and (code != "0" or timed_out(record)):
            continue
        if compared:
            text.append("\n" + result_file.plain(details))
            if code == "1":
                record["state"], failed = "review_required", True
                text.append("**Review required.** This revision matches the configured failure policy.\n")
        else:
            # That is no fault of the pull request, unless a policy had to be checked.
            failed = failed or bool(fail_on)
            record["state"] = {"65": "unsupported", "": "not_finished"}.get(code, "comparison_failed")
            record["reason"] = WHY.get(code, "the comparison failed")
            if code in ("65", "66") and result_file.sentence(details.strip()):
                record["reason"] = details.strip()
            elif code == "2" and (said := tool_reason(read(RESULTS / f"{i}.{attempt}.log"))):
                record["reason"] = said
            text.append(f"\n**Not compared:** {name(new)}. {record['reason'][:1].upper()}{record['reason'][1:].removesuffix('.')}.\n")
        if prints and compared and is_step(old, new):
            # No policy is about prints, so a slow Git LFS store does not fail the check.
            if combined_done:
                combined_steps.append(record)
                if combined_done != "0":
                    record["printCheck"] = WHY.get(combined_done, "it failed")
                elif str(i) in combined_incomplete:
                    record["printCheck"] = combined_incomplete[str(i)]
            else:
                code = read(RESULTS / f"{i}.prints.done")
                if code == "0":
                    text.append("\n" + result_file.plain(read(RESULTS / f"{i}.reprint")))
                else:
                    record["printCheck"] = WHY.get(code, "it failed")
                    text.append(f"\n**Print check not finished.** Reason: {record['printCheck']}.\n")
        records.append(record)
    if combined_steps:
        if combined_done == "0":
            text.append("\n" + result_file.plain(read(RESULTS / "reprint")))
        else:
            text.append(f"\n**Print check not finished.** Reason: {WHY.get(combined_done, 'it failed')}.\n")
    return records, "".join(text), failed


def tells(record):
    """How much an example shows: 2 for a change that a reviewer looks for, 1 for any other difference, 0 for none."""
    report = record.get("report", {})
    found = {change["category"] for change in report.get("changes") or []}
    if found - {"metadata_changed", "hierarchy_changed", "geometry_inconclusive", "unresolved_identity"}:
        return 2
    return int(bool(found) or any(remark["differs"] for remark in report.get("remarks") or []))


def choose_example(examples, files):
    """The commit that shows the most, the latest of them, and up to three of its files. Nothing when none was compared.
    The commit also gets the number of its files that could not be compared."""
    best, shown = {}, []
    for example in examples:
        found, failed = [], 0
        for i in range(example["first"], example["first"] + example["count"]):
            records, *_ = collect([(i, files[i])], (), False, example=True)
            found += [(-tells(record), i) for record in records]
            failed += not records and (RESULTS / f"{i}.done").exists()  # not those that it was not the turn of
        if found and (not shown or min(found)[0] < shown[0][0]):
            best, shown = {**example, "failed": failed}, sorted(found)[:3]
    return best, [(i, files[i]) for i in sorted(i for _, i in shown)]


def timed_out(record):
    """Whether a file or one of its parts ran out of time."""
    evidence = [change.get("evidence") for change in record.get("report", {}).get("changes") or []]
    return record.get("reason") == WHY["124"] or any(isinstance(e, dict) and e.get("timed_out") for e in evidence)


def write_report(target, base, head, records, **more):
    report = {"schemaVersion": 1, "tool": result_file.REPORT_TOOL_V1, "baseCommit": base, "headCommit": head, "files": records, **more}
    # A file also has a limit of its own, which has nothing to do with this one.
    if TIME_LIMIT and (RESULTS / "review-limit").exists() and any(map(timed_out, records)):
        report["timeLimitSeconds"] = TIME_LIMIT
    target.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report


def table(failed):
    """The top of the job summary. It starts like the comment, which GitHub does not let a fork post."""
    run = subprocess.run([sys.executable, "-I", RENDER, "--summary"], stdout=subprocess.PIPE,
                         env={**os.environ, "REPORT_FAILED": str(failed).lower()})
    return None if run.returncode else run.stdout


def main():
    base, head = os.environ["BASE"], os.environ["HEAD"]
    fail_on, prints = policy(), bool(os.environ.get("STL_DIR"))
    files, notes = read_files(), read(FOLDER / "compair-notes")
    setup, example = json.loads(read(FOLDER / "compair-setup.json") or "{}"), FOLDER / "compair-example.json"
    example.write_text("")
    if setup:
        # The files are those of earlier changes, without a policy. This pull request itself has none.
        shown, chosen = choose_example(setup["examples"], files)
        records, details, failed = collect(chosen, (), False, example=True)
        if records:
            setup["example"] = shown
            (FOLDER / "compair-setup.json").write_text(json.dumps(setup), encoding="utf-8")
            write_report(example, shown["base"], shown["head"], records)
            details = f"## Detailed report of the example\n\nCompared `{shown['base'][:10]}` → `{shown['head'][:10]}`\n\n" + details
        files, records = [], []
    else:
        records, details, failed = collect(enumerate(files), fail_on, prints, copies=copies_among(base, head, files, fail_on))
        details = f"## Detailed report\n\nCompared `{base[:10]}` → `{head[:10]}`\n\n" + details + notes
    if limit := write_report(FOLDER / "compair-report.json", base, head, records).get("timeLimitSeconds"):
        print(f"::warning::The time limit of {limit} seconds was not enough to check everything.", file=sys.stderr)

    top = table(failed)
    if top is None and example.stat().st_size:
        # Try again without the example. The numbers of files stay, also in the comment.
        example.write_text("")
        details, top = "", table(failed)
    if top is None:
        print("::warning::Could not format the table of changes. The job summary has the detailed report only.", file=sys.stderr)
    report = os.fsencode(details)
    if len(report) > 900_000:
        # GitHub drops a summary of more than 1 MiB. What comes before the report is always below 110 kB.
        report = report[:900_000].rpartition(b"\n")[0] + (
            b"\n\n**The rest of this report is too long to show here.** The JSON file under Artifacts on this page has everything.\n")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "ab") as summary:
        summary.write((top or b"") + b"\n" + report)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        output.write(f"changed-files={len(files)}\nfailed={str(failed).lower()}\njson-report={FOLDER / 'compair-report.json'}\n")
    (RESULTS / "reported").touch()  # the job summary is there for the comment to point to


if __name__ == "__main__":
    if "--check-inputs" not in sys.argv:
        main()
    elif problem := wrong_input():
        # On one line: GitHub reads a line that starts with :: as a command.
        sys.exit("::error::" + re.sub(r"[\x00-\x1f\x7f]", " ", problem))
