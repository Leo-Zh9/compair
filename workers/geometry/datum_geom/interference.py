"""Narrow-phase interference between two placed part definitions.

The check runs in A's frame with B moved by the relative transform A^-1 * B, so the
result depends only on the two geometries and their relative placement. That is what
makes it safe to cache by (geometry A, geometry B, relative transform).
"""

from __future__ import annotations

import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.TopoDS import TopoDS_Shape

from . import limits
from .equivalence import _moved

CLEAR, CONTACT, INTERFERENCE, INCONCLUSIVE = "clear", "contact", "interference", "inconclusive"


def relative(ta: list[float], tb: list[float]) -> np.ndarray:
    a = np.array(ta, dtype=float).reshape(4, 4)
    b = np.array(tb, dtype=float).reshape(4, 4)
    return np.linalg.inv(a) @ b


def check(a: TopoDS_Shape, b: TopoDS_Shape, rel: np.ndarray) -> dict:
    ops = {"distance": 0, "boolean": 0}
    out = {"algo": limits.ALGO_VERSIONS["interference"], "lin_tol_mm": limits.LIN_TOL,
           "vol_tol_mm3": limits.VOL_ABS_TOL, "ops": ops}
    try:
        bm = _moved(b, rel)
        ops["distance"] += 1
        dss = BRepExtrema_DistShapeShape(a, bm)
        if not dss.IsDone():
            return {**out, "state": INCONCLUSIVE, "reason": "distance query failed"}
        dist = dss.Value()
        out["min_distance_mm"] = float(f"{dist:.6g}")
        if dist > limits.LIN_TOL:
            return {**out, "state": CLEAR}
        ops["boolean"] += 1
        op = BRepAlgoAPI_Common(a, bm)
        if not op.IsDone():
            return {**out, "state": INCONCLUSIVE, "reason": "boolean common failed"}
        p = GProp_GProps()
        BRepGProp.VolumeProperties_s(op.Shape(), p)
        vol = p.Mass()
    except Exception as e:
        return {**out, "state": INCONCLUSIVE, "reason": type(e).__name__}
    out["common_volume_mm3"] = float(f"{vol:.6g}")
    if vol > limits.VOL_ABS_TOL:
        return {**out, "state": INTERFERENCE}
    return {**out, "state": CONTACT}
