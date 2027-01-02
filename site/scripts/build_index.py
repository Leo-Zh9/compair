#!/usr/bin/env python3
"""Writes src/sample-index.json: each sample's text, attribution and change counts.

It is bundled into the page script, so the sample cards and the default sample's
heading render with the first paint instead of after a fetch."""

import json
import re
import sys
import shutil
from datetime import date
from urllib.parse import quote
from pathlib import Path

LICENSE_URL = {
    "MIT": "https://opensource.org/license/mit",
    "GPL-3.0": "https://www.gnu.org/licenses/gpl-3.0.html",
    "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
}


def main(samples_path, manifest_path, out_dir, index_path):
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
        # Ship the complete design licence and the corresponding STEP source locations.
        licences = Path(__file__).resolve().parent.parent / "licenses"
        licence = licences / (s["name"] + ".txt")  # names the owner of the design
        if not licence.exists():
            licence = licences / (p["license"] + ".txt")
        shutil.copyfile(licence, d / "LICENSE.txt")
        notice = f"{s['project']}\nLicense: {p['license']} (see LICENSE.txt)\n\n"
        if s.get("source") == "demo":
            root = Path(__file__).resolve().parents[2]
            for side in ("base", "head"):
                shutil.copyfile(root / p[side]["path"], d / (side + ".step"))
            notice += "Designed for this demonstration. Source STEP files are base.step and head.step in this directory. The generator is examples/gantry-review/generate.py in the source repository.\n"
        else:
            # The date of the change. Only a sample that was built again has no file yet.
            source = d / "SOURCE.txt"
            month = re.search(r"in (\w+ \d{4})", source.read_text())[1] if source.exists() else f"{date.today():%B %Y}"
            notice += f"Derived from public STEP files in {month}. Meshes and reports retain the design licence. Placement pairing and mesh packing were generated for this viewer.\n"
            for side in ("base", "head"):
                ref = p[side]
                url = f"https://raw.githubusercontent.com/{p['repo']}/{ref['commit']}/{quote(ref['path'])}"
                notice += f"\n{side}: {url}\n"
        (d / "SOURCE.txt").write_text(notice)
        report = json.loads((d / "report.json").read_text())
        size = sum(f.stat().st_size for f in d.iterdir())
        index.append({
            **s,
            "repo": p["repo"],
            "license": p["license"],
            "license_url": LICENSE_URL[p["license"]],
            "upstream_label": p["upstream_label"],
            "base": p["base"],
            "head": p["head"],
            "counts": report.get("counts") or {},
            "bytes": size,
        })
    # build-file-samples.ts writes the entries of the other samples.
    others = {s["name"] for s in json.loads(Path(__file__).with_name("file-samples.json").read_text())}
    index += [s for s in json.loads(Path(index_path).read_text()) if s["name"] in others]
    Path(index_path).write_text(json.dumps(index, indent=1, ensure_ascii=False) + "\n")
    print(f"index: {len(index)} samples", file=sys.stderr)


if __name__ == "__main__":
    main(*sys.argv[1:5])
