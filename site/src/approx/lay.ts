// Lays one mesh over another in any rotation, never mirrored, to see whether a part that moved kept
// its shape. The limit counts points and not time, so that every computer gives the same answer.

import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { compact, type Coordinates } from "./precision.ts";
import { nearestOn } from "./nearest.ts";
import { spread } from "../formats/spread.ts";
import { bodiesOf } from "./corners.ts";

export interface Body {
  positions: Coordinates;
  index: Uint32Array;
  c: number[]; // centre
  axes: number[][]; // principal axes, a right-handed frame
  moments: number[]; // of inertia about them, ascending
}

export interface Pose {
  r: number[][]; // rows of the rotation
  t: number[];
}

interface Way {
  pose: Pose;
  miss: number; // how far the points are off
}

export interface Allowance { points: number } // closest points that may still be looked up

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: number[], k: number) => [a[0] * k, a[1] * k, a[2] * k];
const plus = (a: number[], b: number[]) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => scale(a, 1 / Math.max(Math.hypot(a[0], a[1], a[2]), 1e-300));
const at = (p: ArrayLike<number>, i: number) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
export const apply = ({ r, t }: Pose, p: number[]) => [dot(r[0], p) + t[0], dot(r[1], p) + t[1], dot(r[2], p) + t[2]];
export const angleOf = ({ r }: Pose) => Math.acos(Math.min(1, Math.max(-1, (r[0][0] + r[1][1] + r[2][2] - 1) / 2)));
const inverse = ({ r, t }: Pose): Pose => {
  const back = [0, 1, 2].map((i) => [r[0][i], r[1][i], r[2][i]]);
  return { r: back, t: back.map((row) => -dot(row, t)) };
};

const after = (a: Pose, b: Pose): Pose => ({ // b first
  r: a.r.map((row) => [0, 1, 2].map((j) => row[0] * b.r[0][j] + row[1] * b.r[1][j] + row[2] * b.r[2][j])),
  t: apply(a, b.t),
});

// Turns the frame `from` onto `to` and the point p onto q.
function turn(from: number[][], to: number[][], p: number[], q: number[]): Pose {
  const r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => to[0][i] * from[0][j] + to[1][i] * from[1][j] + to[2][i] * from[2][j]));
  return { r, t: sub(q, r.map((row) => dot(row, p))) };
}

export function place(positions: Coordinates, pose: Pose) {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < out.length; i += 3) out.set(apply(pose, at(positions, i / 3)), i);
  return positions instanceof Float64Array ? out : compact(out);
}

const frame = (p: number[], q: number[]) => {
  const x = unit(p), z = unit(cross(x, q));
  return [x, cross(z, x), z];
};

// Two exports of an unchanged part mostly have the same triangles in the same order. Three corners
// far apart then give the turn, and no point is further off than the corners are.
export function sameMesh(a: Pick<Body, "positions" | "index">, b: Pick<Body, "positions" | "index">): { pose: Pose; gap: number } | null {
  const p = a.positions, q = b.positions, n = p.length / 3;
  if (n < 3 || q.length !== p.length || a.index.length !== b.index.length || !a.index.every((v, i) => v === b.index[i])) return null;
  const furthest = (off: (v: number[]) => number) => {
    let best = 0, most = -1;
    for (let i = 0; i < n; i++) {
      const d = off(sub(at(p, i), at(p, 0)));
      if (d > most) [best, most] = [i, d];
    }
    return best;
  };
  const i = furthest((v) => dot(v, v)), far = unit(sub(at(p, i), at(p, 0)));
  const j = furthest((v) => { const c = cross(far, v); return dot(c, c); });
  const side = (m: Coordinates) => frame(sub(at(m, i), at(m, 0)), sub(at(m, j), at(m, 0)));
  const pose = turn(side(p), side(q), at(p, 0), at(q, 0));
  let gap = 0;
  for (let k = 0; k < n; k++) {
    const off = sub(apply(pose, at(p, k)), at(q, k));
    gap = Math.max(gap, Math.hypot(off[0], off[1], off[2]));
  }
  return { pose, gap };
}

