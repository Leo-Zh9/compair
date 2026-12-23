import json
import math
import os
import sys

import numpy as np
import pytest
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.TopLoc import TopLoc_Location

sys.path.insert(0, os.path.dirname(__file__))

from datum_geom import cli, describe as module, limits
from datum_geom.describe import describe
from datum_geom.step_import import Definition, Extraction, ImportError_, Instance, location_matrix
from xcaf_build import bracket_assembly


def test_copies_count_as_often_as_they_are_placed(tmp_path, capsys):
    path = str(tmp_path / "frame.step")
    bracket_assembly(path)
    # Two brackets of a plate and four bolts. The bolts stick out on both sides of the plates.
    want = {"size_mm": pytest.approx([140, 40, 12]), "parts": 10}
    assert describe(path) == want
    capsys.readouterr()
    cli.main(["describe", path])
    assert json.loads(capsys.readouterr().out.splitlines()[-1]) == want
    broken = tmp_path / "broken.step"
    broken.write_text("solid")
    with pytest.raises(ImportError_):
        describe(str(broken))


def test_size_of_turned_parts(monkeypatch):
    def turned(degrees, x=0.0):
        turn, move = gp_Trsf(), gp_Trsf()
        turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 1, 0)), math.radians(degrees))
        move.SetTranslation(gp_Vec(x, 0, 0))
        return location_matrix(TopLoc_Location(move.Multiplied(turn)))

    shapes = {"bar": BRepPrimAPI_MakeBox(100, 10, 1).Shape(), "disk": BRepPrimAPI_MakeCylinder(30, 2).Shape()}
    calls = []
    box = module._box
    monkeypatch.setattr(module, "_box", lambda shape, turn=None: calls.append(turn is not None) or box(shape, turn))

    def size(*placed):
        definitions = {"all": Definition("all", "", "assembly", None, None)} | {k: Definition(k, k, "part", None, None, s) for k, s in shapes.items()}
        instances = [Instance(str(i), "all", key, "", None, at) for i, (key, at) in enumerate(placed)]
        monkeypatch.setattr(module, "read_step", lambda path: Extraction("", 0, [], ["all"], definitions, instances, []))
        found = describe("")
        assert found["parts"] == len(placed)
        return found["size_mm"]

    half = math.sqrt(0.5)
    assert size(("bar", turned(45))) == pytest.approx([101 * half, 10, 101 * half], abs=1e-6)
    # The corners of a box around the disk would reach further out than the disk does.
    assert size(("disk", turned(45))) == pytest.approx([62 * half, 60, 62 * half], abs=1e-6)
    assert size(("disk", turned(0)), ("disk", turned(90, 100))) == pytest.approx([132, 60, 60], abs=1e-6)
    # Only parts that can be the outermost ones are measured exactly.
    calls.clear()
    size(("bar", turned(0, -500)), ("bar", turned(0, 500)), *(("disk", turned(angle)) for angle in range(1, 40)))
    assert sum(calls) < 10


def test_a_small_file_with_a_million_parts_is_given_up(monkeypatch):
    levels = [Definition(f"d{i}", "", "assembly", None, None) for i in range(40)]
    same = [float(v) for v in np.eye(4).flat]
    twice = [Instance(f"{i}{n}", f"d{i}", f"d{i + 1}", "", None, same) for i in range(39) for n in "ab"]
    monkeypatch.setattr(module, "read_step", lambda path: Extraction("", 0, [], ["d0"], {d.key: d for d in levels}, twice, []))
    monkeypatch.setattr(limits, "MAX_INSTANCES", 1000)
    with pytest.raises(ValueError, match="more than 1000 parts and assemblies"):
        describe("")
