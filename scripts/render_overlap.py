"""Cross-section through the largest overlap between two parts, from STEP and STLs.

Usage: workers/geometry/.venv/bin/python scripts/render_overlap.py STEP STL_A STL_B PART_A PART_B OUTDIR [STEP_NAME]

The cut is a world plane x = const through the centre of the largest connected piece
of the overlap. STEP parts are cut exactly; each STL is aligned to its STEP part and
cut triangle by triangle. Overlap = filled in both.
"""

from __future__ import annotations

import json
import os
import sys

import numpy as np


def main():
    step, stl_a, stl_b, pat_a, pat_b, out = sys.argv[1:7]
    step_name = sys.argv[7] if len(sys.argv) > 7 else os.path.basename(step)
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, here)
    sys.path.insert(0, os.path.join(here, "..", "workers", "geometry"))
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import ListedColormap
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer

    from compair_geom.extract import load_brep
    from compair_geom.props import mass_props
    from pair_check import occurrences
    from render_section import extraction_dir, fill, mesh_segments, moved, section_segments
    from stl_vs_step import align, mesh_props, read_stl, step_part

    xdir = extraction_dir(step)
    occ = occurrences(json.load(open(os.path.join(xdir, "extraction.json"))))

    def pick(pat):
        m = [o for o in occ if pat.lower() in o[0].lower()]
        if len(m) != 1:
            sys.exit(f"{pat!r} matches {len(m)} occurrences")
        return m[0]

    a, b = pick(pat_a), pick(pat_b)
    sa = moved(load_brep(os.path.join(xdir, "geom", f"{a[1]['geometry']}.brep")), a[2])
    sb = moved(load_brep(os.path.join(xdir, "geom", f"{b[1]['geometry']}.brep")), b[2])
    common = BRepAlgoAPI_Common(sa, sb).Shape()
    pieces = []
    exp = TopExp_Explorer(common, TopAbs_SOLID)
    while exp.More():
        p = mass_props(exp.Current())
        pieces.append((p["volume"], p["centroid"]))
        exp.Next()
    pieces.sort(reverse=True)
    total = sum(v for v, _ in pieces)
    vol, cen = pieces[0]

    origin = np.array(cen)
    n = np.array([1.0, 0, 0])  # cut plane x = const
    u = np.array([0, 1.0, 0])
    z = np.array([0, 0, 1.0])
    seg_a = section_segments(sa, origin, u, z, n)
    seg_b = section_segments(sb, origin, u, z, n)
    seg_c = section_segments(common, origin, u, z, n)
    pts = seg_c.reshape(-1, 2)
    lo, hi = pts.min(axis=0) - 3.0, pts.max(axis=0) + 3.0
    res = 0.01
    rs = np.arange(lo[0], hi[0], res)
    hs = np.arange(lo[1], hi[1], res)

    def place_stl(path, occ_entry):
        tri = read_stl(path)
        ref = step_part(xdir, occ_entry[1]["geometry"])
        r, t = align(tri.reshape(-1, 3), ref.reshape(-1, 3), mesh_props(tri), mesh_props(ref))
        local = tri @ r.T + t
        return local @ occ_entry[2][:3, :3].T + occ_entry[2][:3, 3]

    sets = {
        "step": (seg_a, seg_b, f"STEP: {step_name}"),
        "stl": (mesh_segments(place_stl(stl_a, a), origin, u, z, n),
                mesh_segments(place_stl(stl_b, b), origin, u, z, n),
                f"STL: {os.path.basename(stl_a)} + {os.path.basename(stl_b)}"),
    }
    results = {"overlap_total_mm3": total, "pieces_mm3": [p[0] for p in pieces],
               "largest_piece_centre_world_mm": [float(x) for x in cen], "cut_plane": f"x = {cen[0]:.3f} mm"}
    name_a, name_b = pat_a.split("/")[-1].strip(), pat_b.split("/")[-1].strip()
    for key, (ga, gb, title) in sets.items():
        ia, ib = fill(ga, rs, hs), fill(gb, rs, hs)
        canvas = np.zeros(ia.shape, dtype=int)
        canvas[ia] = 1
        canvas[ib] = 2
        canvas[ia & ib] = 3
        results[f"{key}_overlap_area_in_cut_mm2"] = float((ia & ib).sum() * res * res)
        fig, ax = plt.subplots(figsize=(6, 6 * len(hs) / len(rs)), dpi=200)
        ax.imshow(canvas, origin="lower", extent=(rs[0], rs[-1], hs[0], hs[-1]),
                  cmap=ListedColormap(["#ffffff", "#b9bec6", "#9cc79a", "#e0322b"]), vmin=0, vmax=3,
                  interpolation="nearest")
        ax.set_xlabel(f"world y − {cen[1]:.2f}, mm")
        ax.set_ylabel(f"world z − {cen[2]:.2f}, mm")
        ax.set_title(f"cut at x = {cen[0]:.2f} mm ({title})\n"
                     f"grey: {name_a}, green: {name_b}, red: overlap", fontsize=7.5)
        ax.tick_params(labelsize=7)
        fig.tight_layout()
        os.makedirs(out, exist_ok=True)
        fig.savefig(os.path.join(out, f"section-{key}.png"))
        plt.close(fig)
    with open(os.path.join(out, "measurements.json"), "w") as f:
        json.dump(results, f, indent=1)
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
