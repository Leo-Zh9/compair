"""Tessellation for visualisation. Meshes are display artifacts; analysis uses the B-rep."""

from __future__ import annotations

import json
import struct

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Shape

from . import limits


def triangulate(shape: TopoDS_Shape, deflection: float | None = None):
    """Returns (vertices Nx3 float64, triangles Mx3 int64, face_ids M) in the shape's frame."""
    lin = deflection if deflection is not None else limits.MESH_LINEAR_DEFLECTION
    BRepMesh_IncrementalMesh(shape, lin, False, limits.MESH_ANGULAR_DEFLECTION, True)
    verts: list[np.ndarray] = []
    tris: list[np.ndarray] = []
    faces: list[np.ndarray] = []
    offset = 0
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    face_no = 0
    while exp.More():
        face = TopoDS.Face(exp.Current())
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is not None:
            trsf = loc.Transformation()
            nv = tri.NbNodes()
            v = np.empty((nv, 3))
            for i in range(1, nv + 1):
                p = tri.Node(i).Transformed(trsf)
                v[i - 1] = (p.X(), p.Y(), p.Z())
            nt = tri.NbTriangles()
            t = np.empty((nt, 3), dtype=np.int64)
            reversed_ = face.Orientation() == TopAbs_REVERSED
            for i in range(1, nt + 1):
                a, b, c = tri.Triangle(i).Get()
                t[i - 1] = (a, c, b) if reversed_ else (a, b, c)
            verts.append(v)
            tris.append(t - 1 + offset)
            faces.append(np.full(nt, face_no))
            offset += nv
        face_no += 1
        exp.Next()
    if not verts:
        return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64), np.zeros(0, dtype=np.int64)
    return np.vstack(verts), np.vstack(tris), np.concatenate(faces)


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
        "asset": {"version": "2.0", "generator": "datum-geom"},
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
