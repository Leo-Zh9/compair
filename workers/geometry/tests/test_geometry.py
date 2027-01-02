import json
import math
import os
import re
import sys
from pathlib import Path

import numpy as np
import pytest
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

sys.path.insert(0, os.path.dirname(__file__))

from compair_geom import cli, interference
from compair_geom.damaged import CUT_OFF, OTHER_LOST, SHAPES_LOST, damage
from compair_geom.equivalence import _moved, compare
from compair_geom.props import part_properties
from compair_geom.step_import import ImportError_, read_step
from xcaf_build import bracket_assembly


def props(shape):
    return part_properties(shape)


def test_repeated_part_is_one_definition(tmp_path):
    path = str(tmp_path / "frame.step")
    bracket_assembly(path)
    e = read_step(path)
    bolts = [d for d in e.definitions.values() if d.name == "M4 bolt"]
    assert len(bolts) == 1
    assert sum(1 for i in e.instances if i.child == bolts[0].key) == 4
    assert sum(1 for d in e.definitions.values() if d.name == "bracket") == 1
    assert [i.transform[3] for i in e.instances if i.child == "d1"] == [0.0, 100.0]


def test_rejects_non_step(tmp_path):
    p = tmp_path / "x.step"
    p.write_text("solid stl\nendsolid\n")
    with pytest.raises(ImportError_) as err:
        read_step(str(p))
    assert err.value.code == "not_step"


def test_a_damaged_file_is_refused(tmp_path):
    """The kernel leaves out what it cannot read, or crashes. A part would then seem to be reshaped or removed."""
    path = tmp_path / "frame.step"
    bracket_assembly(str(path))
    sound = path.read_bytes()
    lines, middle, end = sound.splitlines(True), len(sound) // 2, b"ENDSEC;\nEND-ISO-10303-21;"
    plane = sound.index(b"= PLANE(")
    more = lambda text: sound.replace(end, text + end)
    shape_of = re.search(rb"#\d+ = PRODUCT_DEFINITION_SHAPE\('','',#5\);", sound)[0]

    def read(data):
        path.write_bytes(data)
        try:
            return read_step(str(path)).damaged
        except ImportError_ as error:
            return error.code, error.message

    def without(start):  # the last line of this type
        at = [m.start() for m in re.finditer(rb"\n#\d+ ?= ?" + start, sound)][-1]
        return sound[:at] + sound[sound.index(b";", at) + 1:]

    cut_off = ("damaged", "the file is cut off, and its end is missing. Download or export it again.")
    lost = ("damaged", "the file is damaged, and parts may be missing from it. Download or export it again.")
    for data, want in (
        (sound[:middle], cut_off),
        (sound[:-30], cut_off),
        (sound[:middle] + b"\0" * 500 + sound[middle + 500:], lost),
        # Nothing names the line that gives a part its shape, or a placement its place.
        (without(b"SHAPE_DEFINITION_REPRESENTATION"), lost),
        (without(b"CONTEXT_DEPENDENT_SHAPE_REPRESENTATION"), lost),
        # Some programs tie the solids to the part with a line of their own.
        (more(b"#9000 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11),#5);\n"), lost),
        (more(b"#9000 = PRODUCT_DEFINITION_SHAPE('','',#9001);\n#9001 = SHAPE_ASPECT('','',#9000,.T.);\n"), False),
        # Triangles or a sketch beside the solid, and a second shape definition for a property, are no damage.
        (more(b"#9000 = TESSELLATED_SHAPE_REPRESENTATION('',(#11),#5);\n"), False),
        (more(b"#9000 = SHAPE_REPRESENTATION('sketch',(#11),#5);\n"), False),
        (sound.replace(shape_of, shape_of + b"\n#9000 = PRODUCT_DEFINITION_SHAPE('','',#5);"), False),
        (sound.replace(b"M4 bolt", b"M4\0\0\0lt"), lost),
        (b"".join(lines[:200] + lines[230:]), lost),
        (sound[:plane] + b"= PLAN(" + sound[plane + 8:], False),  # nothing is missing here, so the kernel decides
        (more(b"#9000 = ADVANCED_FACE('',(#9001),#9002,.T.);\n"), lost),
        # Some programs leave a color without what it refers to.
        (more(b"#9000 = STYLED_ITEM('color',(#9001),#9002);\n"), True),
        # A number in a text or in a comment is no entity, and neither are zeros after the end.
        (more(b"#9000 = PROPERTY_DEFINITION('',(#9001),#5);\n").replace(b"(#9001)", b"'M4 (#9001), it''s one'"), False),
        (more(b"/* see (#9001) */\n"), False),
        (more(b"#0009000 = DIRECTION('',(0.,0.,1.));\n#9001=AXIS1_PLACEMENT('',#11,#9000);\n"), False),
        (sound.replace(b"END-ISO-10303-21;", b"End-ISO-10303-21;") + b"\n" + b"\0" * 100, False),
        # The kernel reads small letters and a comment before the first line.
        (b"/* made by hand */\n" + sound.replace(b"ISO-10303-21;", b"iso-10303-21;").replace(b"HEADER;", b"header;"), False),
    ):
        assert read(data) == want


