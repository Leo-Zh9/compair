"""Assembly specs and revision operations for controlled fixtures.

No FreeCAD import here. A spec is plain data; freecad_build.py turns it into a STEP
file. Each revision operation states the change it is expected to cause, and those
statements are the ground truth. Truth is never derived by diffing two specs.
"""

from __future__ import annotations

import copy
import math


def part(name, shape, color=(0.7, 0.72, 0.75)):
    return {"name": name, "shape": shape, "color": list(color)}


def inst(iid, name, ref, pos=(0, 0, 0), rot=((0, 0, 1), 0.0)):
    return {"iid": iid, "name": name, "ref": ref, "pos": list(pos), "rot": [list(rot[0]), rot[1]]}


def box(l, w, h, holes=()):
    return {"kind": "box", "l": l, "w": w, "h": h, "holes": [list(x) for x in holes]}


def cyl(r, h):
    return {"kind": "cyl", "r": r, "h": h}


def tube(ro, ri, h):
    return {"kind": "tube", "ro": ro, "ri": ri, "h": h}


def bracket_l(l, w, t, holes=()):
    return {"kind": "lbracket", "l": l, "w": w, "t": t, "holes": [list(x) for x in holes]}


def gantry() -> dict:
    """A small two-axis gantry: nested sub-assemblies, a leg used four times, eight
    identical bearings across two carriages, and a motor mount nested two deep."""
    parts = {
        "base": part("base_plate", box(400, 300, 10, holes=[(20, 20, 3), (380, 20, 3), (20, 280, 3), (380, 280, 3)]),
                     (0.55, 0.57, 0.6)),
        "leg_tube": part("leg_tube", tube(12, 9, 120)),
        "foot": part("foot_pad", cyl(18, 6), (0.15, 0.15, 0.15)),
        "m5": part("m5_screw", cyl(2.5, 16), (0.3, 0.3, 0.32)),
        "rail": part("linear_rail", box(360, 15, 12, holes=[(30 + 60 * i, 7.5, 2.25) for i in range(6)]),
                     (0.8, 0.8, 0.82)),
        "bearing": part("rail_bearing", box(30, 34, 16), (0.2, 0.35, 0.7)),
        "carriage_plate": part("carriage_plate", box(90, 70, 8, holes=[(10, 10, 2.5), (80, 10, 2.5), (10, 60, 2.5), (80, 60, 2.5)]),
                               (0.85, 0.5, 0.2)),
        "mount": part("motor_mount", bracket_l(50, 42, 5, holes=[(21, 21, 11)]), (0.85, 0.5, 0.2)),
        "motor": part("nema17_motor", box(42, 42, 40), (0.1, 0.1, 0.1)),
        "m3": part("m3_screw", cyl(1.5, 10), (0.3, 0.3, 0.32)),
    }
    asms = {
        "leg": {"name": "leg_assembly", "children": [
            inst("leg.tube", "tube", "leg_tube", (0, 0, 6)),
            inst("leg.foot", "foot", "foot", (0, 0, 0)),
        ]},
        "motor_unit": {"name": "motor_unit", "children": [
            inst("mu.mount", "mount", "mount", (0, 0, 0)),
            inst("mu.motor", "motor", "motor", (0, 5, 5)),
            *[inst(f"mu.m3_{k}", f"m3_{k}", "m3", (6 + 30 * (k % 2), 0, 11 + 30 * (k // 2)), ((1, 0, 0), -90)) for k in range(4)],
        ]},
        "carriage": {"name": "carriage_assembly", "children": [
            inst("car.plate", "plate", "carriage_plate", (0, 0, 16)),
            *[inst(f"car.bearing_{k}", f"bearing_{k}", "bearing", (5 + 50 * (k % 2), 3 + 0 * k, 0)) for k in range(2)],
            *[inst(f"car.bearing_{k}", f"bearing_{k}", "bearing", (5 + 50 * (k % 2), 33, 0)) for k in range(2, 4)],
            *[inst(f"car.m5_{k}", f"m5_{k}", "m5", (10 + 70 * (k % 2), 10 + 50 * (k // 2), 14)) for k in range(4)],
            inst("car.motor", "motor_unit", "motor_unit", (20, 14, 24)),
        ]},
        "frame": {"name": "gantry", "children": [
            inst("f.base", "base", "base", (0, 0, 126)),
            *[inst(f"f.leg_{k}", f"leg_{k}", "leg", (20 + 360 * (k % 2), 20 + 260 * (k // 2), 0)) for k in range(4)],
            inst("f.rail_0", "rail_0", "rail", (20, 40, 136)),
            inst("f.rail_1", "rail_1", "rail", (20, 245, 136)),
            inst("f.car_0", "carriage_0", "carriage", (60, 30, 148)),
            inst("f.car_1", "carriage_1", "carriage", (220, 205, 148)),
            *[inst(f"f.m5_{k}", f"m5_{k}", "m5", (20 + 360 * (k % 2), 20 + 260 * (k // 2), 130)) for k in range(4)],
        ]},
    }
    return {"parts": parts, "assemblies": asms, "root": "frame"}


# ---- revision operations -------------------------------------------------------
# Each returns the expected changes as a list of {"category", "target", ...}.
# target "def:<id>" is a definition, "inst:<iid>" an instance edge.

def op_resize(spec, pid, field, value):
    spec["parts"][pid]["shape"][field] = value
    return [{"category": "geometry_modified", "target": f"def:{pid}"}]


def op_add_hole(spec, pid, hole):
    spec["parts"][pid]["shape"].setdefault("holes", []).append(list(hole))
    return [{"category": "geometry_modified", "target": f"def:{pid}"}]


def _find(spec, iid):
    for aid, a in spec["assemblies"].items():
        for c in a["children"]:
            if c["iid"] == iid:
                return aid, c
    raise KeyError(iid)


def op_move(spec, iid, dpos):
    _, c = _find(spec, iid)
    c["pos"] = [p + d for p, d in zip(c["pos"], dpos)]
    return [{"category": "position_modified", "target": f"inst:{iid}"}]


def op_rotate(spec, iid, axis, deg):
    _, c = _find(spec, iid)
    c["rot"] = [list(axis), c["rot"][1] + deg if c["rot"][0] == list(axis) else deg]
    return [{"category": "position_modified", "target": f"inst:{iid}"}]


def op_remove(spec, iid):
    aid, c = _find(spec, iid)
    spec["assemblies"][aid]["children"].remove(c)
    return [{"category": "removed", "target": f"inst:{iid}"},
            {"category": "quantity_changed", "target": f"def:{c['ref']}"}]


def op_add(spec, aid, child):
    spec["assemblies"][aid]["children"].append(child)
    out = [{"category": "added", "target": f"inst:{child['iid']}"}]
    out.append({"category": "quantity_changed", "target": f"def:{child['ref']}"})
    return out


def op_add_part(spec, pid, p):
    spec["parts"][pid] = p
    return [{"category": "added", "target": f"def:{pid}"}]


def op_rename_part(spec, pid, new):
    spec["parts"][pid]["name"] = new
    return [{"category": "metadata_changed", "target": f"def:{pid}", "field": "name"}]


def op_recolor(spec, pid, rgb):
    spec["parts"][pid]["color"] = list(rgb)
    return [{"category": "metadata_changed", "target": f"def:{pid}", "field": "color"}]


def op_reparent(spec, iid, new_aid, pos):
    aid, c = _find(spec, iid)
    spec["assemblies"][aid]["children"].remove(c)
    c2 = copy.deepcopy(c)
    c2["pos"] = list(pos)
    spec["assemblies"][new_aid]["children"].append(c2)
    return [{"category": "hierarchy_changed", "target": f"inst:{iid}", "from": aid, "to": new_aid}]


def op_mirror(spec, pid):
    spec["parts"][pid]["shape"]["mirror"] = not spec["parts"][pid]["shape"].get("mirror", False)
    return [{"category": "geometry_modified", "target": f"def:{pid}"}]


def op_move_hole(spec, pid, index, dx, dy):
    h = spec["parts"][pid]["shape"]["holes"][index]
    h[0] += dx
    h[1] += dy
    return [{"category": "geometry_modified", "target": f"def:{pid}"}]


def op_anonymize(spec, prefix="Part", seed=0):
    """Every definition gets a generic exporter-style name: the case where names and
    product ids carry no identity across revisions."""
    out = []
    n = 1
    for pid in sorted(spec["parts"]):
        spec["parts"][pid]["name"] = f"{prefix}{n:03d}"
        n += 1
        out.append({"category": "metadata_changed", "target": f"def:{pid}", "field": "name"})
    for aid in sorted(spec["assemblies"]):
        spec["assemblies"][aid]["name"] = f"Assembly{n:03d}"
        n += 1
        out.append({"category": "metadata_changed", "target": f"def:{aid}", "field": "name"})
        for c in spec["assemblies"][aid]["children"]:
            c["name"] = ""
    total = sum(len(a["children"]) for a in spec["assemblies"].values())
    import random
    names = [f"Link{i:04d}" for i in range(total)]
    random.Random(seed).shuffle(names)
    spec["anon_names"] = names
    return out


def rack(modules: int, depth: int, repeat: int, seed: int = 1) -> dict:
    """Scalable workload for benchmarks: a rack of `modules` bays, each bay a nested
    stack `depth` levels deep. Each level is one plate with `repeat` fasteners passing
    through clearance holes (radial gap 0.2 mm), except fastener 0, which goes through
    solid plate: one known interference per level. Levels sit 6 mm apart, so fasteners
    also pass through the clearance holes of the level above. Every plate has distinct
    geometry (thickness steps of 0.01 mm)."""
    parts = {"fastener": part("fastener_m4", cyl(2, 10), (0.3, 0.3, 0.32)),
             "rail": part("rack_rail", box(60 * modules + 40, 20, 20))}
    xs = [5 + (40 / max(repeat - 1, 1)) * r for r in range(repeat)]
    asms = {}
    for m in range(modules):
        prev = None
        for d in range(depth):
            pid = f"plate_{m}_{d}"
            holes = [(x, 5, 2.2) for x in xs[1:]] + [(25, 25, 3 + (m + d) % 3)]
            parts[pid] = part(f"plate_m{m}_l{d}", box(50, 40, 4 + 0.01 * (m * depth + d), holes=holes))
            aid = f"level_{m}_{d}"
            kids = [inst(f"{aid}.plate", "plate", pid, (0, 0, 0))]
            for r, x in enumerate(xs):
                kids.append(inst(f"{aid}.f{r}", f"f{r}", "fastener", (x, 5, -3)))
            if prev is not None:
                kids.append(inst(f"{aid}.sub", "sub", prev, (0, 0, 6)))
            asms[aid] = {"name": f"level_m{m}_l{d}", "children": kids}
            prev = aid
    asms["rack"] = {"name": "rack", "children": [inst("rack.rail", "rail", "rail", (-20, -30, -20))] + [
        inst(f"rack.bay_{m}", f"bay_{m}", f"level_{m}_{depth - 1}", (60 * m, 0, 0)) for m in range(modules)]}
    return {"parts": parts, "assemblies": asms, "root": "rack"}


def rot_matrix(axis, deg):
    x, y, z = axis
    n = math.sqrt(x * x + y * y + z * z) or 1
    x, y, z = x / n, y / n, z / n
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    C = 1 - c
    return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s],
            [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
            [z * x * C - y * s, z * y * C + x * s, c + z * z * C]]


def finalize(spec: dict) -> dict:
    """Fixes the exported instance names in the builder's depth-first order and returns
    the identity maps the truth file needs: exported name -> stable id."""
    anon = iter(spec.get("anon_names", []))
    defs = {p["name"]: pid for pid, p in spec["parts"].items()}
    defs.update({a["name"]: aid for aid, a in spec["assemblies"].items()})
    if len(defs) != len(spec["parts"]) + len(spec["assemblies"]):
        raise ValueError("definition names must be unique within a revision")
    insts = {}
    done = set()

    def walk(aid):
        if aid in done:
            return
        done.add(aid)
        a = spec["assemblies"][aid]
        for c in a["children"]:
            c["export_name"] = c["name"] or next(anon)
            key = f"{a['name']}/{c['export_name']}"
            if key in insts:
                raise ValueError(f"duplicate instance name {key}")
            insts[key] = c["iid"]
            if c["ref"] in spec["assemblies"]:
                walk(c["ref"])

    walk(spec["root"])
    return {"definitions": defs, "instances": insts}


def quantities(spec: dict) -> dict:
    """Occurrences of each definition under the root, counted by walking the spec."""
    out: dict[str, int] = {}

    def walk(aid, mult):
        for c in spec["assemblies"][aid]["children"]:
            out[c["ref"]] = out.get(c["ref"], 0) + mult
            if c["ref"] in spec["assemblies"]:
                walk(c["ref"], mult)

    walk(spec["root"], 1)
    return out
