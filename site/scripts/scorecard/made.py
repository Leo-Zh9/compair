"""Makes pairs of files with one known change, or with none:
  python scripts/scorecard/made.py OUT [--part 2/15] [--share 0.1]
500 edits of a size that a drafter types, 200 other exports of unchanged parts, and 10 pairs at the scale of a chip
package. OUT/pairs.json names what changed in each. It is written with the files, before anything compares them. Every
pair has its own seed, so that it is the same in each run. It needs the packages of workers/geometry."""
import argparse
import copy
import json
import math
import random
from pathlib import Path

import numpy as np
from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakeSphere, BRepPrimAPI_MakeTorus
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

from made_files import CAD, FINENESS, MESH, X, box, cut, cyl, fuse, location, mesh, mirrored, pieces, prism, rounded, together
from made_files import write, write_dxf, write_urdf

TURN = 2 * math.pi
SIZES = [.3, .3, .4, .5, .5, .8, 1, 1.5, 2, 3]
RECIPES = {}


def recipe(**ranges):
    """A part with a range for each measure."""
    return lambda build: RECIPES.setdefault(build.__name__, (build, ranges))[0]


@recipe(x=(40, 120), y=(25, 70), z=(3, 8), d=(3, 8), hx=(10, 18), hy=(8, 14))
def plate(x, y, z, d, hx, hy):
    return cut(box(x, y, z), cyl(d / 2, 99, (hx, hy, -9)), cyl(2, 99, (x - 9, y - 7, -9)))


@recipe(l=(35, 70), w=(25, 45), t=(3, 6), d=(4, 7), b=(10, 14), h=(9, 22))
def bracket(l, w, t, d, b, h):
    body = fuse(box(l, w, t), box(t, w, l * .7), cyl(b / 2, h, (l * .7, w * .35, 0)))
    return cut(body, cyl(d / 2, 99, (l * .7, w * .35, -9)), cyl(1.6, 99, (l * .4, w * .8, -9)))


@recipe(r=(18, 40), h=(5, 12), d=(5, 9), p=(10, 13), e=(3, 5))
def gear(r, h, d, p, e):
    n, at = int(r), lambda q, angle: (q * math.cos(angle), q * math.sin(angle))
    teeth = [at(q, TURN * (i + f) / n) for i in range(n) for f, q in ((-.3, r - 2), (-.14, r), (.14, r), (.3, r - 2))]
    return cut(prism(teeth, h), cyl(d / 2, 99, (0, 0, -9)), *[cyl(e / 2, 99, (*at(p, TURN * i / 5), -9)) for i in range(5)])


@recipe(x=(60, 110), y=(40, 70), z=(18, 35), w=(1.6, 3), v=(10, 20))
def case(x, y, z, w, v):
    return cut(box(x, y, z), box(x - 2 * w, y - 2 * w, z, (w, w, w)), box(v, 9, 7, (x / 2, -3, 8)))


@recipe(d=(14, 40), i=(8, 11), h=(15, 80))
def spacer(d, i, h):
    return cut(cyl(d / 2, h), cyl(i / 2, 999, (0, 0, -9)))


@recipe(r=(4, 9), l=(60, 260), f=(.8, 2), a=(10, 25))
def shaft(r, l, f, a):
    return cut(cyl(r, l), box(40, 40, 14, (-20, r - f, a)))


@recipe(r=(8, 13), w=(1.5, 3), R=(25, 45))
def elbow(r, w, R):
    pipe = lambda q: BRepPrimAPI_MakeTorus(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), float(R), float(q), TURN / 4).Shape()
    return cut(pipe(r), pipe(r - w))


@recipe(x=(30, 60), y=(22, 50), z=(12, 25), r=(1.5, 4), d=(5, 9))
def block(x, y, z, r, d):
    return cut(rounded(box(x, y, z), r), cyl(d / 2, 99, (x * .4, y * .5, -9)))


@recipe(b=(20, 34), t=(9, 15), h=(25, 50), c=(9, 14))
def cone(b, t, h, c):
    return cut(BRepPrimAPI_MakeCone(b / 2, t / 2, float(h)).Shape(), cyl(1.5, 99, (-50, 0, c), X), cyl(2, 99, (0, 0, -9)))


