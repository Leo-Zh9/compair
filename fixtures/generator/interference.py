"""Interference fixtures. Run with freecadcmd.

1. fixtures/interference/cases.step + truth.json: designed pairs with analytic answers.
2. results/benchmark-c/freecad-gantry-c14.json: FreeCAD's own pairwise check of the
   c14 gantry, built from the spec with no STEP round trip.
"""

import copy
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import FreeCAD as App  # noqa: E402
import Part  # noqa: E402

import model as M  # noqa: E402
from freecad_build import build_shape, export, placement  # noqa: E402
from stamp import pin_timestamp  # noqa: E402

App.ParamGet("User parameter:BaseApp/Preferences/Document").SetBool("DuplicateLabels", True)
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
LIN_TOL = 1e-4
VOL_TOL = 1e-3


def plate_with_hole(r):
    return M.box(30, 30, 10, holes=[(15, 15, r)])


# (name, part a, pos a, part b, pos b, expected state, expected common volume)
CASES = [
    ("overlap_2mm", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (8, 0, 0), "interference", 2 * 10 * 10),
    ("face_contact", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10, 0, 0), "contact", 0),
    ("gap_0_5mm", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10.5, 0, 0), "clear", 0),
    ("gap_below_tolerance", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10 + 5e-5, 0, 0), "contact", 0),
    ("exact_fit_pin", plate_with_hole(5), (0, 0, 0), M.cyl(5, 10), (15, 15, 0), "contact", 0),
    ("press_fit_pin", plate_with_hole(5), (0, 0, 0), M.cyl(5.1, 10), (15, 15, 0), "interference",
     math.pi * (5.1 ** 2 - 5 ** 2) * 10),
    ("clearance_pin", plate_with_hole(5.2), (0, 0, 0), M.cyl(5, 10), (15, 15, 0), "clear", 0),
    ("contained", M.box(10, 10, 10), (0, 0, 0), M.box(2, 2, 2), (4, 4, 4), "interference", 8),
    ("edge_contact", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10, 10, 0), "contact", 0),
    ("coincident", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (0, 0, 0), "interference", 1000),
    ("thin_overlap", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10 - 1e-3, 0, 0), "interference", 0.1),
    ("overlap_below_tolerance", M.box(10, 10, 10), (0, 0, 0), M.box(10, 10, 10), (10 - 5e-6, 0, 0), "contact", 0),
    ("pin_through_plate", M.box(30, 30, 10), (0, 0, 0), M.cyl(2, 20), (15, 15, -5), "interference", math.pi * 4 * 10),
]


def cases_spec():
    parts, asms, kids = {}, {}, []
    for i, (name, sa, pa, sb, pb, *_rest) in enumerate(CASES):
        parts[f"{name}_a"] = M.part(f"{name}_a", sa)
        parts[f"{name}_b"] = M.part(f"{name}_b", sb)
        asms[name] = {"name": name, "children": [M.inst(f"{name}.a", "a", f"{name}_a", pa),
                                                 M.inst(f"{name}.b", "b", f"{name}_b", pb)]}
        kids.append(M.inst(f"root.{name}", name, name, (i * 100, 0, 0)))
    asms["root"] = {"name": "interference_cases", "children": kids}
    return {"parts": parts, "assemblies": asms, "root": "root"}


def world_shapes(spec):
    """Every leaf occurrence as (name path, world shape), built straight from the spec."""
    out = []

    def walk(aid, mat, names):
        for c in spec["assemblies"][aid]["children"]:
            m = mat.multiply(placement(c).toMatrix())
            n = names + [c["export_name"]]
            if c["ref"] in spec["assemblies"]:
                walk(c["ref"], m, n)
            else:
                s = build_shape(spec["parts"][c["ref"]]["shape"]).copy()
                s.transformShape(m)
                out.append((" / ".join(n), s))

    walk(spec["root"], App.Matrix(), [])
    return out


def classify(a, b):
    d = a.distToShape(b)[0]
    if d > LIN_TOL:
        return "clear", 0.0, d
    v = a.common(b).Volume
    return ("interference" if v > VOL_TOL else "contact"), v, d


def main():
    out = os.path.join(ROOT, "fixtures", "interference")
    os.makedirs(out, exist_ok=True)
    spec = cases_spec()
    M.finalize(spec)
    export(spec, os.path.join(out, "cases.step"))
    pin_timestamp(os.path.join(out, "cases.step"))
    truth = {"lin_tol_mm": LIN_TOL, "vol_tol_mm3": VOL_TOL, "cases": []}
    for name, *_r, state, vol in CASES:
        truth["cases"].append({"case": name, "a": f"{name} / a", "b": f"{name} / b", "state": state,
                               "common_volume_mm3": vol})
    with open(os.path.join(out, "truth.json"), "w") as f:
        json.dump(truth, f, indent=1)

    # FreeCAD's own check of the c14 gantry, every pair.
    head = M.gantry()
    M.op_move(head, "f.rail_0", (0, 0, -5))
    M.finalize(head)
    shapes = world_shapes(head)
    rows = []
    for i in range(len(shapes)):
        for j in range(i + 1, len(shapes)):
            na, a = shapes[i]
            nb, b = shapes[j]
            state, vol, dist = classify(a, b)
            if state != "clear":
                rows.append({"a": na, "b": nb, "state": state, "common_volume_mm3": vol, "min_distance_mm": dist})
    res = os.path.join(ROOT, "results", "benchmark-c")
    os.makedirs(res, exist_ok=True)
    with open(os.path.join(res, "freecad-gantry-c14.json"), "w") as f:
        json.dump({"freecad": App.Version()[:4], "occurrences": len(shapes), "pairs_checked": len(shapes) * (len(shapes) - 1) // 2,
                   "non_clear": rows}, f, indent=1)
    print("wrote", len(rows), "non-clear pairs from", len(shapes), "occurrences", flush=True)


main()
