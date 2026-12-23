"""The made pairs of site/scripts/scorecard: their answers have to fit their files."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parents[3] / "site/scripts/scorecard"))

import made
from datum_geom.extract import extract


def solids(path, out):
    """Volume and area of every kind of part in a STEP file, read back by the reader of the exact check."""
    parts = [d["props"] for d in extract(str(path), str(out), with_meshes=False)["definitions"] if d["kind"] == "part"]
    return sorted((p["volume"], p["area"]) for p in parts)


def stl_volume(path):
    records = np.frombuffer(path.read_bytes()[84:], dtype=[("normal", "<f4", 3), ("corners", "<f4", (3, 3)), ("rest", "<u2")])
    a, b, c = np.moveaxis(records["corners"].astype(float), 1, 0)
    return float(np.einsum("ij,ij->", a, np.cross(b, c)) / 6)


def test_a_run_writes_every_format_and_the_next_one_writes_the_same(tmp_path, monkeypatch):
    for out in ("first", "second"):
        monkeypatch.setattr(sys, "argv", ["made.py", str(tmp_path / out), "--share", "0.01"])
        made.main()
    texts = [(tmp_path / out / "pairs.json").read_text() for out in ("first", "second")]
    assert texts[0] == texts[1]
    pairs = json.loads(texts[0])
    assert {pair["id"].split("-")[1] for pair in pairs if pair["group"] == "Other exports"} == set(made.EXPORTS)
    assert len({pair["id"] for pair in pairs}) == len(pairs)
    for pair in pairs:
        for side in ("old", "new"):
            first, second = [(tmp_path / out / pair[side]).read_bytes() for out in ("first", "second")]
            assert first and (first == second or pair[side].endswith((".step", ".iges", ".3mf")))  # these hold the time


@pytest.mark.parametrize("i, what", [(1, "other order"), (2, "AP203"), (3, "AP242"), (4, "inches"), (5, "free-form surfaces")])
def test_another_step_export_keeps_the_parts(tmp_path, i, what):
    old, new = tmp_path / "old.step", tmp_path / "new.step"
    answer = made.make_export(old, new, "step", i)
    assert answer == {"changed": False, "facts": f"Nothing changed. Exported again: {what}."}
    before, after = solids(old, tmp_path / "a"), solids(new, tmp_path / "b")
    assert len(before) == len(after) > 0
    for a, b in zip(before, after):
        assert all(math.isclose(p, q, rel_tol=1e-4) for p, q in zip(a, b))


def test_a_finer_mesh_is_another_mesh_of_the_same_part(tmp_path):
    old, new = tmp_path / "old.stl", tmp_path / "new.stl"
    assert "finer (" in made.make_export(old, new, "stl", 2)["facts"]
    assert old.stat().st_size < new.stat().st_size
    assert math.isclose(stl_volume(old), stl_volume(new), rel_tol=0.01)
