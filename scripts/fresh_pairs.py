"""Make STEP revision pairs with random sizes, positions and names, so an engine cannot be
fitted to the committed fixtures. Usage: fresh_pairs.py OUT SEED"""
import json
import random
import re
import sys
from pathlib import Path

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_StepModelType, STEPControl_Writer

out, seed = Path(sys.argv[1]), sys.argv[2]
rng = random.Random(seed)


def plate(size, holes):
    x, y, z = size
    shape = BRepPrimAPI_MakeBox(x, y, z).Shape()
    for px, py, d in holes:
        axis = gp_Ax2(gp_Pnt(px, py, -1), gp_Dir(0, 0, 1))
        shape = BRepAlgoAPI_Cut(shape, BRepPrimAPI_MakeCylinder(axis, d / 2, z + 2).Shape()).Shape()
    return shape


def write(path, shape, name):
    writer = STEPControl_Writer()
    set_value = getattr(Interface_Static, "SetCVal_s", None) or Interface_Static.SetCVal
    set_value("write.step.product.name", name)
    writer.Transfer(shape, STEPControl_StepModelType.STEPControl_AsIs)
    writer.Write(str(path))
    # The writer appends a counter to the name, which would read as a rename.
    path.write_text(re.sub(rf"'{name} \d+'", f"'{name}'", path.read_text()))


def number(n):
    return rf"(?<![\w.]){n}(\.0+)?(?![\d.]*\d)"


facts = {}
for kind in ("same", "add_hole", "move_hole", "resize_hole", "resize_plate"):
    name = "part_" + "".join(rng.choices("abcdefghjkmnpqrstuvwxyz", k=6))
    size = [rng.randint(90, 160), rng.randint(60, 85), rng.randint(6, 14)]
    d = rng.randint(5, 10)
    base = [(20, 20, d), (size[0] - 20, 20, d)]
    head, head_size = list(base), list(size)
    category, wording = ["geometry_modified"], {}
    if kind == "same":
        category = []
    elif kind == "add_hole":
        new = rng.choice([n for n in range(5, 13) if n != d])
        head.append((rng.randint(35, size[0] - 35), size[1] - 18, new))
        wording["names the new hole and its size"] = rf"(?=[^\n]*\bhole)(?=[^\n]*{number(new)})(?=[^\n]*(new|added))[^\n]+"
    elif kind == "move_hole":
        by = rng.randint(2, 9)
        head[0] = (20 + by, 20, d)
        wording["says how far the hole moved"] = rf"(?=[^\n]*\bhole)(?=[^\n]*mov)(?=[^\n]*{number(by)})[^\n]+"
    elif kind == "resize_hole":
        new = d + rng.randint(1, 4)
        head[1] = (*head[1][:2], new)
        wording["gives both hole sizes"] = rf"(?=[^\n]*\bhole)[^\n]*{number(d)}[^\n]*{number(new)}"
    else:
        head_size[0] += rng.randint(3, 25)
        wording["gives both lengths"] = rf"{number(size[0])}[^\n]*{number(head_size[0])}"
    folder = out / f"fresh_{kind}"
    folder.mkdir(parents=True, exist_ok=True)
    write(folder / "base.step", plate(size, base), name)
    write(folder / "head.step", plate(head_size, head), name)
    (folder / "truth.json").write_text(json.dumps({"expected": [{"category": c} for c in category]}))
    facts[folder.name] = {"most": len(category), "says": wording}
(out / "facts.json").write_text(json.dumps(facts))
print(f"seed {seed}: {len(facts)} pairs in {out}")
