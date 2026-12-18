"""Render a bounded PR comment from the existing report, without running CAD again."""

import json
import os
import re
from pathlib import Path
from urllib.parse import quote

UNCERTAIN = {"geometry_inconclusive", "unresolved_identity"}
LABEL = {
    "geometry_modified": "shape changed",
    "position_modified": "placement changed",
    "quantity_changed": "quantity",
    "geometry_inconclusive": "inconclusive geometry",
    "unresolved_identity": "uncertain match",
}


def code(value):
    clean = re.sub(r"[\x00-\x1f\x7f`]", " ", str(value)).strip()
    return "`" + (clean[:117] + "…" if len(clean) > 120 else clean or "—") + "`"


def describe(change):
    category = change["category"]
    label = LABEL.get(category, category.replace("_", " "))
    field = change.get("field")
    title = code(change.get("name") or "Part")
    evidence = change.get("evidence") or {}
    if field in ("mass (kg)", "limit upper (rad)", "limit lower (rad)"):
        label, unit = {"mass (kg)": ("mass", "kg"), "limit upper (rad)": ("upper limit", "rad"),
                       "limit lower (rad)": ("lower limit", "rad")}[field]
        return f"{title} {label} {code(change.get('before', '—'))} → {code(change.get('after', '—'))} {unit}"
    if field or category == "quantity_changed":
        before, after = code(change.get("before", "—")), code(change.get("after", "—"))
        return f"{title} {code(field) if field else label} {before} → {after}"
    if evidence.get("max_sample_mm") is not None:
        prefix = "" if change.get("name") == "Mesh" else title + " "
        return f"{prefix}shape changed · {evidence['max_sample_mm']:.4g} mm peak sampled difference"
    if evidence.get("translation_mm") and not evidence.get("rotation_deg"):
        return f"{title} moved {evidence['translation_mm']:.4g} mm"
    return f"{title} {label}"


def changes(file):
    return file.get("report", {}).get("changes") or []


def source(file, report, repo):
    """Link the matching revision even for deleted and renamed files."""
    def side(key):
        path = file[key + "Path"]
        if not repo:
            return code(path)
        escaped = quote(os.fsencode(path))
        if len(escaped) > 1500:
            return code(path)
        return f"[{code(path)}]({repo}/blob/{report[key + 'Commit']}/{escaped})"

    if file["fileStatus"].startswith("R"):
        return side("base") + " → " + side("head")
    return side("head" if file.get("headPath") else "base")


def count(n, unit):
    return f"{n} {unit}" + ("" if n == 1 else "s")


def render(report, detail, url, failed=False, prints=False, repo=None):
    files = report["files"]
    total = sum(len(changes(f)) for f in files)
    errors = sum(f["state"] == "comparison_failed" for f in files)
    policies = sum(f["state"] == "review_required" for f in files)
    uncertain = sum(c["category"] in UNCERTAIN for f in files for c in changes(f))
    unpaired = sum(f["state"] in ("added", "deleted") for f in files)

    parts = [count(len(files), "file")]
    if total:
        parts.append(count(total, "change"))
    elif not (errors or unpaired):
        parts.append("no changes detected within supported checks" if files else "no CAD files changed")
    if unpaired:
        parts.append(f"{unpaired} added or deleted without comparison")
    if errors:
        parts.append(f"**{errors} failed to compare**")
    if policies:
        parts.append(f"**Policy matched on {count(policies, 'file')}**")
    if uncertain:
        parts.append(f"**{uncertain} inconclusive**")
    if failed and not (errors or policies):
        parts.append("**Check incomplete**")
    if prints:
        parts.append("See job summary for print checks")
    lines = ["<!-- datum-revision-report -->", "**CAD review** · " + " · ".join(parts), "",
             f"{code(report['headCommit'][:10])} · [Open report]({url})"]
    if detail == "brief":
        return "\n".join(lines)

    def priority(change):
        if change["category"] in UNCERTAIN:
            return 0
        if (change.get("field", "").startswith(("limit ", "mass "))
                or change["category"] in ("geometry_modified", "position_modified")):
            return 1
        return 2

    def rank(file):
        if file["state"] in ("comparison_failed", "review_required"):
            return 0
        if any(c["category"] in UNCERTAIN for c in changes(file)):
            return 1
        return 2 if changes(file) else 3

    rows = []
    for file in sorted(files, key=rank)[:3]:
        title = source(file, report, repo)
        items = sorted(changes(file), key=priority)
        if items:
            line = " · ".join(map(describe, items[:2]))
            if len(items) > 2:
                line += f" · +{len(items) - 2} more"
        else:
            line = {"added": "added", "deleted": "deleted",
                    "comparison_failed": "**comparison failed**"}.get(
                        file["state"], "no changes detected within supported checks")
        rows.append(f"- {title} — {line}")
    if len(files) > 3:
        rows.append(f"- {count(len(files) - 3, 'more file')} in the report")
    if rows:
        lines[2:2] = ["", *rows]
    if detail == "full" and total:
        lines.extend(["", "<details><summary>All change records</summary>", ""])
        size = len("\n".join(lines).encode())
        for file in files:
            for change in changes(file):
                row = f"- {code(file['headPath'] or file['basePath'])} — {describe(change)}"
                size += 1 + len(row.encode())
                if size > 64000:
                    lines.extend(["", "See the report for remaining records.", "", "</details>"])
                    return "\n".join(lines).replace("All change records", "Change records", 1)
                lines.append(row)
        lines.extend(["", "</details>"])
    return "\n".join(lines)


if __name__ == "__main__":
    data = json.loads((Path(os.environ["RUNNER_TEMP"]) / "datum-report.json").read_text())
    link = "{GITHUB_SERVER_URL}/{REPO}/actions/runs/{GITHUB_RUN_ID}".format_map(os.environ)
    print(render(data, os.environ["COMMENT_DETAIL"], link, os.environ["REPORT_FAILED"] == "true",
                 bool(os.getenv("STL_DIR")), "{GITHUB_SERVER_URL}/{REPO}".format_map(os.environ)))
