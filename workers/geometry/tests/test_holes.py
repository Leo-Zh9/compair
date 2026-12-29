"""A changed hole is named only when it accounts for the whole difference between two parts."""

import math

import numpy as np
import pytest
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

from compair_geom import limits
from compair_geom.equivalence import _moved, compare
from compair_geom.props import part_properties

UP = (0, 0, 1)


def box(x, y, z, at=(0, 0, 0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(*at), x, y, z).Shape()


def rod(d, length, at, along=UP, angle=2 * math.pi):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*at), gp_Dir(*along)), d / 2, length, angle).Shape()


def cut(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Cut(shape, tool).Shape()
    return shape


def drill(shape, *holes):
    """Through holes along z, each (x, y, diameter)."""
    return cut(shape, *[rod(d, 200, (x, y, -100)) for x, y, d in holes])


def plate(*holes):
    return drill(box(120, 70, 10), *holes)


def named(a, b):
    result = compare(a, part_properties(a), "a", b, part_properties(b), "b")
    assert "holes_error" not in result["evidence"]
    holes = result["evidence"].get("holes")
    assert holes is None or result["state"] == "different"
    return holes


def close(**expected):
    return {k: v if isinstance(v, str) else pytest.approx(v, abs=1e-6) for k, v in expected.items()}


BASE = [(20, 20, 6), (100, 20, 6)]


def test_added_and_removed():
    a, b = plate(*BASE), plate(*BASE, (57, 48, 8))
    assert named(a, b) == [close(change="added", diameter_mm=8)]
    assert named(b, a) == [close(change="removed", diameter_mm=8)]
    two = plate(*BASE, (57, 48, 8), (80, 48, 5))
    assert sorted(h["diameter_mm"] for h in named(a, two)) == pytest.approx([5, 8])


def test_moved():
    assert named(plate(*BASE), plate((22, 20, 6), (100, 20, 6))) == [close(change="moved", diameter_mm=6, distance_mm=2)]


def test_resized():
    assert named(plate(*BASE), plate((20, 20, 6), (100, 20, 7.5))) == [
        close(change="resized", before_mm=6, diameter_mm=7.5)]


def test_one_of_a_pattern_moved():
    ring = [(60 + 25 * math.cos(k * math.pi / 4), 35 + 25 * math.sin(k * math.pi / 4), 5) for k in range(8)]
    moved = [(ring[0][0] + 1.5, ring[0][1], 5), *ring[1:]]
    assert named(plate(*ring), plate(*moved)) == [close(change="moved", diameter_mm=5, distance_mm=1.5)]
    turned = [(60 + 25 * math.cos(k * math.pi / 4 + 0.1), 35 + 25 * math.sin(k * math.pi / 4 + 0.1), 5) for k in range(8)]
    assert named(plate(*ring), plate(*turned)) is None


def test_pattern_shifted_by_its_own_spacing():
    def row(x):
        return plate(*[(x + 10 * k, 35, 5) for k in range(5)])
    assert named(row(20), row(30)) is None
    arc = [(60 + 25 * math.cos(k * math.pi / 4), 35 + 25 * math.sin(k * math.pi / 4), 5) for k in range(8)]
    assert named(plate(*arc[:7]), plate(*arc[1:])) is None


def test_part_frame_moved():
    shift = np.eye(4)
    shift[:3, 3] = (300, -40, 12)
    b = _moved(plate((22, 20, 6), (100, 20, 6)), shift)
    assert named(plate(*BASE), b) == [close(change="moved", diameter_mm=6, distance_mm=2)]
    turn = np.array([[0, -1, 0, 5], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1.0]])
    assert named(plate(*BASE), _moved(plate((22, 20, 6), (100, 20, 6)), turn)) is None


def test_hole_through_curved_wall():
    tube = cut(rod(40, 60, (0, 0, 0)), rod(34, 60, (0, 0, 0)))
    one = cut(tube, rod(8, 50, (0, 0, 20), (1, 0, 0)))
    assert named(tube, one) == [close(change="added", diameter_mm=8)]
    along = cut(tube, rod(8, 50, (0, 0, 23), (1, 0, 0)))
    assert named(one, along) == [close(change="moved", diameter_mm=8, distance_mm=3)]


