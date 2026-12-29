"""How far a screw must stand out of its modelled seat before its head clears a part.

Usage: workers/geometry/.venv/bin/python scripts/screw_backout.py XDIR PART SCREW [INSERT]

The screw is moved along its own local z (toward its head, which is how Fusion 360
models these SHCS) in steps, and at each step Compair's narrow phase is run against PART
and, if given, against the INSERT it threads into. Patterns as in scripts/pair_check.py.
"""

from __future__ import annotations

import json
import os
import sys

import numpy as np


def main():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from compair_geom.extract import load_brep
    from compair_geom.interference import check
    from pair_check import occurrences

    xdir = sys.argv[1]
    pats = [p.lower() for p in sys.argv[2:]]
    occ = occurrences(json.load(open(os.path.join(xdir, "extraction.json"))))
    found = []
    for p in pats:
        m = [o for o in occ if p in o[0].lower()]
        if len(m) != 1:
            sys.exit(f"{p!r} matches {len(m)} occurrences")
        found.append((m[0], load_brep(os.path.join(xdir, "geom", f"{m[0][1]['geometry']}.brep"))))
    (part, sp), (screw, ss) = found[0], found[1]
    ins = found[2] if len(found) > 2 else None
    print(f"part: {part[0]}\nscrew: {screw[0]}" + (f"\ninsert: {ins[0][0]}" if ins else ""))
    for d in (0, 0.165, 0.25, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0):
        s = np.eye(4)
        s[2, 3] = -d
        mb = screw[2] @ s
        r = check(sp, ss, np.linalg.inv(part[2]) @ mb)
        line = (f"out {d:5.3f} mm  part: {r['state']:12s} common {r.get('common_volume_mm3', 0):6.3f} mm3 "
                f"gap {r.get('min_distance_mm', 0):.3f} mm")
        if ins:
            ri = check(ins[1], ss, np.linalg.inv(ins[0][2]) @ mb)
            line += f"  insert: {ri['state']} common {ri.get('common_volume_mm3', 0):.3f} mm3"
        print(line, flush=True)


if __name__ == "__main__":
    main()
