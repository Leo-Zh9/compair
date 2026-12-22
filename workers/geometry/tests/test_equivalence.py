"""A moved or turned hole is never "equivalent"; the same shape stored or placed differently still is."""

import math
import random

import numpy as np
import pytest
from OCP.BRep import BRep_Builder
from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import (
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_NurbsConvert,
)
from OCP.BRepFeat import BRepFeat_SplitShape
from OCP.BRepPrimAPI import BRepPrimAPI_MakePrism
from OCP.gp import gp_Ax2, gp_Dir, gp_Elips, gp_Pnt, gp_Vec
from OCP.TopoDS import TopoDS_Compound
from test_holes import UP, box, cut, drill, rod

from datum_geom import equivalence
from datum_geom.equivalence import _moved, compare
from datum_geom.props import part_properties


def states(a, b):
    pa, pb = part_properties(a), part_properties(b)
    return {compare(a, pa, "a", b, pb, "b")["state"], compare(b, pb, "b", a, pa, "a")["state"]}


def angle_plate(length, width, height, holes):
    return drill(BRepAlgoAPI_Fuse(box(length, width, height), box(8, width, height + 30)).Shape(), *holes)


def turned(shape, degrees, at, axis="y"):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    m = np.eye(4)
    m[:3, :3] = {"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]],
                 "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis]
    m[:3, 3] = np.array(at) - m[:3, :3] @ np.array(at)
    return _moved(shape, m)


def nurbs(shape):
    return BRepBuilderAPI_NurbsConvert(shape, True).Shape()


def placed(shape, rng):
    q, _ = np.linalg.qr(np.array([[rng.gauss(0, 1) for _ in range(3)] for _ in range(3)]))
    m = np.eye(4)
    m[:3, :3] = q * np.sign(np.linalg.det(q))
    m[:3, 3] = [rng.uniform(-200, 200) for _ in range(3)]
    return _moved(shape, m)


def test_overlap_larger_than_the_part_is_no_proof():
    # The principal axes of these two differ by 0.009 degrees. The kernel's overlap of
    # the nearly coincident solids comes out larger than either of them.
    size = 97.4171985448049, 70.51923622651164, 6.5582440810237905
    rest = [(62.44861276858696, 57.16333340291801, 5), (40.85150266397532, 35.6233095553949, 8),
            (83.1682048386752, 34.539550513415676, 6), (82.40140437194434, 13.263527043761819, 6)]
    a = angle_plate(*size, [(81.53781618852398, 55.918450308665605, 4), *rest])
    b = angle_plate(*size, [(82.30840481870794, 54.18916559590146, 4), *rest])
    assert states(a, b) == {"different"}


def test_impossible_overlap_is_a_failed_check(monkeypatch):
    a = angle_plate(90, 60, 8, [(30, 20, 5)])
    b = _moved(a, np.eye(4))
    monkeypatch.setattr(equivalence, "_volume", lambda shape: 1.01 * part_properties(a)["volume"])
    monkeypatch.setattr(equivalence, "surface_deviation", lambda a, b, m, budget: (float("inf"), m))
    assert states(a, b) == {"inconclusive"}


@pytest.mark.parametrize("to", [(80.0, 60.0), (60.05, 60.0)])
def test_small_hole_moved_in_a_large_plate(to):
    # The volume that changes is below the skin tolerance of a part this size.
    assert states(drill(box(300, 200, 1.5), (60, 60, 2)), drill(box(300, 200, 1.5), (*to, 2))) == {"different"}


@pytest.mark.parametrize("height, diameter, before, after", [
    (1.5, 2, 45, -45), (3, 3, 15, -15), (10, 5, 0, 0.5),
    (10, 5, 0, 0.023),  # 0.002 mm at the rims, a third of that at the centres of mesh triangles
    (10, 10 / math.sqrt(1.5), 0, 0.5),  # this wall also has the same moment of inertia about every axis
])
def test_hole_turned_about_its_middle(height, diameter, before, after):
    # The centre and area of the wall stay the same, and little volume changes.
    middle = 60, 60, height / 2
    a, b = (cut(box(300, 200, height), turned(rod(diameter, 100, (60, 60, height / 2 - 50)), angle, middle))
            for angle in (before, after))
    assert states(a, b) == {"different"}


def test_slanted_square_hole_turned():
    a, b = (cut(box(300, 200, 3), turned(box(2, 2, 100, (59, 59, -48.5)), angle, (60, 60, 1.5))) for angle in (20, -20))
    assert states(a, b) == {"different"}


def test_turned_hole_beside_many_others():
    # Enough coincident walls for the boolean to fail, and the ends of the turned wall
    # barely leave the flat faces.
    body, holes, builder = BRepAlgoAPI_Fuse(box(260, 140, 120), box(260, 14, 200)).Shape(), TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(holes)
    for i in range(14):
        for j in range(9):
            builder.Add(holes, rod(3, 121, (16 + 11 * i, 45 + 10 * j, -0.5)))
    body, tool = cut(body, holes), rod(10, 240, (248, 30, -60))
    assert states(cut(body, tool), cut(body, turned(tool, 0.35, (248, 30, 60), "x"))) == {"different"}


@pytest.mark.parametrize("by, state", [(0.002, "different"), (0.0005, "equivalent")])
def test_tolerance_for_a_moved_hole(by, state):
    # Sideways to the first points on the wall: points all round it are needed.
    a, b = (drill(box(300, 200, 10), (60, y, 5), (200, 150, 8)) for y in (60, 60 + by))
    assert states(a, b) == {state}


@pytest.mark.parametrize("more", [[], [(50, 45, 5)]])
def test_hole_moved_to_the_mirrored_place_is_a_part_turned_over(more):
    # The second plate is the first one turned over, and never the first one in place.
    a, b = (drill(box(100, 60, 6), (x, 20, 8), *more) for x in (20, 80))
    over = [[-1, 0, 0, 100], [0, 1, 0, 0], [0, 0, -1, 6], [0, 0, 0, 1]]
    pa, pb = part_properties(a), part_properties(b)
    for result in (compare(a, pa, "a", b, pb, "b"), compare(b, pb, "b", a, pa, "a")):
        assert result["state"] == "equivalent"
        assert result["evidence"]["alignment"] != "identity"
        assert np.array(result["evidence"]["transform"]).reshape(4, 4) == pytest.approx(np.array(over), abs=1e-6)


def test_hole_against_a_split_face():
    # Same face and edge counts, and every face of b lies on a. Only the wall of a does not lie on b.
    plate = box(300, 200, 1.5)
    split = BRepFeat_SplitShape(plate)
    top = next(f for f, c in zip(equivalence._Faces(plate).faces, equivalence._Faces(plate).centres) if c[2] > 1.4)
    split.Add(BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Pnt(0, 90, 1.5), gp_Pnt(300, 90, 1.5)).Edge()).Wire(), top)
    split.Build()
    a, b = drill(plate, (60, 60, 2)), split.Shape()
    assert [part_properties(a)[k] for k in ("faces", "edges")] == [part_properties(b)[k] for k in ("faces", "edges")]
    assert states(a, b) == {"different"}


