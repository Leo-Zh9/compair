// Approximate revision comparison for normalized triangle meshes, shared by the
// browser worker and GitHub Action. Part descriptors drive matching and pose
// checks. The optional surface callback samples matched meshes in both directions.
// Importers apply placement transforms and convert coordinates to millimeters.

import type { BOMLine, Change, Category, Impact, MeshData, Occurrence, Report, Scene } from "../types.ts";

export interface ParsedPart {
  name: string; // solid name, or "" when the file gives none
  node: string; // name of the component the solid was found under
  path: string[]; // component names from the top of the file down to the solid
  positions: Float32Array; // world space, mm
  index: Uint32Array;
  changedFaces?: Uint8Array;
}

export interface Parsed {
  parts: ParsedPart[];
}

export interface Tolerances {
  volRel: number; // relative volume difference that counts as a shape change
  areaRel: number; // ... surface area
  momRel: number; // ... principal second moments, relative to the largest
  posMM: number; // centroid shift that counts as a move
  posRel: number; // ... or this fraction of the part's size, whichever is larger
  orientRel: number; // relative change of the world inertia tensor that counts as a turn
}

// Set from the controlled fixtures: a B-spline re-export of an unchanged screw moves
// its mesh volume by 3e-3 and its area by 1e-3 at 0.1 mm deflection.
export const DEFAULT_TOL: Tolerances = { volRel: 4e-3, areaRel: 2e-3, momRel: 2.5e-3, posMM: 0.02, posRel: 2e-4, orientRel: 3e-3 };

interface Desc {
  vol: number;
  area: number;
  c: [number, number, number]; // area-weighted centroid
  I: number[]; // world inertia of the surface about c: xx yy zz xy xz yz
  moments: [number, number, number]; // sorted eigenvalues of I
  size: number; // bounding box diagonal
}

interface Part extends ParsedPart {
  key: string; // normalised name used for matching
  label: string; // name shown to people
  d: Desc;
}

// Exporter counters carry no identity ("M3x25 SHCS:2", "Bolt (3)").
export function normaliseName(s: string): string {
  let t = s.trim().toLowerCase();
  for (;;) {
    const u = t.replace(/\s*(:\d+|\(\d+\)|<\d+>)$/, "").trim();
    if (u === t) return t;
    t = u;
  }
}

export function describe(positions: Float32Array, index: Uint32Array): Desc {
  // Accumulate relative to the first vertex to keep precision far from the origin.
  const ox = positions[0] ?? 0, oy = positions[1] ?? 0, oz = positions[2] ?? 0;
  let vol = 0, area = 0, cx = 0, cy = 0, cz = 0;
  const S = [0, 0, 0, 0, 0, 0]; // ∫ x_i x_j dA about (ox, oy, oz)
  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
    if (z < minz) minz = z; if (z > maxz) maxz = z;
  }
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ax = positions[a] - ox, ay = positions[a + 1] - oy, az = positions[a + 2] - oz;
    const bx = positions[b] - ox, by = positions[b + 1] - oy, bz = positions[b + 2] - oz;
    const qx = positions[c] - ox, qy = positions[c + 1] - oy, qz = positions[c + 2] - oz;
    // cross (b - a) x (c - a)
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = qx - ax, vy = qy - ay, vz = qz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const A = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    area += A;
    vol += (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
    const sx = ax + bx + qx, sy = ay + by + qy, sz = az + bz + qz;
    cx += (A * sx) / 3; cy += (A * sy) / 3; cz += (A * sz) / 3;
    // ∫ x x^T dA over a triangle = A/12 (Σ v v^T + (Σ v)(Σ v)^T)
    const k = A / 12;
    S[0] += k * (ax * ax + bx * bx + qx * qx + sx * sx);
    S[1] += k * (ay * ay + by * by + qy * qy + sy * sy);
    S[2] += k * (az * az + bz * bz + qz * qz + sz * sz);
    S[3] += k * (ax * ay + bx * by + qx * qy + sx * sy);
    S[4] += k * (ax * az + bx * bz + qx * qz + sx * sz);
    S[5] += k * (ay * az + by * bz + qy * qz + sy * sz);
  }
  const ar = area || 1;
  const mx = cx / ar, my = cy / ar, mz = cz / ar;
  // move second moments to the centroid, then inertia I = tr(C) Id - C
  const C = [
    S[0] - area * mx * mx, S[1] - area * my * my, S[2] - area * mz * mz,
    S[3] - area * mx * my, S[4] - area * mx * mz, S[5] - area * my * mz,
  ];
  const tr = C[0] + C[1] + C[2];
  const I = [tr - C[0], tr - C[1], tr - C[2], -C[3], -C[4], -C[5]];
  const size = Math.hypot(maxx - minx, maxy - miny, maxz - minz) || 0;
  return {
    vol: Math.abs(vol),
    area,
    c: [mx + ox, my + oy, mz + oz],
    I,
    moments: eigenSym3(I),
    size: Number.isFinite(size) ? size : 0,
  };
}