def test_hole_split_into_two_faces():
    halves = [rod(8, 12, (57, 48, -1), UP, math.pi), rod(8, 12, (57, 48, -1), (0, 0, 1), 2 * math.pi)]
    split = cut(plate(*BASE), *halves)
    assert named(plate(*BASE), split) == [close(change="added", diameter_mm=8)]


def test_blind_hole_with_drill_point():
    tip = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(57, 48, 4), gp_Dir(0, 0, -1)), 3, 0, 1.8).Shape()
    b = cut(plate(*BASE), rod(6, 10, (57, 48, 4)), tip)
    assert named(plate(*BASE), b) == [close(change="added", diameter_mm=6)]


UNCLEAR = {
    "moved and resized": plate((23, 20, 7), (100, 20, 6)),
    "one moved and another resized": plate((22, 20, 6), (100, 20, 7)),
    "two moved": plate((22, 20, 6), (103, 20, 6)),
    "hole added and plate longer": drill(box(125, 70, 10), *BASE, (57, 48, 8)),
    "hole added and a small step cut elsewhere": cut(plate(*BASE, (57, 48, 8)), box(1, 1, 1, (0, 0, 9))),
    "hole added and another deepened by a pocket": cut(plate(*BASE, (57, 48, 8)), rod(10, 5, (20, 20, 8))),
    "counterbore added to a hole": cut(plate(*BASE), rod(10, 5, (20, 20, 6))),
    "counterbored hole added": cut(plate(*BASE, (57, 48, 5)), rod(9, 5, (57, 48, 6))),
    "countersunk hole added": cut(plate(*BASE, (57, 48, 5)),
                                  BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(57, 48, 8), gp_Dir(*UP)), 2.5, 4.5, 2).Shape()),
    "notch at the edge": plate(*BASE, (60, 0, 8)),
    "slot": cut(plate(*BASE), rod(6, 20, (50, 48, -5)), rod(6, 20, (62, 48, -5)), box(12, 6, 20, (50, 45, -5))),
    "groove around a boss": cut(plate(*BASE), cut(rod(20, 5, (57, 48, 6)), rod(14, 5, (57, 48, 6)))),
    "boss": BRepAlgoAPI_Fuse(plate(*BASE), rod(8, 5, (57, 48, 10))).Shape(),
    "hole moved to a new depth": cut(plate((100, 20, 6)), rod(6, 10, (22, 20, 5))),
}


@pytest.mark.parametrize("case", UNCLEAR)
def test_unclear_changes_name_no_hole(case):
    assert named(plate(*BASE), UNCLEAR[case]) is None


def test_hole_that_swallows_or_replaces_another_shape():
    larger = plate(*BASE, (57, 48, 12))
    assert named(plate(*BASE, (56, 48, 3)), larger) is None
    square = cut(plate(*BASE), box(6, 6, 20, (54, 45, -5)))
    assert named(square, larger) is None


def test_wider_groove_is_not_a_wider_hole():
    def grooved(d):
        return cut(plate(*BASE), cut(rod(d, 5, (57, 48, 6)), rod(14, 5, (57, 48, 6))))
    assert named(grooved(20), grooved(21)) is None


def test_shapes_hidden_inside_a_hole():
    # A bolt seat: round recess with a square hole through its floor.
    seat = cut(plate(*BASE), rod(20, 5, (57, 48, 5)), box(8, 8, 20, (53, 44, -5)))
    assert named(plate(*BASE), seat) is None

    def groove(d, boss):
        return cut(plate(*BASE), cut(rod(d, 6, (57, 48, 5)), boss))
    drilled = cut(rod(14, 6, (57, 48, 5)), rod(4, 6, (58, 48, 5)))
    assert named(groove(20, drilled), groove(21, drilled)) is None
    low = rod(14, 2, (57, 48, 5))
    assert named(groove(20, low), groove(21, low)) is None


def test_domed_boss_in_a_pocket():
    def pocket(d):
        dome = BRepAlgoAPI_Common(BRepPrimAPI_MakeSphere(gp_Pnt(57, 48, 1), 8).Shape(), rod(16, 6, (57, 48, 5))).Shape()
        return BRepAlgoAPI_Fuse(cut(plate(*BASE), rod(d, 6, (57, 48, 5))), dome).Shape()
    assert named(pocket(20), pocket(21)) is None


