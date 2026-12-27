// A narrow, bounded continuous surface proof for common rectilinear planar
// meshes. Oriented triangle boundaries cancel inside a triangulation, even
// where a long horizontal/vertical edge meets several shorter edges.
import { Line3, Vector3, Triangle } from "three";
import type { ParsedPart } from "../approx/diff.ts";

type P = [number, number];
type Span = [number, number];
type Directed = { from: P; to: P };
type Line = { axis: 0 | 1; fixed: number; events: Map<number, number> };
type Witness = { from: 0 | 1; point: Vector3; face: number; distance: number };
type Proof = { lower: number; upper: number; complete: boolean; witnesses: Witness[]; pad: number; edges: [Line3[], Line3[]] };
const key = (p: P) => p.join(",");
const lineKey = (axis: 0 | 1, fixed: number) => axis + ":" + fixed;
const add = <K>(map: Map<K, number>, k: K, v: number) => map.set(k, (map.get(k) ?? 0) + v);
const cross = (a: P, b: P, c: P) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

// True only when these actual triangle edge intervals cover the entire segment.
function covered(spans: Span[] = [], lo: number, hi: number) {
  let at = lo;
  for (const [from, to] of spans) {
    if (from > at) return false;
    if (to > at) at = to;
    if (at >= hi) return true;
  }
  return false;
}

export const planarFaceLimit = 10000;

