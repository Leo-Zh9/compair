"""Surface-over-surface verification of an STL mesh against an exact STEP B-rep.

Uses only NumPy and OpenCASCADE (OCP) — no scipy, trimesh, or open3d.
Constants live here so print-match versioning stays independent of limits.py.
"""

from __future__ import annotations

import itertools
import math
import os
import struct
import time

import numpy as np

PRINT_MATCH_ALGO = "1"
PRINT_TOL_MM = 0.15
PRINT_NOT_PROVEN_MAX_MM = 0.25
PRINT_VERTEX_TOL_MM = 0.05
PRINT_COARSE_SAG_CAP_MM = 2.0
PRINT_MAX_TRIANGLES = 4_000_000
PRINT_STL_SAMPLES = 400
PRINT_STEP_SAMPLES = 400
PRINT_VERTEX_SAMPLES = 120
PRINT_MAX_QUERIES = 2000
PRINT_BUDGET_S = 10.0
PRINT_COARSE_SAMPLES = 64
PRINT_ICP_SAMPLES = 160
PRINT_ICP_KEEP = 0.9
PRINT_ICP_ITERS = 8
PRINT_AXIS_TIE_REL = 0.05
PRINT_NORMAL_ANGLE_COS = math.cos(math.radians(45.0))
PRINT_STEP_MESH_LIN_DEFLECTION = 0.05
PRINT_STEP_MESH_ANG_DEFLECTION = 0.25

_BIN_STL_DTYPE = np.dtype([
    ("normal", "<f4", (3,)),
    ("v", "<f4", (3, 3)),
    ("attr", "<u2"),
])


class _Budget:
    """Per-pair exact distance query and wall-clock budget."""

    def __init__(self, max_queries: int = PRINT_MAX_QUERIES, budget_s: float = PRINT_BUDGET_S):
        self.queries = max_queries
        self.deadline = time.monotonic() + budget_s

    def spent(self) -> bool:
        return self.queries <= 0 or time.monotonic() >= self.deadline


def _mix64(h: np.ndarray, x: np.ndarray) -> np.ndarray:
    x = np.bitwise_xor(h, x) * np.uint64(0x9E3779B97F4A7C15)
    return np.bitwise_xor(x, x >> np.uint64(30))


def _edge_mix64(a: np.ndarray, b: np.ndarray, seed: int) -> np.ndarray:
    x = _mix64(np.full_like(a, seed, dtype=np.uint64), a)
    x = _mix64(x, b) * np.uint64(0xBF58476D1CE4E5B9)
    x = np.bitwise_xor(x, x >> np.uint64(27))
    x = x * np.uint64(0x94D049BB133111EB)
    return np.bitwise_xor(x, x >> np.uint64(31))


def _vertex_hashes(verts: np.ndarray, seed: int) -> np.ndarray:
    """Vectorized quantized vertex hash matching services/api/internal/stl/stl.go."""
    max_abs = float(np.max(np.abs(verts))) if len(verts) else 0.0
    use_quant = max_abs <= 1e10
    with np.errstate(over="ignore"):
        h = np.full(verts.shape[:-1], seed, dtype=np.uint64)
        for c in range(3):
            coord = verts[..., c] + 0.0  # normalize -0.0 to +0.0
            if use_quant:
                u = np.rint(coord * 1e6).astype(np.int64).view(np.uint64)
            else:
                u = coord.astype(np.float64).view(np.uint64)
            h = _mix64(h, u)
    return h


def is_closed_mesh(tris: np.ndarray) -> bool:
    """Return True if every quantized directed edge is balanced, all floats are finite,
    and area and |signed volume| are positive."""
    if tris.ndim != 3 or tris.shape[0] == 0 or tris.shape[1:] != (3, 3):
        return False
    if not np.all(np.isfinite(tris)):
        return False
    origin = tris[0, 0]
    rel = tris - origin
    e1 = rel[:, 1] - rel[:, 0]
    e2 = rel[:, 2] - rel[:, 0]
    area = 0.5 * float(np.linalg.norm(np.cross(e1, e2), axis=1).sum())
    if not math.isfinite(area) or area <= 0.0:
        return False
    vol = abs(float(np.einsum("ij,ij->i", rel[:, 0], np.cross(rel[:, 1], rel[:, 2])).sum())) / 6.0
    if not math.isfinite(vol) or vol <= 0.0:
        return False

    h1 = _vertex_hashes(tris, 7)
    h2 = _vertex_hashes(tris, 11)
    s1 = np.uint64(0)
    s2 = np.uint64(0)
    with np.errstate(over="ignore"):
        for i in range(3):
            j = (i + 1) % 3
            a1, b1 = h1[:, i], h1[:, j]
            pos1 = a1 < b1
            neg1 = a1 > b1
            if np.any(pos1):
                s1 = s1 + np.sum(_edge_mix64(a1[pos1], b1[pos1], 13), dtype=np.uint64)
            if np.any(neg1):
                s1 = s1 - np.sum(_edge_mix64(b1[neg1], a1[neg1], 13), dtype=np.uint64)

            a2, b2 = h2[:, i], h2[:, j]
            pos2 = a2 < b2
            neg2 = a2 > b2
            if np.any(pos2):
                s2 = s2 + np.sum(_edge_mix64(a2[pos2], b2[pos2], 29), dtype=np.uint64)
            if np.any(neg2):
                s2 = s2 - np.sum(_edge_mix64(b2[neg2], a2[neg2], 29), dtype=np.uint64)
    return int(s1) == 0 and int(s2) == 0


def _parse_ascii_stream(stream, max_triangles: int = PRINT_MAX_TRIANGLES) -> tuple[np.ndarray | None, str]:
    saw_solid = False
    verts: list[tuple[float, float, float]] = []
    for raw_line in stream:
        if not saw_solid:
            stripped = raw_line.lstrip()
            if not stripped:
                continue
            if not stripped.startswith(b"solid"):
                return None, "gaps"
            saw_solid = True
            continue
        parts = raw_line.split()
        if len(parts) == 4 and parts[0] == b"vertex":
            try:
                x, y, z = float(parts[1]), float(parts[2]), float(parts[3])
            except ValueError:
                return None, "gaps"
            if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
                return None, "gaps"
            verts.append((x, y, z))
            if len(verts) > max_triangles * 3:
                return None, "too large"
    if not saw_solid or len(verts) < 3 or len(verts) % 3 != 0:
        return None, "gaps"
    tris = np.array(verts, dtype=np.float64).reshape(-1, 3, 3)
    return tris, ""


def parse_stl_bytes(data: bytes, max_triangles: int = PRINT_MAX_TRIANGLES) -> tuple[np.ndarray | None, str]:
    """Parse a binary or ASCII STL payload into an (N, 3, 3) float64 triangle array.
    Returns (tris, "") on success or (None, reason) when invalid/too large."""
    if len(data) >= 84:
        n = struct.unpack_from("<I", data, 80)[0]
        if len(data) == 84 + n * 50:
            if n == 0:
                return None, "gaps"
            if n > max_triangles:
                return None, "too large"
            arr = np.frombuffer(data, dtype=_BIN_STL_DTYPE, count=n, offset=84)
            tris = arr["v"].astype(np.float64, copy=True)
            if not np.all(np.isfinite(tris)):
                return None, "gaps"
            return tris, ""
    return _parse_ascii_stream(data.splitlines(), max_triangles=max_triangles)


