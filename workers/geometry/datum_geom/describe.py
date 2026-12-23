"""What is in one STEP file: its size and how many parts it shows. Much less work than an extraction."""

from __future__ import annotations

import numpy as np
from OCP.BRepBndLib import BRepBndLib
from OCP.Bnd import Bnd_Box
from OCP.gp import gp_Trsf
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS_Shape

from . import limits
from .step_import import read_step


def describe(step_path: str) -> dict:
    file = read_step(step_path)
    children: dict[str, list[tuple[str, np.ndarray]]] = {}
    for i in file.instances:
        children.setdefault(i.parent, []).append((i.child, np.array(i.transform).reshape(4, 4)))
    # A box that is a little too large takes no time. A part without a surface has none.
    loose = {d.key: _box(d.shape) for d in file.definitions.values() if d.kind == "part"}
    placed: list[tuple[str, np.ndarray]] = []
    left = limits.MAX_INSTANCES  # a small file can place an assembly of assemblies a million times

    def place(key: str, at: np.ndarray) -> None:
        nonlocal left
        left -= 1
        if left < 0:
            raise ValueError(f"more than {limits.MAX_INSTANCES} parts and assemblies")
        if loose.get(key) is not None:
            placed.append((key, at))
        for child, m in children.get(key, []):
            place(child, at @ m)

    for root in file.roots:
        place(root, np.eye(4))
    if not placed:
        raise ValueError("the file has no shape")
    exact: dict[tuple[str, bytes], np.ndarray] = {}

    def reach(i: int) -> np.ndarray:
        key, at = placed[i]
        turn = np.round(at[:3, :3], 9) + 0.0
        if (key, turn.tobytes()) not in exact:
            exact[key, turn.tobytes()] = _box(file.definitions[key].shape, turn)
        return exact[key, turn.tobytes()] + at[:3, 3]

    # The exact box takes time, so only the parts that can be the outermost ones get it.
    bounds = np.array([_turned(loose[key], at) for key, at in placed])
    size = np.zeros(3)
    for axis in range(3):
        for side, sign in ((0, -1), (1, 1)):
            far = sign * bounds[:, side, axis]
            best = -np.inf
            for i in np.argsort(-far, kind="stable"):
                if far[i] <= best + limits.LIN_TOL:
                    break
                best = max(best, sign * reach(i)[side, axis])
            size[axis] += best
    return {"size_mm": [round(float(v), 6) for v in size], "parts": len(placed)}


def _box(shape: TopoDS_Shape, turn: np.ndarray | None = None) -> np.ndarray | None:
    """The lowest and the highest corner, exact when the shape is turned first."""
    box = Bnd_Box()
    if turn is None:
        BRepBndLib.Add_s(shape, box, False)
    else:
        trsf = gp_Trsf()
        trsf.SetValues(*(float(v) for row in turn for v in (*row, 0)))
        BRepBndLib.AddOptimal_s(shape.Moved(TopLoc_Location(trsf)), box, False, False)
    if box.IsVoid():
        return None
    return np.array([[p.X(), p.Y(), p.Z()] for p in (box.CornerMin(), box.CornerMax())])


def _turned(box: np.ndarray, at: np.ndarray) -> np.ndarray:
    corners = np.array([[box[i, 0], box[j, 1], box[k, 2]] for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    corners = corners @ at[:3, :3].T + at[:3, 3]
    return np.array([corners.min(axis=0), corners.max(axis=0)])
