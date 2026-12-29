"""Where two placed parts overlap: the boolean common, split into solids, with each piece's
volume, bounding box, centroid and an estimated thickness (volume / half its area).

Usage: workers/geometry/.venv/bin/python scripts/overlap_detail.py XDIR PATH_A PATH_B [--frame a|world]

PATH_A and PATH_B are substrings matching exactly one occurrence path each (see
scripts/step_bom.py --paths). Coordinates are in A's own part frame by default, so they
can be compared with A's faces; --frame world gives assembly coordinates.
"""

from __future__ import annotations

import json
import os
import sys

import numpy as np


def main():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from OCP.Bnd import Bnd_Box
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCP.BRepBndLib import BRepBndLib
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer

    from compair_geom.equivalence import _moved
    from compair_geom.extract import load_brep
    from pair_check import occurrences

    xdir, pa, pb = sys.argv[1], sys.argv[2].lower(), sys.argv[3].lower()
    world = "--frame" in sys.argv and sys.argv[sys.argv.index("--frame") + 1] == "world"
    doc = json.load(open(os.path.join(xdir, "extraction.json")))
    occ = occurrences(doc)
    A = [o for o in occ if pa in o[0].lower()]
    B = [o for o in occ if pb in o[0].lower()]
    if len(A) != 1 or len(B) != 1:
        sys.exit(f"need exactly one match each: {[o[0] for o in A]} {[o[0] for o in B]}")
    (na, da, ma), (nb, db, mb) = A[0], B[0]
    sa = load_brep(os.path.join(xdir, "geom", f"{da['geometry']}.brep"))
    sb = load_brep(os.path.join(xdir, "geom", f"{db['geometry']}.brep"))
    rel = np.linalg.inv(ma) @ mb
    common = BRepAlgoAPI_Common(sa, _moved(sb, rel)).Shape()
    if world:
        common = _moved(common, ma)
    print(f"A: {na}\nB: {nb}\nframe: {'world' if world else 'A part frame'}")
    print("relative transform A^-1 B:\n" + np.array2string(rel, precision=4, suppress_small=True))
    ex = TopExp_Explorer(common, TopAbs_SOLID)
    tot = 0.0
    while ex.More():
        s = ex.Current()
        vp, sp = GProp_GProps(), GProp_GProps()
        BRepGProp.VolumeProperties_s(s, vp)
        BRepGProp.SurfaceProperties_s(s, sp)
        v, ar = vp.Mass(), sp.Mass()
        tot += v
        c = vp.CentreOfMass()
        b = Bnd_Box()
        BRepBndLib.Add_s(s, b)
        lo, hi = b.CornerMin(), b.CornerMax()
        ext = (hi.X() - lo.X(), hi.Y() - lo.Y(), hi.Z() - lo.Z())
        print(f"piece vol {v:8.3f} mm3  area {ar:8.2f} mm2  thickness~{2 * v / ar if ar else 0:6.3f} mm  "
              f"centre ({c.X():.2f}, {c.Y():.2f}, {c.Z():.2f})  extent ({ext[0]:.2f}, {ext[1]:.2f}, {ext[2]:.2f})")
        ex.Next()
    print(f"total {tot:.3f} mm3")


if __name__ == "__main__":
    main()
