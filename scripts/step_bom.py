"""Flat bill of materials of a STEP assembly, from a compair-geom extraction.

Usage: workers/geometry/.venv/bin/python scripts/step_bom.py XDIR [--paths]

Counts every leaf part occurrence under the root(s), grouped by definition name and by
identical geometry (Fusion 360 gives each placed screw its own definition). With --paths,
prints the assembly path of every occurrence.
"""

from __future__ import annotations

import collections
import json
import os
import sys


def main():
    xdir = sys.argv[1]
    show_paths = "--paths" in sys.argv
    doc = json.load(open(os.path.join(xdir, "extraction.json")))
    defs = {d["key"]: d for d in doc["definitions"]}
    kids = collections.defaultdict(list)
    for i in doc["instances"]:
        kids[i["parent"]].append(i)
    by_geom = collections.defaultdict(list)
    paths = []

    def walk(key, path):
        d = defs[key]
        if d["kind"] == "part":
            by_geom[d.get("geometry") or key].append((d["name"], path))
            return
        for i in kids[key]:
            walk(i["child"], path + [i["name"] or defs[i["child"]]["name"]])

    for r in doc["roots"]:
        walk(r, [defs[r]["name"]])
    rows = []
    for g, occ in by_geom.items():
        names = collections.Counter(n for n, _ in occ)
        d = next(x for x in doc["definitions"] if x.get("geometry") == g) if g else None
        p = (d or {}).get("props") or {}
        rows.append((len(occ), ", ".join(f"{n} x{c}" if len(names) > 1 else n for n, c in names.most_common()),
                     p.get("volume", 0.0), [round(x, 2) for x in p.get("dims", [])]))
        if show_paths:
            paths += [" / ".join(pth) for _, pth in occ]
    rows.sort(key=lambda r: (r[1].lower()))
    print(f"{'qty':>4}  {'volume mm3':>11}  {'dims mm':24s}  names")
    for q, n, v, dims in rows:
        print(f"{q:4d}  {v:11.1f}  {str(dims):24s}  {n}")
    print(f"total occurrences {sum(r[0] for r in rows)}, distinct geometries {len(rows)}")
    if show_paths:
        print("\n".join(sorted(paths)))


if __name__ == "__main__":
    main()
