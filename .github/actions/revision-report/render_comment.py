"""Render a bounded PR comment from the existing report, without running CAD again."""

import json
import os
import re
from decimal import Decimal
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
    # GitHub splits tables on pipes even inside inline code.
    clean = clean.encode("utf-8", "replace").decode()
    clean = clean[:117] + "…" if len(clean) > 120 else clean or "—"
    return "`" + clean.replace("|", r"\|") + "`"


NUMBER = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d{1,3})?")
BOX = re.compile(r"((?:visual|collision)(?: \d+)?) geometry box size \(m\)")
UNITS = re.compile(r"(.+) \((kg|rad|m|mm|m/s|rad/s|N|N·m|kg·m²|°)\)")


def dimensions(before, after, scale=1):
    if not all(side is None or (len(side) == 3 and all(NUMBER.fullmatch(str(n)) for n in side))
               for side in (before, after)):
        return None

    def side(values):
        if values is None:
            return "—"
        result = []
        for i, n in enumerate(values):
            value = format((Decimal(str(n)) * scale).normalize(), "f")
            if len(value) > 24:
                value = str(Decimal(str(n)) * scale)
            changed = before is not None and after is not None and before[i] != after[i]
            result.append(f"**{value}**" if changed else value)
        return " x ".join(result)

    return f"{side(before)} → {side(after)} mm"


def describe(change):
    """Return the change and result cells. Keep measurements separate from coordinates."""
    category = change["category"]
    title = code(change.get("name") or "Part")
    field = change.get("field") or ""
    before, after = change.get("before"), change.get("after")
    evidence = change.get("evidence")
    evidence = evidence if isinstance(evidence, dict) else {}
    if category in UNCERTAIN:
        return title, "**" + LABEL[category] + "**"
    if field or category in ("quantity_changed", "hierarchy_changed"):
        if not field and category == "hierarchy_changed":
            field = "parent"
        box = BOX.fullmatch(field)
        if box and all(v is None or isinstance(v, str) for v in (before, after)):
            size = dimensions(before.split() if before else None, after.split() if after else None, 1000)
            if size:
                return f"{title} {box[1]} size", size
        match = UNITS.fullmatch(field)
        label, unit = (match[1], " " + match[2]) if match else (field, "")
        label = {"limit upper": "upper limit", "limit lower": "lower limit",
                 "mass": "mass", "": "quantity"}.get(label) or code(label)

        def value(v):
            if v is None:
                return "—"
            return str(v) if NUMBER.fullmatch(str(v)) else code(v)

        return f"{title} {label}", f"{value(before)} → {value(after)}{unit}"
    if category == "geometry_modified":
        if evidence.get("max_sample_mm") is not None:
            prefix = "" if change.get("name") == "Mesh" else title + " "
            return prefix + "Peak surface difference", f"{evidence['max_sample_mm']:.4g} mm (sampled)"
        if isinstance(before, dict) and isinstance(after, dict):
            a, b = before.get("dims_mm"), after.get("dims_mm")
            if isinstance(a, list) and isinstance(b, list) and a != b:
                size = dimensions(a, b)
                if size:
                    return f"{title} size", size
            if before.get("faces") != after.get("faces") and "faces" in before and "faces" in after:
                return f"{title} faces", f"{before['faces']} → {after['faces']}"
    if category == "position_modified":
        distance = evidence.get("translation_mm", evidence.get("centroid_moved_mm"))
        angle = evidence.get("rotation_deg")
        movement = []
        if distance:
            movement.append(f"{distance:.4g} mm")
        if angle:
            movement.append(f"{angle:.4g}°")
        elif evidence.get("turned"):
            movement.append("rotated")
        if movement:
            return f"{title} placement", " · ".join(movement)
    return title, LABEL.get(category, category.replace("_", " "))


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


def preview_links(report, files, repo, public, pr, run, unit, tolerance, brief):
    # Only public GitHub.com revisions are eligible. Private paths never enter a viewer URL.
    if not public or not repo or not re.fullmatch(r"https://github.com/[\w.-]+/[\w.-]+", repo):
        return None
    if not all(re.fullmatch(r"[0-9a-f]{40}", report[k]) for k in ("baseCommit", "headCommit")):
        return None
    args = dict(repo=repo.removeprefix("https://github.com/"), pr=pr, run=run,
                base=report["baseCommit"], head=report["headCommit"], unit=unit, t=tolerance)
    prefix = "https://datum-diff.vercel.app/compare/?preview=1#" + urlencode(args)
    pairs, names = [], []
    for f in files:
        if f["state"] not in ("analyzed", "review_required") or not (f.get("basePath") and f.get("headPath")):
            continue
        paths = (f["basePath"], f["headPath"])
        if any(re.search(r"[\x00-\x1f\x7f\\\ud800-\udfff]", path) for path in paths):
            continue
        pair = "&" + urlencode({"old": paths[0], "new": paths[1]})
        if len(prefix) + sum(map(len, pairs)) + len(pair) + len("&index=2") <= 1800:
            pairs.append(pair)
            names.append(f["headPath"])
        if len(pairs) == 3:
            break
    if not pairs:
        return None
    link = prefix + "".join(pairs)
    if brief or len(pairs) == 1:
        label = "Preview in Datum" if len(files) == len(pairs) else f"Preview {count(len(pairs), 'file')}"
        return f"**[{label}]({link})**"
    short = [name.rsplit("/", 1)[-1] for name in names]
    links = [f"[{code(name if short.count(name) == 1 else names[i])}]({link}&index={i})"
             for i, name in enumerate(short)]
    return "**Preview in Datum** · " + " · ".join(links)


