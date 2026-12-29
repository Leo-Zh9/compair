#!/usr/bin/env python3
"""Builds site/public/samples/<name>/ from a compair diff report and the extraction cache.

Inputs per sample:
  - the JSON report of `compair diff -format json BASE HEAD`
  - <cache>/extract/<version>/<sha256 of file>/extraction.json and mesh/<geometry>.glb
    for both sides (written by the same run)

Outputs per sample:
  - scene.json: part occurrences of both sides with world transforms and mesh refs
  - geometry.bin: every distinct mesh once (float32 positions, uint16/uint32 indices)
  - report.json: the report without match internals, each change annotated with
    the part occurrences it covers on each side
And samples/index.json listing the samples with their attribution.

Standard library only.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
from pathlib import Path

PRIORITY = [
    "removed",
    "added",
    "geometry_modified",
    "geometry_inconclusive",
    "unresolved_identity",
    "position_modified",
    "hierarchy_changed",
]


def mul(a, b):
    return [sum(a[r * 4 + k] * b[k * 4 + c] for k in range(4)) for r in range(4) for c in range(4)]


def rigid_inverse(a):
    out = [0.0] * 16
    for r in range(3):
        for c in range(3):
            out[r * 4 + c] = a[c * 4 + r]
    for r in range(3):
        out[r * 4 + 3] = -sum(out[r * 4 + k] * a[k * 4 + 3] for k in range(3))
    out[15] = 1.0
    return out


IDENTITY = [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]


def read_glb(path: Path):
    """Positions (flat float list as bytes) and indices from the worker's minimal GLB."""
    b = path.read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    js = json.loads(b[20 : 20 + jl])
    bin_start = 20 + jl + 8
    acc, views = js["accessors"], js["bufferViews"]
    pos_v, idx_v = views[acc[0]["bufferView"]], views[acc[2]["bufferView"]]
    nv, ni = acc[0]["count"], acc[2]["count"]
    pos = b[bin_start + pos_v.get("byteOffset", 0) : bin_start + pos_v.get("byteOffset", 0) + nv * 12]
    idx = b[bin_start + idx_v.get("byteOffset", 0) : bin_start + idx_v.get("byteOffset", 0) + ni * 4]
    return nv, ni, pos, idx


class Side:
    def __init__(self, extraction: dict, cache_dir: Path):
        self.x = extraction
        self.dir = cache_dir
        self.defs = {d["key"]: d for d in extraction["definitions"]}
        self.children: dict[str, list[dict]] = {}
        for e in extraction["instances"]:
            self.children.setdefault(e["parent"], []).append(e)
        self.root = extraction["roots"][0]
        # Every root-to-node path, as in services/api/internal/graph Occurrences.
        self.occ: list[dict] = []
        self._walk(self.root, [], IDENTITY, [])

    def _walk(self, d, path, world, names):
        node = self.defs[d]
        if node["kind"] == "part":
            self.occ.append({"path": path, "def": d, "world": world, "names": names})
        for e in self.children.get(d, []):
            cname = self.defs[e["child"]]["name"] or e["child"]
            label = e["name"] or cname
            self._walk(e["child"], path + [e["key"]], mul(world, e["transform"]), names + [label])


