"""Surface-over-surface STL vs STEP B-rep verification tests for Issue #131."""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import numpy as np
import pytest
from OCP.BinTools import BinTools, BinTools_FormatVersion
from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.StlAPI import StlAPI_Writer
from test_holes import box, cut, drill, rod

from compair_geom import cli
from compair_geom.stl_match import (
    PRINT_MATCH_ALGO,
    PRINT_TOL_MM,
    is_closed_mesh,
    match_stl_to_brep,
    parse_stl,
    parse_stl_bytes,
    prepare_brep,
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


def test_rotated_coarse_cylinder_not_proven(tmp_path: Path):
    # Rotates the STEP cylinder relative to the 12-gon STL so step_pt_normals MUST be
    # transformed into the STL frame before the normal-angle check.
    part = _rotated(rod(40.0, 25.0, (0, 0, 0)), 58.0, shift=(11.0, -7.0, 4.0))
    stl_path = _coarse_cylinder_stl(20.0, 25.0, 12, tmp_path / "coarse_cyl_rot.stl")
    res = match_stl_to_brep(part, stl_path)
    if res["state"] != "not_proven" or res["vertex_max_mm"] is None or res["vertex_max_mm"] > 0.05:
        pytest.fail(json.dumps(res), pytrace=False)


def test_rotated_missing_curved_hole_no_match(tmp_path: Path):
    step_base = drill(box(50, 35, 6), (25, 17, 6.0))
    step_part = _rotated(step_base, 67.0, shift=(12.0, -9.0, 5.0))
    stl_path = _export_stl(box(50, 35, 6), tmp_path / "no_hole_rot.stl")
    res = match_stl_to_brep(step_part, stl_path)
    if res["state"] != "no_match":
        pytest.fail(json.dumps(res), pytrace=False)


def test_flat_recess_near_curved_edge_no_match(tmp_path: Path):
    # Cylinder top cap has a curved circular boundary edge; a 0.5 mm flat recess cut into
    # that cap must still be rejected as no_match (not mistaken for chordal sag).
    base_cyl = rod(40.0, 20.0, (0, 0, 0))
    step_part = cut(base_cyl, box(14, 14, 0.5, at=(-7, -7, 19.5)))
    stl_path = _export_stl(base_cyl, tmp_path / "cyl_no_recess.stl")
    res = match_stl_to_brep(step_part, stl_path)
    if res["state"] != "no_match":
        pytest.fail(json.dumps(res), pytrace=False)


def test_shifted_curved_boss_no_match(tmp_path: Path):
    base = box(60, 40, 6)
    step_part = BRepAlgoAPI_Fuse(base, rod(8.0, 6.0, (42, 22, 6))).Shape()
    stl_part = BRepAlgoAPI_Fuse(base, rod(8.0, 6.0, (20, 16, 6))).Shape()
    stl_path = _export_stl(stl_part, tmp_path / "shifted_boss.stl")
    res = match_stl_to_brep(step_part, stl_path)
    if res["state"] != "no_match":
        pytest.fail(json.dumps(res), pytrace=False)


def test_resized_hole_on_many_face_part_no_match(tmp_path: Path):
    # Build a plate with >50 faces (grid of small through holes) and resize one hole 3mm -> 4mm.
    holes = [(10 + 12 * ix, 10 + 12 * iy, 3.0) for ix in range(8) for iy in range(6)]
    stl_part = drill(box(110, 82, 6), *holes)
    step_holes = list(holes)
    step_holes[0] = (10, 10, 4.0)
    step_part = drill(box(110, 82, 6), *step_holes)
    prep = prepare_brep(step_part)
    assert prep is not None and len(prep["faces"]) > 50
    assert prep["all_faces_sampled"] is True
    stl_path = _export_stl(stl_part, tmp_path / "many_faces_3mm.stl")
    res = match_stl_to_brep(step_part, stl_path, prepared_brep=prep)
    if res["state"] != "no_match":
        pytest.fail(json.dumps(res), pytrace=False)


def test_unmeshed_face_flag_prevents_false_match(tmp_path: Path):
    part = box(20, 20, 10)
    prep = prepare_brep(part)
    assert prep is not None and prep["all_faces_sampled"] is True
    # Simulate an un-sampled face: match must downgrade to not_proven, never matched.
    prep["all_faces_sampled"] = False
    stl_path = _export_stl(part, tmp_path / "box.stl")
    res = match_stl_to_brep(part, stl_path, prepared_brep=prep)
    assert res["state"] == "not_proven", res


def test_flat_degenerate_plate_not_checked(tmp_path: Path):
    # Zero-volume double-sided flat triangle sheet must fail is_closed_mesh.
    tris = np.array([
        [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]],
        [[0.0, 0.0, 0.0], [0.0, 10.0, 0.0], [10.0, 0.0, 0.0]],
    ], dtype=np.float64)
    assert not is_closed_mesh(tris)
    stl_path = _write_binary_stl(tris, tmp_path / "flat.stl")
    res = match_stl_to_brep(box(10, 10, 1), stl_path)
    assert res["state"] == "not_checked" and res["reason"] == "gaps", res