TABLE = ["| File | Change | Result |", "| --- | --- | --- |"]


def priority(change):
    field = change.get("field") or ""
    if change["category"] in UNCERTAIN:
        return 0
    if BOX.fullmatch(field) and field.startswith("visual"):
        return 1
    if field.startswith(("limit ", "mass ")) or change["category"] in ("geometry_modified", "position_modified"):
        return 2
    return 3 if BOX.fullmatch(field) else 4


def change_table(report, ordered, detail, repo, url):
    lines = ["", *TABLE]
    extra = []
    names = [(f.get("headPath") or f["basePath"]).rsplit("/", 1)[-1] for f in ordered[:3]]
    for file, name in zip(ordered, names):
        compact = names.count(name) == 1 and not file["fileStatus"].startswith("R")
        title = source(file, report, repo, compact)
        items = sorted(changes(file), key=priority)
        if not items:
            state = {"added": "Added", "deleted": "Deleted", "comparison_failed": "**Comparison failed**"}.get(
                file["state"], "No changes detected within supported checks")
            lines.append(f"| {title} | {state} | — |")
        for i, item in enumerate(items[:3]):
            change, result = describe(item)
            lines.append(f"| {title if i == 0 else ''} | {change} | {result} |")
        if len(items) > 3:
            extra.append((file, items[3:]))
    if detail == "full":
        extra.extend((f, changes(f)) for f in ordered[3:] if changes(f))
    more = sum(len(items) for _, items in extra)
    if more and (detail == "full" or more <= 9):
        summary = len(lines) + 1
        lines.extend(["", "<details><summary>" + count(more, "more change") + "</summary>", "", *TABLE])
        # Reserve room for three preview URLs, the header and report links.
        size = len("\n".join(lines).encode())
        shown = 0
        for file, items in extra:
            path = file.get("headPath") or file["basePath"]
            name = path.rsplit("/", 1)[-1]
            for i, item in enumerate(items):
                title = code(name if detail == "standard" and names.count(name) == 1 else path) if i == 0 else ""
                change, result = describe(item)
                row = f"| {title} | {change} | {result} |"
                size += 1 + len(row.encode())
                if size > 52000:
                    break
                lines.append(row)
                shown += 1
            if size > 52000:
                break
        lines.extend(["", "</details>"])
        more -= shown
        if more:
            lines[summary] = f"<details><summary>{count(shown, 'more change')}</summary>"
    remaining = []
    if more:
        remaining.append(count(more, "more change"))
    omitted = sum(detail != "full" or not changes(file) for file in ordered[3:])
    if omitted:
        remaining.append(count(omitted, "more file"))
    if remaining:
        lines.extend(["", "[" + " · ".join(remaining) + f"]({url})"])
    return lines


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

    def rank(file):
        if file["state"] in ("comparison_failed", "review_required"):
            return 0
        if any(c["category"] in UNCERTAIN for c in changes(file)):
            return 1
        return 2 if changes(file) else 3

    ordered = sorted(files, key=rank)
    preview = preview_links(report, ordered, repo, public, pr, run, unit, tolerance, detail == "brief")
    links = []
    if not public:
        links.append("[Compare local files](https://datum-diff.vercel.app/compare/?files=1)")
    links.append(f"[Full report]({url})")
    if artifact and artifact.startswith(f"{url}/artifacts/") and artifact.rsplit("/", 1)[1].isdigit():
        links.append(f"[JSON]({artifact})")
    revision = code(report["headCommit"][:8])
    if repo:
        revision = f"[{revision}]({repo}/commit/{report['headCommit']})"
    brand = '<img src="https://datum-diff.vercel.app/icon.svg" width="22" height="22" alt=""> **Datum**'
    lines = ["<!-- datum-revision-report -->", brand + " · " + " · ".join(parts)]
    if preview:
        lines.extend(["", preview])
    if detail != "brief" and ordered:
        lines.extend(change_table(report, ordered, detail, repo, url))
    lines.extend(["", " · ".join([*links, revision])])
    return "\n".join(lines)


if __name__ == "__main__":
    data = json.loads((Path(os.environ["RUNNER_TEMP"]) / "datum-report.json").read_text())
    link = "{GITHUB_SERVER_URL}/{REPO}/actions/runs/{GITHUB_RUN_ID}".format_map(os.environ)
    print(render(data, os.environ["COMMENT_DETAIL"], link, os.environ["REPORT_FAILED"] == "true",
                 bool(os.getenv("STL_DIR")), "{GITHUB_SERVER_URL}/{REPO}".format_map(os.environ),
                 public=os.getenv("REPO_VISIBILITY") == "public", pr=os.environ["PR"], run=os.environ["GITHUB_RUN_ID"],
                 unit=os.getenv("DATUM_UNIT", "mm"), tolerance=os.getenv("DATUM_THRESHOLD", "0.15"),
                 artifact=os.getenv("ARTIFACT_URL", "")))