const area = (p: Coordinates, a: number, b: number, c: number) => scale(cross(sub(at(p, b), at(p, a)), sub(at(p, c), at(p, a))), 0.5);

// Points spread evenly over the surface, and as many centres of triangles or fewer. Those are dense at
// small shapes: the corners of a hole all lie on the flat faces, which a part without it has too.
function pointsOn(part: Body, n: number, most = n) {
  const out: number[][] = [], { positions: p, index } = part, faces = index.length / 3, centres = Math.min(most, faces);
  spread(part, n, (v) => out.push(v.toArray()));
  for (let k = 0; k < centres; k++) {
    const f = 3 * Math.floor((k * faces) / centres), [a, b, c] = [at(p, index[f]), at(p, index[f + 1]), at(p, index[f + 2])];
    out.push([0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3));
  }
  return out;
}

// The directions that most of the surface looks to, the largest first.
export function flats({ positions: p, index }: Pick<Body, "positions" | "index">) {
  const sum = new Map<string, number[]>();
  for (let i = 0; i < index.length; i += 3) {
    const n = area(p, index[i], index[i + 1], index[i + 2]);
    const key = unit(n).map((v) => Math.round(v * 20) + 0).join();
    sum.set(key, plus(sum.get(key) ?? [0, 0, 0], n));
  }
  return [...sum.values()].map((v) => ({ n: unit(v), area: Math.hypot(...v) })).sort((x, y) => y.area - x.area).slice(0, 12);
}

export type Triple = [number, number, number];

// Eigenvalues of a symmetric 3x3 matrix (xx yy zz xy xz yz), ascending, and their unit
// eigenvectors as a right-handed frame. Jacobi sweeps.
export function eigenSym3(m: number[]): { values: Triple; axes: number[][] } {
  const a = [
    [m[0], m[3], m[4]],
    [m[3], m[1], m[5]],
    [m[4], m[5], m[2]],
  ];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (const n of [a, v]) for (const row of n) {
        const x = row[p], y = row[q];
        row[p] = c * x - s * y;
        row[q] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
    }
  }
  const ord = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  const [x, y] = ord.map((i) => v.map((row) => row[i]));
  return { values: ord.map((i) => a[i][i]) as Triple, axes: [x, y, cross(x, y)] };
}

interface Shell {
  area: number;
  c: number[];
  axes: number[][];
  moments: number[];
  distinct: boolean;
  unique: number; // axis whose moment differs from the other two, or -1
}

