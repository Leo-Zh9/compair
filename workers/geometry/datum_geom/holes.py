"""Names the holes that were added, removed, moved or resized between two different parts.

A hole is a full turn of concave cylindrical faces around an empty axis. Changes are
named only when they account for the whole difference. In each hole's place the parts
may differ by that hole's volume and nothing else, and once the changed holes are cut
out of both parts every remaining face must match. Anything else returns None and the
caller keeps its plain measurements.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepGProp import BRepGProp
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Sphere, GeomAbs_Torus
from OCP.gp import gp_Ax2, gp_Ax3, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Shape

from . import limits
from .props import bbox

TOL = limits.HOLE_TOL
SECTORS = 64  # a gap wider than one sector means the wall is not a full turn


@dataclass
class Hole:
    radius: float
    ends: np.ndarray  # the two axis points where the wall starts and stops
    area: float

    @property
    def axis(self) -> np.ndarray:
        d = self.ends[1] - self.ends[0]
        return d / np.linalg.norm(d)

    @property
    def volume(self) -> float:
        return self.radius * self.area / 2  # pi r^2 times the mean wall length


# Surfaces that can be round about an axis, and how to read their position.
ROUND = {GeomAbs_Plane: "Plane", GeomAbs_Cylinder: "Cylinder", GeomAbs_Cone: "Cone", GeomAbs_Sphere: "Sphere",
         GeomAbs_Torus: "Torus"}


def _parts(shape: TopoDS_Shape, kind):
    exp = TopExp_Explorer(shape, kind)
    while exp.More():
        yield exp.Current()
        exp.Next()


def _faces(shape: TopoDS_Shape):
    return map(TopoDS.Face, _parts(shape, TopAbs_FACE))


def _area(face) -> GProp_GProps:
    p = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face, p)
    return p


def _xyz(p) -> np.ndarray:
    return np.array([p.X(), p.Y(), p.Z()])


def _wall(face) -> dict | None:
    """The face as part of a hole wall, or None when it is not a concave cylinder."""
    s = BRepAdaptor_Surface(face)
    if s.GetType() != GeomAbs_Cylinder:
        return None
    cyl = s.Cylinder()
    origin, axis = _xyz(cyl.Axis().Location()), _xyz(cyl.Axis().Direction())
    u0, u1, v0, v1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
    if v1 - v0 <= TOL:
        return None
    p, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
    s.D1((u0 + u1) / 2, (v0 + v1) / 2, p, du, dv)
    normal = np.cross(_xyz(du), _xyz(dv)) * (-1 if face.Orientation() == TopAbs_REVERSED else 1)
    out = _xyz(p) - origin
    if np.dot(normal, out - np.dot(out, axis) * axis) >= 0:
        return None
    turn = np.array([_xyz(s.Value(u, v0)) for u in np.linspace(u0, u1, 4 * SECTORS + 1)[:-1]])
    return {"radius": cyl.Radius(), "ends": np.array([origin + v0 * axis, origin + v1 * axis]),
            "turn": turn, "area": _area(face).Mass()}


def _off_axis(ends: np.ndarray, axis: np.ndarray, points: np.ndarray) -> np.ndarray:
    d = points - ends[0]
    return np.linalg.norm(d - (d @ axis)[..., None] * axis, axis=-1)


def find_holes(shape: TopoDS_Shape) -> list[Hole]:
    """Coaxial walls of equal radius count as one hole, however many faces they have."""
    walls = [w for w in map(_wall, _faces(shape)) if w]
    if not walls:
        return []
    ends, radii = np.array([w["ends"] for w in walls]), np.array([w["radius"] for w in walls])
    left, holes = np.ones(len(walls), bool), []
    for i, w in enumerate(walls):
        if not left[i]:
            continue
        axis = (w["ends"][1] - w["ends"][0]) / np.linalg.norm(w["ends"][1] - w["ends"][0])
        same = left & (np.abs(radii - w["radius"]) <= TOL) & (_off_axis(w["ends"], axis, ends).max(axis=1) <= TOL)
        left &= ~same
        x = np.cross(axis, np.eye(3)[np.argmin(np.abs(axis))])
        y = np.cross(axis, x)
        spans, sectors = [], []
        for j in np.flatnonzero(same):
            d = walls[j]["turn"] - w["ends"][0]
            angle = np.arctan2(d @ y, d @ x) % (2 * math.pi)
            sectors.append(np.bincount((angle / (2 * math.pi) * SECTORS).astype(int) % SECTORS, minlength=SECTORS) > 0)
            spans.append(sorted((ends[j] - w["ends"][0]) @ axis))
        spans, sectors = np.array(spans), np.array(sectors)
        # Every height needs a full turn: two half notches at different heights are no hole.
        if not all(sectors[(spans[:, 0] <= m) & (spans[:, 1] >= m)].any(axis=0).all() for m in spans.mean(axis=1)):
            continue
        holes.append(Hole(w["radius"], w["ends"][0] + np.outer([spans.min(), spans.max()], axis),
                          sum(walls[j]["area"] for j in np.flatnonzero(same))))
    return holes


def _coaxial(a: Hole, others: list[Hole]) -> np.ndarray:
    if not others:
        return np.zeros(0, bool)
    return _off_axis(a.ends, a.axis, np.array([h.ends for h in others])).max(axis=1) <= TOL


def _shift(a: Hole, b: Hole) -> np.ndarray | None:
    """The one translation that carries a's ends onto b's, or None."""
    ends = b.ends if np.dot(a.axis, b.axis) > 0 else b.ends[::-1]
    d = ends - a.ends
    return d[0] if np.linalg.norm(d[0] - d[1]) <= TOL else None


def _match(a: list[Hole], b: list[Hole]) -> list[tuple[Hole | None, Hole | None]] | None:
    """Changed holes as (before, after), or None when more than one reading fits."""
    def missing(side, others):
        radii = np.array([h.radius for h in others])
        return [h for h in side if not (_coaxial(h, others) & (np.abs(radii - h.radius) <= TOL)).any()]

    gone, new = missing(a, b), missing(b, a)
    if not gone and not new or len(gone) + len(new) > limits.HOLE_MAX_CHANGES:
        return None
    # A counterbore or a stepped bore: other radii share the axis, so no single hole changed.
    if any(_coaxial(h, side).sum() > 1 for h in gone + new for side in (a, b)):
        return None
    resized = [(h, g) for h in gone for g in new if _coaxial(h, [g]).any()]
    # Two holes that trade sizes may as well have traded places.
    if any(abs(h.radius - g.radius) <= TOL for h, _ in resized for _, g in resized):
        return None
    if any((d := _shift(h, g)) is None or np.linalg.norm(d) > TOL for h, g in resized):
        return None
    gone = [h for h in gone if not any(h is x for x, _ in resized)]
    new = [g for g in new if not any(g is x for _, x in resized)]
    if gone and new:
        # Several moves at once have several pairings, and so does a move next to other edits.
        if resized or len(gone) > 1 or len(new) > 1 or abs(gone[0].radius - new[0].radius) > TOL:
            return None
        d = _shift(gone[0], new[0])
        if d is None or abs(np.dot(d, gone[0].axis)) > TOL:
            return None
        # A row shifted by its own spacing also loses one hole and gains one. Then another
        # hole of that size is as near the old place as the new hole is.
        for other in a:
            if (other is not gone[0] and abs(other.radius - gone[0].radius) <= TOL
                    and _off_axis(gone[0].ends, gone[0].axis, other.ends).max() <= np.linalg.norm(d) + TOL):
                return None
        return [(gone[0], new[0])]
    return resized + [(h, None) for h in gone] + [(None, g) for g in new]


def _tool(hole: Hole, radius: float) -> TopoDS_Shape:
    """A cylinder along the hole, past its ends far enough to take a drill point."""
    # The odd factor keeps the tool's flat ends off the part's own faces.
    reach = 0.87 * hole.radius
    start = gp_Pnt(*map(float, hole.ends[0] - reach * hole.axis))
    length = float(np.linalg.norm(hole.ends[1] - hole.ends[0]) + 2 * reach)
    return BRepPrimAPI_MakeCylinder(gp_Ax2(start, gp_Dir(*map(float, hole.axis))), radius, length).Shape()


OUTLINE = 0.999  # just inside the wall, so that the wall itself does not count


def _inside(shape: TopoDS_Shape, hole: Hole) -> list[tuple] | None:
    """The solids the part has within the hole's outline, each with its lowest and highest
    point along the hole and its volume."""
    op = BRepAlgoAPI_Common(shape, _tool(hole, hole.radius * OUTLINE))
    if not op.IsDone():
        return None
    along = gp_Trsf()
    along.SetTransformation(gp_Ax3(gp_Pnt(*map(float, hole.ends[0])), gp_Dir(*map(float, hole.axis))))
    out = []
    for solid in _parts(op.Shape(), TopAbs_SOLID):
        box = Bnd_Box()
        BRepBndLib.AddOptimal_s(BRepBuilderAPI_Transform(solid, along, True).Shape(), box, False, False)
        p = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, p)
        out.append((solid, box.CornerMin().Z(), box.CornerMax().Z(), p.Mass()))
    return out


def _closing(solids: list[tuple], hole: Hole) -> list[tuple]:
    """The solids that reach the hole's ends or lie between them. One past a gap, such as the
    opposite wall of a tube, is not part of the hole. Just inside the wall a round bottom
    starts a little past the end."""
    depth, near = np.linalg.norm(hole.ends[1] - hole.ends[0]), 0.05 * hole.radius
    return [s for s in solids if s[1] <= depth + near and s[2] >= -near]


def _bottom(solids: list[tuple], hole: Hole) -> list[tuple] | None:
    """What closes the hole, given what is inside it: nothing for a through hole, one entry
    for a blind one. None when there is material between the ends, as in a groove around
    a boss, or anything that is not round about the axis, such as a square bolt seat."""
    out = []
    depth = np.linalg.norm(hole.ends[1] - hole.ends[0])
    for solid, low, high, volume in _closing(solids, hole):
        kinds = []
        for face in _faces(solid):
            s = BRepAdaptor_Surface(face)
            kind = s.GetType()
            if kind not in ROUND:
                return None
            surface = getattr(s, ROUND[kind])()
            axis = surface.Axis() if kind == GeomAbs_Plane else surface.Position().Axis()
            tilt = np.linalg.norm(np.cross(_xyz(axis.Direction()), hole.axis))
            off = _off_axis(hole.ends, hole.axis, _xyz(axis.Location())[None])[0]
            if kind != GeomAbs_Sphere and tilt * hole.radius > TOL or kind != GeomAbs_Plane and off > TOL:
                return None
            kinds.append(int(kind))
        if high > TOL and low < depth - TOL:
            return None
        out.append((low >= depth - TOL, sorted(kinds), volume))
    return sorted(out)


def _lacks(solids: list[tuple] | None, hole: Hole, drilled: list[tuple]) -> bool:
    """Whether the part that lacks the hole, or has a narrower one, reaches no further along
    the hole than the drilled part does. A boss in the hole's place would."""
    if solids is None:
        return False
    first = min([0.0, *(low for _, low, _, _ in drilled)]) - TOL
    last = max([np.linalg.norm(hole.ends[1] - hole.ends[0]), *(high for _, _, high, _ in drilled)]) + TOL
    return all(low >= first and high <= last for _, low, high, _ in solids)


