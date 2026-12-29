"""Cross-section of a screw seated in a part, from the STEP assembly and the printed STL.

Usage: workers/geometry/.venv/bin/python scripts/render_section.py STEP STL PART SCREW OUTDIR [STEP_NAME]

The cutting plane contains the screw's axis and passes through the centre of the
overlap between screw and part. The STEP part, the screw and their overlap are cut
exactly (B-rep section edges); the STL is cut triangle by triangle after aligning it
to the STEP part. Each region is filled with an even-odd scanline on a 0.01 mm grid.
"""

from __future__ import annotations

import hashlib
import glob
import json
import os
import sys

import numpy as np

STEP_RES = 0.01  # mm per pixel


def extraction_dir(step):
    sha = hashlib.sha256(open(step, "rb").read()).hexdigest()
    hits = sorted(glob.glob(f".data/cache/extract/*/{sha}/extraction.json"), key=os.path.getmtime)
    if not hits:
        sys.exit("run `compair analyze` on the STEP file first so its extraction is cached")
    return os.path.dirname(hits[-1])


def moved(shape, m):
    from compair_geom.equivalence import _moved

    return _moved(shape, m)


def section_segments(shape, origin, u, z, n):
    """Plane section as 2D segments in (r along u, h along z)."""
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Section
    from OCP.gp import gp_Dir, gp_Pln, gp_Pnt
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    pln = gp_Pln(gp_Pnt(*origin), gp_Dir(*n))
    sec = BRepAlgoAPI_Section(shape, pln)
    sec.Build()
    segs = []
    exp = TopExp_Explorer(sec.Shape(), TopAbs_EDGE)
    while exp.More():
        c = BRepAdaptor_Curve(TopoDS.Edge(exp.Current()))
        ts = np.linspace(c.FirstParameter(), c.LastParameter(), 400)
        pts = []
        for t in ts:
            p = c.Value(float(t))
            d = np.array([p.X(), p.Y(), p.Z()]) - origin
            pts.append((d @ u, d @ z))
        segs += list(zip(pts[:-1], pts[1:]))
        exp.Next()
    return np.array(segs) if segs else np.zeros((0, 2, 2))


def mesh_segments(tris, origin, u, z, n):
    d = (tris - origin) @ n  # signed distance of each vertex to the plane
    segs = []
    for tri, s in zip(tris, d):
        pts = []
        for i, j in ((0, 1), (1, 2), (2, 0)):
            if (s[i] > 0) != (s[j] > 0):
                p = tri[i] + (tri[j] - tri[i]) * (s[i] / (s[i] - s[j]))
                q = p - origin
                pts.append((q @ u, q @ z))
        if len(pts) == 2:
            segs.append(pts)
    return np.array(segs) if segs else np.zeros((0, 2, 2))


def fill(segs, rs, hs):
    """Even-odd fill: for each row h, toggle inside at every segment crossing."""
    img = np.zeros((len(hs), len(rs)), dtype=bool)
    if len(segs) == 0:
        return img
    a, b = segs[:, 0], segs[:, 1]
    for k, h in enumerate(hs):
        lo, hi = np.minimum(a[:, 1], b[:, 1]), np.maximum(a[:, 1], b[:, 1])
        m = (lo <= h) & (h < hi)
        if not m.any():
            continue
        t = (h - a[m, 1]) / (b[m, 1] - a[m, 1])
        xs = np.sort(a[m, 0] + t * (b[m, 0] - a[m, 0]))
        for x0, x1 in zip(xs[0::2], xs[1::2]):
            img[k, (rs >= x0) & (rs < x1)] = True
    return img


def wall_radius(img, rs, hs, h, side=1):
    """Distance from the axis to the part's first filled pixel at height h, on one side."""
    k = int(np.argmin(np.abs(hs - h)))
    cols = np.where(img[k] & (np.sign(rs) == side))[0]
    if len(cols) == 0:
        return None
    return float(np.min(np.abs(rs[cols])))


