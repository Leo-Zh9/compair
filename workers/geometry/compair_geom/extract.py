"""STEP file -> extraction.json + per-geometry B-rep and GLB artifacts."""

from __future__ import annotations

import json
import os
import time

from OCP.BinTools import BinTools, BinTools_FormatVersion

from . import limits
from .mesh import glb_bytes, triangulate
from .props import part_properties
from .step_import import read_step


def extract(step_path: str, out_dir: str, with_meshes: bool = True) -> dict:
    t0 = time.perf_counter()
    e = read_step(step_path)
    t_parse = time.perf_counter() - t0
    os.makedirs(os.path.join(out_dir, "geom"), exist_ok=True)
    if with_meshes:
        os.makedirs(os.path.join(out_dir, "mesh"), exist_ok=True)

    defs = []
    seen: dict[str, dict] = {}
    for d in e.definitions.values():
        item = {"key": d.key, "name": d.name, "kind": d.kind, "source_id": d.source_id, "color": d.color}
        if d.kind == "part":
            item["geometry"] = d.brep_sha256
            if d.brep_sha256 not in seen:
                mesh = triangulate(d.shape)
                seen[d.brep_sha256] = part_properties(d.shape, mesh)
                brep_path = os.path.join(out_dir, "geom", f"{d.brep_sha256}.brep")
                BinTools.Write_s(d.shape, brep_path, False, False, BinTools_FormatVersion.BinTools_FormatVersion_CURRENT)
                if with_meshes:
                    with open(os.path.join(out_dir, "mesh", f"{d.brep_sha256}.glb"), "wb") as f:
                        f.write(glb_bytes(*mesh[:2], d.color))
            item["props"] = seen[d.brep_sha256]
        defs.append(item)

    doc = {
        "format": "compair.extraction/1",
        "algo": limits.ALGO_VERSIONS["extract"],
        "source": {"sha256": e.file_sha256, "bytes": e.file_bytes, "declared_length_units": e.file_units,
                   "length_unit": "mm"},
        "roots": e.roots,
        "definitions": defs,
        "instances": [i.__dict__ for i in e.instances],
        "warnings": e.warnings,
        **({"damaged": True} if e.damaged else {}),
        "timing_s": {"parse": round(t_parse, 4), "total": round(time.perf_counter() - t0, 4)},
    }
    with open(os.path.join(out_dir, "extraction.json"), "w") as f:
        json.dump(doc, f, indent=1)
    return doc


def load_brep(path: str):
    from OCP.TopoDS import TopoDS_Shape

    s = TopoDS_Shape()
    BinTools.Read_s(s, path)
    return s