def _dent(solids: list[tuple], hole: Hole) -> float:
    """What is missing from the material that closes the hole, such as a drill point."""
    area, depth = math.pi * (OUTLINE * hole.radius) ** 2, np.linalg.norm(hole.ends[1] - hole.ends[0])
    return sum(area * (high - depth if high > depth else -low) - volume
               for _, low, high, volume in _closing(solids, hole))


def _volume_slack(solids: list[tuple], hole: Hole) -> float:
    """How far off a hole's volume may be. It is exact between flat faces, and an estimate where a
    hole meets a curved one."""
    for solid, *_ in solids:
        for face in _faces(solid):
            s = BRepAdaptor_Surface(face)
            if s.GetType() == GeomAbs_Plane:
                continue
            if s.GetType() not in (GeomAbs_Cylinder, GeomAbs_Cone):
                return limits.HOLE_VOLUME_TOL * hole.volume
            axis = getattr(s, ROUND[s.GetType()])().Axis().Direction()
            if np.linalg.norm(np.cross(_xyz(axis), hole.axis)) * hole.radius > TOL:
                return limits.HOLE_VOLUME_TOL * hole.volume
    return limits.HOLE_FLAT_VOLUME_TOL * hole.volume


def _only_hole(drilled: list[tuple], hole: Hole, other: list[tuple] | None, narrower: float) -> bool:
    """Whether the hole is all that the drilled part misses inside the hole's outline.
    `other` is what the other part has there, less its own `narrower` hole."""
    if not _lacks(other, hole, drilled):
        return False
    missing = sum(volume for *_, volume in other) - sum(volume for *_, volume in drilled)
    expected = OUTLINE ** 2 * hole.volume + _dent(drilled, hole) - narrower
    return abs(missing - expected) <= _volume_slack(other, hole)


