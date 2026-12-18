"""Render a bounded PR comment from the existing report, without running CAD again."""

import json
import os
import re
from pathlib import Path
from urllib.parse import quote, urlencode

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


def source(file, report, repo, compact=False):
    """Link the matching revision even for deleted and renamed files."""
    def side(key):
        path = file[key + "Path"]
        title = code(path.rsplit("/", 1)[-1] if compact else path)
        if not repo:
            return title
        escaped = quote(os.fsencode(path))
        if len(escaped) > 1500:
            return code(path)
        return f"[{title}]({repo}/blob/{report[key + 'Commit']}/{escaped})"

    if file["fileStatus"].startswith("R"):
        return side("base") + " → " + side("head")
    return side("head" if file.get("headPath") else "base")


def count(n, unit):
    return f"{n} {unit}" + ("" if n == 1 else "s")


def preview_link(report, files, repo, public, pr, run, unit, tolerance):
    # Only public GitHub.com revisions are eligible. Private paths never enter a viewer URL.
    if not public or not repo or not re.fullmatch(r"https://github.com/[\w.-]+/[\w.-]+", repo):
        return None
    if not all(re.fullmatch(r"[0-9a-f]{40}", report[k]) for k in ("baseCommit", "headCommit")):
        return None
    args = dict(repo=repo.removeprefix("https://github.com/"), pr=pr, run=run,
                base=report["baseCommit"], head=report["headCommit"], unit=unit, t=tolerance)
    prefix = "https://datum-diff.vercel.app/compare/?preview=1#" + urlencode(args)
    pairs = []
    for f in files:
        if f["state"] not in ("analyzed", "review_required") or not (f.get("basePath") and f.get("headPath")):
            continue
        paths = (f["basePath"], f["headPath"])
        if any(re.search(r"[\x00-\x1f\x7f\\\ud800-\udfff]", path) for path in paths):
            continue
        pair = "&" + urlencode({"old": paths[0], "new": paths[1]})
        if len(prefix) + sum(map(len, pairs)) + len(pair) <= 1800:
            pairs.append(pair)
        if len(pairs) == 3:
            break
    if not pairs:
        return None
    label = "Preview in Datum" if len(pairs) == len(files) else f"Preview {count(len(pairs), 'file')}"
    return f"**[{label}]({prefix}{''.join(pairs)})**"


def render(report, detail, url, failed=False, prints=False, repo=None, *, public=False,
           pr="", run="", unit="mm", tolerance="0.15", artifact=""):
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

    ordered = sorted(files, key=rank)
    preview = preview_link(report, ordered, repo, public, pr, run, unit, tolerance)
    links = [preview] if preview else []
    if not public:
        links.append("[Compare local files](https://datum-diff.vercel.app/compare/?files=1)")
    links.append(f"[Full report]({url})")
    if artifact and artifact.startswith(f"{url}/artifacts/") and artifact.rsplit("/", 1)[1].isdigit():
        links.append(f"[JSON]({artifact})")
    revision = code(report["headCommit"][:8])
    if repo:
        revision = f"[{revision}]({repo}/commit/{report['headCommit']})"
    brand = '<img src="https://datum-diff.vercel.app/icon.svg" width="22" height="22" alt=""> **Datum**'
    lines = ["<!-- datum-revision-report -->", brand + " · CAD review · " + " · ".join(parts),
             "", " · ".join([*links, revision])]
    if detail == "brief":
        return "\n".join(lines)

    rows = []
    names = [(f.get("headPath") or f["basePath"]).rsplit("/", 1)[-1] for f in ordered[:3]]
    for file, name in zip(ordered, names):
        compact = names.count(name) == 1 and not file["fileStatus"].startswith("R")
        title = source(file, report, repo, compact)
        items = sorted(changes(file), key=priority)
        if items:
            line = " · ".join(map(describe, items[:2]))
            if len(items) > 2:
                line += f" · [{len(items) - 2} more]({url})"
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
                 bool(os.getenv("STL_DIR")), "{GITHUB_SERVER_URL}/{REPO}".format_map(os.environ),
                 public=os.getenv("REPO_VISIBILITY") == "public", pr=os.environ["PR"], run=os.environ["GITHUB_RUN_ID"],
                 unit=os.getenv("DATUM_UNIT", "mm"), tolerance=os.getenv("DATUM_THRESHOLD", "0.15"),
                 artifact=os.getenv("ARTIFACT_URL", "")))