def parse_stl(path: str, max_triangles: int = PRINT_MAX_TRIANGLES) -> tuple[np.ndarray | None, str]:
    """Inspect binary header before loading payload and stream ASCII STLs line-by-line."""
    try:
        with open(path, "rb") as f:
            size = os.fstat(f.fileno()).st_size
            if size >= 84:
                hdr = f.read(84)
                n = struct.unpack_from("<I", hdr, 80)[0]
                if size == 84 + n * 50:
                    if n == 0:
                        return None, "gaps"
                    if n > max_triangles:
                        return None, "too large"
                    body = f.read()
                    if len(body) != n * 50:
                        return None, "gaps"
                    arr = np.frombuffer(body, dtype=_BIN_STL_DTYPE, count=n)
                    tris = arr["v"].astype(np.float64, copy=True)
                    if not np.all(np.isfinite(tris)):
                        return None, "gaps"
                    return tris, ""
                f.seek(0)
            return _parse_ascii_stream(f, max_triangles=max_triangles)
    except OSError:
        return None, "unreadable"


def _triangle_normals(tris: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return unit normals (N, 3) and areas (N,) for triangles."""
    e1 = tris[:, 1] - tris[:, 0]
    e2 = tris[:, 2] - tris[:, 0]
    cr = np.cross(e1, e2)
    lens = np.linalg.norm(cr, axis=1)
    areas = 0.5 * lens
    normals = np.zeros_like(cr)
    nz = lens > 1e-18
    normals[nz] = cr[nz] / lens[nz, None]
    return normals, areas


def _mesh_moments(tris: np.ndarray) -> dict:
    """Area-weighted centroid, principal axes/moments, normalized 3rd moments (cubic
    cubature over triangles), and dominant planar normal clusters."""
    origin = tris[0, 0]
    rel = tris - origin
    normals, areas = _triangle_normals(rel)
    total_area = float(areas.sum())
    if total_area <= 0.0:
        return {
            "centroid": origin.copy(),
            "evals": np.zeros(3),
            "axes": np.eye(3),
            "m3": np.zeros(3),
            "plane_normals": np.empty((0, 3)),
        }
    centroids = rel.mean(axis=1)
    c_rel = (centroids * areas[:, None]).sum(axis=0) / total_area
    p0 = rel[:, 0] - c_rel
    p1 = rel[:, 1] - c_rel
    p2 = rel[:, 2] - c_rel
    s = p0 + p1 + p2
    # Exact area-weighted second moment integral over triangles: (A/12)(s s^T + sum p_i p_i^T)
    w = areas / (12.0 * total_area)
    cov = (
        np.einsum("n,ni,nj->ij", w, s, s)
        + np.einsum("n,ni,nj->ij", w, p0, p0)
        + np.einsum("n,ni,nj->ij", w, p1, p1)
        + np.einsum("n,ni,nj->ij", w, p2, p2)
    )
    evals, evecs = np.linalg.eigh(cov)
    if np.linalg.det(evecs) < 0:
        evecs[:, 2] *= -1.0

    # Cubic cubature (Dunavant 4-point rule, exact up to degree 3) in principal frame.
    u0 = p0 @ evecs
    u1 = p1 @ evecs
    u2 = p2 @ evecs
    scale = math.sqrt(max(float(evals.sum()), 1e-24))
    q_pts = [
        (-27.0 / 48.0, (u0 + u1 + u2) / 3.0),
        (25.0 / 48.0, 0.6 * u0 + 0.2 * u1 + 0.2 * u2),
        (25.0 / 48.0, 0.2 * u0 + 0.6 * u1 + 0.2 * u2),
        (25.0 / 48.0, 0.2 * u0 + 0.2 * u1 + 0.6 * u2),
    ]
    m3 = np.zeros(3)
    for qw, qp in q_pts:
        m3 += qw * np.einsum("n,nk->k", areas, qp ** 3)
    m3 /= total_area * (scale ** 3)

    # Cluster dominant unit normals for flat/degenerate parts.
    plane_normals = _dominant_normals(normals, areas)
    return {
        "centroid": origin + c_rel,
        "evals": evals,
        "axes": evecs,
        "m3": m3,
        "plane_normals": plane_normals,
    }


def _dominant_normals(normals: np.ndarray, areas: np.ndarray, max_dirs: int = 6) -> np.ndarray:
    valid = (areas > 0.0) & (np.linalg.norm(normals, axis=1) > 0.5)
    if not np.any(valid):
        return np.empty((0, 3))
    ns = normals[valid]
    ws = areas[valid]
    # Bin unit normals onto ~2 degree grid to cluster coplanar triangles cheaply.
    keys = np.rint(ns * 28.0).astype(np.int64)
    buckets: dict[tuple[int, int, int], list] = {}
    order = np.argsort(-ws)
    for idx in order[: min(len(order), 20000)]:
        k = (int(keys[idx, 0]), int(keys[idx, 1]), int(keys[idx, 2]))
        if k in buckets:
            buckets[k][0] += float(ws[idx])
            buckets[k][1] += ws[idx] * ns[idx]
        else:
            buckets[k] = [float(ws[idx]), ws[idx] * ns[idx].copy()]
    ranked = sorted(buckets.values(), key=lambda item: -item[0])
    chosen: list[np.ndarray] = []
    for _, vec in ranked:
        nrm = float(np.linalg.norm(vec))
        if nrm <= 1e-12:
            continue
        u = vec / nrm
        if all(abs(float(np.dot(u, c))) < 0.995 for c in chosen):
            chosen.append(u)
            if len(chosen) >= max_dirs:
                break
    return np.array(chosen, dtype=np.float64).reshape(-1, 3)


def _octahedral_rotations() -> list[np.ndarray]:
    """All 24 proper signed permutation matrices (cube symmetry group)."""
    rots = []
    for perm in itertools.permutations(range(3)):
        for signs in itertools.product((-1.0, 1.0), repeat=3):
            m = np.zeros((3, 3))
            for col, (row, s) in enumerate(zip(perm, signs)):
                m[row, col] = s
            if np.linalg.det(m) > 0:
                rots.append(m)
    return rots


def _axis_rotation(axis: np.ndarray, angle: float) -> np.ndarray:
    u = axis / np.linalg.norm(axis)
    c, s = math.cos(angle), math.sin(angle)
    x, y, z = u
    k = np.array([[0.0, -z, y], [z, 0.0, -x], [-y, x, 0.0]])
    return np.eye(3) + s * k + (1.0 - c) * (k @ k)


def _basis_from_pair(u: np.ndarray, v: np.ndarray, handedness: float = 1.0) -> np.ndarray | None:
    nu = float(np.linalg.norm(u))
    if nu < 1e-12:
        return None
    x = u / nu
    z = np.cross(x, v)
    nz = float(np.linalg.norm(z))
    if nz < 1e-3:
        return None
    z /= nz
    y = np.cross(z, x)
    b = np.column_stack([x, y, z])
    if handedness < 0:
        b[:, 2] *= -1.0
    return b


def _make_trsf(r: np.ndarray, c_dst: np.ndarray, c_src: np.ndarray) -> np.ndarray:
    m = np.eye(4)
    m[:3, :3] = r
    m[:3, 3] = c_dst - r @ c_src
    return m


def _dedup_transforms(cands: list[np.ndarray]) -> list[np.ndarray]:
    unique: list[np.ndarray] = []
    for m in cands:
        if all(
            float(np.linalg.norm(m[:3, :3] - u[:3, :3])) > 1e-3
            or float(np.linalg.norm(m[:3, 3] - u[:3, 3])) > 1e-2
            for u in unique
        ):
            unique.append(m)
    return unique


def _axis_tied(a: float, b: float) -> bool:
    hi = max(abs(a), abs(b))
    return hi <= 1e-12 or abs(a - b) / hi <= PRINT_AXIS_TIE_REL


def _generate_primary_candidates(step_m: dict, stl_m: dict, proper: bool) -> list[np.ndarray]:
    """Fast primary pose candidates: identity (when proper) + 4 principal-axis alignments."""
    r_s, c_s, m3_s = step_m["axes"], step_m["centroid"], step_m["m3"]
    r_m, c_m, m3_m = stl_m["axes"], stl_m["centroid"], stl_m["m3"]
    det_want = 1.0 if proper else -1.0
    cands: list[np.ndarray] = []
    if proper:
        cands.append(np.eye(4))
    signs = [s for s in itertools.product((-1.0, 1.0), repeat=3) if s[0] * s[1] * s[2] == det_want]
    signs.sort(key=lambda s: -float(np.sum(m3_s * np.array(s) * m3_m)))
    for s in signs:
        r = r_s @ np.diag(s) @ r_m.T
        cands.append(_make_trsf(r, c_s, c_m))
    return _dedup_transforms(cands)


def _generate_candidates(step_m: dict, stl_m: dict, proper: bool) -> list[np.ndarray]:
    """Generate full rigid pose candidates mapping STL points into STEP space.
    proper=True returns det=+1 rotations only; proper=False returns det=-1 mirrors only."""
    r_s, c_s, ev_s = step_m["axes"], step_m["centroid"], step_m["evals"]
    r_m, c_m, ev_m = stl_m["axes"], stl_m["centroid"], stl_m["evals"]
    det_want = 1.0 if proper else -1.0

    cands = _generate_primary_candidates(step_m, stl_m, proper=proper)
    signs = [s for s in itertools.product((-1.0, 1.0), repeat=3) if s[0] * s[1] * s[2] == det_want]

    # Axis ties: sweep rotations when two principal moments are within 5%, or use the
    # octahedral group when all three are tied.
    tied01 = _axis_tied(ev_s[0], ev_s[1]) or _axis_tied(ev_m[0], ev_m[1])
    tied12 = _axis_tied(ev_s[1], ev_s[2]) or _axis_tied(ev_m[1], ev_m[2])
    if tied01 and tied12:
        for oct_r in _octahedral_rotations():
            s_mat = np.eye(3) if proper else np.diag([-1.0, 1.0, 1.0])
            r = r_s @ oct_r @ s_mat @ r_m.T
            cands.append(_make_trsf(r, c_s, c_m))
    elif tied01 or tied12:
        unique_idx = 2 if tied01 else 0
        axis = r_s[:, unique_idx]
        # Rotating 180 deg around unique_idx flips the other two axes, so only 2 base signs
        # (unique_idx = +1 and -1) are needed to cover all 4 without duplicate sweeps.
        kept_signs = []
        seen_u = set()
        for s in signs:
            if s[unique_idx] not in seen_u:
                seen_u.add(s[unique_idx])
                kept_signs.append(s)
        base_rs = [r_s @ np.diag(s) @ r_m.T for s in kept_signs]
        for deg in range(15, 360, 15):
            rot = _axis_rotation(axis, math.radians(deg))
            for br in base_rs:
                cands.append(_make_trsf(rot @ br, c_s, c_m))

    # Clustered planar normal pairs help flat/degenerate parts where principal axes are unstable.
    # Limit to top 3 directions when an axial sweep already covers rotational ties.
    if tied01 or tied12 or min(float(ev_s[0]), float(ev_m[0])) <= 1e-3 * max(float(ev_s[2]), float(ev_m[2]), 1e-12):
        max_n = 3 if (tied01 or tied12) else 6
        ns_s = step_m["plane_normals"][:max_n]
        ns_m = stl_m["plane_normals"][:max_n]
        if len(ns_s) >= 2 and len(ns_m) >= 2:
            bm = _basis_from_pair(ns_m[0], ns_m[1], 1.0)
            if bm is not None:
                for i in range(len(ns_s)):
                    for j in range(len(ns_s)):
                        if i == j:
                            continue
                        for s1 in (1.0, -1.0):
                            for s2 in (1.0, -1.0):
                                bs = _basis_from_pair(s1 * ns_s[i], s2 * ns_s[j], det_want)
                                if bs is not None:
                                    cands.append(_make_trsf(bs @ bm.T, c_s, c_m))

    return _dedup_transforms(cands)


def _point_to_triangles(p: np.ndarray, a: np.ndarray, b: np.ndarray, c: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Exact Ericson point-to-triangle squared distance and closest points for point p
    against arrays of triangle vertices (a, b, c) of shape (T, 3)."""
    ab = b - a
    ac = c - a
    ap = p - a

    d1 = np.einsum("ij,ij->i", ab, ap)
    d2 = np.einsum("ij,ij->i", ac, ap)

    bp = p - b
    d3 = np.einsum("ij,ij->i", ab, bp)
    d4 = np.einsum("ij,ij->i", ac, bp)

    cp = p - c
    d5 = np.einsum("ij,ij->i", ab, cp)
    d6 = np.einsum("ij,ij->i", ac, cp)

    vc = d1 * d4 - d3 * d2
    vb = d5 * d2 - d1 * d6
    va = d3 * d6 - d5 * d4

    closest = np.empty_like(a)
    done = np.zeros(len(a), dtype=bool)

    m = (d1 <= 0.0) & (d2 <= 0.0)
    closest[m] = a[m]
    done |= m

    m = (~done) & (d3 >= 0.0) & (d4 <= d3)
    closest[m] = b[m]
    done |= m

    m = (~done) & (vc <= 0.0) & (d1 >= 0.0) & (d3 <= 0.0)
    if np.any(m):
        denom = d1[m] - d3[m]
        v = np.where(np.abs(denom) > 1e-24, d1[m] / np.where(np.abs(denom) > 1e-24, denom, 1.0), 0.0)
        closest[m] = a[m] + v[:, None] * ab[m]
        done |= m

    m = (~done) & (d6 >= 0.0) & (d5 <= d6)
    closest[m] = c[m]
    done |= m

    m = (~done) & (vb <= 0.0) & (d2 >= 0.0) & (d6 <= 0.0)
    if np.any(m):
        denom = d2[m] - d6[m]
        w = np.where(np.abs(denom) > 1e-24, d2[m] / np.where(np.abs(denom) > 1e-24, denom, 1.0), 0.0)
        closest[m] = a[m] + w[:, None] * ac[m]
        done |= m

    m = (~done) & (va <= 0.0) & ((d4 - d3) >= 0.0) & ((d5 - d6) >= 0.0)
    if np.any(m):
        num = d4[m] - d3[m]
        denom = num + (d5[m] - d6[m])
        w = np.where(np.abs(denom) > 1e-24, num / np.where(np.abs(denom) > 1e-24, denom, 1.0), 0.0)
        closest[m] = b[m] + w[:, None] * (c[m] - b[m])
        done |= m

    m = ~done
    if np.any(m):
        denom = va[m] + vb[m] + vc[m]
        safe = np.where(np.abs(denom) > 1e-24, denom, 1.0)
        v = np.where(np.abs(denom) > 1e-24, vb[m] / safe, 0.0)
        w = np.where(np.abs(denom) > 1e-24, vc[m] / safe, 0.0)
        closest[m] = a[m] + v[:, None] * ab[m] + w[:, None] * ac[m]

    diff = closest - p
    return np.einsum("ij,ij->i", diff, diff), closest


class _TriIndex:
    """Exact point-to-triangle distance index using vectorized AABB bounds and an
    optional uniform-grid cell layer for larger meshes."""

    def __init__(self, tris: np.ndarray):
        self.tris = tris
        self.a = tris[:, 0]
        self.b = tris[:, 1]
        self.c = tris[:, 2]
        self.lo = tris.min(axis=1)
        self.hi = tris.max(axis=1)
        self.normals, _ = _triangle_normals(tris)
        e01 = np.linalg.norm(tris[:, 1] - tris[:, 0], axis=1)
        e12 = np.linalg.norm(tris[:, 2] - tris[:, 1], axis=1)
        e20 = np.linalg.norm(tris[:, 0] - tris[:, 2], axis=1)
        self.max_edge = np.maximum(np.maximum(e01, e12), e20)
        self.cell_idx: list[np.ndarray] | None = None
        if len(tris) > 2048:
            self._build_grid()

    def _build_grid(self) -> None:
        cent = self.tris.mean(axis=1)
        gmin = cent.min(axis=0)
        gmax = cent.max(axis=0)
        span = np.maximum(gmax - gmin, 1e-9)
        res = max(4, min(16, int(round((len(self.tris) / 64.0) ** (1.0 / 3.0)))))
        ijk = np.clip(((cent - gmin) / span * res).astype(np.int64), 0, res - 1)
        keys = (ijk[:, 0] * res + ijk[:, 1]) * res + ijk[:, 2]
        order = np.argsort(keys)
        sorted_keys = keys[order]
        starts = np.searchsorted(sorted_keys, np.unique(sorted_keys))
        ends = np.append(starts[1:], len(order))
        cells = []
        cell_los = []
        cell_his = []
        for s, e in zip(starts, ends):
            idx = order[s:e]
            lo = self.lo[idx].min(axis=0)
            hi = self.hi[idx].max(axis=0)
            cells.append(idx)
            cell_los.append(lo)
            cell_his.append(hi)
        self.cell_idx = cells
        self.cell_lo = np.array(cell_los, dtype=np.float64)
        self.cell_hi = np.array(cell_his, dtype=np.float64)

    def _best_in(self, p: np.ndarray, idx: np.ndarray, best_d2: float, best_q: np.ndarray, best_ti: int):
        lo = self.lo[idx]
        hi = self.hi[idx]
        d = np.maximum(0.0, np.maximum(lo - p, p - hi))
        aabb_d2 = np.einsum("ij,ij->i", d, d)
        mask = aabb_d2 <= best_d2 + 1e-12
        if not np.any(mask):
            return best_d2, best_q, best_ti
        sub = idx[mask]
        d2, q = _point_to_triangles(p, self.a[sub], self.b[sub], self.c[sub])
        k = int(np.argmin(d2))
        if float(d2[k]) < best_d2:
            return float(d2[k]), q[k], int(sub[k])
        return best_d2, best_q, best_ti

    def closest_one(self, p: np.ndarray) -> tuple[float, np.ndarray, int]:
        best_d2 = float("inf")
        best_q = self.a[0]
        best_ti = 0
        if self.cell_idx is not None:
            d = np.maximum(0.0, np.maximum(self.cell_lo - p, p - self.cell_hi))
            cd2 = np.einsum("ij,ij->i", d, d)
            order = np.argsort(cd2)
            for ci in order:
                if float(cd2[ci]) > best_d2 + 1e-12:
                    break
                best_d2, best_q, best_ti = self._best_in(p, self.cell_idx[int(ci)], best_d2, best_q, best_ti)
            return math.sqrt(max(best_d2, 0.0)), best_q, best_ti

        d = np.maximum(0.0, np.maximum(self.lo - p, p - self.hi))
        aabb_d2 = np.einsum("ij,ij->i", d, d)
        # Seed upper bound with the closest AABBs first to prune the rest tightly.
        k_seed = min(32, len(aabb_d2))
        if len(aabb_d2) > k_seed:
            seed_idx = np.argpartition(aabb_d2, k_seed - 1)[:k_seed]
        else:
            seed_idx = np.arange(len(aabb_d2))
        sd2, sq = _point_to_triangles(p, self.a[seed_idx], self.b[seed_idx], self.c[seed_idx])
        k = int(np.argmin(sd2))
        best_d2 = float(sd2[k])
        best_q = sq[k]
        best_ti = int(seed_idx[k])

        if len(aabb_d2) > k_seed:
            mask = aabb_d2 <= best_d2 + 1e-12
            mask[seed_idx] = False
            if np.any(mask):
                rem = np.nonzero(mask)[0]
                rd2, rq = _point_to_triangles(p, self.a[rem], self.b[rem], self.c[rem])
                rk = int(np.argmin(rd2))
                if float(rd2[rk]) < best_d2:
                    best_d2 = float(rd2[rk])
                    best_q = rq[rk]
                    best_ti = int(rem[rk])
        return math.sqrt(max(best_d2, 0.0)), best_q, best_ti

    def query(self, points: np.ndarray, budget: _Budget | None = None) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
        n = len(points)
        dists = np.empty(n, dtype=np.float64)
        closest = np.empty((n, 3), dtype=np.float64)
        tri_ids = np.empty(n, dtype=np.int64)
        for i in range(n):
            if budget is not None and i % 32 == 0 and time.monotonic() >= budget.deadline:
                return None
            d, q, ti = self.closest_one(points[i])
            dists[i] = d
            closest[i] = q
            tri_ids[i] = ti
        return dists, closest, tri_ids


def _apply(m: np.ndarray, pts: np.ndarray) -> np.ndarray:
    return pts @ m[:3, :3].T + m[:3, 3]


def _kabsch_proper(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Optimal proper rigid transform (det=+1) mapping src onto dst."""
    cp = src.mean(axis=0)
    cq = dst.mean(axis=0)
    u, _, vt = np.linalg.svd((src - cp).T @ (dst - cq))
    d = 1.0 if np.linalg.det(vt.T @ u.T) >= 0.0 else -1.0
    r = vt.T @ np.diag([1.0, 1.0, d]) @ u.T
    m = np.eye(4)
    m[:3, :3] = r
    m[:3, 3] = cq - r @ cp
    return m


def _stratified_stl_points(tris: np.ndarray, cap: int, vertex_cap: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (vertices, centroids_and_interior, all_points) stratified across the STL.
    Prioritizes small-triangle vertices (holes, thin walls, fillets, bosses) for half of
    vertex_cap so small local edits on dense parts are not skipped by uniform stride."""
    n = len(tris)
    if n == 0:
        empty = np.empty((0, 3))
        return empty, empty, empty

    e01 = np.linalg.norm(tris[:, 1] - tris[:, 0], axis=1)
    e12 = np.linalg.norm(tris[:, 2] - tris[:, 1], axis=1)
    e20 = np.linalg.norm(tris[:, 0] - tris[:, 2], axis=1)
    tri_size = np.maximum(np.maximum(e01, e12), e20)

    def unique_verts(tri_subset: np.ndarray) -> np.ndarray:
        if len(tri_subset) == 0:
            return np.empty((0, 3))
        all_v = tri_subset.reshape(-1, 3)
        q = np.rint(all_v * 1e4).astype(np.int64)
        _, uniq_idx = np.unique(q, axis=0, return_index=True)
        return all_v[np.sort(uniq_idx)]

    # Half vertex budget from smallest triangles (high-curvature/small features), half uniform.
    small_cap = vertex_cap // 2
    order_small = np.argsort(tri_size)
    small_pool = unique_verts(tris[order_small[: min(n, max(small_cap * 3, 64))]])
    small_step = max(1, len(small_pool) // max(1, small_cap))
    v_small = small_pool[::small_step][:small_cap]

    unif_step = max(1, n // max(1, cap))
    unif_pool = unique_verts(tris[::unif_step])
    unif_cap = max(0, vertex_cap - len(v_small))
    u_step = max(1, len(unif_pool) // max(1, unif_cap))
    v_unif = unif_pool[::u_step][:unif_cap]

    if len(v_small) and len(v_unif):
        verts = unique_verts(np.vstack([v_small, v_unif]).reshape(-1, 1, 3))[:vertex_cap]
    elif len(v_small):
        verts = v_small
    else:
        verts = v_unif

    rest_cap = max(0, cap - len(verts))
    if rest_cap == 0:
        return verts, np.empty((0, 3)), verts

    c_cap = max(1, rest_cap // 2)
    i_cap = rest_cap - c_cap
    c_step = max(1, n // max(1, c_cap))
    centroids = tris[::c_step][:c_cap].mean(axis=1)

    if i_cap > 0:
        i_step = max(1, n // max(1, i_cap))
        i_tris = tris[::i_step][:i_cap]
        interiors = 0.5 * i_tris[:, 0] + 0.25 * i_tris[:, 1] + 0.25 * i_tris[:, 2]
        rest = np.vstack([centroids, interiors])
    else:
        rest = centroids
    all_pts = np.vstack([verts, rest]) if len(verts) else rest
    return verts, rest, all_pts


def _select_and_refine(
    cands: list[np.ndarray],
    step_idx: _TriIndex,
    stl_idx: _TriIndex,
    stl_coarse: np.ndarray,
    step_coarse: np.ndarray,
    stl_icp: np.ndarray,
    step_icp: np.ndarray,
    budget: _Budget,
) -> tuple[np.ndarray | None, float]:
    """Coarse-to-fine pose selection with trimmed Kabsch refinement (keep=0.9)."""
    if not cands:
        return None, float("inf")
    scored: list[tuple[float, np.ndarray]] = []
    for m in cands:
        if time.monotonic() >= budget.deadline:
            return None, float("inf")
        res1 = step_idx.query(_apply(m, stl_coarse), budget)
        if res1 is None:
            return None, float("inf")
        res2 = stl_idx.query(_apply(np.linalg.inv(m), step_coarse), budget)
        if res2 is None:
            return None, float("inf")
        d1, d2 = res1[0], res2[0]
        score = float(max(np.quantile(d1, 0.9), np.quantile(d2, 0.9)) + 0.1 * max(float(d1.max()), float(d2.max())))
        scored.append((score, m))
    scored.sort(key=lambda item: item[0])

    # Refine the top 3 scored candidates.
    top = [m for _, m in scored[:3]]
    best_m = top[0]
    best_score = float("inf")
    for m0 in top:
        m = m0.copy()
        for _ in range(PRINT_ICP_ITERS):
            if time.monotonic() >= budget.deadline:
                return None, float("inf")
            moved = _apply(m, stl_icp)
            res = step_idx.query(moved, budget)
            if res is None:
                return None, float("inf")
            dists, q_pts, _ = res
            k = max(3, int(round(PRINT_ICP_KEEP * len(dists))))
            keep = np.argpartition(dists, k - 1)[:k]
            dt = _kabsch_proper(moved[keep], q_pts[keep])
            m = dt @ m
            rot_delta = float(np.linalg.norm(dt[:3, :3] - np.eye(3)))
            trans_delta = float(np.linalg.norm(dt[:3, 3]))
            if rot_delta < 1e-5 and trans_delta < 1e-5:
                break
        r1 = step_idx.query(_apply(m, stl_icp), budget)
        if r1 is None:
            return None, float("inf")
        r2 = stl_idx.query(_apply(np.linalg.inv(m), step_icp), budget)
        if r2 is None:
            return None, float("inf")
        full_score = max(float(r1[0].max()), float(r2[0].max()))
        if full_score < best_score:
            best_score = full_score
            best_m = m
    return best_m, best_score


def _analytic_face_samples(face, surf, max_pts: int = 8) -> tuple[list[np.ndarray], list[np.ndarray]]:
    """Sample interior points and exact surface normals over UV bounds for faces without
    usable triangulation (e.g. un-meshed cones/countersinks)."""
    from OCP.BRepGProp import BRepGProp_Face
    from OCP.gp import gp_Pnt, gp_Pnt2d, gp_Vec
    from OCP.IntTools import IntTools_FClass2d
    from OCP.TopAbs import TopAbs_IN

    u0, u1 = surf.FirstUParameter(), surf.LastUParameter()
    v0, v1 = surf.FirstVParameter(), surf.LastVParameter()
    if not all(math.isfinite(x) for x in (u0, u1, v0, v1)):
        return [], []
    outline = IntTools_FClass2d(face, 1e-4)
    n_prop = BRepGProp_Face(face)
    steps = (np.arange(4) + 0.5) / 4.0
    pts: list[np.ndarray] = []
    normals: list[np.ndarray] = []
    for us in steps:
        u = float(u0 + us * (u1 - u0))
        for vs in steps:
            v = float(v0 + vs * (v1 - v0))
            if outline.Perform(gp_Pnt2d(u, v)) != TopAbs_IN:
                continue
            p = gp_Pnt()
            vn = gp_Vec()
            n_prop.Normal(u, v, p, vn)
            pts.append(np.array([p.X(), p.Y(), p.Z()], dtype=np.float64))
            if vn.Magnitude() > 1e-12:
                vn.Normalize()
                normals.append(np.array([vn.X(), vn.Y(), vn.Z()], dtype=np.float64))
            else:
                normals.append(np.zeros(3, dtype=np.float64))
            if len(pts) >= max_pts:
                return pts, normals
    return pts, normals


def _extract_step_mesh_and_samples(shape, cap: int = PRINT_STEP_SAMPLES):
    """Triangulate the STEP B-rep once at fine deflection and return:
    (step_tris, step_pts, step_pt_is_curved, step_pt_normals, step_pt_faces, faces, all_faces_sampled).

    Guarantees at least one retained interior sample per face before filling remaining budget up to cap.
    Never calls _surface_points (which would remesh at coarser deflection and lose face metadata)."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.GeomAbs import GeomAbs_Plane
    from OCP.TopAbs import TopAbs_FACE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopLoc import TopLoc_Location
    from OCP.TopoDS import TopoDS

    from .equivalence import _inner_points

    BRepMesh_IncrementalMesh(shape, PRINT_STEP_MESH_LIN_DEFLECTION, False, PRINT_STEP_MESH_ANG_DEFLECTION, True)
    faces = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        faces.append(TopoDS.Face(exp.Current()))
        exp.Next()

    tris_list: list[np.ndarray] = []
    per_face_samples: list[list[tuple[np.ndarray, bool, np.ndarray, int]]] = []

    for fi, face in enumerate(faces):
        surf = BRepAdaptor_Surface(face)
        is_curved = surf.GetType() != GeomAbs_Plane
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        f_tris = np.empty((0, 3, 3), dtype=np.float64)
        f_normals = np.empty((0, 3), dtype=np.float64)
        f_cents = np.empty((0, 3), dtype=np.float64)
        if tri is not None and tri.NbTriangles() > 0:
            trsf = loc.Transformation()
            n_nodes = tri.NbNodes()
            nodes = np.empty((n_nodes, 3), dtype=np.float64)
            for i in range(1, n_nodes + 1):
                p = tri.Node(i).Transformed(trsf)
                nodes[i - 1] = (p.X(), p.Y(), p.Z())
            n_t = tri.NbTriangles()
            idx = np.empty((n_t, 3), dtype=np.int64)
            for i in range(1, n_t + 1):
                t = tri.Triangle(i)
                idx[i - 1] = (t.Value(1) - 1, t.Value(2) - 1, t.Value(3) - 1)
            f_tris = nodes[idx]
            tris_list.append(f_tris)
            f_normals, _ = _triangle_normals(f_tris)
            f_cents = f_tris.mean(axis=1)

        samples: list[tuple[np.ndarray, bool, np.ndarray, int]] = []
        if len(f_tris) > 0:
            inner = _inner_points(face)
            for pt in inner:
                if len(f_cents) > 0:
                    ni = int(np.argmin(np.linalg.norm(f_cents - pt, axis=1)))
                    nrm = f_normals[ni]
                else:
                    nrm = np.zeros(3, dtype=np.float64)
                samples.append((pt, is_curved, nrm, fi))
        if not samples:
            a_pts, a_nrms = _analytic_face_samples(face, surf)
            for pt, nrm in zip(a_pts, a_nrms):
                samples.append((pt, is_curved, nrm, fi))
        per_face_samples.append(samples)

    if not tris_list:
        return (
            np.empty((0, 3, 3)),
            np.empty((0, 3)),
            np.empty(0, dtype=bool),
            np.empty((0, 3)),
            np.empty(0, dtype=np.int64),
            faces,
            False,
        )

    step_tris = np.vstack(tris_list)

    # First guarantee one retained interior sample per face, then fill up to cap round-robin.
    chosen: list[tuple[np.ndarray, bool, np.ndarray, int]] = []
    sampled_faces: set[int] = set()
    extras: list[list[tuple[np.ndarray, bool, np.ndarray, int]]] = []
    for fi, samples in enumerate(per_face_samples):
        if samples and len(chosen) < cap:
            chosen.append(samples[0])
            sampled_faces.add(fi)
            if len(samples) > 1:
                extras.append(samples[1:])
        elif samples:
            extras.append(samples)

    depth = 0
    while len(chosen) < cap and extras:
        next_extras = []
        for pool in extras:
            if len(chosen) >= cap:
                break
            if depth < len(pool):
                chosen.append(pool[depth])
                sampled_faces.add(pool[depth][3])
                if depth + 1 < len(pool):
                    next_extras.append(pool)
        extras = next_extras
        depth += 1

    all_faces_sampled = len(faces) > 0 and len(sampled_faces) == len(faces)
    if not chosen:
        return (
            step_tris,
            np.empty((0, 3)),
            np.empty(0, dtype=bool),
            np.empty((0, 3)),
            np.empty(0, dtype=np.int64),
            faces,
            False,
        )

    pts = np.array([s[0] for s in chosen], dtype=np.float64).reshape(-1, 3)
    curved = np.array([s[1] for s in chosen], dtype=bool)
    normals = np.array([s[2] for s in chosen], dtype=np.float64).reshape(-1, 3)
    face_idxs = np.array([s[3] for s in chosen], dtype=np.int64)
    return step_tris, pts, curved, normals, face_idxs, faces, all_faces_sampled


def _exact_stl_to_step(
    verts: np.ndarray,
    rest: np.ndarray,
    transform: np.ndarray,
    step_shape,
    budget: _Budget,
) -> tuple[float | None, float | None, bool, bool]:
    """Query exact BRepExtrema_DistShapeShape from stratified STL points (transformed
    by `transform`) to the exact STEP B-rep.

    Returns (max_mm, vertex_max_mm, all_excess_curved, timed_out).
    When timed_out is True, distances are invalid."""
    from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape, BRepExtrema_IsInFace, BRepExtrema_IsOnEdge
    from OCP.GeomAbs import GeomAbs_Line, GeomAbs_Plane
    from OCP.gp import gp_Pnt
    from OCP.TopoDS import TopoDS

    def check_pt(p_arr: np.ndarray) -> tuple[float, bool, bool]:
        if budget.spent():
            return 0.0, False, True
        budget.queries -= 1
        p = gp_Pnt(float(p_arr[0]), float(p_arr[1]), float(p_arr[2]))
        d = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(p).Vertex(), step_shape)
        if not d.IsDone() or d.NbSolution() == 0:
            return 0.0, False, True
        val = float(d.Value())
        is_curved = False
        if val > PRINT_TOL_MM:
            try:
                stype = d.SupportTypeShape2(1)
                if stype == BRepExtrema_IsInFace:
                    face = TopoDS.Face(d.SupportOnShape2(1))
                    is_curved = BRepAdaptor_Surface(face).GetType() != GeomAbs_Plane
                elif stype == BRepExtrema_IsOnEdge:
                    edge = TopoDS.Edge(d.SupportOnShape2(1))
                    is_curved = BRepAdaptor_Curve(edge).GetType() != GeomAbs_Line
            except Exception:
                is_curved = False
        return val, is_curved, False

    v_moved = _apply(transform, verts) if len(verts) else np.empty((0, 3))
    r_moved = _apply(transform, rest) if len(rest) else np.empty((0, 3))

    vertex_max = 0.0 if len(v_moved) else None
    max_mm = 0.0
    all_excess_curved = True

    for p in v_moved:
        val, is_curved, timed_out = check_pt(p)
        if timed_out:
            return None, None, False, True
        if val > vertex_max:
            vertex_max = val
        if val > max_mm:
            max_mm = val
        if val > PRINT_TOL_MM and not is_curved:
            all_excess_curved = False

    for p in r_moved:
        val, is_curved, timed_out = check_pt(p)
        if timed_out:
            return None, None, False, True
        if val > max_mm:
            max_mm = val
        if val > PRINT_TOL_MM and not is_curved:
            all_excess_curved = False

    return max_mm, vertex_max, all_excess_curved, False


def _face_curved_edges(face):
    """Return a compound of non-line boundary edges of `face`, or None if all edges are straight."""
    from OCP.BRep import BRep_Builder
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from OCP.GeomAbs import GeomAbs_Line
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS, TopoDS_Compound

    comp = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(comp)
    found = False
    exp = TopExp_Explorer(face, TopAbs_EDGE)
    while exp.More():
        edge = TopoDS.Edge(exp.Current())
        exp.Next()
        if BRepAdaptor_Curve(edge).GetType() != GeomAbs_Line:
            builder.Add(comp, edge)
            found = True
    return comp if found else None


def _aligned_near_closest(
    p_stl: np.ndarray, closest_q: np.ndarray, n_step_unit: np.ndarray, stl_idx: _TriIndex
) -> bool:
    """Return True if any STL triangle touching `closest_q` aligns with `n_step_unit`
    within PRINT_NORMAL_ANGLE_COS (resolves shared rim-edge distance ties)."""
    tol = 1e-3
    hit = np.all((stl_idx.lo - tol <= closest_q) & (closest_q <= stl_idx.hi + tol), axis=1)
    if not np.any(hit):
        return False
    cand = np.nonzero(hit)[0]
    ns = stl_idx.normals[cand]
    lens = np.linalg.norm(ns, axis=1)
    aligned = (lens > 0.5) & (np.abs(ns @ n_step_unit) >= PRINT_NORMAL_ANGLE_COS)
    if not np.any(aligned):
        return False
    aligned_idx = cand[aligned]
    d2, _ = _point_to_triangles(p_stl, stl_idx.a[aligned_idx], stl_idx.b[aligned_idx], stl_idx.c[aligned_idx])
    base_d = float(np.linalg.norm(closest_q - p_stl))
    return float(np.sqrt(max(float(d2.min()), 0.0))) <= base_d + tol


def _verify_pose(
    transform: np.ndarray,
    stl_verts: np.ndarray,
    stl_rest: np.ndarray,
    stl_idx: _TriIndex,
    step_shape,
    step_pts: np.ndarray,
    step_pt_curved: np.ndarray,
    step_pt_normals: np.ndarray,
    step_pt_faces: np.ndarray,
    step_faces: list,
    budget: _Budget,
) -> dict | None:
    """Exact bidirectional verification for one pose. Returns None on timeout/budget."""
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.gp import gp_Pnt

    d_stl, vertex_max, stl_excess_curved, timed_out = _exact_stl_to_step(
        stl_verts, stl_rest, transform, step_shape, budget
    )
    if timed_out:
        return None

    inv = np.linalg.inv(transform)
    step_moved = _apply(inv, step_pts)
    res = stl_idx.query(step_moved, budget)
    if res is None:
        return None
    d_step_arr, closest_arr, tri_ids = res
    d_step = float(d_step_arr.max()) if len(d_step_arr) else 0.0

    # For chordal-sag coarse-export discrimination:
    # - Rotate every STEP normal into the STL frame before comparing with STL triangle normals.
    # - Curved STEP->STL excess points must align within 45 deg with a closest STL triangle
    #   (rejects missing holes covered by flat faces while allowing shared rim-edge ties).
    # - Planar STEP->STL excess points are allowed only when they sit laterally outside a curved
    #   boundary edge (e.g. a flat cylinder cap overhanging an inscribed polygon chord) and NOT
    #   offset perpendicular to the flat plane (rejects flat recesses adjacent to curved rims).
    step_excess_curved = True
    curved_edge_cache: dict[int, object] = {}
    rot_to_stl = inv[:3, :3]
    excess = np.nonzero(d_step_arr > PRINT_TOL_MM)[0]
    for i in excess:
        ti = int(tri_ids[i])
        d_i = float(d_step_arr[i])
        local_edge = float(stl_idx.max_edge[ti])
        sag_cap = min(PRINT_COARSE_SAG_CAP_MM, max(local_edge, PRINT_NOT_PROVEN_MAX_MM))
        if d_i > sag_cap:
            step_excess_curved = False
            break
        n_step = step_pt_normals[i]
        n_len = float(np.linalg.norm(n_step))
        n_unit = None
        if n_len > 0.5:
            rn = rot_to_stl @ (n_step / n_len)
            rlen = float(np.linalg.norm(rn))
            if rlen > 0.5:
                n_unit = rn / rlen
        if not bool(step_pt_curved[i]):
            fi = int(step_pt_faces[i])
            if fi < 0 or fi >= len(step_faces) or n_unit is None:
                step_excess_curved = False
                break
            # Lateral chord overhang: vector from STEP point to closest STL point must be mostly
            # in-plane rather than perpendicular to the flat face (which indicates a flat recess/boss).
            disp = closest_arr[i] - step_moved[i]
            disp_len = float(np.linalg.norm(disp))
            if disp_len <= 1e-12 or abs(float(np.dot(disp / disp_len, n_unit))) >= 0.5:
                step_excess_curved = False
                break
            if fi not in curved_edge_cache:
                curved_edge_cache[fi] = _face_curved_edges(step_faces[fi])
            comp = curved_edge_cache[fi]
            if comp is None or budget.spent():
                if comp is not None and budget.spent():
                    return None
                step_excess_curved = False
                break
            budget.queries -= 1
            p_raw = step_pts[i]
            d_edge = BRepExtrema_DistShapeShape(
                BRepBuilderAPI_MakeVertex(gp_Pnt(float(p_raw[0]), float(p_raw[1]), float(p_raw[2]))).Vertex(),
                comp,
            )
            if not d_edge.IsDone():
                step_excess_curved = False
                break
            # Inside a chordal crescent between a curved rim and an inscribed chord,
            # d_edge + d_i equals the local sag (d_edge can exceed d_i near the chord!).
            edge_dist = float(d_edge.Value())
            if edge_dist > sag_cap or edge_dist + d_i > sag_cap + 0.05:
                step_excess_curved = False
                break
            continue
        if n_unit is None:
            step_excess_curved = False
            break
        n_stl = stl_idx.normals[ti]
        if float(np.linalg.norm(n_stl)) > 0.5 and abs(float(np.dot(n_unit, n_stl))) < PRINT_NORMAL_ANGLE_COS:
            if not _aligned_near_closest(step_moved[i], closest_arr[i], n_unit, stl_idx):
                step_excess_curved = False
                break

    # Verify the actual 3 vertices of every excess STEP->STL point's closest triangle
    # before allowing coarse_sag_only=True. This catches small resized/moved holes on
    # dense parts (>50 faces) even when the 120-vertex budget skipped that hole wall.
    max_mm = max(float(d_stl), d_step)
    coarse_sag_only = (
        stl_excess_curved
        and step_excess_curved
        and max_mm <= PRINT_COARSE_SAG_CAP_MM
        and (vertex_max is None or vertex_max <= PRINT_VERTEX_TOL_MM)
    )
    if coarse_sag_only and len(excess) > 0:
        checked_v: set[tuple[int, int, int]] = set()
        for i in excess:
            ti = int(tri_ids[i])
            tri_pts = _apply(transform, stl_idx.tris[ti])
            for pv in tri_pts:
                key = (int(round(float(pv[0]) * 1e4)), int(round(float(pv[1]) * 1e4)), int(round(float(pv[2]) * 1e4)))
                if key in checked_v:
                    continue
                checked_v.add(key)
                if budget.spent():
                    return None
                budget.queries -= 1
                dv = BRepExtrema_DistShapeShape(
                    BRepBuilderAPI_MakeVertex(gp_Pnt(float(pv[0]), float(pv[1]), float(pv[2]))).Vertex(),
                    step_shape,
                )
                if not dv.IsDone() or dv.NbSolution() == 0:
                    return None
                val = float(dv.Value())
                if vertex_max is None or val > vertex_max:
                    vertex_max = val
                if val > PRINT_VERTEX_TOL_MM:
                    coarse_sag_only = False
                    break
            if not coarse_sag_only:
                break

    return {
        "max_mm": max_mm,
        "stl_to_step_mm": float(d_stl),
        "step_to_stl_mm": d_step,
        "vertex_max_mm": vertex_max,
        "coarse_sag_only": coarse_sag_only,
    }


def prepare_stl(stl_path: str, max_triangles: int = PRINT_MAX_TRIANGLES) -> tuple[dict | None, str]:
    """Parse, validate, and index an STL file for reuse across multiple B-rep comparisons."""
    tris, err = parse_stl(stl_path, max_triangles=max_triangles)
    if tris is None:
        return None, err
    if not is_closed_mesh(tris):
        return None, "gaps"
    stl_verts, stl_rest, stl_all = _stratified_stl_points(tris, PRINT_STL_SAMPLES, PRINT_VERTEX_SAMPLES)
    return {
        "tris": tris,
        "moments": _mesh_moments(tris),
        "index": _TriIndex(tris),
        "verts": stl_verts,
        "rest": stl_rest,
        "all": stl_all,
        "coarse": stl_all[np.linspace(0, len(stl_all) - 1, min(PRINT_COARSE_SAMPLES, len(stl_all)), dtype=int)],
        "icp": stl_all[np.linspace(0, len(stl_all) - 1, min(PRINT_ICP_SAMPLES, len(stl_all)), dtype=int)],
    }, ""


def prepare_brep(brep_shape) -> dict | None:
    """Triangulate, sample, and index a STEP B-rep for reuse across multiple STL comparisons."""
    step_tris, step_pts, step_curved, step_normals, step_face_idxs, step_faces, all_faces_sampled = (
        _extract_step_mesh_and_samples(brep_shape)
    )
    if len(step_tris) == 0 or len(step_pts) == 0:
        return None
    return {
        "shape": brep_shape,
        "tris": step_tris,
        "moments": _mesh_moments(step_tris),
        "index": _TriIndex(step_tris),
        "pts": step_pts,
        "curved": step_curved,
        "normals": step_normals,
        "face_idxs": step_face_idxs,
        "faces": step_faces,
        "all_faces_sampled": all_faces_sampled,
        "coarse": step_pts[np.linspace(0, len(step_pts) - 1, min(PRINT_COARSE_SAMPLES, len(step_pts)), dtype=int)],
        "icp": step_pts[np.linspace(0, len(step_pts) - 1, min(PRINT_ICP_SAMPLES, len(step_pts)), dtype=int)],
    }


def _round_opt(v: float | None) -> float | None:
    return None if v is None else round(float(v), 4)


def _not_checked(reason: str) -> dict:
    return {"state": "not_checked", "max_mm": None, "mirror_max_mm": None, "vertex_max_mm": None, "reason": reason}


def match_stl_to_brep(
    brep_shape,
    stl_path: str,
    *,
    max_queries: int = PRINT_MAX_QUERIES,
    budget_s: float = PRINT_BUDGET_S,
    max_triangles: int = PRINT_MAX_TRIANGLES,
    prepared_stl: dict | None = None,
    prepared_brep: dict | None = None,
) -> dict:
    """Compare one STL file against one exact STEP B-rep shape.

    Returns a dict with:
      state: matched | not_proven | mirrored | no_match | not_checked
      max_mm: float | None
      mirror_max_mm: float | None
      vertex_max_mm: float | None
      reason: str
    """
    if budget_s <= 0 or max_queries <= 0:
        return _not_checked("timeout")

    if prepared_stl is None:
        prepared_stl, err = prepare_stl(stl_path, max_triangles=max_triangles)
        if prepared_stl is None:
            return _not_checked(err)
    if prepared_brep is None:
        prepared_brep = prepare_brep(brep_shape)
        if prepared_brep is None:
            return _not_checked("empty part")

    budget = _Budget(max_queries=max_queries, budget_s=budget_s)
    step_m = prepared_brep["moments"]
    stl_m = prepared_stl["moments"]
    step_idx = prepared_brep["index"]
    stl_idx = prepared_stl["index"]
    stl_verts, stl_rest = prepared_stl["verts"], prepared_stl["rest"]
    stl_coarse, stl_icp = prepared_stl["coarse"], prepared_stl["icp"]
    step_pts, step_curved, step_normals = prepared_brep["pts"], prepared_brep["curved"], prepared_brep["normals"]
    step_face_idxs, step_faces = prepared_brep["face_idxs"], prepared_brep["faces"]
    step_coarse, step_icp = prepared_brep["coarse"], prepared_brep["icp"]
    all_faces_sampled = prepared_brep["all_faces_sampled"]

    # 1. Proper rotations (det = +1): try fast primary set first and short-circuit on a match.
    primary_proper = _generate_primary_candidates(step_m, stl_m, proper=True)
    proper_pose, _ = _select_and_refine(
        primary_proper, step_idx, stl_idx, stl_coarse, step_coarse, stl_icp, step_icp, budget
    )
    if proper_pose is None:
        return _not_checked("timeout")
    proper_res = _verify_pose(
        proper_pose, stl_verts, stl_rest, stl_idx, brep_shape, step_pts, step_curved, step_normals,
        step_face_idxs, step_faces, budget
    )
    if proper_res is None:
        return _not_checked("timeout")

    def _same_pose(a: np.ndarray, b: np.ndarray) -> bool:
        return (
            float(np.linalg.norm(a[:3, :3] - b[:3, :3])) < 1e-2
            and float(np.linalg.norm(a[:3, 3] - b[:3, 3])) < 1e-2
        )

    if proper_res["max_mm"] > PRINT_TOL_MM:
        full_proper = _generate_candidates(step_m, stl_m, proper=True)
        if len(full_proper) > len(primary_proper):
            alt_pose, _ = _select_and_refine(
                full_proper, step_idx, stl_idx, stl_coarse, step_coarse, stl_icp, step_icp, budget
            )
            if alt_pose is None:
                return _not_checked("timeout")
            if not _same_pose(alt_pose, proper_pose):
                alt_res = _verify_pose(
                    alt_pose, stl_verts, stl_rest, stl_idx, brep_shape, step_pts, step_curved, step_normals,
                    step_face_idxs, step_faces, budget
                )
                if alt_res is None:
                    return _not_checked("timeout")
                if alt_res["max_mm"] < proper_res["max_mm"]:
                    proper_res = alt_res

    max_mm = proper_res["max_mm"]
    vertex_max = proper_res["vertex_max_mm"]

    if max_mm <= PRINT_TOL_MM:
        if not all_faces_sampled:
            return {
                "state": "not_proven",
                "max_mm": _round_opt(max_mm),
                "mirror_max_mm": None,
                "vertex_max_mm": _round_opt(vertex_max),
                "reason": "not all faces sampled",
            }
        return {
            "state": "matched",
            "max_mm": _round_opt(max_mm),
            "mirror_max_mm": None,
            "vertex_max_mm": _round_opt(vertex_max),
            "reason": "",
        }

    # 2. Proper failed PRINT_TOL_MM — check mirror poses (det = -1) with the same short-circuit.
    primary_mirror = _generate_primary_candidates(step_m, stl_m, proper=False)
    mirror_pose, _ = _select_and_refine(
        primary_mirror, step_idx, stl_idx, stl_coarse, step_coarse, stl_icp, step_icp, budget
    )
    if mirror_pose is None:
        return _not_checked("timeout")
    mirror_res = _verify_pose(
        mirror_pose, stl_verts, stl_rest, stl_idx, brep_shape, step_pts, step_curved, step_normals,
        step_face_idxs, step_faces, budget
    )
    if mirror_res is None:
        return _not_checked("timeout")

    if mirror_res["max_mm"] > PRINT_TOL_MM:
        full_mirror = _generate_candidates(step_m, stl_m, proper=False)
        if len(full_mirror) > len(primary_mirror):
            alt_mpose, _ = _select_and_refine(
                full_mirror, step_idx, stl_idx, stl_coarse, step_coarse, stl_icp, step_icp, budget
            )
            if alt_mpose is None:
                return _not_checked("timeout")
            if not _same_pose(alt_mpose, mirror_pose):
                alt_mres = _verify_pose(
                    alt_mpose, stl_verts, stl_rest, stl_idx, brep_shape, step_pts, step_curved, step_normals,
                    step_face_idxs, step_faces, budget
                )
                if alt_mres is None:
                    return _not_checked("timeout")
                if alt_mres["max_mm"] < mirror_res["max_mm"]:
                    mirror_res = alt_mres

    if mirror_res["max_mm"] <= PRINT_TOL_MM:
        if not all_faces_sampled:
            return {
                "state": "not_proven",
                "max_mm": _round_opt(max_mm),
                "mirror_max_mm": _round_opt(mirror_res["max_mm"]),
                "vertex_max_mm": _round_opt(vertex_max),
                "reason": "not all faces sampled",
            }
        return {
            "state": "mirrored",
            "max_mm": _round_opt(max_mm),
            "mirror_max_mm": _round_opt(mirror_res["max_mm"]),
            "vertex_max_mm": _round_opt(vertex_max),
            "reason": "mirror image",
        }

    # 3. Not mirrored: distinguish "same size, not proven" from "no_match".
    if vertex_max is not None and vertex_max <= PRINT_VERTEX_TOL_MM and proper_res["coarse_sag_only"]:
        return {
            "state": "not_proven",
            "max_mm": _round_opt(max_mm),
            "mirror_max_mm": _round_opt(mirror_res["max_mm"]),
            "vertex_max_mm": _round_opt(vertex_max),
            "reason": "coarse export",
        }
    if max_mm <= PRINT_NOT_PROVEN_MAX_MM:
        return {
            "state": "not_proven",
            "max_mm": _round_opt(max_mm),
            "mirror_max_mm": _round_opt(mirror_res["max_mm"]),
            "vertex_max_mm": _round_opt(vertex_max),
            "reason": "small change or coarse export",
        }

    return {
        "state": "no_match",
        "max_mm": _round_opt(max_mm),
        "mirror_max_mm": _round_opt(mirror_res["max_mm"]),
        "vertex_max_mm": _round_opt(vertex_max),
        "reason": "",
    }
