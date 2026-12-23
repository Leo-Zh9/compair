import json
import math
import os
import sys

import numpy as np
import pytest
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

sys.path.insert(0, os.path.dirname(__file__))

from datum_geom import cli, interference
from datum_geom.equivalence import _moved, compare
from datum_geom.props import part_properties
from datum_geom.step_import import ImportError_, read_step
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

    monkeypatch.setattr("datum_geom.equivalence.decide", slow_compare)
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
    cli.cmd_equivalence({"geom_dirs": [], "pairs": [{**pair, "evidence": dict(verdict["evidence"])}]})
    told = json.loads(capsys.readouterr().out)
    assert [h["change"] for h in told["evidence"].pop("holes")] == ["added"]
    assert told == {**pair, "evidence": verdict["evidence"]}


def test_requests_are_answered_one_by_one(monkeypatch, capsys):
    monkeypatch.setattr("datum_geom.equivalence.decide", lambda *args: {"state": "equivalent", "evidence": {}})
    monkeypatch.setattr(cli.ShapeCache, "shape", lambda self, h: h)
    monkeypatch.setattr(cli.ShapeCache, "prop", lambda self, h: h)
    seen = []

    def requests():
        for name in "ab":
            seen.append(capsys.readouterr().out)
            yield json.dumps({"geom_dirs": [], "pairs": [{"base": name, "head": name}]}) + "\n"

    cli.serve_equivalence(requests())
    answers = [[json.loads(line) for line in text.splitlines()] for text in [*seen, capsys.readouterr().out]]
    assert answers[0] == [{"ready": True}]
    for name, (result, end) in zip("ab", answers[1:], strict=True):
        assert (result["base"], result["state"], end) == (name, "equivalent", {"done": True})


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
