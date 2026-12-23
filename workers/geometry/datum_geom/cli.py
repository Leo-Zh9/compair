"""Command line entry points.

datum-geom extract FILE.step OUT_DIR       extraction.json + geom/*.brep + mesh/*.glb
datum-geom equivalence REQUEST.json        geometric equivalence for B-rep pairs
datum-geom interfere REQUEST.json          narrow-phase checks for placed pairs
datum-geom worker                          claim jobs from PostgreSQL

Batch commands read a JSON request and print a JSON response on stdout. equivalence
prints one line per pair as soon as it is done. With - it reads one request per line and keeps
running, so that the caller can hand out the pairs one by one.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from importlib import import_module

import numpy as np


def _quiet_occt():
    from OCP.Message import Message, Message_Gravity

    try:
        for p in Message.DefaultMessenger_s().Printers():
            p.SetTraceLevel(Message_Gravity.Message_Fail)
    except Exception:
        pass


class ShapeCache:
    def __init__(self, dirs: list[str]):
        self.dirs = dirs
        self.shapes = {}
        self.props = {}

    def shape(self, h: str):
        if h not in self.shapes:
            from .extract import load_brep

            for d in self.dirs:
                p = os.path.join(d, f"{h}.brep")
                if os.path.exists(p):
                    self.shapes[h] = load_brep(p)
                    break
            else:
                raise FileNotFoundError(f"no B-rep for {h}")
        return self.shapes[h]

    def prop(self, h: str):
        if h not in self.props:
            from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_SOLID

            from .props import count, mass_props

            s = self.shape(h)
            self.props[h] = {**mass_props(s), "faces": count(s, TopAbs_FACE), "edges": count(s, TopAbs_EDGE),
                             "solids": count(s, TopAbs_SOLID)}
        return self.props[h]


def cmd_equivalence(req: dict) -> None:
    """Decides each pair. A pair that comes with the evidence of its verdict is explained instead."""
    from .equivalence import decide, explain

    cache = ShapeCache(req["geom_dirs"])
    for p in req["pairs"]:
        a, b = p["base"], p["head"]
        if "evidence" in p:
            explain(cache.shape(a), cache.prop(a), cache.shape(b), cache.prop(b), p["evidence"])
            print(json.dumps(_finite(p), allow_nan=False), flush=True)
            continue
        t0 = time.perf_counter()
        try:
            r = decide(cache.shape(a), cache.prop(a), a, cache.shape(b), cache.prop(b), b)
        except FileNotFoundError as e:
            r = {"state": "inconclusive", "evidence": {"reason": str(e)}}
        r["ms"] = round((time.perf_counter() - t0) * 1000, 3)
        print(json.dumps(_finite({"base": a, "head": b, **r}), allow_nan=False), flush=True)


def serve_equivalence(requests) -> None:
    """Answers one request per line until there are no more. The caller sends the next one when it
    sees that this one is done, so several workers can share the pairs of a file."""
    import_module("datum_geom.equivalence")  # loading the kernel takes a second or more
    print(json.dumps({"ready": True}), flush=True)
    for line in requests:
        cmd_equivalence(json.loads(line))
        print(json.dumps({"done": True}), flush=True)


def cmd_parts(req: dict) -> dict:
    from .props import part_properties

    cache = ShapeCache(req["geom_dirs"])
    out = []
    for t in req["tasks"]:
        t0 = time.perf_counter()
        props = part_properties(cache.shape(t["geometry"]))
        out.append({"key": t["key"], "result": props, "ms": round((time.perf_counter() - t0) * 1000, 3)})
    return {"results": out}


def cmd_interfere(req: dict) -> dict:
    from .interference import check

    cache = ShapeCache(req["geom_dirs"])
    out = []
    for t in req["tasks"]:
        t0 = time.perf_counter()
        rel = np.array(t["relative"], dtype=float).reshape(4, 4)
        r = check(cache.shape(t["a"]), cache.shape(t["b"]), rel)
        r["booleans"], r["distances"] = r["ops"]["boolean"], r["ops"]["distance"]
        r["ms"] = round((time.perf_counter() - t0) * 1000, 3)
        out.append({"key": t["key"], **r})
    return {"results": out}


def _finite(v):
    """JSON has no Infinity or NaN: emit null for them."""
    if isinstance(v, float) and not (v == v and abs(v) != float("inf")):
        return None
    if isinstance(v, dict):
        return {k: _finite(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_finite(x) for x in v]
    return v


def main(argv=None):
    ap = argparse.ArgumentParser(prog="datum-geom")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract")
    e.add_argument("step")
    e.add_argument("out")
    e.add_argument("--no-meshes", action="store_true")
    for name in ("equivalence", "interfere", "parts"):
        p = sub.add_parser(name)
        p.add_argument("request", help="JSON request file, or - for stdin")
    sub.add_parser("worker")
    sub.add_parser("version")
    args = ap.parse_args(argv)
    if args.cmd == "version":
        from . import limits

        json.dump({"algo": limits.ALGO_VERSIONS, "lin_tol": limits.LIN_TOL, "prop_rel_tol": limits.PROP_REL_TOL,
                   "vol_abs_tol": limits.VOL_ABS_TOL}, sys.stdout, sort_keys=True)
        return
    _quiet_occt()

    if args.cmd == "extract":
        from .extract import extract
        from .step_import import ImportError_

        try:
            doc = extract(args.step, args.out, with_meshes=not args.no_meshes)
        except ImportError_ as err:
            json.dump({"error": {"code": err.code, "message": err.message}}, sys.stdout)
            sys.exit(2)
        json.dump({"definitions": len(doc["definitions"]), "instances": len(doc["instances"]),
                   "timing_s": doc["timing_s"]}, sys.stdout)
        return
    if args.cmd == "worker":
        from .worker import run

        run()
        return
    if args.cmd == "equivalence" and args.request == "-":
        serve_equivalence(sys.stdin)
        return
    req = json.load(sys.stdin if args.request == "-" else open(args.request))
    if args.cmd == "equivalence":
        cmd_equivalence(req)
        return
    res = {"interfere": cmd_interfere, "parts": cmd_parts}[args.cmd](req)
    json.dump(_finite(res), sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
