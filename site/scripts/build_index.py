#!/usr/bin/env python3
"""Writes samples/index.json: each sample's text, attribution and change counts."""

import json
import sys
from pathlib import Path
from urllib.parse import quote

LICENSE_URL = {
    "GPL-3.0": "https://www.gnu.org/licenses/gpl-3.0.html",
    "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
}


def blob(pair, side):
    s = pair[side]
    return f"https://github.com/{pair['repo']}/blob/{s['commit']}/{quote(s['path'])}"


def main(samples_path, manifest_path, out_dir):
    samples = json.loads(Path(samples_path).read_text())
    pairs = {p["name"]: p for p in json.loads(Path(manifest_path).read_text())["pairs"]}
    out = Path(out_dir)
    index = []
    for s in samples:
        p = pairs[s["name"]]
        if p["license"] not in LICENSE_URL:
            raise SystemExit(f"{s['name']}: licence {p['license']} is not cleared for the public page")
        d = out / s["name"]
        if not (d / "report.json").exists():
            continue
        report = json.loads((d / "report.json").read_text())
        size = sum(f.stat().st_size for f in d.iterdir())
        index.append({
            **s,
            "repo": p["repo"],
            "repo_url": f"https://github.com/{p['repo']}",
            "license": p["license"],
            "license_url": LICENSE_URL[p["license"]],
            "upstream_label": p["upstream_label"],
            "base": {**p["base"], "url": blob(p, "base")},
            "head": {**p["head"], "url": blob(p, "head")},
            "counts": report.get("counts") or {},
            "bytes": size,
        })
    (out / "index.json").write_text(json.dumps(index, indent=1))
    print(f"index: {len(index)} samples", file=sys.stderr)


if __name__ == "__main__":
    main(*sys.argv[1:4])
