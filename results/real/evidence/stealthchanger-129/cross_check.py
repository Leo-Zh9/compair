"""Backplate (from one STEP) against the shuttle (from another STEP) with compair's own narrow phase.

Usage: workers/geometry/.venv/bin/python results/real/evidence/stealthchanger-129/cross_check.py \
           XDIR_BACKPLATE XDIR_SHUTTLE

Each XDIR is a `compair-geom extract STEP XDIR` of one file. Both files are Fusion 360 exports
that share an origin, so each occurrence keeps its own world placement.
For the backplate and the shuttle body (`3DP:1 / COMPOUND`) it prints compair_geom.interference.check
(minimum distance, then the boolean common volume) and, where they overlap, each overlapping piece
in world coordinates.
"""

import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..", "scripts"))

from OCP.Bnd import Bnd_Box  # noqa: E402
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common  # noqa: E402
from OCP.BRepBndLib import BRepBndLib  # noqa: E402
from OCP.BRepGProp import BRepGProp  # noqa: E402
from OCP.GProp import GProp_GProps  # noqa: E402
from OCP.TopAbs import TopAbs_SOLID  # noqa: E402
from OCP.TopExp import TopExp_Explorer  # noqa: E402

from compair_geom.equivalence import _moved  # noqa: E402
from compair_geom.extract import load_brep  # noqa: E402
from compair_geom.interference import check  # noqa: E402
from pair_check import occurrences  # noqa: E402


def one(xdir, pat):
    doc = json.load(open(os.path.join(xdir, "extraction.json")))
    o = [x for x in occurrences(doc) if pat in x[0]]
    assert len(o) == 1, [x[0] for x in o]
    n, d, m = o[0]
    return n, load_brep(os.path.join(xdir, "geom", f"{d['geometry']}.brep")), m


na, sa, ma = one(sys.argv[1], "/ Backplate:")
nb, sb, mb = one(sys.argv[2], "3DP:1 / COMPOUND")
r = check(sa, sb, np.linalg.inv(ma) @ mb)
print(f"{r['state']} min_distance_mm {r.get('min_distance_mm')} common_volume_mm3 {r.get('common_volume_mm3')}")
print(f"  {na}\n  {nb}")
if r["state"] == "interference":
    common = BRepAlgoAPI_Common(_moved(sa, ma), _moved(sb, mb)).Shape()
    ex = TopExp_Explorer(common, TopAbs_SOLID)
    while ex.More():
        p = GProp_GProps()
        BRepGProp.VolumeProperties_s(ex.Current(), p)
        b = Bnd_Box()
        BRepBndLib.Add_s(ex.Current(), b)
        lo, hi = b.CornerMin(), b.CornerMax()
        c = p.CentreOfMass()
        print(f"  piece {p.Mass():.4f} mm3 centre ({c.X():.2f}, {c.Y():.2f}, {c.Z():.2f}) "
              f"extent ({hi.X() - lo.X():.2f}, {hi.Y() - lo.Y():.2f}, {hi.Z() - lo.Z():.2f}) mm")
        ex.Next()