function shellBodies(part: Body, limit = 8): Shell[] {
  const { positions: p, index } = part;
  const tags = bodiesOf(part);
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tags.length; t++) {
    const id = tags[t];
    let list = groups.get(id);
    if (!list) groups.set(id, (list = []));
    list.push(t);
  }
  if (groups.size < 2 || groups.size > 200) return [];
  const raw: { area: number; c: number[]; I: number[] }[] = [];
  for (const tris of groups.values()) {
    const f0 = index[3 * tris[0]] * 3;
    const ox = p[f0], oy = p[f0 + 1], oz = p[f0 + 2];
    let area = 0, cx = 0, cy = 0, cz = 0;
    const S = [0, 0, 0, 0, 0, 0];
    for (const t of tris) {
      const a = index[3 * t] * 3, b = index[3 * t + 1] * 3, c = index[3 * t + 2] * 3;
      const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
      const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
      const qx = p[c] - ox, qy = p[c + 1] - oy, qz = p[c + 2] - oz;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = qx - ax, vy = qy - ay, vz = qz - az;
      const A = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      area += A;
      const sx = ax + bx + qx, sy = ay + by + qy, sz = az + bz + qz;
      cx += (A * sx) / 3; cy += (A * sy) / 3; cz += (A * sz) / 3;
      const k = A / 12;
      S[0] += k * (ax * ax + bx * bx + qx * qx + sx * sx);
      S[1] += k * (ay * ay + by * by + qy * qy + sy * sy);
      S[2] += k * (az * az + bz * bz + qz * qz + sz * sz);
      S[3] += k * (ax * ay + bx * by + qx * qy + sx * sy);
      S[4] += k * (ax * az + bx * bz + qx * qz + sx * sz);
      S[5] += k * (ay * az + by * bz + qy * qz + sy * sz);
    }
    if (!(area > 0)) continue;
    const mx = cx / area, my = cy / area, mz = cz / area;
    const C = [
      S[0] - area * mx * mx, S[1] - area * my * my, S[2] - area * mz * mz,
      S[3] - area * mx * my, S[4] - area * mx * mz, S[5] - area * my * mz,
    ];
    const tr = C[0] + C[1] + C[2];
    raw.push({ area, c: [mx + ox, my + oy, mz + oz], I: [tr - C[0], tr - C[1], tr - C[2], -C[3], -C[4], -C[5]] });
  }
  return raw.sort((x, y) => y.area - x.area).slice(0, limit).map(({ area, c, I }) => {
    const { values: moments, axes } = eigenSym3(I);
    const scale = Math.max(moments[2], 1e-12);
    const low = moments[1] - moments[0] > 0.05 * scale;
    const high = moments[2] - moments[1] > 0.05 * scale;
    return { area, c, axes, moments, distinct: low && high, unique: high && !low ? 2 : low && !high ? 0 : -1 };
  });
}

const samePose = (a: Pose, b: Pose, reach: number) =>
  dot(a.r[0], b.r[0]) + dot(a.r[1], b.r[1]) + dot(a.r[2], b.r[2]) > 2.997 &&
  Math.hypot(...sub(a.t, b.t)) <= Math.max(0.5, 0.02 * reach);

const relDiff = (x: number, y: number) => Math.abs(x - y) / Math.max(Math.abs(x), Math.abs(y), 1e-12);
const dist3 = (x: number[], y: number[]) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