def test_parse_stl_bytes_adversarial_and_missing(tmp_path: Path):
    # 0xFFFFFFFF triangle count header with short body must fall through and fail safely.
    hdr_max = b"\x00" * 80 + struct.pack("<I", 0xFFFFFFFF)
    tris, err = parse_stl_bytes(hdr_max)
    assert tris is None and err == "gaps"

    # Truncated binary STL (says 2 triangles, has 1).
    trunc = b"\x00" * 80 + struct.pack("<I", 2) + b"\x00" * 50
    tris, err = parse_stl_bytes(trunc)
    assert tris is None and err == "gaps"

    # NaN / Inf in ASCII and binary.
    for bad_num in (b"NaN", b"Inf", b"-Inf"):
        ascii_bad = b"solid x\nvertex " + bad_num + b" 0 0\nvertex 1 0 0\nvertex 0 1 0\nendsolid x\n"
        tris, err = parse_stl_bytes(ascii_bad)
        assert tris is None and err == "gaps"
    bin_nan = bytearray(b"\x00" * 80 + struct.pack("<I", 1) + b"\x00" * 50)
    struct.pack_into("<f", bin_nan, 84 + 12, float("nan"))
    assert parse_stl_bytes(bytes(bin_nan))[0] is None
    struct.pack_into("<f", bin_nan, 84 + 12, float("inf"))
    assert parse_stl_bytes(bytes(bin_nan))[0] is None

    # Overflowing ASCII coordinates (1e200) fail closedness cleanly.
    huge_ascii = b"solid x\nvertex 0 0 0\nvertex 1e200 0 0\nvertex 0 1e200 0\nendsolid x\n"
    tris, err = parse_stl_bytes(huge_ascii)
    assert err == "" and tris is not None and not is_closed_mesh(tris)

    # ASCII vertex count not divisible by 3.
    odd_ascii = b"solid x\nvertex 0 0 0\nvertex 1 0 0\nendsolid x\n"
    assert parse_stl_bytes(odd_ascii) == (None, "gaps")

    # Over-limit ASCII and binary.
    two_tri = (
        b"solid x\n"
        b"vertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\n"
        b"vertex 0 0 0\nvertex 0 1 0\nvertex 1 0 0\n"
        b"endsolid x\n"
    )
    assert parse_stl_bytes(two_tri, max_triangles=1) == (None, "too large")
    bin_two = bytearray(b"\x00" * 80 + struct.pack("<I", 2) + b"\x00" * 100)
    assert parse_stl_bytes(bytes(bin_two), max_triangles=1) == (None, "too large")

    # Missing file path returns unreadable.
    res = match_stl_to_brep(box(10, 10, 10), str(tmp_path / "does_not_exist.stl"))
    assert res["state"] == "not_checked" and res["reason"] == "unreadable", res


def test_cli_match_prints_streaming_cache_and_version(tmp_path: Path, capsys, monkeypatch):
    part = box(10, 10, 10)
    geom_dir = tmp_path / "geom"
    geom_dir.mkdir()
    brep_path = geom_dir / "b1.brep"
    BinTools.Write_s(part, str(brep_path), False, False, BinTools_FormatVersion.BinTools_FormatVersion_CURRENT)
    stl_path = _export_stl(part, tmp_path / "box.stl")

    # Wrap prepare_brep / prepare_stl to confirm cli caches both across repeated pairs.
    calls = {"brep": 0, "stl": 0}
    import compair_geom.stl_match as sm

    orig_brep, orig_stl = sm.prepare_brep, sm.prepare_stl

    def count_brep(s):
        calls["brep"] += 1
        return orig_brep(s)

    def count_stl(p, **kw):
        calls["stl"] += 1
        return orig_stl(p, **kw)

    monkeypatch.setattr(sm, "prepare_brep", count_brep)
    monkeypatch.setattr(sm, "prepare_stl", count_stl)

    cli.cmd_match_prints({
        "geom_dirs": [str(geom_dir)],
        "pairs": [
            {"brep": "b1", "stl_path": stl_path, "stl_blob": "s1"},
            {"brep": "b1", "stl_path": stl_path, "stl_blob": "s1"},
        ],
    })
    lines = [json.loads(line) for line in capsys.readouterr().out.strip().splitlines()]
    assert len(lines) == 2, lines
    assert all(line["state"] == "matched" for line in lines), lines
    assert calls["brep"] == 1 and calls["stl"] == 1

    cli.main(["version"])
    ver = json.loads(capsys.readouterr().out)
    assert ver["algo"]["print_match"] == PRINT_MATCH_ALGO
    assert ver["kernel"].count(".") == 4
