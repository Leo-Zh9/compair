"""Local planning only: a selected prior report is not an approval or a receipt."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).parent))
import result_file

GIT = re.compile(r"[0-9a-f]{40}")
SHA256 = re.compile(r"[0-9a-f]{64}")
REPO = re.compile(r"[a-z0-9-]+/[a-z0-9_.-]+")
MAX_REPORT = 5 * result_file.LARGEST + 2_000_000
MAX_METADATA = 1_000_000


def need(condition, reason):
    if not condition:
        raise ValueError(reason)


def pin(value, pattern):
    return type(value) is str and pattern.fullmatch(value) is not None and value.strip("0") != ""


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def unique(items):
    result = {}
    for key, value in items:
        need(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def read_json(path, limit):
    raw = result_file.read(Path(path), limit)
    value = json.loads(raw, object_pairs_hook=unique, parse_float=result_file.finite,
                       parse_constant=result_file.finite)
    need(type(value) is dict, "invalid JSON object")
    return value, digest(raw)


def git(*args):
    run = subprocess.run(["git", "--no-replace-objects", *args], stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, text=True, timeout=15,
                         env={**os.environ, "GIT_NO_LAZY_FETCH": "1",
                              "GIT_OPTIONAL_LOCKS": "0", "GIT_ALLOW_PROTOCOL": ""})
    need(run.returncode == 0, "Git revision or ancestry could not be verified")
    return run.stdout.strip()


def commit(value):
    need(pin(value, GIT), "invalid commit pin")
    need(git("cat-file", "-t", value) == "commit", "object is not a commit")
    return value


def identity(event_path):
    need(os.environ.get("GITHUB_EVENT_NAME") == "pull_request", "not a pull request event")
    event, _ = read_json(event_path, MAX_METADATA)
    pr = event.get("pull_request")
    need(type(pr) is dict, "missing pull request")
    repo = os.environ.get("GITHUB_REPOSITORY", "").lower()
    need(REPO.fullmatch(repo) is not None, "invalid repository")
    repository = event.get("repository")
    need(type(repository) is dict and type(repository.get("id")) is int
         and repository["id"] > 0, "missing repository identity")
    repo_id = repository["id"]

    def same(value):
        return (type(value) is dict and type(value.get("full_name")) is str
                and value["full_name"].lower() == repo
                and type(value.get("id")) is int and value["id"] == repo_id)

    head, target = pr.get("head"), pr.get("base")
    need(same(repository) and type(head) is dict and type(target) is dict
         and same(head.get("repo")) and same(target.get("repo")), "repository or fork mismatch")
    number = pr.get("number")
    need(type(number) is int and 0 < number < 10**16
         and type(event.get("number")) is int and event["number"] == number, "pull request mismatch")
    need(git("rev-parse", "--is-shallow-repository") == "false", "shallow checkout")
    h, t = commit(head.get("sha")), commit(target.get("sha"))
    bases = git("merge-base", "--all", t, h).splitlines()
    need(len(bases) == 1, "ambiguous merge base")
    b = commit(bases[0])
    return {"repo": repo, "repositoryId": repo_id, "pr": number, "baseCommit": b, "headCommit": h}


def report_pin(path, base, head, time_limit):
    report, sha = read_json(path, MAX_REPORT)
    required = {"schemaVersion", "tool", "baseCommit", "headCommit", "files"}
    need(required <= report.keys() <= required | {"timeLimitSeconds"}
         and type(report["schemaVersion"]) is int and report["schemaVersion"] == 1
         and report["tool"] in (result_file.REPORT_TOOL_V1, result_file.EARLIER_REPORT_TOOL)
         and report["baseCommit"] == base and report["headCommit"] == head
         and type(report["files"]) is list, "report identity or schema mismatch")
    if "timeLimitSeconds" in report:
        need(type(report["timeLimitSeconds"]) is int and 0 < report["timeLimitSeconds"] <= 999999
             and report["timeLimitSeconds"] == time_limit, "report time limit mismatch")
    for row in report["files"]:
        need(type(row) is dict and type(row.get("fileStatus")) is str
             and re.fullmatch(r"[ADMT]|R[0-9]{0,3}", row["fileStatus"]) is not None,
             "invalid file status")
        status = row["fileStatus"]
        state = row.get("state")
        need("basePath" in row and "headPath" in row
             and (row["basePath"] is None if status == "A" else type(row["basePath"]) is str and bool(row["basePath"]))
             and (row["headPath"] is None if status == "D" else type(row["headPath"]) is str and bool(row["headPath"])),
             "invalid file paths")
        if status in ("A", "D"):
            need(state == ("added" if status == "A" else "deleted") and "report" not in row,
                 "invalid unpaired file")
        elif state in ("analyzed", "review_required"):
            need(type(row.get("report")) is dict, "missing compared file report")
            result_file.check(row["report"])
        else:
            need(state in ("unsupported", "not_finished", "comparison_failed")
                 and type(row.get("reason")) is str and "report" not in row, "invalid incomplete file")
    return sha


def settings(args):
    need(pin(args.engine_sha256, SHA256), "missing exact engine digest")
    need(re.fullmatch(r"(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,12})?", args.threshold)
         and 0.001 <= float(args.threshold) <= 100, "invalid surface threshold")
    need(re.fullmatch(r"0|[1-9][0-9]{0,5}", args.time_limit), "invalid time limit")
    need(bool(args.paths.strip()) and all(len(value) <= 32768
         for value in (args.paths, args.stl_dir, args.fail_on)), "invalid effective scope")
    # Raw scope values are hashed, not emitted; equality is deliberately strict.
    scope = json.dumps([args.paths, args.stl_dir, args.fail_on], ensure_ascii=True, separators=(",", ":"))
    return {"engineSha256": args.engine_sha256, "scopeSha256": digest(scope.encode("utf-8")),
            "settings": {"unit": args.unit, "surfaceThreshold": args.threshold,
                         "timeLimitSeconds": int(args.time_limit)}}


def sidecar(args, context):
    configured = settings(args)
    return {"schema": 1, "kind": "compair.overall-report-pin", **context, **configured,
            "reportSha256": report_pin(args.report, context["baseCommit"], context["headCommit"],
                                       configured["settings"]["timeLimitSeconds"])}


def plan(args, current):
    previous = commit(args.previous_head)
    need(pin(args.previous_report_sha256, SHA256) and pin(args.previous_sidecar_sha256, SHA256),
         "missing explicit previous selection")
    old, sha = read_json(args.previous_sidecar, MAX_METADATA)
    need(sha == args.previous_sidecar_sha256, "selected sidecar digest mismatch")
    old_sha = report_pin(args.previous_report, current["baseCommit"], previous,
                         current["settings"]["timeLimitSeconds"])
    need(old_sha == args.previous_report_sha256, "selected report digest mismatch")
    expected = {**current, "headCommit": previous, "reportSha256": old_sha}
    # Exact schema and values, including repository/PR, merge base, settings and engine.
    need(type(old.get("schema")) is int and type(old.get("repositoryId")) is int
         and type(old.get("pr")) is int and type(old.get("settings")) is dict
         and type(old["settings"].get("timeLimitSeconds")) is int
         and old == expected, "previous sidecar context mismatch")
    git("merge-base", "--is-ancestor", current["baseCommit"], previous)
    git("merge-base", "--is-ancestor", previous, current["headCommit"])
    return {"schema": 1, "kind": "compair.followup-plan", "scope": "delta_only",
            "state": "same_head" if previous == current["headCommit"] else "planned",
            "repo": current["repo"], "pr": current["pr"],
            "overallBaseCommit": current["baseCommit"], "baseCommit": previous,
            "headCommit": current["headCommit"], "previousReportSha256": old_sha,
            "overallReportSha256": current["reportSha256"],
            "engineSha256": current["engineSha256"], "scopeSha256": current["scopeSha256"],
            "settings": current["settings"], "approvalTransferred": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("record", "plan"))
    parser.add_argument("--event", required=True)
    parser.add_argument("--report", required=True)
    parser.add_argument("--engine-sha256", required=True)
    parser.add_argument("--paths", required=True)
    parser.add_argument("--unit", required=True, choices=("mm", "cm", "m", "in"))
    parser.add_argument("--threshold", required=True)
    parser.add_argument("--time-limit", required=True)
    parser.add_argument("--stl-dir", required=True)
    parser.add_argument("--fail-on", required=True)
    for option in ("previous-head", "previous-report", "previous-report-sha256",
                   "previous-sidecar", "previous-sidecar-sha256"):
        parser.add_argument("--" + option)
    args = parser.parse_args()
    try:
        current = sidecar(args, identity(args.event))
        if args.mode == "plan":
            need(all((args.previous_head, args.previous_report, args.previous_report_sha256,
                      args.previous_sidecar, args.previous_sidecar_sha256)), "missing previous selection")
            current = plan(args, current)
        print(json.dumps(current, sort_keys=True, separators=(",", ":")))
    except (ValueError, OSError, RecursionError, MemoryError, TypeError, KeyError, subprocess.TimeoutExpired):
        # Do not echo paths, filenames, JSON or user-controlled Git errors in CI logs.
        print("Follow-up unavailable: report, selection, settings or Git context not verified.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