@recipe(x=(70, 120), y=(20, 30), z=(6, 12), s=(2, 4), q=(8, 13))
def comb(x, y, z, s, q):
    slots = [(s, q) if i == 3 else (2, 9) for i in range(7)]
    return cut(box(x, y, z), *[box(w, deep, 99, (8 + 8 * i - w / 2, -.01, -9)) for i, (w, deep) in enumerate(slots)])


@recipe(x=(45, 80), y=(35, 60), p=(3, 7), o=(4, 8), m=(12, 20))
def pocket(x, y, p, o, m):
    return fuse(cut(box(x, y, 10), box(x - 8, y - 8, 99, (4, 4, 10 - p))), cyl(o / 2, 12, (m, y / 2, 1)))


def assembly(rng, n):
    """Parts beside each other as [name, recipe, measures, place]. More than three get a copy of the first one."""
    parts = []
    for i in range(n):
        kind = rng.choice(list(RECIPES))
        measures = {k: round(rng.uniform(*span), 1) for k, span in RECIPES[kind][1].items()}
        at = [round(150. * i, 1), round(rng.uniform(-20, 20), 1), round(rng.uniform(0, 15), 1), rng.choice([0, 0, TURN / 4, TURN / 2])]
        parts.append([f"{kind}_{i + 1}", kind, measures, at])
    return parts + [[*copy.deepcopy(parts[0][:3]), [0, 180., 0, 0]]] if n > 3 else parts


def built(parts, ready={}):
    return [(name, ready[name] if name in ready else RECIPES[kind][0](**p), at) for name, kind, p, at in parts]


def drawing(rng):
    at = lambda low, high: round(rng.uniform(low, high), 2)
    found = [["LWPOLYLINE", "0", [(0, 0, 0), (120, 0, 0), (120, 80, 0), (0, 80, 0)]]]
    found += [["CIRCLE", "holes", at(10, 110), at(10, 70), at(1.5, 5)] for _ in range(rng.randint(3, 9))]
    found += [["LINE", rng.choice(["cut", "bend"]), *[at(5, 75) for _ in range(4)]] for _ in range(rng.randint(1, 6))]
    for _ in range(rng.randint(0, 3)):
        a = rng.randint(0, 300)
        found.append(["ARC", "cut", at(20, 100), at(20, 60), at(3, 12), a, a + rng.randint(30, 200)])
    q, x, y, r = round(math.tan(math.pi / 8), 6), rng.randint(10, 60), rng.randint(10, 40), rng.choice([2, 3, 4])
    right, top = x + 20, y + 12
    slot = [(x + r, y, 0), (right - r, y, q), (right, y + r, 0), (right, top - r, q),
            (right - r, top, 0), (x + r, top, q), (x, top - r, 0), (x, y + r, q)]
    return found + [["LWPOLYLINE", "slot", slot]]


def robot(rng):
    at = lambda low, high, digits=3: round(rng.uniform(low, high), digits)
    return [dict(name=f"link{i}", mass=at(.2, 5), size=[at(.03, .3) for _ in range(3)], at=[at(-.1, .1), 0, at(.05, .4)],
                 lower=round(-rng.uniform(.5, 3), 2), upper=at(.5, 3, 2), effort=rng.randint(5, 90),
                 axis=rng.choice(["0 0 1", "0 1 0", "1 0 0"])) for i in range(rng.randint(2, 6))]


# How many pairs of each format there are.
EXPORTS = {"step": 60, "iges": 10, "brep": 5, "stl": 35, "obj": 15, "glb": 20, "dae": 10, "3mf": 15, "dxf": 20, "urdf": 10}


def make_export(old, new, kind, i):
    what = export(old, new, kind, i)
    return dict(changed=False, facts=f"Nothing changed. Exported again: {what}.")