// Eigenvalues of a symmetric 3x3 matrix (xx yy zz xy xz yz), ascending. Jacobi sweeps.
function eigenSym3(m: number[]): [number, number, number] {
  const a = [
    [m[0], m[3], m[4]],
    [m[3], m[1], m[5]],
    [m[4], m[5], m[2]],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
    }
  }
  const e = [a[0][0], a[1][1], a[2][2]].sort((x, y) => x - y);
  return [e[0], e[1], e[2]];
}

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);

function sameShape(a: Desc, b: Desc, tol: Tolerances): boolean {
  if (rel(a.area, b.area) > tol.areaRel) return false;
  // volume of open shells is meaningless; only compare when both enclose something
  const closed = a.vol > 1e-6 * a.area * a.size && b.vol > 1e-6 * b.area * b.size;
  if (closed && rel(a.vol, b.vol) > tol.volRel) return false;
  const scale = Math.max(a.moments[2], b.moments[2], 1e-12);
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.moments[i] - b.moments[i]) / scale > tol.momRel) return false;
  }
  return true;
}

function poseChange(a: Desc, b: Desc, shift: number[], tol: Tolerances) {
  const dx = b.c[0] - shift[0] - a.c[0], dy = b.c[1] - shift[1] - a.c[1], dz = b.c[2] - shift[2] - a.c[2];
  const moved = Math.hypot(dx, dy, dz);
  let num = 0, den = 0;
  for (let i = 0; i < 6; i++) {
    const w = i < 3 ? 1 : 2;
    num += w * (a.I[i] - b.I[i]) ** 2;
    den += w * Math.max(a.I[i] ** 2, b.I[i] ** 2);
  }
  const turned = Math.sqrt(num / (den || 1));
  const limit = Math.max(tol.posMM, tol.posRel * Math.max(a.size, b.size));
  return { moved, turned, isMoved: moved > limit, isTurned: turned > tol.orientRel };
}

const dist = (a: number[], b: number[], s: number[]) =>
  Math.hypot(b[0] - s[0] - a[0], b[1] - s[1] - a[1], b[2] - s[2] - a[2]);

// Body names some exporters give every solid (Fusion 360: "SOLID"); the component
// name says more. "Part001"-style names are kept: they still tell a person which part.
const GENERIC = /^(solid|body|shape|brep)?\s*\d*$/i;

function prepare(parsed: Parsed): Part[] {
  return parsed.parts.map((p) => {
    const own = GENERIC.test(p.name.trim()) ? "" : p.name;
    const raw = own || p.node || p.name || "unnamed";
    return { ...p, key: normaliseName(raw), label: raw, d: describe(p.positions, p.index) };
  });
}

