"""Benchmark B workloads (docs/evaluation.md). Run with freecadcmd; COMPAIR_WORKLOADS_OUT sets
the output directory. Writes <workload>/base.step, <workload>/<head>.step and manifest.json."""

import copy
import hashlib
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import FreeCAD as App  # noqa: E402

import model as M  # noqa: E402
from freecad_build import export  # noqa: E402
from stamp import pin_timestamp  # noqa: E402

App.ParamGet("User parameter:BaseApp/Preferences/Document").SetBool("DuplicateLabels", True)
OUT = os.environ.get("COMPAIR_WORKLOADS_OUT", os.path.join(os.path.dirname(__file__), "..", "..", ".data", "workloads"))
ONLY = set(filter(None, os.environ.get("COMPAIR_WORKLOADS", "").split(",")))

SIZES = {
    "S": (4, 3, 4), "M": (8, 4, 8), "L": (16, 6, 12),
    "M-shallow": (8, 2, 8), "M-deep": (8, 8, 8), "M-sparse": (8, 4, 2), "M-dense": (8, 4, 16),
}


def plates(spec):
    return sorted(k for k in spec["parts"] if k.startswith("plate_"))


def fasteners(spec):
    return sorted(c["iid"] for a in spec["assemblies"].values() for c in a["children"] if c["ref"] == "fastener")


def pick(items, share, seed):
    n = max(1, math.ceil(share * len(items)))
    return sorted(random.Random(seed).sample(items, n))


def geom(share):
    def f(s):
        out = []
        for i, pid in enumerate(pick(plates(s), share, 1)):
            out += M.op_resize(s, pid, "h", s["parts"][pid]["shape"]["h"] + 0.5 + 0.001 * i)
        return out
    return f


def move(share):
    def f(s):
        out = []
        for iid in pick(fasteners(s), share, 2):
            out += M.op_move(s, iid, (1, 0, 0))
        return out
    return f


def rename(share):
    def f(s):
        out = []
        for pid in pick(plates(s), share, 3):
            out += M.op_rename_part(s, pid, s["parts"][pid]["name"] + "_rev_b")
        return out
    return f


def bay_move(s):
    return M.op_move(s, "rack.bay_0", (10, 0, 0))


HEADS = {"geom-1": geom(0.01), "geom-5": geom(0.05), "geom-20": geom(0.20), "move-5": move(0.05),
         "rename-5": rename(0.05), "bay-move": bay_move}


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    mpath = os.path.join(OUT, "manifest.json")
    manifest = {"freecad": App.Version()[:4], "workloads": {}}
    if os.path.exists(mpath):
        with open(mpath) as f:
            manifest["workloads"] = json.load(f).get("workloads", {})
    for name, (m, d, r) in SIZES.items():
        if ONLY and name not in ONLY:
            continue
        wd = os.path.join(OUT, name)
        os.makedirs(wd, exist_ok=True)
        base = M.rack(m, d, r)
        M.finalize(base)
        export(base, os.path.join(wd, "base.step"))
        pin_timestamp(os.path.join(wd, "base.step"))
        heads = HEADS if name == "M" else {"geom-5": HEADS["geom-5"]}
        entry = {"modules": m, "depth": d, "repeat": r, "base": sha(os.path.join(wd, "base.step")), "heads": {}}
        for hn, mutate in heads.items():
            head = copy.deepcopy(base)
            expected = mutate(head)
            M.finalize(head)
            p = os.path.join(wd, f"{hn}.step")
            export(head, p)
            pin_timestamp(p)
            entry["heads"][hn] = {"sha256": sha(p), "changes": len(expected)}
            with open(os.path.join(wd, f"{hn}.truth.json"), "w") as f:
                json.dump(expected, f, indent=1)
        manifest["workloads"][name] = entry
        print("wrote", name, flush=True)
    with open(mpath, "w") as f:
        json.dump(manifest, f, indent=1)


main()
