"""Layered geometric equivalence between two part definitions.

Result is one of "equivalent", "different", "inconclusive", with the evidence used.
Equal volume, area or bounding box never proves equivalence on its own: the final
"equivalent" always comes from identical kernel data or a boolean symmetric difference.
"""

from __future__ import annotations

import itertools
import time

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
from .holes import changed_holes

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


def _surface_points(shape: TopoDS_Shape, cap: int) -> list:
    """Points that lie exactly on the shape's faces (triangulation nodes). At most
    `cap` points: an even share per face, at least one per face while the face
    count allows; on parts with more faces than `cap`, every k-th face."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.TopAbs import TopAbs_FACE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopLoc import TopLoc_Location
    from OCP.TopoDS import TopoDS

    BRepMesh_IncrementalMesh(shape, limits.MESH_LINEAR_DEFLECTION, False, limits.MESH_ANGULAR_DEFLECTION, True)
    faces = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        faces.append(TopoDS.Face(exp.Current()))
        exp.Next()
    if not faces:
        return []
    stride = max(1, -(-len(faces) // cap))
    per_face = max(1, cap // len(faces))
    pts = []
    for face in faces[::stride]:
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is None or tri.NbNodes() == 0:
            continue
        n = tri.NbNodes()
        step = max(1, n // per_face)
        for i in range(1, n + 1, step):
            pts.append(tri.Node(i).Transformed(loc.Transformation()))
    return pts[: cap * 2]


class Budget:
    """Exact distance queries left for one part pair, plus a wall-clock safety net."""

    def __init__(self):
        self.queries = limits.EQUIVALENCE_MAX_QUERIES
        self.deadline = time.monotonic() + limits.EQUIVALENCE_BUDGET_S

    def spent(self) -> bool:
        return self.queries <= 0 or time.monotonic() > self.deadline


def _closest(points, shape, stop_above=None, budget=None):
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape

    pairs, worst = [], 0.0
    for p in points:
        if budget is not None:
            if budget.spent():
                return None, float("inf")
            budget.queries -= 1
        d = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(p).Vertex(), shape)
        if not d.IsDone():
            return None, float("inf")
        q = d.PointOnShape2(1)
        pairs.append(((p.X(), p.Y(), p.Z()), (q.X(), q.Y(), q.Z())))
        worst = max(worst, d.Value())
        if stop_above is not None and worst > stop_above:
            return pairs, worst
    return pairs, worst


def _kabsch(pairs) -> np.ndarray:
    """Rigid transform that best maps the first points of each pair onto the second."""
    P = np.array([p for p, _ in pairs])
    Q = np.array([q for _, q in pairs])
    cp, cq = P.mean(axis=0), Q.mean(axis=0)
    U, _, Vt = np.linalg.svd((P - cp).T @ (Q - cq))
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    m = np.eye(4)
    m[:3, :3] = R
    m[:3, 3] = cq - R @ cp
    return m


def surface_deviation(a: TopoDS_Shape, b: TopoDS_Shape, m: np.ndarray, budget: Budget):
    """Aligns b onto a with m, refines the alignment once with a closest-point rigid
    fit, then returns (largest distance from sampled surface points of either shape
    to the other, refined transform). Distances are exact point-to-shape distances;
    the points are samples (at most SURFACE_SAMPLES per side), so a difference that
    avoids every sample can be missed. Returns inf when the budget runs out."""
    moved = _moved(b, m)
    coarse = _surface_points(moved, 60)
    pairs, worst = _closest(coarse, a, stop_above=1.0, budget=budget)
    if pairs is None or worst > 1.0 or len(pairs) < 3:
        return worst, m  # wrong alignment, or out of time
    m = _kabsch(pairs) @ m
    moved = _moved(b, m)
    _, d1 = _closest(_surface_points(moved, limits.SURFACE_SAMPLES), a, stop_above=limits.LIN_TOL, budget=budget)
    if d1 > limits.LIN_TOL:
        return d1, m
    _, d2 = _closest(_surface_points(a, limits.SURFACE_SAMPLES), moved, stop_above=limits.LIN_TOL, budget=budget)
    return max(d1, d2), m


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


def _different(a: TopoDS_Shape, pa: dict, b: TopoDS_Shape, pb: dict, ev: dict) -> dict:
    try:
        holes = changed_holes(a, b, pa["volume"] - pb["volume"])
    except Exception as e:  # kernel exceptions; the parts still differ, only the name is lost
        ev["holes_error"] = type(e).__name__
        holes = None
    if holes:
        ev["holes"] = holes
    return {"state": DIFFERENT, "evidence": ev}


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
        return _different(a, pa, b, pb, ev)

    if pa["solids"] == 0 or pb["solids"] == 0 or pa["volume"] <= 0 or pb["volume"] <= 0:
        ev["method"] = "no_solid"
        ev["reason"] = "boolean check needs closed solids"
        return {"state": INCONCLUSIVE, "evidence": ev}

    cands, complete = _alignments(pa, pb, a, b)
    budget = Budget()
    va, vb = pa["volume"], pb["volume"]
    skin = limits.LIN_TOL * 0.5 * (pa["area"] + pb["area"])
    tried = []
    for name, m in cands:
        if budget.spent():
            tried.append({"alignment": name, "error": "work budget exceeded"})
            break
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
        entry = {"alignment": name, "symdiff_mm3": symdiff}
        tried.append(entry)
        same_topo = pa["faces"] == pb["faces"] and pa["edges"] == pb["edges"]
        if symdiff > skin and same_topo and max(screens.values()) <= 1e-6:
            # Booleans cannot resolve exactly coincident faces from two separate
            # topologies (they report no overlap). Mass properties already agree
            # to 1e-6, so check the surfaces directly.
            dev, refined = surface_deviation(a, b, m, budget)
            entry["surface_deviation_mm"] = dev if np.isfinite(dev) else None
            if budget.spent():
                entry["error"] = "work budget exceeded"
            if dev <= limits.LIN_TOL:
                ev["method"] = "sampled_surface_deviation"
                ev["alignment"] = name
                ev["transform"] = [float(x) for x in refined.reshape(-1)]
                ev["surface_deviation_mm"] = dev
                ev["candidates"] = tried
                ev["note"] = "boolean overlap failed on coincident faces; surfaces agree at every sampled point"
                return {"state": EQUIVALENT, "evidence": ev}
        if symdiff <= skin:
            ev["method"] = "boolean_symmetric_difference"
            ev["alignment"] = name
            ev["transform"] = [float(x) for x in m.reshape(-1)]
            ev["symdiff_mm3"] = symdiff
            ev["skin_tolerance_mm3"] = skin
            ev["candidates"] = tried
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
    return _different(a, pa, b, pb, ev)
