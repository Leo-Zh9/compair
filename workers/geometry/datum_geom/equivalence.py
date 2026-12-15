"""Layered geometric equivalence between two part definitions.

Result is one of "equivalent", "different", "inconclusive", with the evidence used.
Equal volume, area or bounding box never proves equivalence on its own: the final
"equivalent" always comes from identical kernel data or a boolean symmetric difference.
"""

from __future__ import annotations

import itertools

import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.Bnd import Bnd_OBB
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepGProp import BRepGProp
from OCP.gp import gp_Trsf
from OCP.GProp import GProp_GProps
from OCP.TopoDS import TopoDS_Shape

from . import limits

EQUIVALENT, DIFFERENT, INCONCLUSIVE = "equivalent", "different", "inconclusive"


def _rel(a: float, b: float) -> float:
    m = max(abs(a), abs(b))
    return 0.0 if m == 0 else abs(a - b) / m


def _volume(shape: TopoDS_Shape) -> float:
    p = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, p, limits.GPROP_EPS, False)
    return p.Mass()


def _trsf(m: np.ndarray) -> gp_Trsf:
    t = gp_Trsf()
    t.SetValues(*[float(m[r, c]) for r in range(3) for c in range(4)])
    return t


def _moved(shape: TopoDS_Shape, m: np.ndarray) -> TopoDS_Shape:
    return BRepBuilderAPI_Transform(shape, _trsf(m), True).Shape()


def _frame(props: dict) -> np.ndarray:
    """Principal-axis frame: columns are axes, origin at the centroid."""
    f = np.eye(4)
    f[:3, :3] = np.array(props["principal_axes"]).T
    if np.linalg.det(f[:3, :3]) < 0:
        f[:3, 2] *= -1
    f[:3, 3] = props["centroid"]
    return f


def _obb_frames(shape: TopoDS_Shape) -> list[np.ndarray]:
    """Oriented bounding box frames, axes sorted by half-size. When half-sizes tie,
    every ordering of the tied axes is returned so square or cubic parts still align."""
    box = Bnd_OBB()
    BRepBndLib.AddOBB_s(shape, box, False, True, False)
    if box.IsVoid():
        return []
    axes = [box.XDirection(), box.YDirection(), box.ZDirection()]
    halves = [box.XHSize(), box.YHSize(), box.ZHSize()]
    c = box.Center()
    order = sorted(range(3), key=lambda i: halves[i])
    scale = max(max(halves), 1e-12)
    perms = set()
    for p in itertools.permutations(order):
        if all(abs(halves[p[i]] - halves[order[i]]) <= 1e-6 * scale for i in range(3)):
            perms.add(p)
    frames = []
    for p in sorted(perms):
        f = np.eye(4)
        for col, ax in enumerate(p):
            d = axes[ax]
            f[:3, col] = (d.X(), d.Y(), d.Z())
        if np.linalg.det(f[:3, :3]) < 0:
            f[:3, 2] *= -1
        f[:3, 3] = (c.X(), c.Y(), c.Z())
        frames.append(f)
    return frames


def _alignments(pa: dict, pb: dict, a: TopoDS_Shape | None = None,
                b: TopoDS_Shape | None = None) -> tuple[list[tuple[str, np.ndarray]], bool]:
    """Candidate rigid transforms taking B onto A. The second value is False when
    the principal moments are nearly degenerate, so the candidate list cannot be
    complete (any rotation about the repeated axis would also fit)."""
    cands = [("identity", np.eye(4))]
    m = np.array(pa["principal_moments"])
    scale = max(abs(m).max(), 1e-12)
    complete = all(abs(m[i] - m[j]) / scale > 1e-3 for i, j in ((0, 1), (1, 2), (0, 2)))
    fa, fb = _frame(pa), _frame(pb)
    for sx, sy in itertools.product((1, -1), (1, -1)):
        flip = np.diag([sx, sy, sx * sy, 1.0])
        cands.append((f"principal_axes({sx:+d},{sy:+d})", fa @ flip @ np.linalg.inv(fb)))
    if not complete and a is not None and b is not None:
        oa, ob = _obb_frames(a), _obb_frames(b)
        if oa and ob:
            for j, g in enumerate(ob):
                for sx, sy in itertools.product((1, -1), (1, -1)):
                    flip = np.diag([sx, sy, sx * sy, 1.0])
                    cands.append((f"obb({j},{sx:+d},{sy:+d})", oa[0] @ flip @ np.linalg.inv(g)))
    return cands, complete


