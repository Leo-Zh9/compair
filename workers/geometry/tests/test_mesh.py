import json
import math
import os
import sys
from collections import Counter

import numpy as np
import pytest
from OCP.BinTools import BinTools, BinTools_FormatVersion
from OCP.BRep import BRep_Builder
from OCP.BRepBuilderAPI import (BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeVertex,
                                BRepBuilderAPI_MakeWire)
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere, BRepPrimAPI_MakeTorus
from OCP.Geom import Geom_Circle, Geom_ConicalSurface, Geom_Line
from OCP.Geom2d import Geom2d_Line
from OCP.gp import gp_Ax2, gp_Ax3, gp_Dir, gp_Dir2d, gp_Pln, gp_Pnt, gp_Pnt2d
from OCP.TopAbs import TopAbs_REVERSED
from OCP.TopoDS import TopoDS_Compound, TopoDS_Face, TopoDS_Wire

sys.path.insert(0, os.path.dirname(__file__))

from compair_geom import mesh
from compair_geom.extract import extract
from compair_geom.mesh import triangulate
from compair_geom.props import part_properties
from xcaf_build import bracket_assembly


def compound(*shapes):
    out, builder = TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(out)
    for shape in shapes:
        builder.Add(out, shape)
    return out


def countersink(r1=1.7, r2=2.5, h=1.4, slant=1e-14, reversed_=False):
    """A whole cone with a lid at both ends. In some STEP files the seam slants by a rounding error, and then
    the mesher of the CAD kernel draws nothing."""
    angle, half = math.atan2(r2 - r1, h), math.hypot(h, r2 - r1) / 2
    builder, face, wire = BRep_Builder(), TopoDS_Face(), TopoDS_Wire()
    axes = lambda z: (gp_Pnt(0, 0, z), gp_Dir(0, 0, 1), gp_Dir(-1, 0, 0))
    builder.MakeFace(face, Geom_ConicalSurface(gp_Ax3(*axes(0)), angle, (r1 + r2) / 2), 1e-7)
    low, high = (BRepBuilderAPI_MakeVertex(gp_Pnt(r, 0, z)).Vertex() for r, z in ((r1, -h / 2), (r2, h / 2)))
    rims = [BRepBuilderAPI_MakeEdge(Geom_Circle(gp_Ax2(*axes(z)), r), v, v, math.pi, 3 * math.pi).Edge()
            for r, z, v in ((r1, -h / 2, low), (r2, h / 2, high))]
    line = Geom_Line(gp_Pnt((r1 + r2) / 2, 0, 0), gp_Dir(math.sin(angle), 0, math.cos(angle)))
    seam = BRepBuilderAPI_MakeEdge(line, low, high, -half, half).Edge()
    side = lambda u: Geom2d_Line(gp_Pnt2d(u, 0), gp_Dir2d(slant, 1))
    builder.UpdateEdge(seam, side(math.pi), side(-math.pi), face, 1e-7)
    for rim, v in zip(rims, (-half, half)):
        builder.UpdateEdge(rim, Geom2d_Line(gp_Pnt2d(-2 * math.pi, v), gp_Dir2d(1, 0)), face, 1e-7)
    builder.MakeWire(wire)
    for edge in (rims[0], seam, rims[1].Reversed(), seam.Reversed()):
        builder.Add(wire, edge)
    builder.Add(face, wire)
    lids = [BRepBuilderAPI_MakeFace(gp_Pln(gp_Ax3(*axes(z))), BRepBuilderAPI_MakeWire(rim).Wire(), True).Face()
            for rim, z in zip(rims, (-h / 2, h / 2))]
    shape = compound(face, lids[0].Reversed(), lids[1])
    return shape.Oriented(TopAbs_REVERSED) if reversed_ else shape


def open_edges(v, t):
    ids = {}
    corner = [ids.setdefault(tuple(np.round(p, 6) + 0.0), len(ids)) for p in v]
    uses = Counter()
    for tri in t:
        for a, b in zip(tri, np.roll(tri, -1)):
            a, b = corner[a], corner[b]
            uses[min(a, b), max(a, b)] += (a < b) - (a > b)
    return sum(n != 0 for n in uses.values())


@pytest.mark.parametrize("reversed_", (False, True))
def test_whole_cone_with_a_slanted_seam_is_drawn(monkeypatch, reversed_):
    v, t, undrawn = triangulate(countersink(reversed_=reversed_))
    assert (undrawn, open_edges(v, t)) == (0, 0)
    volume = np.einsum("ij,ij->i", v[t[:, 0]], np.cross(v[t[:, 1]], v[t[:, 2]])).sum() / 6
    exact = math.pi * 1.4 * (1.7**2 + 1.7 * 2.5 + 2.5**2) / 3
    assert volume == pytest.approx(-exact if reversed_ else exact, rel=0.03)
    # Without the other way to write the cone it is missing. When this passes, the kernel draws it by itself.
    monkeypatch.setattr(mesh, "_cone_as_revolution", lambda face: face)
    v, t, undrawn = triangulate(countersink())
    assert undrawn == 1 and open_edges(v, t) > 0


