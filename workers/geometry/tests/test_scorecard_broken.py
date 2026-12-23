"""The broken files of site/scripts/scorecard: each has to differ from the sound file in the way that its answer says."""
import struct
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[3] / "site/scripts/scorecard"))

import broken


@pytest.fixture(scope="module")
def files(tmp_path_factory):
    folder = tmp_path_factory.mktemp("sound")
    return {kind: broken.sound(folder / f"sound.{kind}") for kind in broken.KINDS}


@pytest.fixture(scope="module")
def hostile(files):
    return {f"{kind}-{name}": (kind, new) for kind, name, _, new in broken.hostile(files)}


def test_every_format_gets_every_damage(files):
    for kind, data in files.items():
        cases = {name: new for name, _, new in broken.damaged(kind, data)}
        assert len(cases) == 9 and all(new != data for new in cases.values()), kind
        assert data.startswith(cases["cut-90"]) and cases["empty"] == b""
        assert cases["hole"][:1000] == data[:1000] or len(data) < 2000


def test_every_hostile_file_has_its_trap(files, hostile):
    assert len(hostile) > 35
    for name, (kind, new) in hostile.items():
        assert new != files[kind], name
    assert struct.unpack("<I", hostile["stl-count"][1][80:84]) == (2 ** 32 - 1,)
    for name in ("dae-outside", "dae-link", "glb-outside", "glb-markup", "step-markup", "urdf-outside", "urdf-link"):
        assert b"https://example.com" in hostile[name][1], name


def test_the_traps_of_a_3mf_are_in_its_model(hostile, tmp_path):
    traps = {"bomb": " " * 1000, "entities": 'name="&i;"', "outside": "https://example.com/secret", "cycle": 'objectid="9"',
             "index": 'v1="99999999"', "nan": 'transform="NaN ', "markup": "&lt;img src=x"}
    for name, trap in traps.items():
        path = tmp_path / "a.3mf"
        path.write_bytes(hostile["3mf-" + name][1])
        with zipfile.ZipFile(path) as package, package.open("3D/3dmodel.model") as model:
            assert trap in model.read(10 ** 6).decode(), name


def test_a_grid_has_as_many_triangles_as_it_says():
    data = broken.grid(5000)
    assert struct.unpack("<I", data[80:84]) == (5000,) and len(data) == 84 + 50 * 5000
