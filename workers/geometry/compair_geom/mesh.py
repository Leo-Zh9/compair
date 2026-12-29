"""Tessellation for visualisation. Meshes are display artifacts; analysis uses the B-rep."""

from __future__ import annotations

import json
import struct

import numpy as np
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBuilderAPI import BRepBuilderAPI_Copy
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Geom import Geom_SurfaceOfRevolution
from OCP.GeomAbs import GeomAbs_Cone
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_FORWARD, TopAbs_REVERSED, TopAbs_WIRE
from OCP.TopExp import TopExp, TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Face, TopoDS_Shape
from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as ShapeMap

from . import limits


def _triangles(face: TopoDS_Face) -> tuple[np.ndarray, np.ndarray]:
    loc = TopLoc_Location()
    tri = BRep_Tool.Triangulation_s(face, loc)
    if tri is None:
        return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64)
    trsf = loc.Transformation()
    v = np.empty((tri.NbNodes(), 3))
    for i in range(1, len(v) + 1):
        p = tri.Node(i).Transformed(trsf)
        v[i - 1] = (p.X(), p.Y(), p.Z())
    t = np.empty((tri.NbTriangles(), 3), dtype=np.int64)
    reversed_ = face.Orientation() == TopAbs_REVERSED
    for i in range(1, len(t) + 1):
        a, b, c = tri.Triangle(i).Get()
        t[i - 1] = (a, c, b) if reversed_ else (a, b, c)
    return v, t - 1


def _has_gap(face: TopoDS_Face, v: np.ndarray, t: np.ndarray) -> bool:
    """Whether the triangles leave out a visible piece of the face."""
    exact = GProp_GProps()
    BRepGProp.SurfaceProperties_s(face, exact, False, False)  # not from the triangles
    area = abs(exact.Mass())
    drawn = 0.5 * np.linalg.norm(np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]), axis=1).sum()
    return bool(drawn < limits.MESH_MIN_AREA_REL * area and area - drawn > limits.MESH_MIN_GAP)


def _off_cone(face: TopoDS_Face, v: np.ndarray, t: np.ndarray) -> float:
    """How far the triangles are from the cone, at most. Their corners lie on it, so this looks at the
    middle of each triangle and of its edges."""
    cone = BRepAdaptor_Surface(face, False).Cone()
    origin, axis = (np.array([p.X(), p.Y(), p.Z()]) for p in (cone.Location(), cone.Axis().Direction()))
    middles = np.array([[1, 1, 1], [1.5, 1.5, 0], [0, 1.5, 1.5], [1.5, 0, 1.5]]) / 3 @ v[t]
    points = middles.reshape(-1, 3) - origin
    height = points @ axis
    radius = np.abs(cone.RefRadius() + height * np.tan(cone.SemiAngle()))
    away = np.linalg.norm(points - height[:, None] * axis, axis=1) - radius
    return float(np.abs(away * np.cos(cone.SemiAngle())).max(initial=0))


def _cone_as_revolution(face: TopoDS_Face) -> TopoDS_Face:
    """The same cone, written as a line that turns about an axis.

    The mesher fails on some whole cones, such as countersinks. It draws nothing, a piece of them, or
    triangles that cut across. It draws this one. Both surfaces have the same parameters, so the edges stay what they are, and the
    triangles meet those of the faces next to it.
    """
    copy = TopoDS.Face(BRepBuilderAPI_Copy(face, False, False).Shape())  # the part must keep its own edges
    old = TopoDS.Face(copy.Oriented(TopAbs_FORWARD))
    cone, builder, new = BRep_Tool.Surface_s(old), BRep_Builder(), TopoDS_Face()
    axis = cone.Axis() if cone.Position().Direct() else cone.Axis().Reversed()  # which way round the angle grows
    builder.MakeFace(new, Geom_SurfaceOfRevolution(cone.UIso(0), axis), BRep_Tool.Tolerance_s(old))
    edges = ShapeMap()
    TopExp.MapShapes_s(old, TopAbs_EDGE, edges)
    for i in range(1, edges.Extent() + 1):
        edge = TopoDS.Edge(edges.FindKey(i).Oriented(TopAbs_FORWARD))
        sides = [edge, TopoDS.Edge(edge.Reversed())] if BRep_Tool.IsClosed_s(edge, old) else [edge]
        curves = [BRep_Tool.CurveOnSurface_s(side, old, 0.0, 0.0) for side in sides]
        builder.UpdateEdge(edge, *curves, new, BRep_Tool.Tolerance_s(edge))
    wires = TopExp_Explorer(old, TopAbs_WIRE)
    while wires.More():
        builder.Add(new, wires.Current())
        wires.Next()
    return TopoDS.Face(new.Oriented(face.Orientation()))