def _same_bottom(h: Hole, below: list[tuple] | None, g: Hole, above: list[tuple] | None) -> bool:
    """Whether two readings of one hole end the same way. The end's size only counts when
    the hole kept its radius."""
    if below is None or above is None:
        return False
    if np.dot(h.axis, g.axis) < 0:
        above = sorted((not end, kinds, volume) for end, kinds, volume in above)
    if [b[:2] for b in below] != [b[:2] for b in above]:
        return False
    slack = limits.HOLE_VOLUME_TOL * h.volume
    return abs(h.radius - g.radius) > TOL or all(abs(x[2] - y[2]) <= slack for x, y in zip(below, above))


def _without(shape: TopoDS_Shape, holes: list[Hole]) -> np.ndarray | None:
    """Centroid and area of every face left after cutting the holes out, or None."""
    for h in holes:
        op = BRepAlgoAPI_Cut(shape, _tool(h, h.radius * 1.001 + TOL))
        if not op.IsDone():
            return None
        shape = op.Shape()
    rows = []
    for face in _faces(shape):
        p = _area(face)
        rows.append([*_xyz(p.CentreOfMass()), p.Mass()])
    return np.array(rows)


def _same_faces(a: np.ndarray | None, b: np.ndarray | None) -> bool:
    if a is None or b is None or len(a) == 0 or a.shape != b.shape:
        return False
    free = np.ones(len(b), bool)
    for row in a:
        fits = free & (np.linalg.norm(b[:, :3] - row[:3], axis=1) <= TOL)
        fits &= np.abs(b[:, 3] - row[3]) <= TOL + limits.HOLE_AREA_REL_TOL * row[3]
        if not fits.any():
            return False
        free[np.argmax(fits)] = False
    return True