def export(old, new, kind, i):
    rng = random.Random(f"export {kind} {i}")
    if kind == "dxf":
        what = ["same", "new handles", "other order", "other order, new handles, other first corner"][i % 4]
        lines = drawing(rng)
        write_dxf(old, lines)
        write_dxf(new, lines, 0x900 if "handles" in what else 0x30, rng if "order" in what else None, 3 if "corner" in what else 0)
        return what
    if kind == "urdf":
        links, what = robot(rng), ["other order", "other spaces"][i % 2]
        write_urdf(old, links)
        write_urdf(new, links, reverse=what == "other order", tight=True)
        return what
    before = assembly(rng, rng.choice([1, 2, 4, 6]))
    after, order, fineness, again = copy.deepcopy(before), None, "default", "default"
    ways = {"step": ["same", "other order", "AP203", "AP242", "inches", "free-form surfaces"]}.get(kind, ["same", "other order"])
    if kind in MESH:
        ways = ["same", "other order", "finer", "coarser", "finer, other order"]
    what = ways[i % len(ways)]
    if "order" in what:
        rng.shuffle(after)
        order = np.random.default_rng(i) if kind in MESH else None
    if "finer" in what:
        fineness, again = rng.choice([("default", "fine"), ("default", "high"), ("medium", "high"), ("coarse", "medium")])
    if what == "coarser":
        fineness, again = rng.choice([("fine", "default"), ("medium", "default"), ("high", "coarse")])
    write(old, built(before), fineness)
    after = built(after)
    if what == "free-form surfaces":
        known = {}
        after = [(name, known.setdefault(name, BRepBuilderAPI_NurbsConvert(shape, True).Shape()), at) for name, shape, at in after]
    options = {"AP203": dict(schema="AP203"), "AP242": dict(schema="AP242DIS"), "inches": dict(unit="INCH")}.get(what, {})
    write(new, after, again, order, **options)
    return what + (f" ({fineness} → {again})" if fineness != again else "")


# The measures that an edit changes.
MEASURES = {
    "plate": {"d": "hole diameter", "hx": "hole position", "x": "length", "z": "thickness"},
    "bracket": {"d": "bore diameter", "h": "boss height", "b": "boss diameter", "t": "foot thickness"},
    "gear": {"d": "bore diameter", "h": "thickness", "p": "radius of the hole circle", "e": "hole diameter"},
    "case": {"w": "wall thickness", "z": "height", "v": "window width", "y": "depth"},
    "spacer": {"h": "length", "i": "inner diameter", "d": "outer diameter"},
    "shaft": {"l": "length", "f": "depth of the flat", "a": "position of the flat"},
    "elbow": {"w": "wall thickness", "r": "pipe radius"},
    "block": {"r": "radius of the edges", "z": "height", "d": "hole diameter"},
    "cone": {"t": "top diameter", "h": "height", "c": "height of the cross hole"},
    "comb": {"s": "slot width", "q": "slot depth", "x": "length"},
    "pocket": {"p": "pocket depth", "o": "post diameter", "m": "post position"},
}


def volume(shape):
    m = mesh(shape, .02, .1)
    return float(np.einsum("ij,ij->", m[:, 0], np.cross(m[:, 1], m[:, 2])) / 6)


def edit(rng, parts):
    """One change that is in the file: a new hole where there already was one is none."""
    while True:
        after, ready, answer = change(rng, parts)
        name = answer["part"]
        if answer["kind"] != "shape" or "mirrored" in answer["facts"]:
            return after, ready, answer
        old, new = [volume(next(shape for n, shape, _ in built(p, r) if n == name)) for p, r in ((parts, {}), (after, ready))]
        if new > 1 and (abs(old - new) > (.5 if name in ready else .01) or answer.get("shifts")):
            return after, ready, answer