// The exporter may move the whole model. Take the centroid shift that the most
// uniquely named, same-shape parts agree on, when it is held by at least 3 parts
// and twice the next group (the same rule `datum diff` uses for its registration).
// Translation only: a rotated model is not recovered here.
function registration(base: Part[], head: Part[], tol: Tolerances) {
  const byKey = (ps: Part[]) => {
    const m = new Map<string, Part[]>();
    for (const p of ps) m.set(p.key, [...(m.get(p.key) ?? []), p]);
    return m;
  };
  const bk = byKey(base), hk = byKey(head);
  const groups = new Map<string, { t: number[]; n: number }>();
  let total = 0;
  for (const [k, bs] of bk) {
    const hs = hk.get(k);
    if (!k || bs.length !== 1 || !hs || hs.length !== 1) continue;
    if (!sameShape(bs[0].d, hs[0].d, tol)) continue;
    total++;
    const t = [0, 1, 2].map((i) => hs[0].d.c[i] - bs[0].d.c[i]);
    const key = t.map((v) => Math.round(v / 0.05)).join(",");
    const g = groups.get(key);
    if (g) g.n++;
    else groups.set(key, { t, n: 1 });
  }
  const sorted = [...groups.values()].sort((a, b) => b.n - a.n);
  const best = sorted[0], next = sorted[1]?.n ?? 0;
  if (!best || best.n < 3 || best.n < 2 * next || Math.hypot(...best.t) <= tol.posMM) return null;
  return { t: best.t, agreeing: best.n, next, of: total };
}

function greedyPairs(bs: Part[], hs: Part[], cost: (b: Part, h: Part) => number | null) {
  const cand: [number, number, number][] = [];
  bs.forEach((b, i) => hs.forEach((h, j) => {
    const c = cost(b, h);
    if (c !== null) cand.push([c, i, j]);
  }));
  cand.sort((x, y) => x[0] - y[0]);
  const ub = new Set<number>(), uh = new Set<number>();
  const out: [Part, Part][] = [];
  for (const [, i, j] of cand) {
    if (ub.has(i) || uh.has(j)) continue;
    ub.add(i); uh.add(j);
    out.push([bs[i], hs[j]]);
  }
  return out;
}

// Same-shape copies that sit `offset` apart, within tolerance. Heads are sorted along a skew
// direction, so each lookup reads the few parts near one plane, not every copy.
const along = (c: number[]) => c[0] + Math.SQRT2 * c[1] + Math.sqrt(3) * c[2];

function pairsAt(offset: number[], bs: Part[], hs: Part[], tol: Tolerances) {
  const heads = hs.map((h) => ({ h, at: along(h.d.c) })).sort((x, y) => x.at - y.at);
  const size = Math.max(0, ...hs.map((h) => h.d.size), ...bs.map((b) => b.d.size));
  const reach = Math.sqrt(6) * Math.max(tol.posMM, tol.posRel * size) + 1e-9;
  const used = new Set<Part>();
  const out: [Part, Part][] = [];
  for (const b of bs) {
    const at = along(b.d.c) + along(offset);
    let lo = 0, hi = heads.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (heads[mid].at < at - reach) lo = mid + 1;
      else hi = mid;
    }
    let best: Part | undefined, least = Infinity;
    for (; lo < heads.length && heads[lo].at <= at + reach; lo++) {
      const { h } = heads[lo];
      if (used.has(h)) continue;
      const pose = poseChange(b.d, h.d, offset, tol);
      if (pose.isMoved || pose.isTurned || pose.moved >= least || !sameShape(b.d, h.d, tol)) continue;
      best = h; least = pose.moved;
    }
    if (!best) continue;
    used.add(best);
    out.push([b, best]);
  }
  return out;
}

type SurfaceCheck = (
  a: ParsedPart, b: ParsedPart, shift: number[], moved: boolean, turned: boolean,
) => Record<string, number> | undefined;