def build(name: str, report_path: Path, base_dir: Path, head_dir: Path, out: Path):
    report = json.loads(report_path.read_text())
    base = Side(json.loads((base_dir / "extraction.json").read_text()), base_dir)
    head = Side(json.loads((head_dir / "extraction.json").read_text()), head_dir)

    # Meshes, deduplicated by geometry hash across both sides.
    mesh_index: dict[str, int] = {}
    meshes: list[dict] = []
    blob = bytearray()

    def mesh_of(side: Side, geom: str | None):
        if not geom:
            return -1
        if geom in mesh_index:
            return mesh_index[geom]
        p = side.dir / "mesh" / f"{geom}.glb"
        if not p.exists():
            return -1
        nv, ni, pos, idx = read_glb(p)
        while len(blob) % 4:
            blob.append(0)
        po = len(blob)
        blob.extend(pos)
        small = nv < 65536
        io = len(blob)
        if small:
            ints = struct.unpack(f"<{ni}I", idx)
            blob.extend(struct.pack(f"<{ni}H", *ints))
        else:
            blob.extend(idx)
        mesh_index[geom] = len(meshes)
        meshes.append({"v": nv, "i": ni, "po": po, "io": io, "u16": small})
        return mesh_index[geom]

    # Edge matches: head edge -> base edge.
    m = report.get("matches") or {}
    h2b_edge = {e["head"]: e["base"] for e in m.get("instances", []) if e.get("head") and e.get("base")}

    def side_scene(side: Side):
        rows = []
        for o in side.occ:
            d = side.defs[o["def"]]
            row = {
                "id": "/".join(o["path"]),
                "def": o["def"],
                "name": d["name"],
                "path": " / ".join(o["names"]),
                "m": [round(v, 6) for v in o["world"][:12]],
                "g": mesh_of(side, d.get("geometry")),
            }
            undrawn = (d.get("props") or {}).get("undrawn_faces")
            if undrawn:
                row["undrawn"] = undrawn
            rows.append(row)
        return rows

    base_rows, head_rows = side_scene(base), side_scene(head)

    # Keep the matcher's occurrence pairs for visibility in both revisions.
    base_index = {o["id"]: i for i, o in enumerate(base_rows)}
    pairs = []
    for hi, ho in enumerate(head_rows):
        path = ho["id"].split("/")
        if all(p in h2b_edge for p in path):
            bi = base_index.get("/".join(h2b_edge[p] for p in path))
            if bi is not None:
                pairs.append([bi, hi])

    # Registration: the exporter moved the whole model. Recover the full transform G
    # (head = G * base) as the most common world delta among matched part
    # occurrences, picking the group nearest the translation the report states.
    reg_matrix = None
    reg = report.get("registration")
    if reg:
        groups: dict[tuple, list] = {}
        for bi, hi in pairs:
            bo, ho = base_rows[bi], head_rows[hi]
            wh = ho["m"] + [0, 0, 0, 1]
            wb = bo["m"] + [0, 0, 0, 1]
            g = mul(wh, rigid_inverse(wb))
            key = tuple(round(v, 1) if i in (3, 7, 11) else round(v, 3) for i, v in enumerate(g[:12]))
            groups.setdefault(key, []).append(g)
        want = reg["translation_mm"]
        best = None
        for key, gs in groups.items():
            dist = math.dist((key[3], key[7], key[11]), want)
            if len(gs) >= 3 and (best is None or dist < best[0]):
                best = (dist, gs)
        if best and best[0] < 1.0:
            reg_matrix = [round(v, 6) for v in best[1][0][:12]]

    # Part occurrences each change covers, per side.
    def covered(rows, side: Side, change, key):
        ref = change.get(key)
        if not ref:
            return []
        if change["level"] == "definition":
            if side.defs.get(ref, {}).get("kind") == "part":
                return [i for i, r in enumerate(rows) if r["def"] == ref]
            # an assembly definition: every part occurrence below any of its occurrences
            hits = set()
            for i, o in enumerate(side.occ):
                cur = side.root
                for e in o["path"]:
                    if cur == ref:
                        hits.add(i)
                        break
                    cur = next(x["child"] for x in side.children[cur] if x["key"] == e)
            return sorted(hits)
        return [i for i, r in enumerate(rows) if ref in r["id"].split("/")]

    changes = []
    for c in report.get("changes") or []:
        c = dict(c)
        c["occ"] = {"base": covered(base_rows, base, c, "base"), "head": covered(head_rows, head, c, "head")}
        changes.append(c)

    def status(rows, side_key):
        st = [""] * len(rows)
        rank = [len(PRIORITY)] * len(rows)
        for c in changes:
            cat = c["category"]
            if cat not in PRIORITY:
                continue
            if cat == "added" and side_key == "base" or cat == "removed" and side_key == "head":
                continue
            r = PRIORITY.index(cat)
            for i in c["occ"][side_key]:
                if r < rank[i]:
                    rank[i], st[i] = r, cat
        return st

    for rows, key in ((base_rows, "base"), (head_rows, "head")):
        for r, s in zip(rows, status(rows, key)):
            if s:
                r["s"] = s

    trimmed = {k: report.get(k) for k in (
        "matcher", "reframed_placements", "registration", "symmetric_spins", "counts", "bom",
        "geometry_bom", "impacted_assemblies")}
    trimmed |= {k: report[k] for k in ("undrawn", "remarks") if k in report}
    trimmed["changes"] = changes
    trimmed["match_summary"] = {
        "definitions": _count(m.get("definitions", [])),
        "instances": _count(m.get("instances", [])),
    }
    trimmed["defs"] = {
        "base": {k: d["name"] for k, d in base.defs.items()},
        "head": {k: d["name"] for k, d in head.defs.items()},
    }

    out.mkdir(parents=True, exist_ok=True)
    (out / "geometry.bin").write_bytes(bytes(blob))
    scene = {"units": "mm", "pairs": pairs, "registration": reg_matrix, "meshes": meshes, "base": base_rows, "head": head_rows}
    (out / "scene.json").write_text(json.dumps(scene, separators=(",", ":")))
    (out / "report.json").write_text(json.dumps(trimmed, separators=(",", ":")))
    return {"meshes": len(meshes), "geometry_bytes": len(blob), "base_parts": len(base_rows),
            "head_parts": len(head_rows), "registered": reg_matrix is not None}


def _count(items):
    out: dict[str, int] = {}
    for it in items:
        out[it["status"]] = out.get(it["status"], 0) + 1
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--report", required=True, type=Path)
    ap.add_argument("--base-cache", required=True, type=Path)
    ap.add_argument("--head-cache", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    a = ap.parse_args()
    stats = build(a.name, a.report, a.base_cache, a.head_cache, a.out / a.name)
    print(a.name, json.dumps(stats))


if __name__ == "__main__":
    main()
