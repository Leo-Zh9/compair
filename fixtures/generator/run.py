"""Generates the controlled revision pairs. Run with FreeCAD's interpreter:

    freecadcmd fixtures/generator/run.py   (DATUM_FIXTURES_OUT sets the output dir)
"""

import copy
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import FreeCAD as App  # noqa: E402

import model as M  # noqa: E402
from freecad_build import export  # noqa: E402

App.ParamGet("User parameter:BaseApp/Preferences/Document").SetBool("DuplicateLabels", True)

OUT = os.environ.get("DATUM_FIXTURES_OUT", os.path.join(os.path.dirname(__file__), "..", "controlled"))


def pairs():
    """(name, description, mutate(spec) -> expected, export options for head, difficult)"""
    yield "c01_reexport_same", "same model exported twice", lambda s: [], {}, False
    yield "c02_reexport_ap242", "same model, AP242 instead of AP214", lambda s: [], {"scheme": "AP242DIS"}, False
    yield "c03_reexport_nurbs", "same model, every surface converted to B-splines", lambda s: [], {"nurbs": True}, False
    yield "c04_resize_rail", "linear rail 360 -> 380 mm long", lambda s: M.op_resize(s, "rail", "l", 380), {}, False
    yield "c05_add_hole", "extra hole in the carriage plate", \
        lambda s: M.op_add_hole(s, "carriage_plate", (45, 35, 4)), {}, False
    yield "c06_remove_bearing", "one carriage bearing removed", lambda s: M.op_remove(s, "car.bearing_3"), {}, False
    yield "c07_add_screw", "fifth frame screw added", lambda s: M.op_add(
        s, "frame", M.inst("f.m5_4", "m5_4", "m5", (200, 150, 130))), {}, False
    yield "c08_move_carriage", "second carriage moved 40 mm along x", \
        lambda s: M.op_move(s, "f.car_1", (40, 0, 0)), {}, False
    yield "c09_rotate_motor", "motor unit turned 90 degrees", \
        lambda s: M.op_rotate(s, "car.motor", (0, 0, 1), 90), {}, False
    yield "c10_rename_part", "m5 screw definition renamed", \
        lambda s: M.op_rename_part(s, "m5", "M5x16 SHCS"), {}, False
    yield "c11_reparent", "frame screw moved into the leg assembly", \
        lambda s: M.op_reparent(s, "f.m5_3", "leg", (0, 0, 126)), {}, False

    def anon_resize(s):
        return M.op_anonymize(s, seed=11) + M.op_resize(s, "foot", "r", 20)
    yield "c12_anonymized_resize", "every name replaced by a generic one, foot pad radius 18 -> 20", \
        anon_resize, {}, False

    def combined(s):
        return (M.op_resize(s, "motor", "h", 48) + M.op_move(s, "f.rail_1", (0, -5, 0))
                + M.op_remove(s, "f.leg_3")
                + M.op_add_part(s, "chain", M.part("cable_chain", M.box(200, 20, 15)))
                + M.op_add(s, "frame", M.inst("f.chain", "cable_chain", "chain", (100, 150, 140))))
    yield "c13_combined", "motor taller, rail moved, a leg removed, cable chain added", combined, {}, False
    yield "c14_interference", "rail pushed 5 mm down into the base plate", \
        lambda s: M.op_move(s, "f.rail_0", (0, 0, -5)), {}, False
    yield "c15_mirror_bracket", "motor mount replaced by its mirror image", lambda s: M.op_mirror(s, "mount"), {}, False
    yield "c16_hole_shift", "one carriage plate hole moved 2 mm", \
        lambda s: M.op_move_hole(s, "carriage_plate", 0, 2, 0), {}, False

    def anon_swap(s):
        out = M.op_anonymize(s, seed=5)
        _, a = M._find(s, "car.bearing_0")
        _, b = M._find(s, "car.bearing_1")
        a["pos"], b["pos"] = b["pos"], a["pos"]
        return out + [{"category": "position_modified", "target": "inst:car.bearing_0"},
                      {"category": "position_modified", "target": "inst:car.bearing_1"}]
    yield "d01_anonymized_swap", "names anonymised and two identical bearings swap places", anon_swap, {}, True

    def anon_remove_move(s):
        out = M.op_anonymize(s, seed=9) + M.op_remove(s, "car.bearing_2")
        out += M.op_move(s, "car.bearing_3", (-50, 0, 0))
        return out
    yield "d02_anonymized_remove_move", \
        "names anonymised, one bearing removed and its twin moved into its place", anon_remove_move, {}, True


STAMP = re.compile(r"(FILE_NAME\('[^']*',')\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(')")


def pin_timestamp(path):
    """FreeCAD writes the export time into the header. Pinning it makes the
    fixtures byte-reproducible, so file hashes in results stay comparable."""
    with open(path) as f:
        text = f.read()
    with open(path, "w") as f:
        f.write(STAMP.sub(r"\g<1>2000-01-01T00:00:00\g<2>", text, count=1))


def main():
    os.makedirs(OUT, exist_ok=True)
    index = []
    for name, desc, mutate, head_opts, difficult in pairs():
        d = os.path.join(OUT, name)
        os.makedirs(d, exist_ok=True)
        base = M.gantry()
        head = copy.deepcopy(base)
        expected = mutate(head)
        qb, qh = M.quantities(base), M.quantities(head)
        qty = {f"def:{k}" for k in set(qb) | set(qh) if qb.get(k, 0) != qh.get(k, 0)}
        declared = {e["target"] for e in expected if e["category"] == "quantity_changed"}
        assert declared <= qty, (name, declared - qty)
        expected = [e for e in expected if e["category"] != "quantity_changed"] + [
            {"category": "quantity_changed", "target": t} for t in sorted(qty)]
        base_ids = M.finalize(base)
        head_ids = M.finalize(head)
        export(base, os.path.join(d, "base.step"))
        export(head, os.path.join(d, "head.step"), **head_opts)
        pin_timestamp(os.path.join(d, "base.step"))
        pin_timestamp(os.path.join(d, "head.step"))
        truth = {
            "pair": name,
            "description": desc,
            "difficult": difficult,
            "head_export": head_opts,
            "identity": {"base": base_ids, "head": head_ids},
            "expected": expected,
        }
        with open(os.path.join(d, "truth.json"), "w") as f:
            json.dump(truth, f, indent=1, sort_keys=True)
        index.append({"pair": name, "description": desc, "difficult": difficult, "expected": len(expected)})
        print("wrote", name, flush=True)
    with open(os.path.join(OUT, "index.json"), "w") as f:
        json.dump(index, f, indent=1)


if __name__ == "__main__":
    main()