export function approximateDiff(
  baseIn: Parsed, headIn: Parsed, tol: Tolerances = DEFAULT_TOL, surface?: SurfaceCheck,
): { report: Report; scene: Scene } {
  const base = prepare(baseIn), head = prepare(headIn);
  const reg = registration(base, head, tol);
  const shift = reg?.t ?? [0, 0, 0];

  // 1. same normalised name: copies that stayed put, then copies that moved with
  // something else, then same shape first and nearest position
  const pairs: [Part, Part][] = [];
  const paired = new Set<Part>();
  const take = (found: [Part, Part][]) => {
    pairs.push(...found);
    for (const p of found.flat()) paired.add(p);
  };
  const free = (ps: Part[]) => ps.filter((p) => !paired.has(p));
  const groups: { bs: Part[]; hs: Part[]; sameCount: boolean }[] = [];
  for (const k of new Set([...base.map((p) => p.key), ...head.map((p) => p.key)])) {
    if (!k) continue;
    const bs = base.filter((p) => p.key === k), hs = head.filter((p) => p.key === k);
    if (!bs.length || !hs.length) continue;
    take(pairsAt(shift, bs, hs, tol));
    groups.push({ bs, hs, sameCount: bs.length === hs.length });
  }
  // Identical copies cannot say which one went where, and the nearest one is often
  // wrong. A part with a single moved copy can, so its offset is tried on the others.
  const offsets = new Map<string, number[]>();
  for (const { bs, hs, sameCount } of groups) {
    const b = free(bs), h = free(hs);
    if (!sameCount || b.length !== 1) continue;
    const offset = [0, 1, 2].map((i) => h[0].d.c[i] - b[0].d.c[i]);
    if (pairsAt(offset, b, h, tol).length) offsets.set(offset.map((v) => v.toFixed(2)).join(), offset);
  }
  // Evenly spaced copies can fit an offset by chance, so offsets only count when they
  // explain every copy that moved.
  const followed = (bs: Part[], hs: Part[]) => {
    const found = new Map<Part, Part>(), used = new Set<Part>();
    // The group's own average shift comes first: it fits every copy when they moved together.
    const mean = (ps: Part[], i: number) => ps.reduce((sum, p) => sum + p.d.c[i], 0) / (ps.length || 1);
    const together = [0, 1, 2].map((i) => mean(hs, i) - mean(bs, i));
    const fits = [together, ...offsets.values()].map((o) => pairsAt(o, bs, hs, tol)).sort((x, y) => y.length - x.length);
    for (const [b, h] of fits.flat()) {
      if (found.has(b) || used.has(h)) continue;
      found.set(b, h); used.add(h);
    }
    return found.size === bs.length ? [...found] : [];
  };
  for (const { bs, hs, sameCount } of groups) {
    if (sameCount) take(followed(free(bs), free(hs)));
    const scale = Math.max(...bs.map((p) => p.d.size), ...hs.map((p) => p.d.size), 1);
    take(greedyPairs(free(bs), free(hs), (b, h) => {
      const d = dist(b.d.c, h.d.c, shift);
      // When the count changed, "this one moved" and "one went, another came" both
      // fit; only parts that stayed roughly in place are paired then.
      if (!sameCount && d > 0.5 * Math.max(b.d.size, h.d.size)) return null;
      return d / scale + (sameShape(b.d, h.d, tol) ? 0 : 1e6);
    }));
  }
  // 2. leftovers with the same shape under another name: renamed (or anonymous)
  const left = () => [free(base), free(head)];
  let [lb, lh] = left();
  const renamed = greedyPairs(lb, lh, (b, h) => (b.key !== h.key && sameShape(b.d, h.d, tol) ? dist(b.d.c, h.d.c, shift) : null));
  pairs.push(...renamed);
  for (const p of renamed.flat()) paired.add(p);

  // Which head parent each base parent became: the one most of its paired children
  // went to. Parents are component paths, so this survives renamed sub-assemblies.
  const parentOf = (p: Part) => p.path.slice(0, -1).join(" / ");
  const parentVotes = new Map<string, Map<string, number>>();
  for (const [b, h] of pairs) {
    const v = parentVotes.get(parentOf(b)) ?? new Map<string, number>();
    v.set(parentOf(h), (v.get(parentOf(h)) ?? 0) + 1);
    parentVotes.set(parentOf(b), v);
  }
  const parentMap = new Map([...parentVotes].map(([b, v]) => [b, [...v].sort((x, y) => y[1] - x[1])[0][0]]));

  if (surface && base.length === 1 && head.length === 1 && !pairs.length) {
    pairs.push([base[0], head[0]]);
    paired.add(base[0]); paired.add(head[0]);
  }

  // 3. leftovers renamed and reshaped: same parent, overlapping in place, similar size
  [lb, lh] = left();
  const reshaped = greedyPairs(lb, lh, (b, h) => {
    if (b.key === h.key || (parentMap.get(parentOf(b)) ?? parentOf(b)) !== parentOf(h)) return null;
    const size = Math.max(b.d.size, h.d.size);
    const d = dist(b.d.c, h.d.c, shift);
    if (d > 0.25 * size || rel(b.d.size, h.d.size) > 0.25 || rel(b.d.area, h.d.area) > 0.5) return null;
    return d;
  });
  pairs.push(...reshaped);
  for (const p of reshaped.flat()) paired.add(p);

  const bi = new Map(base.map((p, i) => [p, i])), hi = new Map(head.map((p, i) => [p, i]));
  const changes: Change[] = [];
  const add = (c: Omit<Change, "level">) => changes.push({ level: "part", ...c });

  for (const [b, h] of pairs) {
    const occ = { base: [bi.get(b)!], head: [hi.get(h)!] };
    const same = sameShape(b.d, h.d, tol);
    const pc = poseChange(b.d, h.d, shift, tol);
    const evidence = surface?.(b, h, shift, same && pc.isMoved, same && pc.isTurned);
    if (!same || evidence) {
      add({
        category: "geometry_modified", name: h.label, occ, evidence,
        before: { volume_mm3: b.d.vol, area_mm2: b.d.area },
        after: { volume_mm3: h.d.vol, area_mm2: h.d.area },
      });
    } else {
      if (pc.isMoved || pc.isTurned) {
        add({
          category: "position_modified", name: h.label, occ,
          before: b.d.c, after: h.d.c,
          evidence: { centroid_moved_mm: pc.moved, turned: pc.isTurned },
        });
      }
    }
    const want = parentMap.get(parentOf(b));
    if (want !== undefined && want !== parentOf(h)) {
      add({ category: "hierarchy_changed", name: h.label, occ, before: parentOf(b), after: parentOf(h) });
    }
    if (b.label !== h.label && b.key !== h.key) {
      add({ category: "metadata_changed", name: h.label, field: "name", before: b.label, after: h.label, occ });
    }
  }
  for (const b of base) if (!paired.has(b)) add({ category: "removed", name: b.label, occ: { base: [bi.get(b)!], head: [] } });
  for (const h of head) if (!paired.has(h)) add({ category: "added", name: h.label, occ: { base: [], head: [hi.get(h)!] } });

  // BOM by name. A name paired with another name (a rename) is one line, so a
  // rename is not reported as one part gone and another arrived.
  const group = new Map<string, string>();
  const find = (k: string): string => {
    const g = group.get(k);
    if (g === undefined || g === k) return k;
    const r = find(g);
    group.set(k, r);
    return r;
  };
  const nameKey = (p: Part, side: string) => `${side}:${p.key || p.label}`;
  const link = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) group.set(ra, rb);
  };
  for (const b of base) link(nameKey(b, "base"), `name:${b.key || b.label}`);
  for (const h of head) link(nameKey(h, "head"), `name:${h.key || h.label}`);
  for (const [b, h] of pairs) if (b.key !== h.key) link(nameKey(b, "base"), nameKey(h, "head"));
  const bom = new Map<string, BOMLine & { names: Map<string, number> }>();
  for (const [ps, side] of [[base, "base"], [head, "head"]] as const) {
    for (const p of ps) {
      const k = find(nameKey(p, side));
      const l = bom.get(k) ?? { name: "", kind: "part", base_qty: 0, head_qty: 0, delta: 0, names: new Map<string, number>() };
      if (side === "base") l.base_qty++;
      else l.head_qty++;
      const n = p.label.replace(/\s*(:\d+|\(\d+\))$/, "");
      l.names.set(n, (l.names.get(n) ?? 0) + 1);
      bom.set(k, l);
    }
  }
  const bomLines: BOMLine[] = [...bom.values()].map(({ names, ...l }) => {
    const sorted = [...names].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
    const name = sorted[0][0] + (sorted.length > 1 ? ` (and ${sorted.length - 1} other name${sorted.length > 2 ? "s" : ""})` : "");
    return { ...l, name, delta: l.head_qty - l.base_qty };
  });
  for (const l of bomLines) {
    if (l.delta !== 0) changes.push({ category: "quantity_changed", level: "name", name: l.name, before: l.base_qty, after: l.head_qty, occ: { base: [], head: [] } });
  }
  // BOM by identical mesh: parts grouped by shape. A changed part counts in the
  // group of its head counterpart, as in `datum diff`, so a reshaped part is not
  // listed as one shape gone and another arrived.
  type Cluster = { rep: Desc; names: Map<string, number>; base: number; head: number };
  const clusters: Cluster[] = [];
  const clusterOf = new Map<Part, Cluster>();
  const partner = new Map(pairs.map(([b, h]) => [b, h]));
  for (const [ps, side] of [[head, "head"], [base, "base"]] as const) {
    for (const p of ps) {
      const h = side === "base" ? partner.get(p) : undefined;
      let cl = h ? clusterOf.get(h) : clusters.find((c) => sameShape(c.rep, p.d, tol));
      if (!cl) {
        cl = { rep: p.d, names: new Map(), base: 0, head: 0 };
        clusters.push(cl);
      }
      clusterOf.set(p, cl);
      cl[side]++;
      cl.names.set(p.label, (cl.names.get(p.label) ?? 0) + 1);
    }
  }
  const geometryBom: BOMLine[] = clusters
    .filter((c) => c.base !== c.head)
    .map((c) => {
      const name = [...c.names.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
      return { name, kind: "part", base_qty: c.base, head_qty: c.head, delta: c.head - c.base };
    });

  // top-level components that contain a change
  const impacted = new Map<string, Set<string>>();
  for (const c of changes) {
    if (c.category === "quantity_changed" || c.category === "metadata_changed") continue;
    const p = c.occ.head.length ? head[c.occ.head[0]] : base[c.occ.base[0]];
    if (!p || p.path.length < 2) continue;
    const top = p.path[0];
    const s = impacted.get(top) ?? new Set<string>();
    s.add(`${c.name}: ${c.category}`);
    impacted.set(top, s);
  }
  const impactedList: Impact[] = [...impacted.entries()].map(([name, because]) => ({ head: name, name, because: [...because] }));

  const counts: Record<string, number> = {};
  for (const c of changes) counts[c.category] = (counts[c.category] ?? 0) + 1;

  const sceneSide = (ps: Part[], sideKey: "base" | "head", offset: number): Occurrence[] =>
    ps.map((p, i) => {
      let s: Category | undefined;
      let rank = 99;
      for (const c of changes) {
        if (!c.occ[sideKey].includes(i)) continue;
        if (c.category === "added" && sideKey === "base") continue;
        if (c.category === "removed" && sideKey === "head") continue;
        if (c.category === "metadata_changed") continue;
        const r = ["removed", "added", "geometry_modified", "position_modified", "hierarchy_changed"].indexOf(c.category);
        if (r >= 0 && r < rank) {
          rank = r;
          s = c.category;
        }
      }
      return { id: String(i), name: p.label, path: p.path.join(" / "), m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], g: offset + i, s };
    });

  const meshes: MeshData[] = [...base, ...head].map((p) => ({ positions: p.positions, index: p.index, changedFaces: p.changedFaces }));
  const scene: Scene = {
    pairs: pairs.map(([b, h]) => [bi.get(b)!, hi.get(h)!]),
    registration: reg ? [1, 0, 0, reg.t[0], 0, 1, 0, reg.t[1], 0, 0, 1, reg.t[2]] : null,
    meshes,
    base: sceneSide(base, "base", 0),
    head: sceneSide(head, "head", base.length),
  };
  const report: Report = {
    mode: "approximate",
    registration: reg ? { translation_mm: reg.t, rotation_deg: 0, agreeing_occurrences: reg.agreeing, next_largest_group: reg.next, of_occurrences: reg.of } : null,
    reframed_placements: 0,
    symmetric_spins: 0,
    counts,
    changes,
    bom: bomLines.sort((a, b) => a.name.localeCompare(b.name)),
    geometry_bom: geometryBom,
    impacted_assemblies: impactedList,
  };
  return { report, scene };
}
