"""Command line entry points.

compair-geom extract FILE.step OUT_DIR       extraction.json + geom/*.brep + mesh/*.glb
compair-geom equivalence REQUEST.json        geometric equivalence for B-rep pairs
compair-geom explain REQUEST.json            what changed between pairs that are different
compair-geom match-prints REQUEST.json       surface-over-surface STL vs B-rep checks
compair-geom interfere REQUEST.json          narrow-phase checks for placed pairs
compair-geom worker                          claim jobs from PostgreSQL

Batch commands read a JSON request and print a JSON response on stdout. equivalence,
explain, and match-prints print one line per pair as soon as it is done, so that the caller
can tell which pair takes too long and still has the results before it.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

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
    from .equivalence import decide

    cache = ShapeCache(req["geom_dirs"])
    for p in req["pairs"]:
        a, b = p["base"], p["head"]
        t0 = time.perf_counter()
        try:
            r = decide(cache.shape(a), cache.prop(a), a, cache.shape(b), cache.prop(b), b)
        except FileNotFoundError as e:
            r = {"state": "inconclusive", "evidence": {"reason": str(e)}}
        r["ms"] = round((time.perf_counter() - t0) * 1000, 3)
        print(json.dumps(_finite({"base": a, "head": b, **r}), allow_nan=False), flush=True)


def cmd_explain(req: dict) -> None:
    from .equivalence import explain

    cache = ShapeCache(req["geom_dirs"])
    for p in req["pairs"]:
        a, b = p["base"], p["head"]
        explain(cache.shape(a), cache.prop(a), cache.shape(b), cache.prop(b), p["evidence"])
        print(json.dumps(_finite(p), allow_nan=False), flush=True)


def cmd_match_prints(req: dict) -> None:
    from .stl_match import match_stl_to_brep, prepare_brep, prepare_stl

    cache = ShapeCache(req["geom_dirs"])
    brep_cache: dict[str, dict | None] = {}
    stl_cache: dict[str, tuple[dict | None, str]] = {}
    for p in req["pairs"]:
        brep, stl_path, stl_blob = p["brep"], p["stl_path"], p["stl_blob"]
        t0 = time.perf_counter()
        try:
            if brep not in brep_cache:
                brep_cache[brep] = prepare_brep(cache.shape(brep))
            if stl_blob not in stl_cache:
                stl_cache[stl_blob] = prepare_stl(stl_path)
            p_brep = brep_cache[brep]
            p_stl, stl_err = stl_cache[stl_blob]
            if p_stl is None:
                r = {"state": "not_checked", "max_mm": None, "mirror_max_mm": None, "vertex_max_mm": None, "reason": stl_err}
            elif p_brep is None:
                r = {"state": "not_checked", "max_mm": None, "mirror_max_mm": None, "vertex_max_mm": None, "reason": "empty part"}
            else:
                r = match_stl_to_brep(p_brep["shape"], stl_path, prepared_stl=p_stl, prepared_brep=p_brep)
        except FileNotFoundError as e:
            r = {"state": "not_checked", "max_mm": None, "mirror_max_mm": None, "vertex_max_mm": None, "reason": str(e)}
        except Exception as e:
            r = {"state": "not_checked", "max_mm": None, "mirror_max_mm": None, "vertex_max_mm": None, "reason": str(e)}
        r["ms"] = round((time.perf_counter() - t0) * 1000, 3)
        print(json.dumps(_finite({"brep": brep, "stl_path": stl_path, "stl_blob": stl_blob, **r}), allow_nan=False), flush=True)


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
    ap = argparse.ArgumentParser(prog="compair-geom")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract")
    e.add_argument("step")
    e.add_argument("out")
    e.add_argument("--no-meshes", action="store_true")
    for name in ("equivalence", "explain", "match-prints", "interfere", "parts"):
        p = sub.add_parser(name)
        p.add_argument("request", help="JSON request file, or - for stdin")
    sub.add_parser("worker")
    sub.add_parser("version")
    args = ap.parse_args(argv)
    if args.cmd == "version":
        from importlib.metadata import version

        from . import limits
        from .stl_match import PRINT_MATCH_ALGO

        # Caches are keyed by this line, so another kernel never reuses a result of this one.
        algo = {**limits.ALGO_VERSIONS, "print_match": PRINT_MATCH_ALGO}
        json.dump({"algo": algo, "kernel": version("cadquery-ocp-novtk"), "lin_tol": limits.LIN_TOL,
                   "prop_rel_tol": limits.PROP_REL_TOL, "vol_abs_tol": limits.VOL_ABS_TOL}, sys.stdout, sort_keys=True)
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
    req = json.load(sys.stdin if args.request == "-" else open(args.request))
    if args.cmd == "equivalence":
        cmd_equivalence(req)
        return
    if args.cmd == "explain":
        cmd_explain(req)
        return
    if args.cmd == "match-prints":
        cmd_match_prints(req)
        return
    res = {"interfere": cmd_interfere, "parts": cmd_parts}[args.cmd](req)
    json.dump(_finite(res), sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