// Candidate poses built from matching individual bodies (and pairs/triples when a body is round or symmetric).
function bodyStarts(a: Body, b: Body): Pose[] {
  const sa = shellBodies(a), sb = shellBodies(b);
  if (sa.length < 2 || sb.length < 2) return [];
  const span = Math.max(1, ...sa.flatMap((x) => sa.map((y) => dist3(x.c, y.c))));
  const out: Pose[] = [], maxPoses = 32;
  const push = (pose: Pose, limit = maxPoses - 1) => {
    if (out.length >= limit || out.some((other) => samePose(pose, other, span))) return;
    out.push(pose);
  };
  // 1. Pairs of bodies with three distinct principal moments.
  const distinct: { x: Shell; y: Shell; cost: number }[] = [];
  for (const x of sa) for (const y of sb) {
    if (!x.distinct || !y.distinct) continue;
    const cost = relDiff(x.area, y.area);
    if (cost <= 0.2) distinct.push({ x, y, cost });
  }
  distinct.sort((u, v) => u.cost - v.cost);
  for (const { x, y } of distinct) {
    for (const [f, g] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const rx = scale(y.axes[0], f), ry = scale(y.axes[1], g);
      push(turn(x.axes, [rx, ry, cross(rx, ry)], x.c, y.c));
    }
  }
  // 2. A body with a unique axis (e.g. cylinder or spacer) plus the direction to a second body.
  const pairs: { x1: Shell; y1: Shell; v1: number[]; v2: number[]; cost: number }[] = [];
  for (const x1 of sa) for (const y1 of sb) {
    if (x1.unique < 0 || y1.unique < 0) continue;
    const a1 = relDiff(x1.area, y1.area);
    if (a1 > 0.2) continue;
    for (const x2 of sa) {
      if (x2 === x1) continue;
      const v1 = sub(x2.c, x1.c), d1 = Math.hypot(...v1);
      if (d1 < 1e-3 || Math.abs(dot(unit(v1), x1.axes[x1.unique])) > 0.97) continue;
      for (const y2 of sb) {
        if (y2 === y1) continue;
        const a2 = relDiff(x2.area, y2.area);
        if (a2 > 0.25) continue;
        const v2 = sub(y2.c, y1.c), d2 = Math.hypot(...v2);
        if (d2 < 1e-3 || Math.abs(dot(unit(v2), y1.axes[y1.unique])) > 0.97) continue;
        const dd = Math.abs(d1 - d2);
        if (dd > Math.max(2, 0.1 * Math.max(d1, d2))) continue;
        pairs.push({ x1, y1, v1, v2, cost: a1 + 0.5 * a2 + dd / span });
      }
    }
  }
  pairs.sort((u, v) => u.cost - v.cost);
  for (const { x1, y1, v1, v2 } of pairs) {
    for (const f of [1, -1]) {
      push(turn(frame(scale(x1.axes[x1.unique], f), v1), frame(y1.axes[y1.unique], v2), x1.c, y1.c));
    }
  }
  // 3. Non-collinear triples of bodies for spherically symmetric or coaxial shapes.
  if (sa.length >= 3 && sb.length >= 3 && out.length < maxPoses) {
    const triples: { x1: Shell; y1: Shell; p1: number[]; q1: number[]; p2: number[]; q2: number[]; cost: number }[] = [];
    const lim = Math.min(sa.length, 4), limB = Math.min(sb.length, 4);
    for (let i = 0; i < lim; i++) for (let j = i + 1; j < lim; j++) for (let k = j + 1; k < lim; k++) {
      const [x1, x2, x3] = [sa[i], sa[j], sa[k]];
      const p1 = sub(x2.c, x1.c), p2 = sub(x3.c, x1.c), d1 = Math.hypot(...p1), d2 = Math.hypot(...p2);
      if (d1 < 1e-3 || d2 < 1e-3 || Math.abs(dot(unit(p1), unit(p2))) > 0.97) continue;
      for (let u = 0; u < limB; u++) for (let v = 0; v < limB; v++) {
        if (v === u) continue;
        for (let w = 0; w < limB; w++) {
          if (w === u || w === v) continue;
          const [y1, y2, y3] = [sb[u], sb[v], sb[w]];
          const cA = relDiff(x1.area, y1.area) + relDiff(x2.area, y2.area) + relDiff(x3.area, y3.area);
          if (cA > 0.6) continue;
          const q1 = sub(y2.c, y1.c), q2 = sub(y3.c, y1.c), e1 = Math.hypot(...q1), e2 = Math.hypot(...q2);
          if (e1 < 1e-3 || e2 < 1e-3 || Math.abs(dot(unit(q1), unit(q2))) > 0.97) continue;
          if (Math.abs(d1 - e1) > Math.max(2, 0.1 * Math.max(d1, e1))) continue;
          if (Math.abs(d2 - e2) > Math.max(2, 0.1 * Math.max(d2, e2))) continue;
          if (Math.abs(dist3(x2.c, x3.c) - dist3(y2.c, y3.c)) > Math.max(2, 0.1 * Math.max(d1, d2))) continue;
          triples.push({ x1, y1, p1, q1, p2, q2, cost: cA });
        }
      }
    }
    triples.sort((u, v) => u.cost - v.cost);
    for (const { x1, y1, p1, q1, p2, q2 } of triples) push(turn(frame(p1, p2), frame(q1, q2), x1.c, y1.c));
  }
  // 4. Identity alignment at the best-matched body pair for small turns (slot reserved).
  const best = sa.flatMap((x) => sb.map((y) => ({ x, y, cost: relDiff(x.area, y.area) }))).sort((u, v) => u.cost - v.cost)[0];
  if (best) push(turn(IDENTITY, IDENTITY, best.x.c, best.y.c), maxPoses);
  return out;
}