export function planarRectangles(a: ParsedPart, b: ParsedPart, shift: Vector3, tolerance: number): Proof | undefined {
  if (!Number.isFinite(tolerance) || tolerance <= 0 || !a.index.length || !b.index.length || (a.index.length + b.index.length) / 3 > planarFaceLimit) return;
  const parts = [a, b], offsets = [shift, new Vector3()];
  let scale = Math.max(1, ...shift.toArray().map(Math.abs));
  for (const [side, { positions, index }] of parts.entries()) for (const i of index)
    for (let axis = 0; axis < 3; axis++) scale = Math.max(scale, Math.abs(positions[3 * i + axis]), Math.abs(positions[3 * i + axis] + offsets[side].getComponent(axis)));
  const pad = scale * Number.EPSILON * 2048;
  if (!Number.isFinite(pad) || pad > tolerance / 32) return;
  // Exact shared axis-aligned plane; no snapping or approximate edge welding.
  const origin = new Vector3().fromArray(b.positions, 3 * b.index[0]).toArray();
  const constant = [0, 1, 2].find(axis => parts.every(({ positions, index }, side) =>
    index.every(i => positions[3 * i + axis] + offsets[side].getComponent(axis) === origin[axis])));
  if (constant === undefined) return;
  const axes = [0, 1, 2].filter(axis => axis !== constant);
  const project = (positions: ArrayLike<number>, index: number, side: number): P =>
    axes.map(axis => positions[3 * index + axis] + offsets[side].getComponent(axis)) as P;
  const point = (p: P) => new Vector3().fromArray(origin).setComponent(axes[0], p[0]).setComponent(axes[1], p[1]);
  const lines = new Map<string, Line>(), diagonal = new Map<string, number>();
  const edges = [new Map<string, Span[]>(), new Map<string, Span[]>()];
  for (const [side, { positions, index }] of parts.entries()) {
    for (let f = 0; f < index.length; f += 3) {
      const triangle = [0, 1, 2].map(i => project(positions, index[f + i], side));
      const orientation = cross(triangle[0], triangle[1], triangle[2]);
      const longest = Math.max(...triangle.map((p, i) => Math.hypot(p[0] - triangle[(i + 1) % 3][0], p[1] - triangle[(i + 1) % 3][1])));
      if (!Number.isFinite(orientation) || Math.abs(orientation) <= pad * Math.max(1, longest)) return;
      if (orientation < 0) [triangle[1], triangle[2]] = [triangle[2], triangle[1]];
      for (let i = 0; i < 3; i++) {
        const from = triangle[i], to = triangle[(i + 1) % 3], sign = side === 0 ? 1 : -1;
        const axis = from[1] === to[1] ? 0 : from[0] === to[0] ? 1 : undefined;
        if (axis === undefined) {
          const f = key(from), t = key(to);
          add(diagonal, f < t ? f + ";" + t : t + ";" + f, f < t ? sign : -sign);
          continue;
        }
        const fixed = from[1 - axis], id = lineKey(axis, fixed);
        const lo = Math.min(from[axis], to[axis]), hi = Math.max(from[axis], to[axis]);
        const line = lines.get(id) ?? { axis, fixed, events: new Map<number, number>() };
        lines.set(id, line);
        const direction = from[axis] < to[axis] ? sign : -sign;
        add(line.events, lo, direction); add(line.events, hi, -direction);
        const spans = edges[side].get(id) ?? [];
        spans.push([lo, hi]); edges[side].set(id, spans);
      }
    }
  }
  if ([...diagonal.values()].some(v => v)) return;
  const remaining: Directed[] = [];
  for (const { axis, fixed, events } of lines.values()) {
    // Removing zero net events merges collinear T-junction subdivisions.
    const sorted = [...events].filter(([, value]) => value).sort((a, b) => a[0] - b[0]);
    let count = 0;
    for (let i = 0; i < sorted.length; i++) {
      count += sorted[i][1];
      if (!count) continue;
      if (Math.abs(count) !== 1 || i + 1 >= sorted.length) return;
      const start = sorted[i][0], end = sorted[i + 1][0];
      const at = (v: number): P => axis === 0 ? [v, fixed] : [fixed, v];
      remaining.push(count === 1 ? { from: at(start), to: at(end) } : { from: at(end), to: at(start) });
      if (remaining.length > 32) return;
    }
  }
  if (!remaining.length) return { lower: 0, upper: pad, complete: true, witnesses: [], pad, edges: [[], []] };
  if (remaining.length % 4) return;
  // Any difference in the winding numbers of the two positive triangle chains
  // is now confined to these disjoint closed rectangular regions. Outside
  // the loops the winding numbers (and hence union membership) agree.
  const outgoing = new Map<string, Directed>(), incoming = new Set<string>();
  for (const edge of remaining) {
    if (outgoing.has(key(edge.from)) || incoming.has(key(edge.to))) return;
    outgoing.set(key(edge.from), edge); incoming.add(key(edge.to));
  }
  const rectangles: { lo: P; hi: P; from: 0 | 1; ring: Directed[] }[] = [];
  while (outgoing.size) {
    const first = outgoing.values().next().value!;
    const ring: Directed[] = [];
    let edge = first;
    for (let i = 0; i < 4; i++) {
      ring.push(edge); outgoing.delete(key(edge.from));
      if (i === 3) { if (key(edge.to) !== key(first.from)) return; }
      else {
        const next = outgoing.get(key(edge.to));
        if (!next) return;
        edge = next;
      }
    }
    const lo: P = [Math.min(...ring.map(e => e.from[0])), Math.min(...ring.map(e => e.from[1]))];
    const hi: P = [Math.max(...ring.map(e => e.from[0])), Math.max(...ring.map(e => e.from[1]))];
    if (lo[0] === hi[0] || lo[1] === hi[1] || ring.some(({ from }) =>
      ![lo[0], hi[0]].includes(from[0]) || ![lo[1], hi[1]].includes(from[1]))) return;
    if (rectangles.some(r => r.lo[0] <= hi[0] && lo[0] <= r.hi[0] && r.lo[1] <= hi[1] && lo[1] <= r.hi[1])) return;
    const orientation = cross(ring[0].from, ring[1].from, ring[2].from);
    if (!orientation) return;
    rectangles.push({ lo, hi, from: orientation > 0 ? 0 : 1, ring });
  }
  // For an aperture, not an isolated added sheet, the lower-coverage mesh
  // contains the full perimeter. Each interior point is at most the rectangle's
  // inradius from this known surface. The centre gives a real lower witness.
  for (const side of edges) for (const spans of side.values()) spans.sort((a, b) => a[0] - b[0]);
  const nearest = (side: number, at: Vector3) => {
    const { positions, index } = parts[side];
    const triangle = new Triangle(), near = new Vector3(), zero = new Vector3();
    let distance = Infinity, face = -1;
    for (let i = 0; i < index.length; i += 3) {
      [triangle.a, triangle.b, triangle.c].forEach((p, k) =>
        p.fromArray(positions, 3 * index[i + k]).add(offsets[side]).sub(at));
      const d = triangle.closestPointToPoint(zero, near).length();
      if (!Number.isFinite(d)) return;
      if (d < distance) { distance = d; face = i / 3; }
    }
    return { distance, face };
  };
  const witnesses: Witness[] = [];
  const cutEdges: [Line3[], Line3[]] = [[], []];
  let lower = 0, upper = pad;
  for (const { lo, hi, from, ring } of rectangles) {
    const target = 1 - from;
    for (const edge of ring) {
      const axis = edge.from[1] === edge.to[1] ? 0 : 1;
      if (!covered(edges[target].get(lineKey(axis, edge.from[1 - axis])),
        Math.min(edge.from[axis], edge.to[axis]), Math.max(edge.from[axis], edge.to[axis]))) return;
    }
    const at = point([lo[0] + (hi[0] - lo[0]) / 2, lo[1] + (hi[1] - lo[1]) / 2]);
    const source = nearest(from, at), dest = nearest(target, at);
    if (!source || !dest || source.distance > pad || !Number.isFinite(dest.distance) || source.face < 0) return;
    const radius = Math.min(hi[0] - lo[0], hi[1] - lo[1]) / 2;
    if (dest.distance > radius + pad) return;
    lower = Math.max(lower, Math.max(0, dest.distance - 2 * pad));
    upper = Math.max(upper, radius + pad);
    witnesses.push({ from, point: from === 0 ? at : at.sub(shift), face: source.face, distance: dest.distance });
    for (const edge of ring) {
      const start = point(edge.from), end = point(edge.to);
      if (from === 0) { start.sub(shift); end.sub(shift); }
      cutEdges[from].push(new Line3(start, end));
    }
  }
  return { lower, upper, complete: upper <= tolerance || (lower > tolerance && upper - lower <= tolerance / 4), witnesses, pad, edges: cutEdges };
}