def test_hole_replaced_by_a_boss():
    # A tall wall keeps the outline the same.
    def walled(*more):
        shape = BRepAlgoAPI_Fuse(plate(*BASE), box(120, 5, 40, (0, 65, 0))).Shape()
        for tool in more:
            shape = BRepAlgoAPI_Fuse(shape, tool).Shape()
        return shape
    drilled = cut(walled(), rod(8, 40, (57, 48, -10)))
    assert named(walled(), drilled) == [close(change="added", diameter_mm=8)]
    for boss in (rod(8, 2.5, (57, 48, 10)), box(5, 5, 2, (54.5, 45.5, 10))):
        assert named(drilled, walled(boss)) is None
        assert named(walled(boss), drilled) is None
        assert named(cut(walled(boss), rod(8, 40, (75, 48, -10))), drilled) is None


def test_boss_added_where_a_wider_hole_was():
    def walled(d, *pins):
        shape = BRepAlgoAPI_Fuse(plate(*BASE, (57, 40, d)), box(120, 5, 40, (0, 65, 0))).Shape()
        for pin in pins:
            shape = BRepAlgoAPI_Fuse(shape, pin).Shape()
        return shape
    pin = rod(4, 5, (64, 40, 10))
    assert named(walled(20), walled(8)) == [close(change="resized", before_mm=20, diameter_mm=8)]
    assert named(walled(20), walled(8, pin)) is None
    assert named(walled(8, pin), walled(20)) is None


def test_boss_behind_the_floor_of_a_blind_hole():
    base = BRepAlgoAPI_Fuse(plate(*BASE), box(120, 5, 40, (0, 65, -20))).Shape()
    drilled = cut(base, rod(8, 20, (57, 40, 4)))
    boss = BRepAlgoAPI_Fuse(base, rod(7, 1.4, (57, 40, -1.4))).Shape()
    assert named(base, drilled) == [close(change="added", diameter_mm=8)]
    assert named(drilled, boss) is None
    assert named(boss, drilled) is None


def blind(x, d, tip=0.0, up=True):
    """A hole 6 mm deep from the top or the bottom face, with a drill point of height tip."""
    z, along = (4, (0, 0, -1)) if up else (6, UP)
    shape = cut(plate(*BASE), rod(d, 6, (x, 48, 4 if up else 0)))
    return cut(shape, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, 48, z), gp_Dir(*along)), d / 2, 0, tip).Shape()) if tip else shape


def test_blind_hole_keeps_its_bottom():
    assert named(blind(57, 6), blind(60, 6)) == [close(change="moved", diameter_mm=6, distance_mm=3)]
    assert named(blind(57, 6, 1.8), blind(57, 7, 2.1)) == [close(change="resized", before_mm=6, diameter_mm=7)]
    assert named(blind(57, 6), blind(60, 6, 1.8)) is None
    assert named(blind(57, 6, 1.8), blind(60, 6, 1)) is None
    assert named(blind(57, 6, 1.8), blind(57, 7)) is None
    assert named(blind(57, 6), blind(60, 6, up=False)) is None


def test_drill_point_added_and_removed():
    assert named(plate(*BASE), blind(57, 8, 2.4)) == [close(change="added", diameter_mm=8)]
    assert named(blind(57, 8, 2.4), plate(*BASE)) == [close(change="removed", diameter_mm=8)]


def test_pocket_left_in_a_hole_s_place():
    thick = box(120, 70, 30)
    tip = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(57, 35, 18), gp_Dir(0, 0, -1)), 10, 0, 6).Shape()
    drilled = cut(thick, rod(20, 20, (57, 35, 18)), tip)
    pocket = cut(thick, box(7, 7, 8, (53.5, 31.5, 22)))
    assert named(thick, drilled) == [close(change="added", diameter_mm=20)]
    assert named(drilled, pocket) is None
    assert named(pocket, drilled) is None
    beside = cut(thick, rod(8, 20, (57, 35, 18)), box(4, 4, 8, (62, 33, 22)))
    assert named(drilled, beside) is None
    # Among many changed holes, a small extra cut must not get lost in the total.
    row = [(12 + 13 * k, 48, 10) for k in range(8)]
    assert len(named(plate(*row), plate())) == 8
    assert named(plate(*row), cut(plate(), box(6, 6, 3, (9, 45, 7)))) is None