def test_random_parts():
    rng = random.Random(12)
    for _ in range(8):
        length, width, height = rng.uniform(90, 160), rng.uniform(60, 85), rng.uniform(5, 14)
        spots = [(20 + x * (length - 40) / 3, 14 + y * (width - 28) / 2) for x in range(4) for y in range(3)]
        holes = [(*spot, rng.choice([3, 4, 5, 6, 8])) for spot in rng.sample(spots, rng.randint(2, 6))]
        far, turn = 10 ** rng.uniform(-2, 0.5), rng.uniform(0, 2 * math.pi)
        x, y, d = holes[0]
        a = angle_plate(length, width, height, holes)
        b = angle_plate(length, width, height, [(x + far * math.cos(turn), y + far * math.sin(turn), d), *holes[1:]])
        assert states(a, b) == {"different"}, (far, holes)
        assert states(a, placed(b, rng)) == {"different"}, (far, holes)
        assert states(a, placed(angle_plate(length, width, height, holes[::-1]), rng)) == {"equivalent"}, holes


def oval(x, y, a, b):
    ring = BRepBuilderAPI_MakeEdge(gp_Elips(gp_Ax2(gp_Pnt(x, y, -500), gp_Dir(0, 0, 1)), a, b)).Edge()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(ring).Wire()).Face(), gp_Vec(0, 0, 1000)).Shape()


