"""Makes pairs of files with a known answer:
  python scripts/scorecard/made.py OUT [--part 2/15] [--share 0.1]
200 parts and assemblies that are exported twice, in another way, and did not change. OUT/pairs.json has the answers. It
is written with the files, before anything compares them. Every pair has its own seed, so that it is the same in each
run. It needs the packages of workers/geometry."""
import argparse
import copy
import json
import math
import random
from pathlib import Path

import numpy as np
from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakeTorus
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt

from made_files import MESH, X, box, cut, cyl, fuse, prism, rounded, write, write_dxf, write_urdf

TURN = 2 * math.pi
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


def built(parts):
    return [(name, RECIPES[kind][0](**p), at) for name, kind, p, at in parts]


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


GROUPS = [("Other exports", "x", EXPORTS, make_export)]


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
    (given.out / "pairs.json").write_text(json.dumps(pairs, indent=1, ensure_ascii=False) + "\n")
    print(len(pairs), "pairs")


if __name__ == "__main__":
    main()