// The turns to try: identity, along the main axes and, when two moments are so close that the axes mean
// little, around them in steps and by the largest flat faces.
function starts(a: Body, b: Body, steps: number) {
  const out: Pose[] = [];
  const add = (from: number[][], to: number[][]) => out.push(turn(from, to, a.c, b.c));
  add(IDENTITY, IDENTITY);
  for (const [f, g] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const x = scale(b.axes[0], f), y = scale(b.axes[1], g);
    add(a.axes, [x, y, cross(x, y)]);
  }
  const close = [0, 1, 2].filter((k) => Math.abs(b.moments[(k + 1) % 3] - b.moments[(k + 2) % 3]) < 0.05 * b.moments[2]);
  if (!close.length) return out;
  for (const k of close) {
    const i = (k + 1) % 3, j = (k + 2) % 3;
    for (let step = 0; step < steps; step++) {
      const angle = (step * 2 * Math.PI) / steps;
      for (const f of [1, -1]) {
        const to: number[][] = [];
        to[k] = scale(b.axes[k], f);
        to[i] = plus(scale(b.axes[i], Math.cos(angle)), scale(b.axes[j], Math.sin(angle)));
        to[j] = cross(to[k], to[i]);
        add(a.axes, to);
      }
    }
  }
  const fa = flats(a), fb = flats(b);
  const one = fa[0], two = fa.find((f) => Math.abs(dot(f.n, one.n)) < 0.97);
  if (!two) return out;
  const like = (x: { area: number }, y: { area: number }) => Math.abs(x.area - y.area) < 0.15 * Math.max(x.area, y.area);
  for (const p of fb) {
    for (const q of fb) {
      if (like(p, one) && like(q, two) && Math.abs(dot(p.n, q.n) - dot(one.n, two.n)) < 0.03) add(frame(one.n, two.n), frame(p.n, q.n));
    }
  }
  return out;
}