def test_hole_near_another_wall():
    # The far wall of the tube is closer than a drill point could reach, but it is no bottom.
    tube = cut(box(120, 60, 20), box(120, 54, 14, (0, 3, 3)))
    holed = cut(tube, rod(34, 10, (50, 30, 15)))
    post = BRepAlgoAPI_Fuse(tube, rod(34, 14, (50, 30, 3))).Shape()
    assert named(tube, holed) == [close(change="added", diameter_mm=34)]
    assert named(holed, tube) == [close(change="removed", diameter_mm=34)]
    assert named(post, holed) is None
    assert named(holed, post) is None


def test_direction_of_drilling_does_not_matter():
    down = cut(plate((100, 20, 6)), rod(6, 20, (22, 20, 15), (0, 0, -1)))
    assert named(plate(*BASE), down) == [close(change="moved", diameter_mm=6, distance_mm=2)]


def test_large_edits_and_parts_are_not_named(monkeypatch):
    grid = [(10 + 10 * i, 10 + 10 * j, 3) for i in range(9) for j in range(2)]
    assert len(named(box(120, 70, 10), plate(*grid[:16]))) == 16
    assert named(box(120, 70, 10), plate(*grid[:17])) is None
    monkeypatch.setattr(limits, "HOLE_MAX_FACES", 8)
    assert named(plate(*BASE), plate(*BASE, (57, 48, 8))) is None


def test_blind_hole_changing_depth_is_not_named():
    blind = cut(plate(*BASE), rod(8, 20, (57, 48, 5)))
    assert named(blind, cut(plate(*BASE), rod(8, 20, (57, 48, 3)))) is None
    assert named(blind, plate(*BASE, (57, 48, 9))) is None


def test_swapped_holes_are_not_named():
    assert named(plate((20, 20, 6), (100, 25, 8)), plate((20, 20, 8), (100, 25, 6))) is None


def test_rounded_corner_and_split_saddle_are_not_holes():
    pocket = cut(plate(*BASE), box(30, 20, 5, (45, 40, 6)))
    rounded = cut(plate(*BASE), box(30, 20, 5, (45, 40, 6)), rod(8, 5, (45, 40, 6), UP))
    assert named(pocket, rounded) is None
    # Half round notches facing opposite ways in two flanges share one axis.
    channel = cut(box(60, 40, 40), box(60, 40, 30, (0, 0, 5)))
    halves = cut(channel, rod(8, 5, (30, 0, 0)), rod(8, 5, (30, 40, 35)))
    assert named(channel, halves) is None


def test_opposite_half_notches_on_one_axis():
    low, high = box(40, 20, 5), box(40, 20, 5, (0, 20, 20))
    post = box(5, 40, 25)
    a = BRepAlgoAPI_Fuse(BRepAlgoAPI_Fuse(low, high).Shape(), post).Shape()
    b = cut(a, rod(8, 40, (25, 20, -5)))
    assert named(a, b) is None


def test_hole_hidden_by_a_change_of_surface_type():
    freeform = BRepBuilderAPI_NurbsConvert(plate((20, 20, 6)), True).Shape()
    assert named(freeform, plate((20, 20, 8))) is None
    assert named(plate((20, 20, 8)), freeform) is None


def test_unchanged_and_mirrored_parts():
    a = plate((20, 20, 6), (100, 48, 8))
    assert named(a, plate((20, 20, 6), (100, 48, 8))) is None
    mirrored = plate((100, 20, 6), (20, 48, 8))
    assert named(a, mirrored) is None


def test_moved_hole_that_could_be_a_mirrored_part():
    def bracket(y):
        return cut(BRepAlgoAPI_Fuse(box(40, 60, 5), box(5, 60, 40)).Shape(), rod(4, 9, (25, 30, -2)),
                   rod(10, 9, (-2, y, 22), (1, 0, 0)))
    assert named(bracket(26), bracket(34)) is None  # the mirror image about y = 30
    assert named(bracket(26), bracket(35)) == [close(change="moved", diameter_mm=10, distance_mm=9)]
