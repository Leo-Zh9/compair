"""Interference and clearance between chosen parts of one STEP assembly.

Usage: workers/geometry/.venv/bin/python scripts/pair_check.py XDIR PATTERN_A PATTERN_B

PATTERN_A and PATTERN_B are case-insensitive substrings of an occurrence's assembly path
(from scripts/step_bom.py --paths). Every A occurrence is checked against every B
occurrence with Compair's own narrow phase (compair_geom.interference.check): minimum
distance, then the boolean common volume. Use it to look at a few pairs without running
`compair analyze` on a whole large assembly.
"""

from __future__ import annotations

import collections
import json
import os
import sys

import numpy as np


def occurrences(doc):
    defs = {d["key"]: d for d in doc["definitions"]}
    kids = collections.defaultdict(list)
    for i in doc["instances"]:
        kids[i["parent"]].append(i)
    out = []

    def walk(key, path, m):
        d = defs[key]
        if d["kind"] == "part":
            if d.get("geometry"):
                out.append((" / ".join(path), d, m))
            return
        for i in kids[key]:
            t = np.array(i["transform"], dtype=float).reshape(4, 4)
            walk(i["child"], path + [i["name"] or defs[i["child"]]["name"]], m @ t)

    for r in doc["roots"]:
        walk(r, [defs[r]["name"]], np.eye(4))
    return out


def main():
    from compair_geom.extract import load_brep
    from compair_geom.interference import check

    xdir, pa, pb = sys.argv[1], sys.argv[2].lower(), sys.argv[3].lower()
    doc = json.load(open(os.path.join(xdir, "extraction.json")))
    occ = occurrences(doc)
    A = [o for o in occ if pa in o[0].lower()]
    B = [o for o in occ if pb in o[0].lower()]
    shapes = {}

    def shape(g):
        if g not in shapes:
            shapes[g] = load_brep(os.path.join(xdir, "geom", f"{g}.brep"))
        return shapes[g]

    for pa_, da, ma in A:
        for pb_, db, mb in B:
            if pa_ == pb_:
                continue
            r = check(shape(da["geometry"]), shape(db["geometry"]), np.linalg.inv(ma) @ mb)
            print(f"{r['state']:12s} dist {r.get('min_distance_mm', float('nan')):8.4f} "
                  f"common {r.get('common_volume_mm3', 0.0):9.3f}  {pa_}  <>  {pb_}", flush=True)


if __name__ == "__main__":
    main()