def triangulate(shape: TopoDS_Shape, deflection: float | None = None):
    """Returns (vertices Nx3 float64, triangles Mx3 int64, undrawn) in the shape's frame. The last one is
    the number of faces that the mesher cannot draw in full, so the mesh has a hole there."""
    lin = deflection if deflection is not None else limits.MESH_LINEAR_DEFLECTION
    BRepMesh_IncrementalMesh(shape, lin, False, limits.MESH_ANGULAR_DEFLECTION, True)
    verts, tris = [np.zeros((0, 3))], [np.zeros((0, 3), dtype=np.int64)]
    offset = undrawn = 0
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face(exp.Current())
        v, t = _triangles(face)
        gap = _has_gap(face, v, t)
        if BRepAdaptor_Surface(face, False).GetType() == GeomAbs_Cone:
            off = _off_cone(face, v, t)
            if gap or off > lin:
                other = _cone_as_revolution(face)
                BRepMesh_IncrementalMesh(other, lin, False, limits.MESH_ANGULAR_DEFLECTION, False)
                drawn = _triangles(other)
                if not _has_gap(face, *drawn) and (gap or _off_cone(face, *drawn) < off):
                    (v, t), gap = drawn, False
        undrawn += gap
        verts.append(v)
        tris.append(t + offset)
        offset += len(v)
        exp.Next()
    return np.vstack(verts), np.vstack(tris), undrawn


def _normals(v: np.ndarray, t: np.ndarray) -> np.ndarray:
    n = np.zeros_like(v)
    fn = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    for k in range(3):
        np.add.at(n, t[:, k], fn)
    lens = np.linalg.norm(n, axis=1)
    lens[lens == 0] = 1
    return n / lens[:, None]


def glb_bytes(verts: np.ndarray, tris: np.ndarray, color: list[float] | None = None) -> bytes:
    """Minimal glTF 2.0 binary with one mesh: positions, normals, uint32 indices."""
    pos = verts.astype(np.float32)
    nor = _normals(verts, tris).astype(np.float32)
    idx = tris.astype(np.uint32).reshape(-1)
    bufs = [pos.tobytes(), nor.tobytes(), idx.tobytes()]
    views, offset = [], 0
    for i, b in enumerate(bufs):
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(b),
                      "target": 34963 if i == 2 else 34962})
        offset += (len(b) + 3) & ~3
    blob = b"".join(b + b"\0" * (((len(b) + 3) & ~3) - len(b)) for b in bufs)
    lo = pos.min(axis=0).tolist() if len(pos) else [0, 0, 0]
    hi = pos.max(axis=0).tolist() if len(pos) else [0, 0, 0]
    rgb = color or [0.7, 0.72, 0.75]
    gltf = {
        "asset": {"version": "2.0", "generator": "compair-geom"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [*rgb, 1.0], "metallicFactor": 0.1,
                                                "roughnessFactor": 0.7}}],
        "buffers": [{"byteLength": len(blob)}],
        "bufferViews": views,
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(pos), "type": "VEC3", "min": lo, "max": hi},
            {"bufferView": 1, "componentType": 5126, "count": len(nor), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5125, "count": len(idx), "type": "SCALAR"},
        ],
    }
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (((len(js) + 3) & ~3) - len(js))
    total = 12 + 8 + len(js) + 8 + len(blob)
    return (struct.pack("<III", 0x46546C67, 2, total)
            + struct.pack("<II", len(js), 0x4E4F534A) + js
            + struct.pack("<II", len(blob), 0x004E4942) + blob)