def change(rng, parts):
    """The new parts, finished shapes that replace a recipe, and the answer."""
    after = copy.deepcopy(parts)
    i = rng.randrange(len(after))
    name, kind, p, at = after[i]
    size, what = rng.choice(SIZES), rng.random()
    copies = [q for q in after if q[0] == name]
    answer = lambda kind, facts, **more: dict(kind=kind, facts=f"{name}: {facts}.", part=name, copies=len(copies), **more)
    if what < .62:
        m, label = rng.choice(list(MEASURES[kind].items()))
        old = p[m]
        new = round(old + (size * rng.choice([1, 1, -1]) if old > 3 * size else size), 3)
        for q in copies:
            q[2][m] = new
        shifts = any(word in label for word in ("position", "circle", "cross"))  # these may keep the volume
        # A diameter moves its surface by half of the edit, and a radius of an edge by less.
        share = {"slot width": .5, "radius of the edges": .4}.get(label, .5 if "diameter" in label else 1)
        return after, {}, answer("shape", f"{label} {old:g} → {new:g} mm", shifts=shifts, surface=round(size * share, 2))
    if what < .74:
        shape, d = RECIPES[kind][0](**p), rng.choice([1, 1.5, 2, 3])
        m = mesh(shape, .1, .5)
        x, y, _ = m[rng.randrange(len(m))].mean(0)
        if rng.random() < .5:
            return after, {name: cut(shape, cyl(d / 2, 400, (x, y, -200)))}, answer("shape", f"a new hole of {d:g} mm")
        pinned = fuse(shape, cyl(d / 2, 2, (x, y, float(m[..., 2].max()) - .5)))
        if pieces(pinned) > pieces(shape):  # it stands above a lower place
            return after, {name: pinned}, answer("shape", f"a loose pin of {d:g} mm above it", loose=True)
        return after, {name: pinned}, answer("shape", f"a new pin of {d:g} mm, 1.5 mm high")
    if len(after) == 1:  # a part that is alone in its file cannot move beside another one
        return change(rng, parts)
    if what < .84:
        step, axis = rng.choice([.3, .5, 1, 5, 25]), rng.randrange(3)
        at[axis] = round(at[axis] + step, 3)
        return after, {}, answer("move", f"moved {step:g} mm along {'xyz'[axis]}")
    if what < .88:
        degrees = rng.choice([1, 5, 90])
        at[3] += math.radians(degrees)
        return change(rng, parts) if kind == "spacer" else (after, {}, answer("move", f"turned by {degrees} degrees"))
    if what < .92:
        return after[:i] + after[i + 1:], {}, answer("removed", "removed")
    if what < .96:
        return [*after, [name, kind, p, [at[0], at[1] - 120, *at[2:]]]], {}, answer("added", "one more copy")
    if kind != "bracket":  # in a mirror the others look the same, or like a turned part
        return change(rng, parts)
    return after, {name: mirrored(RECIPES[kind][0](**p))}, answer("shape", "mirrored")


def drawing_edit(rng, before):
    after = copy.deepcopy(before)
    i, size, what = rng.randrange(len(after)), rng.choice(SIZES), rng.random()
    entity = after[i]
    if what < .15 and i:
        return after[:i] + after[i + 1:], f"One {entity[0]} removed."
    if what < .3:
        return [*after, ["CIRCLE", "holes", 60.5, 41.5, size + 1]], f"One CIRCLE added, radius {size + 1:g} mm."
    if what < .4:
        entity[1] = "other"
        return after, f"One {entity[0]} is on another layer."
    if entity[0] == "LWPOLYLINE":
        k = rng.randrange(len(entity[2]))
        x, *rest = entity[2][k]
        entity[2][k] = [round(x + size, 3), *rest]
        return after, f"One corner of an outline moved by {size:g} mm."
    k = rng.choice([2, 3, 4])
    entity[k] = round(entity[k] + size, 3)
    label = {"LINE": ["start x", "start y", "end x"]}.get(entity[0], ["center x", "center y", "radius"])[k - 2]
    return after, f"One {entity[0]}: {label} {entity[k] - size:g} → {entity[k]:g} mm."


def robot_edit(rng, before):
    after = copy.deepcopy(before)
    link = after[rng.randrange(1, len(after))]
    key = rng.choice(["mass", "size", "at", "lower", "upper", "effort", "axis"])
    old = copy.copy(link[key])
    if key == "axis":
        link[key] = {"0 0 1": "0 1 0", "0 1 0": "1 0 0", "1 0 0": "0 0 1"}[old]
    elif key in ("size", "at"):
        link[key][2] = round(old[2] + rng.choice([.0003, .0005, .001, .02]), 4)
    else:
        link[key] = round(old + rng.choice([.1, .2, 1]), 3)
    return after, f"{link['name']}: {dict(at='place').get(key, key)} {old} → {link[key]}."


