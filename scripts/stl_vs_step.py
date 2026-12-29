"""Compares printable STL files with the parts of a STEP assembly from the same commit.

Usage (with the geometry worker's venv):
  compair-geom extract ASSEMBLY.step XDIR --no-meshes
  workers/geometry/.venv/bin/python scripts/stl_vs_step.py XDIR STL [STL ...] [--json OUT]
  ... --pair "file.stl=STEP part name"   to force a pairing

For each STL: volume, area and principal moments of the mesh, the closest STEP part by
those descriptors, then a rigid alignment (principal axes, all proper sign flips and, for
near-equal moments, axis swaps, followed by ICP) and the surface deviation both ways:
STL points to the STEP part's surface and STEP surface points to the STL. Distances are
nearest-sample distances on dense samples, so they overestimate by at most about the
sample spacing (reported). Regions that deviate are listed as clusters with their centre
in the STEP part's own frame.
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import sys

import numpy as np


def read_stl(path):
    data = open(path, "rb").read()
    if len(data) >= 84:
        n = struct.unpack("<I", data[80:84])[0]
        if 84 + 50 * n == len(data):
            rec = np.frombuffer(data[84:], dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]))
            return rec["v"].astype(np.float64)
    tris, cur = [], []
    for line in data.decode("ascii", "replace").splitlines():
        s = line.split()
        if s[:1] == ["vertex"]:
            cur.append([float(x) for x in s[1:4]])
            if len(cur) == 3:
                tris.append(cur)
                cur = []
    return np.array(tris, dtype=np.float64)


def mesh_props(tri):
    """Volume, area, centroid, inertia about centroid (unit density) of a closed mesh."""
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    cr = np.cross(b, c)
    v6 = np.einsum("ij,ij->i", a, cr)
    vol = v6.sum() / 6.0
    area = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1).sum()
    cen = (v6[:, None] * (a + b + c)).sum(0) / (24.0 * vol)
    # second moments of tetrahedra (origin, a, b, c)
    s = np.zeros((3, 3))
    for i in range(3):
        for j in range(3):
            s[i, j] = (v6 / 120.0 * (2 * (a[:, i] * a[:, j] + b[:, i] * b[:, j] + c[:, i] * c[:, j])
                                     + a[:, i] * b[:, j] + a[:, j] * b[:, i] + a[:, i] * c[:, j]
                                     + a[:, j] * c[:, i] + b[:, i] * c[:, j] + b[:, j] * c[:, i])).sum()
    s -= vol * np.outer(cen, cen)
    inertia = np.trace(s) * np.eye(3) - s
    w, v = np.linalg.eigh(inertia)
    return {"volume": vol, "area": area, "centroid": cen, "moments": w, "axes": v}


def sample_tris(tri, n, seed=3):
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    ar = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
    rng = np.random.default_rng(seed)
    idx = rng.choice(len(tri), size=n, p=ar / ar.sum())
    r1 = np.sqrt(rng.random(n))[:, None]
    r2 = rng.random(n)[:, None]
    return (1 - r1) * a[idx] + r1 * (1 - r2) * b[idx] + r1 * r2 * c[idx]


def nearest(q, ref, chunk=256):
    """Nearest distance and index from each q to ref (brute force, chunked)."""
    ref32 = ref.astype(np.float32)
    rn = (ref32 ** 2).sum(1)
    d = np.empty(len(q))
    k = np.empty(len(q), dtype=np.int64)
    for s in range(0, len(q), chunk):
        qq = q[s:s + chunk].astype(np.float32)
        dd = (qq ** 2).sum(1)[:, None] + rn[None, :] - 2 * qq @ ref32.T
        j = dd.argmin(1)
        k[s:s + chunk] = j
        d[s:s + chunk] = np.linalg.norm(q[s:s + chunk] - ref[j], axis=1)
    return d, k


def kabsch(p, q):
    pc, qc = p.mean(0), q.mean(0)
    h = (p - pc).T @ (q - qc)
    u, _, vt = np.linalg.svd(h)
    dd = np.sign(np.linalg.det(vt.T @ u.T))
    r = vt.T @ np.diag([1, 1, dd]) @ u.T
    return r, qc - r @ pc


def candidate_rotations(ax_stl, ax_step, moments):
    """Rotations R with R @ stl_axes ~ step_axes, proper only."""
    out = []
    perms = [(0, 1, 2)]
    m = moments
    tie = lambda i, j: abs(m[i] - m[j]) <= 0.05 * max(m[i], m[j])
    if tie(0, 1):
        perms.append((1, 0, 2))
    if tie(1, 2):
        perms.append((0, 2, 1))
    if tie(0, 1) and tie(1, 2):
        perms += [(1, 2, 0), (2, 0, 1), (2, 1, 0)]
    for p in perms:
        a = ax_stl[:, list(p)]
        for sx in (1, -1):
            for sy in (1, -1):
                for sz in (1, -1):
                    s = np.diag([sx, sy, sz])
                    r = ax_step @ s @ a.T
                    if np.linalg.det(r) > 0:
                        out.append(r)
    return out


def align(stl_pts, step_pts, ps, pp):
    """Coarse ICP from every principal-axis candidate on small subsets, then refine the best."""
    rng = np.random.default_rng(5)
    cs = stl_pts[rng.choice(len(stl_pts), min(800, len(stl_pts)), replace=False)]
    cp = step_pts[rng.choice(len(step_pts), min(8000, len(step_pts)), replace=False)]

    def icp(src, dst, r, t, iters):
        for _ in range(iters):
            moved = src @ r.T + t
            d, k = nearest(moved, dst)
            keep = d <= np.quantile(d, 0.9)
            r1, t1 = kabsch(moved[keep], dst[k[keep]])
            r, t = r1 @ r, r1 @ t + t1
        d, _ = nearest(src @ r.T + t, dst)
        return float(np.median(d)), r, t

    starts = []
    for r0 in candidate_rotations(ps["axes"], pp["axes"], pp["moments"]):
        starts.append(icp(cs, cp, r0, pp["centroid"] - r0 @ ps["centroid"], 8))
    starts.sort(key=lambda x: x[0])
    fs = stl_pts[rng.choice(len(stl_pts), min(3000, len(stl_pts)), replace=False)]
    best = min((icp(fs, step_pts, r, t, 15) for _, r, t in starts[:2]), key=lambda x: x[0])
    return best[1], best[2]


def point_tri_dist(p, tri, chunk=64):
    """Exact distance from points p (N,3) to the closest of triangles tri (M,3,3)."""
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    ab, ac = b - a, c - a
    n = np.cross(ab, ac)
    nn = (n ** 2).sum(1)
    out = np.empty(len(p))
    for s in range(0, len(p), chunk):
        q = p[s:s + chunk, None, :]
        ap = q - a
        # projection onto plane, barycentric test
        dist_plane = np.einsum("pmk,mk->pm", ap, n) / np.sqrt(np.maximum(nn, 1e-30))
        proj = q - dist_plane[..., None] * (n / np.sqrt(np.maximum(nn, 1e-30))[:, None])
        v2 = proj - a
        d00, d01, d11 = (ab * ab).sum(1), (ab * ac).sum(1), (ac * ac).sum(1)
        d20, d21 = np.einsum("pmk,mk->pm", v2, ab), np.einsum("pmk,mk->pm", v2, ac)
        den = np.maximum(d00 * d11 - d01 * d01, 1e-30)
        v = (d11 * d20 - d01 * d21) / den
        w = (d00 * d21 - d01 * d20) / den
        inside = (v >= 0) & (w >= 0) & (v + w <= 1)
        best = np.where(inside, np.abs(dist_plane), np.inf)
        for e0, e1 in ((a, b), (b, c), (c, a)):
            e = e1 - e0
            t = np.clip(np.einsum("pmk,mk->pm", q - e0, e) / np.maximum((e * e).sum(1), 1e-30), 0, 1)
            d = np.linalg.norm(q - (e0 + t[..., None] * e), axis=2)
            best = np.minimum(best, d)
        out[s:s + chunk] = best.min(1)
    return out


def clusters(points, dist, thresh, radius=1.5, top=6):
    """Greedy grouping of deviating points; returns centre, count, max deviation."""
    idx = np.where(np.nan_to_num(dist) > thresh)[0]
    idx = idx[np.argsort(-dist[idx])]
    used = np.zeros(len(points), bool)
    out = []
    for i in idx:
        if used[i]:
            continue
        near = idx[np.linalg.norm(points[idx] - points[i], axis=1) < radius * 3]
        near = near[~used[near]]
        used[near] = True
        lo, hi = points[near].min(0), points[near].max(0)
        out.append({"centre": points[near].mean(0).round(2).tolist(), "points": int(len(near)),
                    "max_dev": round(float(dist[near].max()), 3), "extent": (hi - lo).round(2).tolist()})
        if len(out) >= top:
            break
    return out


def step_part(xdir, geom):
    from OCP.TopoDS import TopoDS_Shape

    from compair_geom.extract import load_brep
    from compair_geom.mesh import triangulate

    shape: TopoDS_Shape = load_brep(os.path.join(xdir, "geom", f"{geom}.brep"))
    v, t, _ = triangulate(shape, deflection=0.01)
    return v[t]


def describe(p):
    return np.array([p["volume"], p["area"], *p["moments"]])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("xdir")
    ap.add_argument("stls", nargs="+")
    ap.add_argument("--pair", action="append", default=[])
    ap.add_argument("--json")
    ap.add_argument("--samples", type=int, default=60000)
    ap.add_argument("--thresh", type=float, default=0.15)
    a = ap.parse_args()
    doc = json.load(open(os.path.join(a.xdir, "extraction.json")))
    parts = {}
    for d in doc["definitions"]:
        if d["kind"] == "part" and d.get("props") and d["props"]["volume"] > 1e-6:
            parts.setdefault(d["geometry"], {"names": [], "props": d["props"]})["names"].append(d["name"])
    forced = dict(p.split("=", 1) for p in a.pair)
    results = []
    for path in a.stls:
        base = os.path.basename(path)
        tri = read_stl(path)
        ps = mesh_props(tri)
        ds = describe({"volume": ps["volume"], "area": ps["area"], "moments": ps["moments"]})
        scored = []
        for g, info in parts.items():
            pr = info["props"]
            dp = describe({"volume": pr["volume"], "area": pr["area"], "moments": pr["principal_moments"]})
            err = np.abs(np.log(np.maximum(ds, 1e-9) / np.maximum(dp, 1e-9)))
            scored.append((float(err.max()), g))
        scored.sort()
        if base in forced:
            g = next(g for g, i in parts.items() if forced[base] in i["names"])
        else:
            g = scored[0][1]
        info = parts[g]
        pr = info["props"]
        step_tri = step_part(a.xdir, g)
        pp = mesh_props(step_tri)
        pp_exact = {"centroid": np.array(pr["centroid"]), "axes": np.array(pr["principal_axes"]).T,
                    "moments": np.array(pr["principal_moments"])}
        step_pts = np.vstack([step_tri.reshape(-1, 3), sample_tris(step_tri, a.samples)])
        stl_pts = np.vstack([tri.reshape(-1, 3), sample_tris(tri, a.samples)])
        r, t = align(stl_pts, step_pts, ps, pp_exact)
        moved_stl = stl_pts @ r.T + t
        d_fwd, _ = nearest(moved_stl, step_pts)
        d_rev, _ = nearest(step_pts, moved_stl)
        # exact distances for the points the sampled estimate flags
        stl_tri_moved = tri @ r.T + t
        for d_est, pts, tris in ((d_fwd, moved_stl, step_tri), (d_rev, step_pts, stl_tri_moved)):
            f = np.where(d_est > a.thresh)[0]
            if len(f) > 4000:  # a misregistered or very different pair: keep the run bounded
                keep = np.zeros(len(d_est), bool)
                keep[np.random.default_rng(9).choice(f, 4000, replace=False)] = True
                d_est[f[~keep[f]]] = np.nan
                f = np.where(keep)[0]
            if len(f):
                d_est[f] = point_tri_dist(pts[f], tris)
        spacing = float(np.sqrt(pr["area"] / a.samples))
        res = {
            "stl": base, "step_part": info["names"], "geometry": g,
            "descriptor_rank": [{"names": parts[x]["names"], "max_log_err": round(e, 4)} for e, x in scored[:3]],
            "volume_stl": round(ps["volume"], 2), "volume_step": round(pr["volume"], 2),
            "volume_rel": round(ps["volume"] / pr["volume"] - 1, 5),
            "area_rel": round(ps["area"] / pr["area"] - 1, 5),
            "sample_spacing_mm": round(spacing, 3),
        "note": "distances above thresh are exact point-to-triangle distances to the fine STEP tessellation (0.01 mm) or the STL",
            "stl_to_step": {"p50": round(float(np.nanmedian(d_fwd)), 4), "p99": round(float(np.nanquantile(d_fwd, 0.99)), 4),
                            "max": round(float(np.nanmax(d_fwd)), 3)},
            "step_to_stl": {"p50": round(float(np.nanmedian(d_rev)), 4), "p99": round(float(np.nanquantile(d_rev, 0.99)), 4),
                            "max": round(float(np.nanmax(d_rev)), 3)},
            "stl_regions_off_step": clusters(moved_stl, d_fwd, a.thresh),
            "step_regions_off_stl": clusters(step_pts, d_rev, a.thresh),
            "transform_stl_to_step": np.vstack([np.hstack([r, t[:, None]]), [0, 0, 0, 1]]).round(5).tolist(),
        }
        results.append(res)
        print(f"{base:55s} -> {info['names'][0][:40]:40s} vol {res['volume_rel']:+.4f} area {res['area_rel']:+.4f} "
              f"fwd max {res['stl_to_step']['max']:.3f} rev max {res['step_to_stl']['max']:.3f}", flush=True)
    if a.json:
        json.dump(results, open(a.json, "w"), indent=1)


if __name__ == "__main__":
    sys.exit(main())