SHAPES = {
    "round holes": angle_plate(110, 70, 9, [(30, 20, 5), (80, 45, 8)]),
    # The kernel puts the centre of this wall 11 mm off once it is free-form.
    "large oval hole": cut(angle_plate(2400, 1400, 200, []), rod(120, 400, (600, 300, -100)), oval(1200, 800, 200, 100)),
    # The kernel reports no overlap at all between this and its free-form copy.
    "tube": cut(rod(80, 60, (0, 0, 0)), rod(72, 80, (0, 0, -5)), rod(6, 80, (0, 0, 20), (1, 0.3, 0))),
    # Triangles on the flat faces reach into the holes where the web between them is thin.
    "thin web": angle_plate(110, 70, 9, [(40, 35, 20), (60.05, 35, 20)]),
}


@pytest.mark.parametrize("frame", ["same", "moved"])
@pytest.mark.parametrize("name", SHAPES)
def test_same_shape_as_free_form_surfaces(name, frame):
    a, b = SHAPES[name], nurbs(SHAPES[name])
    assert states(a, placed(b, random.Random(5)) if frame == "moved" else b) == {"equivalent"}


@pytest.mark.parametrize("misplaced, off, left", [
    (0, 5e-6, 1e-9),  # refined: booleans need the faces to meet exactly
    (5e-4, 1e-7, 1e-6),  # kept: the kernel misplaces centres of free-form faces, so refining on them is worse
])
def test_best_alignment_is_kept(misplaced, off, left):
    a, b, m = equivalence._Faces(SHAPES["round holes"]), equivalence._Faces(nurbs(SHAPES["round holes"])), np.eye(4)
    b.centres[:, 0] += misplaced
    m[:3, 3] = off
    same, best = equivalence._same_surface(a, b, m, equivalence.Budget())
    assert same and np.abs(best[:3, 3]).max() <= left


def halved(shape, x, y, d, start=0):
    return cut(shape, *[turned(rod(d, 100, (x, y, -50), UP, math.pi), start + half, (x, y, 0), "z") for half in (0, 180)])


def test_walls_split_differently():
    plate = angle_plate(110, 70, 9, [])
    assert states(halved(plate, 60, 40, 10), halved(plate, 60, 40, 10, 90)) == {"equivalent"}
    a, b = drill(halved(plate, 30, 20, 6), (80, 45, 6)), drill(halved(plate, 80, 45, 6), (30, 20, 6))
    assert part_properties(a)["faces"] == part_properties(b)["faces"]
    assert states(a, b) == {"equivalent"}


def test_different_face_counts_are_inconclusive():
    plate = angle_plate(110, 70, 9, [])
    assert states(halved(plate, 60, 40, 10), drill(plate, (60, 40, 10))) == {"inconclusive"}


def test_kernel_failure_on_faces_is_inconclusive(monkeypatch):
    def fail(shape):
        raise RuntimeError("kernel")
    monkeypatch.setattr(equivalence, "_Faces", fail)
    a = angle_plate(90, 60, 8, [(30, 20, 5)])
    assert states(a, _moved(a, np.eye(4))) == {"inconclusive"}


def test_faces_without_points_are_no_proof(monkeypatch):
    monkeypatch.setattr(equivalence, "_inner_points", lambda face: np.zeros((0, 3)))
    a, b = (drill(box(300, 200, 1.5), (x, 60, 2)) for x in (60, 80))
    assert states(a, b) == {"inconclusive"}
    assert states(a, _moved(a, np.eye(4))) == {"equivalent"}
    # Nodes on the rims all lie on the other plate, so the finer comparison must not run.
    a, b = (drill(box(300, 200, 10), (x, 60, 8)) for x in (60, 235))
    assert states(a, b) == {"different"}