EDITS = {"step": 150, "iges": 30, "brep": 25, "stl": 80, "obj": 40, "glb": 40, "dae": 25, "3mf": 40, "dxf": 50, "urdf": 20}


def make_edit(old, new, kind, i):
    rng = random.Random(f"edit {kind} {i}")
    if kind == "dxf":
        before = drawing(rng)
        after, facts = drawing_edit(rng, before)
        write_dxf(old, before)
        write_dxf(new, after, handle=rng.choice([0x30, 0x900]))
        return dict(changed=True, facts=facts, counts=dict(property_changed=None, added=None, removed=None))
    if kind == "urdf":
        before = robot(rng)
        after, facts = robot_edit(rng, before)
        write_urdf(old, before)
        write_urdf(new, after)
        return dict(changed=True, facts=facts, counts=dict(property_changed=None))
    before = assembly(rng, 1 if kind in ("stl", "brep") and rng.random() < .6 else rng.choice([1, 2, 3, 5]))
    after, ready, answer = edit(rng, before)
    fineness = again = rng.choice(["high", "medium", "default", "default"])
    if kind in MESH and rng.random() < .15:
        again = rng.choice([name for name in FINENESS if name != fineness])
        answer["facts"] += f" Exported again with other mesh settings ({fineness} → {again})."
    write(old, built(before), fineness)
    write(new, built(after, ready), again)
    category = {"shape": "geometry_modified", "move": "position_modified"}.get(answer["kind"], answer["kind"])
    if kind in CAD and answer.get("loose"):  # a solid of its own
        category = "added"
    small = answer.get("surface", 1) <= .15
    if small:
        answer["facts"] += f" The surface moves by {answer['surface']:g} mm, no more than the threshold."
    more = dict(small=True) if small else {}
    if kind == "stl":  # one mesh, whatever it holds
        return dict(changed=True, facts=answer["facts"], reshaped=True, counts=dict(geometry_modified=1), **more)
    count = [1, answer["copies"]] if answer["kind"] == "shape" and answer["copies"] > 1 else 1
    if kind not in ("iges", "brep"):  # these files do not keep the names
        more["parts"] = [answer["part"]]
    return dict(changed=True, facts=answer["facts"], reshaped=answer["kind"] == "shape", counts={category: count}, **more)