def compare(a: TopoDS_Shape, pa: dict, a_brep: str, b: TopoDS_Shape, pb: dict, b_brep: str) -> dict:
    ev: dict = {"tolerances": {"lin_tol_mm": limits.LIN_TOL, "prop_rel_tol": limits.PROP_REL_TOL},
                "algo": limits.ALGO_VERSIONS["equivalence"]}
    if a_brep == b_brep:
        ev["method"] = "identical_kernel_data"
        return {"state": EQUIVALENT, "evidence": ev}

    screens = {
        "volume": _rel(pa["volume"], pb["volume"]),
        "area": _rel(pa["area"], pb["area"]),
        **{f"moment_{i}": _rel(pa["principal_moments"][i], pb["principal_moments"][i]) for i in range(3)},
    }
    ev["property_rel_diff"] = {k: float(f"{v:.3g}") for k, v in screens.items()}
    ev["topology"] = {
        "a": {"faces": pa["faces"], "edges": pa["edges"], "solids": pa["solids"]},
        "b": {"faces": pb["faces"], "edges": pb["edges"], "solids": pb["solids"]},
    }
    failed = [k for k, v in screens.items() if v > limits.PROP_REL_TOL]
    if failed:
        ev["method"] = "mass_property_screen"
        ev["failed"] = failed
        return {"state": DIFFERENT, "evidence": ev}

    if pa["solids"] == 0 or pb["solids"] == 0 or pa["volume"] <= 0 or pb["volume"] <= 0:
        ev["method"] = "no_solid"
        ev["reason"] = "boolean check needs closed solids"
        return {"state": INCONCLUSIVE, "evidence": ev}

    cands, complete = _alignments(pa, pb, a, b)
    va, vb = pa["volume"], pb["volume"]
    skin = limits.LIN_TOL * 0.5 * (pa["area"] + pb["area"])
    tried = []
    for name, m in cands:
        try:
            moved = b if name == "identity" else _moved(b, m)
            op = BRepAlgoAPI_Common(a, moved)
            if not op.IsDone():
                tried.append({"alignment": name, "error": "boolean failed"})
                continue
            common = _volume(op.Shape())
        except Exception as e:  # kernel exceptions surface as RuntimeError
            tried.append({"alignment": name, "error": type(e).__name__})
            continue
        symdiff = max(0.0, va + vb - 2 * common)
        tried.append({"alignment": name, "symdiff_mm3": float(f"{symdiff:.6g}")})
        if symdiff <= skin:
            ev["method"] = "boolean_symmetric_difference"
            ev["alignment"] = name
            ev["symdiff_mm3"] = symdiff
            ev["skin_tolerance_mm3"] = skin
            ev["candidates"] = tried
            same_topo = pa["faces"] == pb["faces"] and pa["edges"] == pb["edges"]
            if not same_topo:
                ev["reason"] = "shapes coincide within tolerance but face or edge counts differ"
                return {"state": INCONCLUSIVE, "evidence": ev}
            return {"state": EQUIVALENT, "evidence": ev}
        if name == "identity" and symdiff > skin:
            continue

    ev["method"] = "boolean_symmetric_difference"
    ev["skin_tolerance_mm3"] = skin
    ev["candidates"] = tried
    errors = [t for t in tried if "error" in t]
    if errors or not complete:
        ev["reason"] = "boolean errors" if errors else "principal moments nearly equal; alignment not unique"
        return {"state": INCONCLUSIVE, "evidence": ev}
    return {"state": DIFFERENT, "evidence": ev}
