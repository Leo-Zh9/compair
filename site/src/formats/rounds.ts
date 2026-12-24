import { cornerNumbers } from "../approx/corners.ts";
import type { ParsedPart } from "../approx/diff.ts";

// Round faces of a mesh: holes, pins and rounded edges. The corners of a mesh usually lie on the true surface,
// so they give the radius and the axis exactly, however many facets there are.
export type Round = {
  along: number[]; // the direction of the axis
  c: number[]; // the point of the axis that is closest to the origin
  r: number;
  hollow: boolean; // a hole, not a pin
  full: boolean; // all around
  bulge: number; // how far off the widest place can be, if it is a band of a surface that is also curved the other way
  cut: number; // how much further in the middle of a facet lies than its corners
  from: number; // where it begins and ends along the axis
  to: number;
  triangles: number[];
};

type Bend = { a: number; b: number; along: number[]; length: number; hollow: boolean; cos: number; widths: number[]; ends: number[][]; seen: boolean }; // an edge between two facets

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => { const n = Math.hypot(...a) || 1; return a.map((v) => v / n); };

const BEND = Math.cos((46 * Math.PI) / 180); // facets that meet at more make no round face
const GENTLE = Math.cos(Math.PI / 6); // a chamfer meets a hole at more
export const EXACT = 0.004; // mm, how far a corner can be off its circle, for the rounding in a file

// The circle through points in a plane, by least squares.
function circle(points: number[][]) {
  const n = points.length, [mx, my] = [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / n);
  let [xx, xy, yy, xz, yz] = [0, 0, 0, 0, 0];
  for (const p of points) {
    const [x, y] = [p[0] - mx, p[1] - my], z = x * x + y * y;
    xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z;
  }
  const det = xx * yy - xy * xy;
  if (!(det > 1e-12 * (xx + yy) ** 2)) return;
  const [a, b] = [(xz * yy - yz * xy) / (2 * det), (yz * xx - xz * xy) / (2 * det)];
  return { x: a + mx, y: b + my, r: Math.sqrt(a * a + b * b + (xx + yy) / n) };
}

export function roundsOf({ positions: p, index }: Pick<ParsedPart, "positions" | "index">): Round[] {
  const [one, two] = [cornerNumbers(p), cornerNumbers(p, 11)], ids = new Map<number, number>();
  const corner = one.map((_, i) => {
    const key = (one[i] >>> 0) * 2 ** 21 + (two[i] >>> 11);
    return ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  });
  const at = (i: number) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]], faces = index.length / 3;
  const areas = new Float64Array(faces); // twice as large
  const normals = Array.from({ length: faces }, (_, t) => {
    const a = at(index[3 * t]), n = cross(sub(at(index[3 * t + 1]), a), sub(at(index[3 * t + 2]), a));
    areas[t] = Math.hypot(n[0], n[1], n[2]);
    return unit(n);
  });
  // The facets of a round face meet in edges that all run along its axis. They hang together over those, and
  // over the diagonals of their flat pieces.
  const next = Uint32Array.from({ length: faces }, (_, t) => t);
  const root = (t: number) => { while (next[t] !== t) t = next[t] = next[next[t]]; return t; };
  const edges = new Map<number, number>(), bends: Bend[] = [];
  for (let t = 0; t < faces; t++) for (let k = 0; k < 3; k++) {
    const [i, j] = [index[3 * t + k], index[3 * t + ((k + 1) % 3)]], key = Math.min(corner[i], corner[j]) * ids.size + Math.max(corner[i], corner[j]);
    const other = edges.get(key);
    if (other === undefined) { edges.set(key, 3 * t + k); continue; }
    const u = Math.floor(other / 3), cos = dot(normals[t], normals[u]);
    if (cos > 1 - 1e-7) { next[root(t)] = root(u); continue; }
    if (!(cos > BEND)) continue;
    const line = sub(at(j), at(i)), length = Math.hypot(line[0], line[1], line[2]);
    if (length < 1e-4) continue;
    const tip = at(index[3 * u + ((other % 3) + 2) % 3]);
    bends.push({ a: t, b: u, along: line.map((v) => v / length), length, hollow: dot(sub(tip, at(i)), normals[t]) > 0, cos, widths: [t, u].map((s) => areas[s] / length), ends: [at(i), at(j)], seen: false });
  }
  const ways = new Map<number, { along: number[]; bends: Bend[] }[]>(), pieces = new Map<number, number[]>();
  for (const bend of bends) {
    [bend.a, bend.b] = [root(bend.a), root(bend.b)];
    for (const flat of bend.a === bend.b ? [bend.a] : [bend.a, bend.b]) {
      const list = ways.get(flat) ?? ways.set(flat, []).get(flat)!, same = list.find((way) => Math.abs(dot(way.along, bend.along)) > 1 - 1e-5);
      if (same) same.bends.push(bend);
      else list.push({ along: bend.along, bends: [bend] });
    }
  }
  for (let t = 0; t < faces; t++) if (ways.has(root(t))) (pieces.get(root(t)) ?? pieces.set(root(t), []).get(root(t))!).push(t);
  const out: Round[] = [];
  for (const first of bends) {
    if (first.seen) continue;
    const list = [first], members = new Set([first.a, first.b]);
    first.seen = true;
    for (const bend of list) for (const flat of [bend.a, bend.b])
      for (const more of ways.get(flat)!.find((way) => Math.abs(dot(way.along, first.along)) > 1 - 1e-5)?.bends ?? [])
        if (!more.seen && more.hollow === first.hollow) { more.seen = true; list.push(more); members.add(more.a).add(more.b); }
    if (list.length < 4) continue;
    // The axis, from the longest edge, and the corners seen along it.
    let { along } = list.reduce((x, y) => (x.length >= y.length ? x : y));
    if (along[along.findIndex((v) => Math.abs(v) > 0.3)] < 0) along = along.map((v) => -v);
    const u = unit(cross(along, Math.abs(along[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0])), w = cross(along, u);
    const spots = list.flatMap(({ ends }) => ends).map((q) => [dot(q, u), dot(q, w), dot(q, along)]);
    const found = circle(spots);
    if (!found || found.r > 500 || found.r < 10 * EXACT || spots.some(([x, y]) => Math.abs(Math.hypot(x - found.x, y - found.y) - found.r) > EXACT)) continue;
    // A piece of a pipe bend looks round as well, but its smooth ends are not square to it.
    if ([...members].some((flat) => ways.get(flat)!.some((way) => { const tilt = Math.abs(dot(way.along, along)); return tilt > 0.002 && tilt < 1 - 1e-5 && way.bends.some((bend) => bend.cos > GENTLE); }))) continue;
    const angles = [...new Set(spots.map(([x, y]) => Math.round(1e4 * Math.atan2(y - found.y, x - found.x))))].sort((x, y) => x - y);
    const steps = angles.map((v, i) => (i ? v - angles[i - 1] : v + 2e4 * Math.PI - angles[angles.length - 1]) / 1e4).sort((x, y) => x - y);
    const open = steps.pop()!, full = open < Math.PI / 3;
    if (2 * Math.PI - open < Math.PI / 3) continue; // too little of it for an exact radius
    const heights = spots.map((q) => q[2]);
    const tall = heights.reduce((x, y) => Math.max(x, y)) - heights.reduce((x, y) => Math.min(x, y));
    const across = [...members].flatMap((flat) => ways.get(flat)!.flatMap((way) => (Math.abs(dot(way.along, along)) > 0.5 ? [] : way.bends)));
    out.push({
      bulge: across.reduce((most, { a, cos, widths }) => Math.max(most, Math.min(tall / 2, widths[members.has(a) ? 1 : 0]) * Math.sqrt(1 / cos ** 2 - 1)), 0),
      along, c: u.map((v, i) => v * found.x + w[i] * found.y), r: found.r, hollow: first.hollow, full,
      cut: found.r * (1 - Math.cos((full ? open : steps[steps.length - 1]) / 2)),
      from: heights.reduce((x, y) => Math.min(x, y)), to: heights.reduce((x, y) => Math.max(x, y)),
      triangles: [...members].flatMap((flat) => pieces.get(flat)!).filter((t) => Math.abs(dot(normals[t], along)) < 1e-3),
    });
  }
  return out;
}