def small_pairs():
    """At the scale of a chip package: name, format, the two versions, options for the writer, and the answer."""
    grid = lambda n, pitch: [((i - (n - 1) / 2) * pitch, (j - (n - 1) / 2) * pitch) for i in range(n) for j in range(n)]
    ball = BRepPrimAPI_MakeSphere(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, -1)), .2, -math.pi / 5, math.pi / 2).Shape()
    base, die, bump = box(9, 9, 1, (-4.5, -4.5, 0)), box(20, 20, .75, (-10, -10, 0)), cyl(.025, .06)
    here = (0, 0, 0)

    def spots(n, pitch, z, move=0, drop=False):  # one near the middle moves or goes
        found = [(x + move * (i == n * n // 2 + 1), y, z) for i, (x, y) in enumerate(grid(n, pitch))]
        return found[:n * n // 2 + 1] + found[n * n // 2 + 2:] if drop else found

    solid = lambda name, body, tool, places: [(name, fuse(body, together([tool.Moved(location(*at)) for at in places])), here)]
    parts = lambda name, body, tool, places: [("base", body, here), *[(name, tool, at) for at in places]]
    channels = lambda wide=0, shift=0: [("plate", cut(box(40, 40, 3, (-20, -20, 0)), together([
        box(w, 36, 2, (-17.15 + i * .7 + dx - w / 2, -18, 2))
        for i in range(50) for w, dx in [(.1 + wide, shift) if i == 25 else (.1, 0)]])), here)]
    hole = lambda move=0: [("block", cut(box(10, 10, 2.5), cyl(1, 30, (5 + move, 5, -10))), here)]
    mask = lambda scale, move=0: [["LWPOLYLINE", "MASK", [(a * scale, b * scale, 0) for a, b in (
        (x, y), (x + .02, y), (x + .02, y + .1), (x, y + .1))]] for x, y, _ in spots(40, .15, 0, move)]
    shape = dict(changed=True, reshaped=True, counts=dict(geometry_modified=1))
    place = dict(changed=True, reshaped=False, counts=dict(position_modified=1))
    drawn = dict(changed=True, counts=dict(property_changed=None, added=None, removed=None))
    bumps = lambda **edit: solid("die", die, bump, spots(10, .2, -.05, **edit))
    balls = lambda **edit: solid("package", base, ball, spots(10, .8, -.1, **edit))
    inside = "in one solid with the package"
    yield ("die-drop", "step", bumps(), bumps(drop=True), {},
           dict(shape, facts=f"1 of 100 bumps of 0.05 mm is gone, {inside}."))
    yield ("die-move", "step", bumps(), bumps(move=.1), {},
           dict(shape, facts=f"1 of 100 bumps of 0.05 mm moved by 0.1 mm, {inside}."))
    yield ("bga-solid-move", "step", balls(), balls(move=.1), {},
           dict(shape, facts=f"1 of 100 balls of 0.4 mm moved by 0.1 mm, {inside}."))
    yield ("bga-parts-move", "step", *[parts("ball", base, ball, spots(10, .8, 0, move)) for move in (0, .02)], {},
           dict(place, parts=["ball"], facts="ball: 1 of 100 moved by 0.02 mm."))
    yield ("die-parts-move", "step", *[parts("bump", die, bump, spots(10, .2, -.05, move)) for move in (0, .02)], {},
           dict(place, parts=["bump"], facts="bump: 1 of 100 moved by 0.02 mm."))
    yield ("channel-wide", "step", channels(), channels(wide=.1), {},
           dict(shape, facts="1 of 50 channels in a plate is 0.2 instead of 0.1 mm wide."))
    yield ("channel-move", "step", channels(), channels(shift=.5), {},
           dict(shape, facts="1 of 50 channels in a plate moved by 0.5 mm."))
    yield "block-move", "step", hole(), hole(.5), {}, dict(shape, facts="The hole of a block of 10 mm moved by 0.5 mm.")
    yield ("mask-move", "dxf", mask(1000), mask(1000, .01), dict(unit=13, digits=3),
           dict(drawn, facts="1 of 1600 slots moved by 10 micrometers. The drawing is in micrometers."))
    yield ("mask-rounded", "dxf", mask(1.0037), mask(1.0037), dict(digits=3),
           dict(changed=False, facts="Nothing changed. The new file has 3 decimals instead of 6."))


GROUPS = [("Edits", "e", EDITS, make_edit), ("Other exports", "x", EXPORTS, make_export)]


def main():
    options = argparse.ArgumentParser()
    options.add_argument("out", type=Path)
    options.add_argument("--part", default="1/1", help="one part of the pairs")
    options.add_argument("--share", type=float, default=1, help="a share of the pairs, for a quick look")
    given = options.parse_args()
    part, of = map(int, given.part.split("/"))
    given.out.mkdir(parents=True, exist_ok=True)
    pairs = []
    for group, letter, counts, make in GROUPS:
        for kind, count in counts.items():
            for i in range(part - 1, max(1, round(count * given.share)), of):
                name = f"{letter}-{kind}-{i:03d}"
                old, new = f"{name}-old.{kind}", f"{name}-new.{kind}"
                answer = make(given.out / old, given.out / new, kind, i)
                pairs.append(dict(id=name, group=group, **answer, old=old, new=new))
    for i, (name, kind, before, after, more, answer) in enumerate(small_pairs()):
        if i % of == part - 1:
            old, new = f"s-{name}-old.{kind}", f"s-{name}-new.{kind}"
            save = write_dxf if kind == "dxf" else write
            save(given.out / old, before, **{key: value for key, value in more.items() if key == "unit"})
            save(given.out / new, after, **more)
            pairs.append(dict(id="s-" + name, group="Chip packages", **answer, old=old, new=new))
    (given.out / "pairs.json").write_text(json.dumps(pairs, indent=1, ensure_ascii=False) + "\n")
    print(len(pairs), "pairs")


if __name__ == "__main__":
    main()
