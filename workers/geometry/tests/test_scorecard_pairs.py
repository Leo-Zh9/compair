"""The made pairs of site/scripts/scorecard: their answers have to fit their files."""
import json
import math
import random
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parents[3] / "site/scripts/scorecard"))

import made
from compair_geom.extract import extract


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


def test_an_edit_changes_what_its_answer_says(tmp_path):
    kinds = set()
    for i in range(8):
        old, new = tmp_path / f"{i}-old.step", tmp_path / f"{i}-new.step"
        answer = made.make_edit(old, new, "step", i)
        (category, count), = answer["counts"].items()
        kinds.add(category)
        before, after = solids(old, tmp_path / f"{i}a"), solids(new, tmp_path / f"{i}b")
        assert answer["changed"] and answer["facts"].startswith(answer["parts"][0] + ": ")
        assert answer["reshaped"] == (category == "geometry_modified" or "loose pin" in answer["facts"])
        same = len(before) == len(after) and np.allclose(before, after, rtol=1e-6)
        assert same != answer["reshaped"] or category == "removed", answer["facts"]
    assert {"geometry_modified", "position_modified", "added"} <= kinds


def test_an_edit_of_a_mesh_is_in_the_file(tmp_path):
    for i in range(8):
        old, new = tmp_path / "old.stl", tmp_path / "new.stl"
        answer = made.make_edit(old, new, "stl", i)
        assert old.read_bytes() != new.read_bytes(), answer["facts"]
        assert answer["counts"] == {"geometry_modified": 1}


def test_drawings_and_robots_say_the_old_and_the_new_value(tmp_path):
    for kind in ("dxf", "urdf"):
        for i in range(20):
            old, new = tmp_path / f"old.{kind}", tmp_path / f"new.{kind}"
            answer = made.make_edit(old, new, kind, i)
            assert old.read_text() != new.read_text() and answer["counts"], answer["facts"]


def test_an_edit_at_the_threshold_is_marked(tmp_path):
    marked = {i: made.make_edit(tmp_path / "old.step", tmp_path / "new.step", "step", i) for i in (34, 113, 3)}
    assert marked[34]["small"] and marked[34]["facts"].endswith("The surface moves by 0.15 mm, no more than the threshold.")
    assert marked[113]["small"] and "radius of the edges" in marked[113]["facts"]
    assert "small" not in marked[3] and "threshold" not in marked[3]["facts"]


def test_only_a_part_without_symmetry_is_mirrored():
    found = set()
    for seed in range(30):
        rng = random.Random(seed)
        parts = [[f"{kind}_{i}", kind, {k: span[0] for k, span in made.RECIPES[kind][1].items()}, [150 * i, 0, 0, 0]]
                 for i, kind in enumerate(["comb", "pocket", "bracket"])]
        rng.random = lambda value=[.97]: value.pop() if value else .1  # the last way to change a part, then a measure
        _, _, answer = made.change(rng, parts)
        if "mirrored" in answer["facts"]:
            found.add(answer["part"])
    assert found == {"bracket_2"}


def test_the_chip_packages_differ_in_one_place():
    pairs = {name: (before, after, answer) for name, _, before, after, _, answer in made.small_pairs()}
    assert len(pairs) == 10
    before, after, answer = pairs["bga-parts-move"]
    moved = [(a, b) for (_, _, a), (_, _, b) in zip(before, after) if a != b]
    assert len(before) == 101 and len(moved) == 1 and math.isclose(moved[0][1][0] - moved[0][0][0], .02)
    assert answer["counts"] == {"position_modified": 1}
    before, after, answer = pairs["mask-move"]
    assert len(before) == 1600 and sum(a != b for a, b in zip(before, after)) == 1
    bump, height = math.pi * .025 ** 2, .05
    (_, whole, _), = pairs["die-drop"][0]
    (_, less, _), = pairs["die-drop"][1]
    assert math.isclose(made.volume(whole) - made.volume(less), bump * height, rel_tol=0.1)