export type Resized = { before: Round; after: Round; mm: number; sized: boolean; way: number[] };

// Round faces that are another size than before, or lie elsewhere. The parts are laid on each other with the
// shift. After a move that is only right to within some hundredths of a millimetre, so then only what most of the
// faces do not share counts as moved.
export function changedRounds(old: Round[], now: Round[], shift: number[], moved: boolean, least: number, ours: [boolean, boolean]): Resized[] {
  const apart = (a: Round, b: Round) => {
    const way = sub(b.c, a.c.map((v, i) => v + shift[i])), along = dot(way, b.along);
    return way.map((v, i) => v - along * b.along[i]);
  };
  const like = (a: Round, b: Round) => a.hollow === b.hollow && a.full === b.full && Math.abs(dot(a.along, b.along)) > 1 - 1e-5 &&
    Math.min(a.to + dot(shift, b.along), b.to) - Math.max(a.from + dot(shift, b.along), b.from) > 0.3 * Math.min(a.to - a.from, b.to - b.from);
  let drift = [0, 0, 0];
  if (moved) {
    const ways = now.flatMap((b) => old.filter((a) => like(a, b) && Math.abs(a.r - b.r) < EXACT).map((a) => apart(a, b)).filter((way) => Math.hypot(...way) < 0.1).slice(0, 1));
    drift = [0, 1, 2].map((i) => ways.map((way) => way[i]).sort((x, y) => x - y)[ways.length >> 1] ?? 0);
  }
  const off = (a: Round, b: Round) => Math.hypot(...sub(apart(a, b), drift.map((v, i) => v - dot(drift, b.along) * b.along[i])));
  const known = now.map((b) => old.findIndex((a) => like(a, b) && Math.abs(a.r - b.r) <= EXACT && off(a, b) <= (moved ? 0.02 : 2 * EXACT))), taken = new Set(known);
  // Some exporters put the corners outside, so that the facets touch the circle, or in between. An unchanged face
  // with other facets shows that these files do not.
  const usual = known.some((k, i) => k >= 0 && Math.abs(old[k].cut - now[i].cut) > 2 * EXACT);
  const inner = ({ r, cut }: Round, side: number) => (usual || ours[side] ? r : r - cut);
  return now.flatMap((b, i) => {
    if (known[i] >= 0) return [];
    const near = old.map((a, k) => ({ a, k, size: Math.abs(a.r - b.r), away: off(a, b), sure: Math.max(inner(b, 1) - a.r, inner(a, 0) - b.r) - Math.max(a.bulge, b.bulge) }))
      .filter(({ a, k, size, away, sure }) => !taken.has(k) && like(a, b) && away <= 0.5 && size <= Math.max(0.5, 0.3 * a.r) && (sure >= least || (away >= (moved ? 0.03 : least) && (!moved || now.length > 3))))
      .sort((x, y) => x.size + x.away - y.size - y.away)[0];
    if (!near) return [];
    taken.add(near.k);
    return [{ before: near.a, after: b, mm: near.size + (moved && near.away < 0.03 ? 0 : near.away), way: apart(near.a, b), sized: near.size <= EXACT || near.size - near.sure <= 0.1 * near.size }];
  });
}