def _maybe_mirrored(pairs, faces: np.ndarray) -> bool:
    """True when a move also reads as a mirror image: everything else is symmetric about
    the plane halfway between the hole's old and new place."""
    h, g = pairs[0]
    if h is None or g is None or _coaxial(h, [g]).any():
        return False
    d = _shift(h, g)
    normal, middle = d / np.linalg.norm(d), h.ends[0] + d / 2
    flipped = faces.copy()
    flipped[:, :3] -= 2 * ((faces[:, :3] - middle) @ normal)[:, None] * normal
    return _same_faces(faces, flipped)


def changed_holes(a: TopoDS_Shape, b: TopoDS_Shape, removed: float) -> list[dict] | None:
    """The hole changes that turn a into b, or None unless they are certain to be all of it.
    `removed` is the volume of a minus the volume of b."""
    if max(sum(1 for _ in _faces(s)) for s in (a, b)) > limits.HOLE_MAX_FACES:
        return None
    holes_a, holes_b = find_holes(a), find_holes(b)
    # Holes leave the outline alone, so a shifted outline means the part's frame moved.
    box_a, box_b = np.array(bbox(a)).reshape(2, 3), np.array(bbox(b)).reshape(2, 3)
    move = box_a - box_b
    if np.abs(move[0] - move[1]).max() > TOL:
        return None
    shift = move.mean(axis=0)
    if np.abs(shift).max() <= TOL:
        shift = np.zeros(3)
    pairs = _match(holes_a, [Hole(h.radius, h.ends + shift, h.area) for h in holes_b])
    if not pairs:
        return None

    def back(h):
        return Hole(h.radius, h.ends - shift, h.area)

    for h, g in pairs:
        in_a, in_b = _inside(a, h) if h else [], _inside(b, back(g)) if g else []
        if in_a is None or in_b is None:
            return None
        ends_a, ends_b = h and _bottom(in_a, h), g and _bottom(in_b, back(g))
        if h and ends_a is None or g and ends_b is None or h and g and not _same_bottom(h, ends_a, g, ends_b):
            return None
        if h and g and not _coaxial(h, [g]).any():
            # Moved, perhaps over its old place: the whole part has to keep its volume.
            in_b_at_h, in_a_at_g = _inside(b, back(h)), _inside(a, g)
            if not _lacks(in_b_at_h, h, in_a) or not _lacks(in_a_at_g, g, in_b):
                return None
            if abs(removed) > min(_volume_slack(in_b_at_h, h), _volume_slack(in_a_at_g, g)):
                return None
        # Of a resized hole, the wider outline covers both.
        elif g is None or h and h.radius > g.radius:
            if not _only_hole(in_a, h, _inside(b, back(h)), g.volume + _dent(in_b, g) if g else 0.0):
                return None
        elif not _only_hole(in_b, g, _inside(a, g), h.volume + _dent(in_a, h) if h else 0.0):
            return None
    tools = [h for pair in pairs for h in pair if h]
    left_a, left_b = _without(a, tools), _without(b, [back(h) for h in tools])
    if left_b is not None and len(left_b):
        left_b[:, :3] += shift
    if not _same_faces(left_a, left_b) or _maybe_mirrored(pairs, left_a):
        return None

    out = []
    for h, g in pairs:
        item = {"diameter_mm": 2 * (g or h).radius}
        if h is None or g is None:
            item["change"] = "added" if h is None else "removed"
        elif abs(h.radius - g.radius) > TOL:
            item.update(change="resized", before_mm=2 * h.radius)
        else:
            item.update(change="moved", distance_mm=float(np.linalg.norm(_shift(h, g))))
        out.append(item)
    return out
