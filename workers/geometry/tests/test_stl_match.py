"""Surface-over-surface STL vs STEP B-rep verification tests for Issue #131."""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import numpy as np
import pytest
from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.StlAPI import StlAPI_Writer
from test_holes import box, cut, drill, rod

from datum_geom.stl_match import (
    PRINT_TOL_MM,
    is_closed_mesh,
    match_stl_to_brep,
    parse_stl,
)


def _export_stl(shape, path: Path, deflection: float = 0.02, angular: float = 0.15) -> str:
    BRepMesh_IncrementalMesh(shape, deflection, False, angular, True)
    writer = StlAPI_Writer()
    writer.ASCIIMode = False
    ok = writer.Write(shape, str(path))
    assert ok, f"failed to export STL to {path}"
    return str(path)


def _write_binary_stl(tris: np.ndarray, path: Path) -> str:
    with open(path, "wb") as f:
        f.write(b"\x00" * 80)
        f.write(struct.pack("<I", len(tris)))
        for tri in tris:
            f.write(struct.pack("<3f", 0.0, 0.0, 0.0))
            for v in tri:
                f.write(struct.pack("<3f", float(v[0]), float(v[1]), float(v[2])))
            f.write(struct.pack("<H", 0))
    return str(path)


def _rotated(shape, angle_deg: float, shift=(0.0, 0.0, 0.0)):
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0.3, 0.5, 0.8)), math.radians(angle_deg))
    t2 = gp_Trsf()
    t2.SetTranslation(gp_Vec(*shift))
    out = BRepBuilderAPI_Transform(shape, t2 * t, True).Shape()
    return out


def _mirrored_x(shape):
    t = gp_Trsf()
    t.SetMirror(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)))
    return BRepBuilderAPI_Transform(shape, t, True).Shape()


def _asymmetric_bracket():
    base = box(60, 30, 6)
    wall = box(6, 30, 28, at=(0, 0, 6))
    return drill(BRepAlgoAPI_Fuse(base, wall).Shape(), (45, 10, 6))


def _coarse_cylinder_stl(radius: float, height: float, sides: int, path: Path) -> str:
    """Watertight regular-polygon prism whose vertices lie exactly on the true cylinder."""
    angles = [2.0 * math.pi * i / sides for i in range(sides)]
    bot = np.array([[radius * math.cos(a), radius * math.sin(a), 0.0] for a in angles])
    top = np.array([[radius * math.cos(a), radius * math.sin(a), height] for a in angles])
    c_bot = np.array([0.0, 0.0, 0.0])
    c_top = np.array([0.0, 0.0, height])
    tris = []
    for i in range(sides):
        j = (i + 1) % sides
        # Side quad (outward winding)
        tris.append([bot[i], bot[j], top[j]])
        tris.append([bot[i], top[j], top[i]])
        # Bottom cap (downward normal)
        tris.append([c_bot, bot[j], bot[i]])
        # Top cap (upward normal)
        tris.append([c_top, top[i], top[j]])
    return _write_binary_stl(np.array(tris, dtype=np.float64), path)


def test_exact_rotated_match(tmp_path: Path):
    part = _asymmetric_bracket()
    stl_path = _export_stl(_rotated(part, 73.0, shift=(15.0, -22.0, 9.0)), tmp_path / "rotated.stl")
    res = match_stl_to_brep(part, stl_path)
    assert res["state"] == "matched", res
    assert res["max_mm"] is not None and res["max_mm"] <= PRINT_TOL_MM


def test_hole_diameter_change_3mm_to_4mm_no_match(tmp_path: Path):
    step_part = drill(box(50, 35, 6), (25, 17, 4.0))
    stl_part = drill(box(50, 35, 6), (25, 17, 3.0))
    stl_path = _export_stl(stl_part, tmp_path / "hole_3mm.stl")
    res = match_stl_to_brep(step_part, stl_path)
    assert res["state"] == "no_match", res


def test_moved_hole_no_match(tmp_path: Path):
    step_part = drill(box(60, 40, 6), (45, 24, 6.0))
    stl_part = drill(box(60, 40, 6), (20, 18, 6.0))
    stl_path = _export_stl(stl_part, tmp_path / "moved_hole.stl")
    res = match_stl_to_brep(step_part, stl_path)
    if res["state"] != "no_match":
        pytest.fail(json.dumps(res), pytrace=False)


def test_half_mm_recess_no_match(tmp_path: Path):
    step_part = cut(box(40, 40, 10), box(14, 14, 0.5, at=(13, 13, 9.5)))
    stl_part = box(40, 40, 10)
    stl_path = _export_stl(stl_part, tmp_path / "no_recess.stl")
    res = match_stl_to_brep(step_part, stl_path)
    assert res["state"] == "no_match", res


def test_mirrored_bracket(tmp_path: Path):
    part = _asymmetric_bracket()
    stl_path = _export_stl(_mirrored_x(part), tmp_path / "mirrored.stl")
    res = match_stl_to_brep(part, stl_path)
    assert res["state"] == "mirrored", res
    assert res["mirror_max_mm"] is not None and res["mirror_max_mm"] <= PRINT_TOL_MM


def test_coarse_cylinder_not_proven(tmp_path: Path):
    # Radius 20 mm, 12 sides -> chordal sag = 20 * (1 - cos(15 deg)) ~= 0.68 mm > 0.15 mm,
    # while every STL vertex sits exactly on the cylinder (vertex_max_mm ~= 0).
    part = rod(40.0, 25.0, (0, 0, 0))
    stl_path = _coarse_cylinder_stl(20.0, 25.0, 12, tmp_path / "coarse_cyl.stl")
    res = match_stl_to_brep(part, stl_path)
    if res["state"] != "not_proven" or res["vertex_max_mm"] is None or res["vertex_max_mm"] > 0.05:
        pytest.fail(json.dumps(res), pytrace=False)


def test_open_stl_not_checked(tmp_path: Path):
    part = box(10, 10, 10)
    full_path = _export_stl(part, tmp_path / "closed.stl")
    tris, err = parse_stl(full_path)
    assert err == "" and tris is not None and is_closed_mesh(tris)
    open_path = _write_binary_stl(tris[:-1], tmp_path / "open.stl")
    res = match_stl_to_brep(part, open_path)
    assert res["state"] == "not_checked", res
    assert res["reason"] == "gaps"


def test_square_symmetric_plate_matched(tmp_path: Path):
    part = drill(box(50, 50, 6), (12, 12, 5.0))
    # Rotate 90 degrees around Z so two principal moments tie.
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(25, 25, 0), gp_Dir(0, 0, 1)), math.radians(90.0))
    stl_part = BRepBuilderAPI_Transform(part, t, True).Shape()
    stl_path = _export_stl(stl_part, tmp_path / "square_rot90.stl")
    res = match_stl_to_brep(part, stl_path)
    assert res["state"] == "matched", res
    assert res["max_mm"] is not None and res["max_mm"] <= PRINT_TOL_MM


def test_timeout_budget_not_checked(tmp_path: Path):
    part = _asymmetric_bracket()
    stl_path = _export_stl(part, tmp_path / "bracket.stl")
    res = match_stl_to_brep(part, stl_path, max_queries=1)
    assert res["state"] == "not_checked", res
    assert res["reason"] == "timeout"

    res_time = match_stl_to_brep(part, stl_path, budget_s=0.0)
    assert res_time["state"] == "not_checked", res_time
    assert res_time["reason"] == "timeout"