def main():
    step, stl_path, part_pat, screw_pat, out = sys.argv[1:6]
    step_name = sys.argv[6] if len(sys.argv) > 6 else os.path.basename(step)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "workers", "geometry"))
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import ListedColormap
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common

    from compair_geom.extract import load_brep
    from compair_geom.props import mass_props
    from pair_check import occurrences
    from stl_vs_step import align, mesh_props, read_stl, step_part

    xdir = extraction_dir(step)
    occ = occurrences(json.load(open(os.path.join(xdir, "extraction.json"))))

    def pick(pat):
        m = [o for o in occ if pat.lower() in o[0].lower()]
        if len(m) != 1:
            sys.exit(f"{pat!r} matches {len(m)} occurrences")
        return m[0]

    part, screw = pick(part_pat), pick(screw_pat)
    ps = load_brep(os.path.join(xdir, "geom", f"{part[1]['geometry']}.brep"))
    ss = load_brep(os.path.join(xdir, "geom", f"{screw[1]['geometry']}.brep"))
    pw, sw = moved(ps, part[2]), moved(ss, screw[2])
    common = BRepAlgoAPI_Common(pw, sw).Shape()
    cprops = mass_props(common)

    # The screw's frame origin need not lie on its axis; its centroid does.
    origin = np.array(mass_props(sw)["centroid"])
    z = screw[2][:3, 2] / np.linalg.norm(screw[2][:3, 2])
    radial = np.array(cprops["centroid"]) - origin
    radial -= (radial @ z) * z
    u = radial / np.linalg.norm(radial)
    n = np.cross(z, u)

    seg_part = section_segments(pw, origin, u, z, n)
    seg_screw = section_segments(sw, origin, u, z, n)

    # STL: align to the STEP part in the part's own frame, then place it like the part.
    tri = read_stl(stl_path)
    step_tri = step_part(xdir, part[1]["geometry"])
    r, t = align(tri.reshape(-1, 3), step_tri.reshape(-1, 3), mesh_props(tri), mesh_props(step_tri))
    tri_local = tri @ r.T + t
    tri_world = tri_local @ part[2][:3, :3].T + part[2][:3, 3]
    seg_stl = mesh_segments(tri_world, origin, u, z, n)

    # The head: where the screw section is wider than its shank. The head bears on
    # the counterbore floor at its end next to the shank; the bore opens at the other.
    head = seg_screw[np.abs(seg_screw[:, :, 0]).max(axis=1) > 1.8]
    h_lo, h_hi = head[:, :, 1].min(), head[:, :, 1].max()
    shank_up = seg_screw[:, :, 1].max() > h_hi + 1
    floor_h = h_hi if shank_up else h_lo
    into = -1 if shank_up else 1  # from the floor towards the opening
    rs = np.arange(-4.5, 4.5, STEP_RES)
    if shank_up:
        hs = np.arange(h_lo - 1.0, h_hi + 3.0, STEP_RES)
    else:
        hs = np.arange(h_lo - 3.0, h_hi + 1.0, STEP_RES)
    img_screw = fill(seg_screw, rs, hs)

    # The counterbore floor, read on the side where the bore is wide enough: the
    # first part pixel going from the head's far end back towards the shank,
    # halfway between the through hole and the head edge.
    img_front = fill(seg_part, rs, hs)
    r_probe = -2.2
    col = int(np.argmin(np.abs(rs - r_probe)))
    rows = np.where(img_front[:, col])[0]
    head_rows = (hs >= h_lo) & (hs <= h_hi)
    cand = [k for k in rows if head_rows[k]]
    true_floor = float(hs[min(cand)] if into == -1 else hs[max(cand)]) if cand else floor_h
    seat_depth = abs(floor_h - true_floor)

    # Split the overlap at the floor plane: (a) the band between the floor and the
    # head as placed, all round the head; (b) the wedge beyond the floor.
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
    from OCP.BRepPrimAPI import BRepPrimAPI_MakeHalfSpace
    from OCP.gp import gp_Dir, gp_Pln, gp_Pnt

    fp = origin + z * true_floor
    face = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(*fp), gp_Dir(*z))).Face()
    beyond = origin + z * (true_floor + into * 5)
    half = BRepPrimAPI_MakeHalfSpace(face, gp_Pnt(*beyond)).Solid()
    wedge_vol = mass_props(BRepAlgoAPI_Common(common, half).Shape())["volume"]
    band_vol = cprops["volume"] - wedge_vol
    # How far out from the floor the sloped wall reaches the head radius.
    head_r0 = float(np.abs(head[:, :, 0]).max())
    reach = None
    for step in np.arange(0, 4, STEP_RES):
        w = wall_radius(img_front, rs, hs, true_floor + into * step)
        if w is not None and w >= head_r0:
            reach = float(step)
            break

    results = {}
    for label, seg, name in (("STEP", seg_part, "step"), ("STL", seg_stl, "stl")):
        img_part = fill(seg, rs, hs)
        overlap = img_part & img_screw
        band_rows = ((hs - true_floor) * into <= 0)[:, None]  # between floor and head top
        canvas = np.zeros(img_part.shape, dtype=int)
        canvas[img_part] = 1
        canvas[img_screw] = 2
        canvas[overlap & ~band_rows] = 3
        canvas[overlap & band_rows] = 4
        sgn = into
        w0 = wall_radius(img_part, rs, hs, true_floor + sgn * 0.05)
        w1 = wall_radius(img_part, rs, hs, true_floor + sgn * 1.0)
        w_other = wall_radius(img_part, rs, hs, true_floor + sgn * 1.0, side=-1)
        head_r = float(np.abs(head[:, :, 0]).max())  # now measured from the true axis
        results[label] = {"wall_at_floor_mm": w0, "wall_1mm_above_floor_mm": w1, "other_side_wall_1mm_mm": w_other,
                          "head_radius_mm": head_r,
                          "overlap_area_in_section_mm2": float(overlap.sum() * STEP_RES ** 2)}

        fig, ax = plt.subplots(figsize=(6, 6 * len(hs) / len(rs)), dpi=200)
        cmap = ListedColormap(["#ffffff", "#b9bec6", "#7fa7e0", "#e0322b", "#f2b233"])
        ax.imshow(canvas, origin="lower", extent=(rs[0], rs[-1], hs[0], hs[-1]), cmap=cmap, vmin=0, vmax=4,
                  interpolation="nearest")
        ax.axvline(0, color="#333", lw=0.6, ls=(0, (6, 3)))
        ax.axhline(true_floor, color="#333", lw=0.5, ls=":")
        ax.text(3.05, true_floor + into * 0.25, "counterbore floor", fontsize=6.5, color="#333", va="center")
        for x in (head_r, -head_r):
            ax.axvline(x, color="#2b5fb0", lw=0.5, ls=":")
        if w0 is not None:
            ax.annotate(f"wall {w0:.2f} mm from the axis at the floor", xy=(w0, true_floor + sgn * 0.05), xytext=(-4.3, true_floor - sgn * 1.2),
                        fontsize=7, arrowprops=dict(arrowstyle="->", lw=0.6))
        if w1 is not None:
            ax.annotate(f"{w1:.2f} mm, 1 mm out from the floor", xy=(w1, true_floor + sgn * 1.0),
                        xytext=(-4.3, true_floor + sgn * 2.6), fontsize=7, arrowprops=dict(arrowstyle="->", lw=0.6))
        if w_other is not None:
            ax.annotate(f"other side: {w_other:.2f} mm", xy=(-w_other, true_floor + sgn * 1.0),
                        xytext=(-4.3, true_floor + sgn * 3.2), fontsize=7, arrowprops=dict(arrowstyle="->", lw=0.6))
        ax.text(head_r + 0.05, hs[-1] - 0.3, f"head radius {head_r:.2f} mm", fontsize=6.5, color="#2b5fb0")
        ax.set_xlabel("distance from the screw axis, mm")
        ax.set_ylabel("along the screw axis, mm")
        src = step_name if label == "STEP" else os.path.basename(stl_path)
        ax.set_title(f"Tap_Front ({label}: {src}) cut through the M3x20 axis\n"
                     f"grey: Tap_Front, blue: M3x20 SHCS as placed in the assembly\n"
                     f"red: sloped wall cutting into the head, amber: head placed {seat_depth:.2f} mm into the floor", fontsize=7.5)
        ax.tick_params(labelsize=7)
        fig.tight_layout()
        os.makedirs(out, exist_ok=True)
        fig.savefig(os.path.join(out, f"section-{name}.png"))
        plt.close(fig)

    results["overlap_volume_mm3"] = float(cprops["volume"])
    results["wedge_beyond_floor_mm3"] = float(wedge_vol)
    results["floor_band_mm3"] = float(band_vol)
    results["head_placed_into_floor_mm"] = float(seat_depth)
    results["sloped_wall_reaches_head_radius_at_mm_from_floor"] = reach
    results["screw_axis_origin_world_mm"] = [float(x) for x in origin]
    results["screw_axis_direction_world"] = [float(x) for x in z]
    results["section_plane_normal_world"] = [float(x) for x in n]
    with open(os.path.join(out, "measurements.json"), "w") as f:
        json.dump(results, f, indent=1)
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