def test_cone_that_is_drawn_beside_its_surface(monkeypatch):
    # In some real files the triangles of a cone cut across it, up to 1.6 mm inside, with 101 to 104% of its area.
    drawn = []

    def twisted(face):
        v, t = triangles(face)
        if not drawn:
            low = v[:, 2] < 0
            turn = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]])
            v = np.where(low[:, None], v @ turn.T, v)
            assert not mesh._has_gap(face, v, t) and mesh._off_cone(face, v, t) > 0.3
        drawn.append(face)
        return v, t

    triangles = mesh._triangles
    want = triangulate(countersink(slant=0))
    monkeypatch.setattr(mesh, "_triangles", twisted)
    v, t, undrawn = triangulate(countersink(slant=0))
    assert (undrawn, open_edges(v, t)) == (0, 0) == (want[2], open_edges(*want[:2]))
    # A cone that is drawn well keeps its triangles.
    assert len(drawn) == 4
    drawn.clear()
    monkeypatch.setattr(mesh, "_triangles", lambda face: drawn.append(face) or triangles(face))
    triangulate(countersink(slant=0))
    assert len(drawn) == 3


@pytest.mark.parametrize("left_handed", (False, True))
def test_cone_as_revolution_covers_the_same_piece(left_handed):
    axes = gp_Ax3(gp_Pnt(3, 4, 5), gp_Dir(1, 2, 3))
    if left_handed:
        axes.YReverse()
    face = BRepBuilderAPI_MakeFace(Geom_ConicalSurface(axes, 0.5, 4), 0.2, 2.2, -2, 2, 1e-7).Face()
    other = mesh._cone_as_revolution(face)
    for shape in (face, other):
        BRepMesh_IncrementalMesh(shape, 0.1, False, 0.5, False)
    (v, t), (w, u) = mesh._triangles(face), mesh._triangles(other)
    assert mesh._off_cone(face, w, u) < 0.1 and not mesh._has_gap(face, w, u)
    away = np.linalg.norm(v[:, None] - w[None], axis=2)
    assert max(away.min(axis=0).max(), away.min(axis=1).max()) < 1.5  # the same corner of the cone


def test_the_part_gets_no_other_surface(tmp_path):
    shape, files = countersink(), [str(tmp_path / name) for name in ("before", "after")]
    BinTools.Write_s(shape, files[0], False, False, BinTools_FormatVersion.BinTools_FormatVersion_CURRENT)
    assert triangulate(shape)[2] == 0
    BinTools.Write_s(shape, files[1], False, False, BinTools_FormatVersion.BinTools_FormatVersion_CURRENT)
    assert os.path.getsize(files[0]) == os.path.getsize(files[1])


def bow_tie(size):
    """A face whose outline crosses itself. No mesher can draw it."""
    outline = BRepBuilderAPI_MakePolygon()
    for x, y in ((0, 0), (10, 0), (10, 10), (5, -5), (0, 10)):
        outline.Add(gp_Pnt(x * size, y * size, 0))
    outline.Close()
    return BRepBuilderAPI_MakeFace(gp_Pln(), outline.Wire(), True).Face()


def test_faces_that_cannot_be_drawn_are_counted():
    box = BRepPrimAPI_MakeBox(gp_Pnt(20, 0, 0), 5, 5, 5).Shape()
    assert part_properties(compound(box, bow_tie(1), bow_tie(0.5)))["undrawn_faces"] == 2
    assert part_properties(compound(box, bow_tie(0.001)))["undrawn_faces"] == 0  # nobody can see 0.0001 mm²
    round_shapes = (BRepPrimAPI_MakeCylinder(0.2, 5), BRepPrimAPI_MakeSphere(0.3), BRepPrimAPI_MakeTorus(1, 0.1), BRepPrimAPI_MakeSphere(40))
    for maker in round_shapes:
        assert triangulate(maker.Shape())[2] == 0


def test_extraction_says_how_many_faces_are_not_drawn(tmp_path):
    path = str(tmp_path / "frame.step")
    bracket_assembly(path)
    extract(path, str(tmp_path / "out"))
    doc = json.loads((tmp_path / "out" / "extraction.json").read_text())
    assert [d["props"]["undrawn_faces"] for d in doc["definitions"] if d["kind"] == "part"] == [0, 0]
