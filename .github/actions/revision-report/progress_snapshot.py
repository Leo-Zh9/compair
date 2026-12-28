"""Draft local progress envelope for #172. Not a privileged transport.

Only counts, file numbers and allowlisted lifecycle states leave this process.
No raw renderer input, paths, evidence, report text or failure-policy decisions.
This is not the final artifact. A same-UID worker is not a security boundary;
a real remote publisher still requires independent isolation and validation.
"""

from collections import Counter
import json
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import result_file
FOLDER = Path(os.environ["RUNNER_TEMP"])
RESULTS = FOLDER / "datum-json"

MARKER = re.compile(rb"(0|1|2|65|66|124|137) ([12])")
MAX_REPORT = 2_000_000
MAX_FILES = 10_000
MAX_SNAPSHOT_BYTES = 20_000_000


def plan():
    raw = result_file.read(FOLDER / "datum-files", 2_000_000)
    if raw and not raw.endswith(b"\0"):
        raise ValueError("incomplete file plan")
    fields = iter(raw.split(b"\0")[:-1])
    files = []
    for status in fields:
        if not re.fullmatch(rb"[ADMTU]|R(?:[0-9]{3})?", status):
            raise ValueError("unknown planned status")
        if not next(fields, None):
            raise ValueError("missing planned path")
        if status.startswith(b"R") and not next(fields, None):
            raise ValueError("missing rename destination")
        files.append(status)
        if len(files) > MAX_FILES:
            raise ValueError("too many planned files for progress")
    return files


def state(i, status, budget):
    if status in (b"A", b"D"):
        return "added" if status == b"A" else "deleted"
    try:
        marker = result_file.read(RESULTS / f"{i}.done", 32)
    except FileNotFoundError:
        return "pending"
    except (OSError, ValueError):
        return "invalid"
    matched = MARKER.fullmatch(marker)
    if not matched:
        return "invalid"
    code, attempt = matched.groups()
    if code not in (b"0", b"1"):
        return {b"65": "unsupported", b"124": "timeout", b"137": "memory"}.get(code, "comparison_failed")
    if budget[0] < MAX_REPORT:
        return "not_inspected"
    budget[0] -= MAX_REPORT
    try:
        data = result_file.read(RESULTS / f"{i}.{attempt.decode('ascii')}/report.json", MAX_REPORT)
        budget[0] += MAX_REPORT - len(data)
        report = json.loads(data, parse_float=result_file.finite, parse_constant=result_file.finite)
        result_file.check(report)
        if "changes" not in report or (report["changes"] is not None and type(report["changes"]) is not list):
            return "invalid"
        changes = report.get("changes") or []
        limited = bool(report.get("coverage") or report.get("undrawn"))
        limited |= any(r.get("differs") or r.get("kind") in ("not_compared", "left_out", "below_threshold")
                       for r in report.get("remarks") or [])
        for change in changes:
            evidence = change.get("evidence")
            evidence = evidence if isinstance(evidence, dict) else {}
            limited |= (change["category"] in ("geometry_inconclusive", "unresolved_identity")
                        or bool(evidence.get("timed_out") or evidence.get("rounding_mm"))
                        or evidence.get("shape_compared") is False)
        return "analyzed_with_limits" if limited else "analyzed"
    except result_file.TooLarge:
        return "not_inspected"
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, MemoryError):
        return "invalid"


def snapshot(base, head):
    if not all(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", rev) for rev in (base, head)):
        raise ValueError("progress requires immutable commit hashes")
    if result_file.read(FOLDER / "datum-setup.json", 2_000_000):
        raise ValueError("progress snapshots do not apply to setup examples")
    if RESULTS.is_symlink():
        raise ValueError("linked results directory")
    budget = [MAX_SNAPSHOT_BYTES]
    records = [{"file": i, "state": state(i, status, budget)} for i, status in enumerate(plan())]
    counts = Counter(r["state"] for r in records)
    unpaired = counts["added"] + counts["deleted"]
    processed = len(records) - counts["pending"]
    analyzed = counts["analyzed"] + counts["analyzed_with_limits"]
    return {
        "stage": "running", "baseCommit": base, "headCommit": head,
        "total": len(records), "processed": processed,
        "analyzed": counts["analyzed"], "analyzedWithLimits": counts["analyzed_with_limits"],
        "unpaired": unpaired, "notInspected": counts["not_inspected"],
        "failedComparisons": processed - unpaired - analyzed - counts["not_inspected"],
        "files": records,
    }


if __name__ == "__main__":
    target = FOLDER / "compair-progress.json"
    content = json.dumps(snapshot(os.environ["BASE"], os.environ["HEAD"]), indent=2) + "\n"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=FOLDER, delete=False) as file:
        file.write(content)
        part = Path(file.name)
    part.replace(target)