def test_the_browser_judges_a_step_file_by_the_same_cases():
    cases = json.loads((Path(__file__).parents[3] / "site/scripts/damaged-step.json").read_text(encoding="utf-8"))
    answers = {"sound": (None, False), "worn": (OTHER_LOST, False), "damaged": (SHAPES_LOST, True), "cut": (CUT_OFF, True)}
    assert cases.keys() == answers.keys()
    for kind, files in cases.items():
        for data in files:
            text = f"ISO-10303-21;\nHEADER;\nFILE_NAME('#77','',(''),(''),'','','');\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;"
            assert damage(text.encode("latin-1")) == answers[kind], data


def test_a_file_with_triangles_beside_the_solids_is_read(tmp_path):
    path, box = str(tmp_path / "box.step"), BRepPrimAPI_MakeBox(4, 5, 6).Shape()
    BRepMesh_IncrementalMesh(box, 0.1)
    writer, before = STEPControl_Writer(), Interface_Static.IVal_s("write.step.tessellated")
    Interface_Static.SetIVal_s("write.step.tessellated", 1)
    try:
        writer.Transfer(box, STEPControl_AsIs)
        writer.Write(path)
    finally:
        Interface_Static.SetIVal_s("write.step.tessellated", before)
    with open(path) as f:
        assert "= TESSELLATED_SHAPE_REPRESENTATION(" in f.read()
    assert not read_step(path).damaged


def test_equivalence_three_states():
    plate = BRepPrimAPI_MakeBox(40, 40, 5).Shape()
    p = props(plate)
    turned = _moved(plate, np.array([[0, -1, 0, 10], [1, 0, 0, 3], [0, 0, 1, 7], [0, 0, 0, 1.0]]))
    assert compare(plate, p, "a", turned, props(turned), "b")["state"] == "equivalent"
    holed = BRepAlgoAPI_Cut(plate, BRepPrimAPI_MakeCylinder(1, 5).Shape()).Shape()
    assert compare(plate, p, "a", holed, props(holed), "b")["state"] == "different"
    same_volume = BRepPrimAPI_MakeBox(20, 80, 5).Shape()
    assert compare(plate, p, "a", same_volume, props(same_volume), "b")["state"] == "different"


def test_each_pair_is_printed_when_it_is_done(monkeypatch, capsys):
    printed = []

    def slow_compare(*args):
        printed.append(capsys.readouterr().out)
        return {"state": "different", "evidence": {"volume": float("inf")}}

    monkeypatch.setattr("compair_geom.equivalence.decide", slow_compare)
    monkeypatch.setattr(cli.ShapeCache, "shape", lambda self, h: h)
    monkeypatch.setattr(cli.ShapeCache, "prop", lambda self, h: h)
    cli.cmd_equivalence({"geom_dirs": [], "pairs": [{"base": "a", "head": "b"}, {"base": "c", "head": "d"}]})
    lines = [json.loads(line) for line in [*printed, capsys.readouterr().out] if line]
    assert [(line["base"], line["head"]) for line in lines] == [("a", "b"), ("c", "d")]
    assert printed[0] == "" and printed[1].endswith("\n")
    assert lines[0]["evidence"] == {"volume": None}


def test_what_changed_is_found_after_the_verdict(monkeypatch, capsys):
    plate = BRepPrimAPI_MakeBox(40, 40, 5).Shape()
    shapes = {"old": plate, "new": BRepAlgoAPI_Cut(plate, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20, 20, -1), gp_Dir(0, 0, 1)), 3, 9).Shape()).Shape()}
    monkeypatch.setattr(cli.ShapeCache, "shape", lambda self, h: shapes[h])
    pair = {"base": "old", "head": "new"}
    cli.cmd_equivalence({"geom_dirs": [], "pairs": [pair]})
    verdict = json.loads(capsys.readouterr().out)
    assert verdict["state"] == "different" and "holes" not in verdict["evidence"]
    cli.cmd_explain({"geom_dirs": [], "pairs": [{**pair, "evidence": dict(verdict["evidence"])}]})
    told = json.loads(capsys.readouterr().out)
    assert [h["change"] for h in told["evidence"].pop("holes")] == ["added"]
    assert told == {**pair, "evidence": verdict["evidence"]}


def test_interference_states():
    box = BRepPrimAPI_MakeBox(10, 10, 10).Shape()

    def at(x):
        m = np.eye(4)
        m[0, 3] = x
        return m

    assert interference.check(box, box, at(8))["state"] == "interference"
    assert math.isclose(interference.check(box, box, at(8))["common_volume_mm3"], 200, rel_tol=1e-9)
    assert interference.check(box, box, at(10))["state"] == "contact"
    assert interference.check(box, box, at(10.5))["state"] == "clear"