// The way to lay a over b that leaves the least between them, or null if the allowance ran out. It
// says nothing about how much that is: the surfaces have to be measured there.
export function lay(a: Body, b: Body, allowance: Allowance): Pose | null {
  const treeOf = ({ positions, index }: Body) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(positions, 3));
    g.setIndex(new BufferAttribute(index, 1));
    const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
    return nearestOn(new MeshBVH(g, options));
  };
  const onto = treeOf(b), from = treeOf(a);
  const point = new Vector3(), hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const nearest = (on: ReturnType<typeof nearestOn>, p: number[]) => {
    allowance.points--;
    on(point.set(p[0], p[1], p[2]), hit);
    return hit.distance;
  };
  // Moves the points a little closer to the surface: one least-squares step along the directions to
  // it. The points that are furthest away need not count, because the shapes may differ there.
  const refine = (pose: Pose, points: number[][], keep = 0.9): Way & { moved: number } => {
    const hits = points.map((x) => {
      const p = apply(pose, x), d = nearest(onto, p), f = 3 * hit.faceIndex, { x: hx, y: hy, z: hz } = hit.point;
      const n = d < 1e-6 ? unit(area(b.positions, b.index[f], b.index[f + 1], b.index[f + 2])) : [(p[0] - hx) / d, (p[1] - hy) / d, (p[2] - hz) / d];
      return { p, n, d };
    }).sort((x, y) => x.d - y.d);
    const miss = hits.reduce((sum, { d }) => sum + d, 0) / hits.length;
    hits.length = Math.ceil(hits.length * keep);
    const centre = scale(hits.reduce((sum, { p }) => plus(sum, p), [0, 0, 0]), 1 / hits.length);
    const m = Array.from({ length: 6 }, () => new Float64Array(7)), row = new Float64Array(7); // for a small turn and a shift
    for (const { p, n, d } of hits) {
      row.set(cross(sub(p, centre), n));
      row.set(n, 3);
      row[6] = -d;
      for (let r = 0; r < 6; r++) for (let c = r; c < 7; c++) m[r][c] += row[r] * row[c];
    }
    for (let r = 0; r < 6; r++) for (let c = 0; c < r; c++) m[r][c] = m[c][r];
    for (let i = 0; i < 6; i++) m[i][i] = m[i][i] * 1.001 + 1e-6; // a round part can turn freely: keep such turns small
    for (let i = 0; i < 6; i++) { // no pivot needed: the matrix is positive definite
      for (let r = 0; r < 6; r++) {
        if (r === i) continue;
        const f = m[r][i] / m[i][i];
        for (let c = i; c < 7; c++) m[r][c] -= f * m[i][c];
      }
    }
    const x = m.map((line, i) => line[6] / line[i]), angle = Math.hypot(x[0], x[1], x[2]), axis = unit(x);
    const sin = Math.sin(Math.min(angle, 0.5)), cos = Math.cos(Math.min(angle, 0.5));
    const spin = (v: number[]) => plus(plus(scale(v, cos), scale(cross(axis, v), sin)), scale(axis, dot(axis, v) * (1 - cos)));
    const next = (p: number[]) => plus(plus(spin(sub(p, centre)), centre), x.slice(3));
    const columns = [0, 1, 2].map((c) => spin([pose.r[0][c], pose.r[1][c], pose.r[2][c]]));
    const moved = hits.reduce((most, { p }) => { const by = sub(next(p), p); return Math.max(most, dot(by, by)); }, 0);
    return { pose: { r: [0, 1, 2].map((i) => columns.map((column) => column[i])), t: next(pose.t) }, miss, moved: Math.sqrt(moved) };
  };
  const settle = (way: Way, points: number[][], most: number, keep?: number) => {
    for (let i = 0; i < most; i++) {
      const next = refine(way.pose, points, keep);
      way = next;
      if (next.moved < 1e-3) break;
    }
    return way;
  };

  const few = pointsOn(a, 80), some = pointsOn(a, 150), byMiss = (x: Way, y: Way) => x.miss - y.miss;
  const pickWays = (list: Way[], keep: number) => {
    const sorted = list.sort(byMiss);
    if (sorted.length <= keep) return sorted;
    // Keep the smallest rotation among poses that nearly tie the best fit.
    const cutoff = sorted[0].miss * 1.02;
    const tied = sorted.filter((w) => w.miss <= cutoff).sort((x, y) => angleOf(x.pose) - angleOf(y.pose));
    const chosen = new Set(tied.slice(0, keep));
    for (const w of sorted) {
      if (chosen.size >= keep) break;
      chosen.add(w);
    }
    return [...chosen].sort(byMiss);
  };
  const body = bodyStarts(a, b);
  const score = (poses: Pose[], points: number[][]) =>
    poses.map((pose) => ({ pose, miss: points.reduce((sum, p) => sum + nearest(onto, apply(pose, p)), 0) })).sort(byMiss);
  const first = score(score([...body, ...starts(a, b, 36)], pointsOn(a, 25)).slice(0, 30).map(({ pose }) => pose), few);
  if (allowance.points < 0) return null;
  let ways: Way[] = [];
  for (const start of first.slice(0, 14)) {
    const way = settle(start, few, 3), { r } = way.pose;
    if (!ways.some(({ pose }) => dot(r[0], pose.r[0]) + dot(r[1], pose.r[1]) + dot(r[2], pose.r[2]) > 2.997)) ways.push(way); // 3 degrees
  }
  ways = pickWays(ways, 12);
  while (ways.length > 3) ways = pickWays(ways.map((way) => settle(way, some, 3)), Math.ceil(ways.length / 2));
  // Preserve top un-drifted multi-body frame starts so an edited body cannot pull the pose off unchanged bodies.
  const refined: Way[] = [];
  for (const start of ways) {
    if (allowance.points < 0) return null;
    refined.push(settle(start, some, 20));
  }
  if (body.length) {
    if (allowance.points < 0) return null;
    const known = new Map(first.map((w) => [w.pose, w]));
    const scoredBody: Way[] = [];
    for (const pose of body) {
      const prev = known.get(pose);
      if (prev) scoredBody.push(prev);
      else {
        if (allowance.points < 0) return null;
        scoredBody.push({ pose, miss: few.reduce((sum, p) => sum + nearest(onto, apply(pose, p)), 0) });
      }
    }
    for (const start of pickWays(scoredBody, 8)) {
      const { r } = start.pose;
      if (!refined.some(({ pose }) => dot(r[0], pose.r[0]) + dot(r[1], pose.r[1]) + dot(r[2], pose.r[2]) > 2.999999 && Math.hypot(...sub(start.pose.t, pose.t)) < 1e-3))
        refined.push(start);
    }
  }
  // A plate with one small hole nearly fits in four ways, so only the whole surface tells which is right.
  // For multi-body meshes, area-weighted sampling prevents a heavily tessellated edited body from dominating.
  const many = body.length ? [pointsOn(a, 600, 0), pointsOn(b, 600, 0)] : [pointsOn(a, 600), pointsOn(b, 600)];
  const pickBest = (list: { way: Way; out: number; l1: number; n: number }[]) => {
    const valid = list.filter((w) => Number.isFinite(w.l1) && Number.isFinite(w.out));
    if (!valid.length) return list[0].way;
    const minOut = Math.min(...valid.map((w) => w.out));
    const closeOut = body.length ? valid.filter((w) => w.out <= minOut + Math.max(2, 0.015 * w.n)) : valid;
    const minL1 = Math.min(...closeOut.map((w) => w.l1));
    const byL1 = closeOut.filter((w) => w.l1 <= minL1 * (body.length ? 1.06 : 1.03));
    const minAngle = Math.min(...byL1.map((w) => angleOf(w.way.pose)));
    return byL1
      .filter((w) => angleOf(w.way.pose) <= minAngle + 0.1)
      .reduce((x, y) => (y.l1 < x.l1 ? y : x)).way;
  };
  const measureWay = (way: Way, pa: number[][], pb: number[][]) => {
    const back = inverse(way.pose);
    let out = 0, l1 = 0;
    for (const p of pa) { const d = nearest(onto, apply(way.pose, p)); l1 += d; if (d > 0.05) out++; }
    for (const p of pb) { const d = nearest(from, apply(back, p)); l1 += d; if (d > 0.05) out++; }
    return { way, out, l1, n: pa.length + pb.length };
  };
  const scored: { way: Way; out: number; l1: number; n: number }[] = [];
  for (const way of refined) {
    if (allowance.points < 0) return null;
    scored.push(measureWay(way, many[0], many[1]));
  }
  let best = pickBest(scored);
  // The many small triangles of a hole that became wider pull the part to one side of it, and a thin
  // plate has too little on its sides to pull it back. The least distance on average is right there.
  const even = pointsOn(a, 300, 0), back = pointsOn(b, 300, 0);
  const finalWays = [best, settle(best, even, 20), settle(best, even, 20, 1)];
  const last = finalWays.map((way) => measureWay(way, even, back));
  best = pickBest(last);
  return allowance.points < 0 ? null : best.pose;
}

// Lays pairs of parts over each other. Copies of a part are only searched for once.
export function layer(allowance: Allowance) {
  const kinds: Body[] = [], laid = new Map<Body, Map<Body, Pose | null>>();
  const copyOf = (part: Body) => {
    for (const kind of kinds) {
      const same = sameMesh(kind, part);
      if (same && same.gap < 1e-3) return { kind, pose: same.pose };
    }
    kinds.push(part);
    return { kind: part, pose: { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] } };
  };
  return (a: Body, b: Body): Pose | null => {
    const one = copyOf(a), two = copyOf(b);
    if (one.kind === two.kind) return after(two.pose, inverse(one.pose));
    const known = laid.get(one.kind) ?? new Map<Body, Pose | null>();
    laid.set(one.kind, known);
    if (!known.has(two.kind)) known.set(two.kind, allowance.points > 0 ? lay(one.kind, two.kind, allowance) : null);
    const pose = known.get(two.kind)!;
    return pose && after(two.pose, after(pose, inverse(one.pose)));
  };
}
