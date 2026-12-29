"""Per-definition geometry properties and descriptors, computed in the definition's own frame."""

from __future__ import annotations

import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepGProp import BRepGProp
from OCP.GeomAbs import GeomAbs_SurfaceType
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_SHELL, TopAbs_SOLID, TopAbs_VERTEX
from OCP.TopExp import TopExp
from OCP.TopoDS import TopoDS, TopoDS_Shape
from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as ShapeMap

from . import limits
from .mesh import triangulate

SURFACE_NAMES = {
    GeomAbs_SurfaceType.GeomAbs_Plane: "plane",
    GeomAbs_SurfaceType.GeomAbs_Cylinder: "cylinder",
    GeomAbs_SurfaceType.GeomAbs_Cone: "cone",
    GeomAbs_SurfaceType.GeomAbs_Sphere: "sphere",
    GeomAbs_SurfaceType.GeomAbs_Torus: "torus",
    GeomAbs_SurfaceType.GeomAbs_BezierSurface: "bezier",
    GeomAbs_SurfaceType.GeomAbs_BSplineSurface: "bspline",
    GeomAbs_SurfaceType.GeomAbs_SurfaceOfRevolution: "revolution",
    GeomAbs_SurfaceType.GeomAbs_SurfaceOfExtrusion: "extrusion",
    GeomAbs_SurfaceType.GeomAbs_OffsetSurface: "offset",
    GeomAbs_SurfaceType.GeomAbs_OtherSurface: "other",
}


def count(shape: TopoDS_Shape, kind) -> int:
    m = ShapeMap()
    TopExp.MapShapes_s(shape, kind, m)
    return m.Extent()


def surface_types(shape: TopoDS_Shape) -> dict[str, int]:
    m = ShapeMap()
    TopExp.MapShapes_s(shape, TopAbs_FACE, m)
    out: dict[str, int] = {}
    for i in range(1, m.Extent() + 1):
        t = BRepAdaptor_Surface(TopoDS.Face(m.FindKey(i))).GetType()
        name = SURFACE_NAMES.get(t, "other")
        out[name] = out.get(name, 0) + 1
    return dict(sorted(out.items()))


def bbox(shape: TopoDS_Shape) -> list[float]:
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, b, False, False)
    if b.IsVoid():
        return [0.0] * 6
    lo, hi = b.CornerMin(), b.CornerMax()
    return [lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()]


ANALYTIC = {"plane", "cylinder", "cone", "sphere", "torus"}


def mass_props(shape: TopoDS_Shape) -> dict:
    """Volume and surface integrals. Analytic faces integrate exactly with the default
    Gauss rule; B-spline and other free-form faces need adaptive integration, which
    the default skips (0.9% volume error on a B-spline cylinder in testing)."""
    vp = GProp_GProps()
    sp = GProp_GProps()
    if set(surface_types(shape)) <= ANALYTIC:
        BRepGProp.VolumeProperties_s(shape, vp)
        BRepGProp.SurfaceProperties_s(shape, sp)
    else:
        BRepGProp.VolumeProperties_s(shape, vp, limits.GPROP_EPS, False)
        BRepGProp.SurfaceProperties_s(shape, sp, limits.GPROP_EPS, False)
    volume = vp.Mass()
    if abs(volume) > 1e-9:
        c = vp.CentreOfMass()
        mat = vp.MatrixOfInertia()
        inertia = np.array([[mat.Value(r, k) for k in range(1, 4)] for r in range(1, 4)])
    else:
        c = sp.CentreOfMass()
        mat = sp.MatrixOfInertia()
        inertia = np.array([[mat.Value(r, k) for k in range(1, 4)] for r in range(1, 4)])
    evals, evecs = np.linalg.eigh(inertia)
    return {
        "volume": volume,
        "area": sp.Mass(),
        "centroid": [c.X(), c.Y(), c.Z()],
        "principal_moments": [float(v) for v in evals],
        "principal_axes": [[float(x) for x in evecs[:, i]] for i in range(3)],
    }


def d2_quantiles(verts: np.ndarray, tris: np.ndarray, seed: int = 7) -> list[float]:
    """D2 shape distribution: quantiles of distances between area-weighted random
    surface points. Invariant to rotation and translation, not to scale."""
    if len(tris) == 0:
        return []
    a, b, c = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    areas = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
    total = areas.sum()
    if total <= 0:
        return []
    rng = np.random.default_rng(seed)
    n = limits.D2_SAMPLES
    idx = rng.choice(len(tris), size=2 * n, p=areas / total)
    r1 = np.sqrt(rng.random(2 * n))[:, None]
    r2 = rng.random(2 * n)[:, None]
    pts = (1 - r1) * a[idx] + r1 * (1 - r2) * b[idx] + r1 * r2 * c[idx]
    d = np.linalg.norm(pts[:n] - pts[n:], axis=1)
    qs = np.quantile(d, np.linspace(0, 1, limits.D2_QUANTILES))
    return [round(float(q), 6) for q in qs]


def part_properties(shape: TopoDS_Shape, mesh: tuple | None = None) -> dict:
    """The mesh is that of `triangulate`, if it is there already."""
    mp = mass_props(shape)
    verts, tris, undrawn = mesh or triangulate(shape)
    box = bbox(shape)
    return {
        **mp,
        "bbox": box,
        "dims": sorted([box[3] - box[0], box[4] - box[1], box[5] - box[2]]),
        "solids": count(shape, TopAbs_SOLID),
        "shells": count(shape, TopAbs_SHELL),
        "faces": count(shape, TopAbs_FACE),
        "undrawn_faces": undrawn,
        "edges": count(shape, TopAbs_EDGE),
        "vertices": count(shape, TopAbs_VERTEX),
        "surface_types": surface_types(shape),
        "d2": d2_quantiles(verts, tris),
        "algo": limits.ALGO_VERSIONS["part_props"],
    }
