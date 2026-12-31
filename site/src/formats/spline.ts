// Read, draw and compare the splines of a drawing.
import { CatmullRomCurve3, Vector3 } from "three";
import { bounds, samePoint, tolerance, type Point, type Shape } from "./entities.ts";

export type Curve = {
  closed?: boolean; // only fit points need the flag
  ends?: Point[]; // directions at both ends of a curve through fit points, 0, 0 where the file has none
  degree?: number; // with knots from 0 to 1 and one weight per control point
  knots?: number[];
  weights?: number[];
  at: (t: number) => Point;
  times: number[];
  path: Point[]; // the point at each time
  long: number;
  rough?: boolean; // true when adaptive sampling reached its point budget
};

const MAX_PATH_POINTS = 200_000;
const MAX_STRAY_SAMPLES = 4_096;
const MAX_BVH_NODES = 500_000;
const MAX_AWAY_EVALS = 16_000;
const MAX_STRAY_CHECKS = 400_000;
const MAX_INDEX_EDGES = 200_000;
const LEAF_SIZE = 8;
const SLACK_EPS = 1e-6;
const INCONCLUSIVE = "could not be fully compared within the comparison limit";

const length = (v: Point) => Math.hypot(v[0], v[1]);
const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);

function sampled(curve: Omit<Curve, "path" | "long">, points: Point[]): Shape {
  const { at } = curve,
    times = [0],
    path: Point[] = [at(0)];
  let long = 0,
    rough = false;
  // Halve each step that bends more than about 14 degrees, as next to a tight corner.
  const add = (to: number, q: Point, depth: number) => {
    if (rough) return;
    const from = times[times.length - 1],
      p = path[path.length - 1],
      middle = (from + to) / 2,
      m = at(middle),
      straight = dist(q[0], q[1], p[0], p[1]),
      halves = dist(m[0], m[1], p[0], p[1]) + dist(q[0], q[1], m[0], m[1]);
    if (depth && halves > 1.002 * straight + 1e-6) {
      if (path.length >= MAX_PATH_POINTS) {
        rough = true;
        return;
      }
      add(middle, m, depth - 1);
      if (!rough) add(to, q, depth - 1);
      return;
    }
    times.push(to);
    path.push(q);
    long += (4 * halves - straight) / 3; // what ever shorter steps would add up to
  };
  for (let i = 1; i < curve.times.length && !rough; i++) {
    const t = curve.times[i];
    add(t, at(t), 8);
  }
  if (rough && times[times.length - 1] !== 1) {
    times.push(1);
    path.push(at(1));
  }
  // The control points bound the curve, whichever way round it is written.
  return {
    kind: "SPLINE",
    points,
    extents: bounds(points),
    curve: { ...curve, times, path, long, ...(rough ? { rough } : {}) },
  };
}

export function spline(points: Point[], degree: number, knots: number[], weights: number[]) {
  const n = points.length,
    first = knots[degree],
    size = knots[n] - first;
  if (
    !(Number.isInteger(degree) && degree >= 1 && degree <= 25 && n > degree && knots.length === n + degree + 1) ||
    !(size > 0) ||
    knots.some((k, i) => k < knots[i - 1]) ||
    weights.length !== n ||
    !weights.every((w) => w > 0)
  )
    throw new Error("Invalid DXF spline.");
  knots = knots.map((k) => (k - first) / size);
  const heaviest = weights.reduce((a, b) => Math.max(a, b));
  weights = weights.map((w) => w / heaviest);

  // Reuse scratch storage across evaluations; at() returns a fresh tuple.
  const d = new Float64Array(3 * (degree + 1));

  // De Boor's algorithm
  const at = (t: number): Point => {
    let k = degree;
    for (let end = n; end - k > 1; ) {
      const middle = (k + end) >> 1;
      if (knots[middle] <= t) k = middle;
      else end = middle;
    }
    while (knots[k] === knots[k + 1]) k--;
    // x, y and weight of each point that shapes this span
    for (let j = 0; j <= degree; j++) {
      const i = k - degree + j,
        w = weights[i],
        o = 3 * j;
      d[o] = points[i][0] * w;
      d[o + 1] = points[i][1] * w;
      d[o + 2] = w;
    }
    for (let r = 1; r <= degree; r++)
      for (let j = degree; j >= r; j--) {
        const i = k - degree + j,
          f = (t - knots[i]) / (knots[i + degree - r + 1] - knots[i]),
          g = 1 - f,
          o = 3 * j;
        d[o] = d[o] * f + d[o - 3] * g;
        d[o + 1] = d[o + 1] * f + d[o - 2] * g;
        d[o + 2] = d[o + 2] * f + d[o - 1] * g;
      }
    const last = 3 * degree,
      w = d[last + 2];
    return [d[last] / w, d[last + 1] / w];
  };

  // Draw as finely as a circle. The turn at each control point is shared by the spans that it shapes.
  const drawn = Array.from({ length: n - degree }, (_, i) => degree + i).filter((k) => knots[k] < knots[k + 1]);
  const turns = points.map((p, i) => {
    if (!i || i === n - 1) return 0;
    const [a, b] = [minus(p, points[i - 1]), minus(points[i + 1], p)];
    let shared = 0;
    for (let k = Math.max(degree, i + 1); k < Math.min(n, i + degree); k++) shared += +(knots[k] < knots[k + 1]);
    return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) / Math.max(1, shared);
  });
  const times = [0];
  for (const k of drawn) {
    const turned = turns.slice(k - degree + 1, k).reduce((sum, v) => sum + v, 0);
    const steps = Math.min(64, Math.max(1, Math.ceil(turned / (Math.PI / 32) - 1e-6)));
    for (let i = 1; i <= steps; i++) times.push(knots[k] + ((knots[k + 1] - knots[k]) * i) / steps);
  }
  return sampled({ degree, knots, weights, at, times }, points);
}

// Without control points the file leaves the exact curve open. Draw a smooth one through the points.
export function fitted(points: Point[], closed: boolean, ends: Point[]) {
  if (points.length < 2) throw new Error("Invalid DXF spline.");
  const smooth = new CatmullRomCurve3(points.map(([x, y]) => new Vector3(x, y, 0)), closed);
  const steps = 12 * (closed ? points.length : points.length - 1);
  const target = new Vector3();
  const at = (t: number): Point => {
    smooth.getPoint(t, target);
    return [target.x, target.y];
  };
  return sampled({ closed, ends, at, times: Array.from({ length: steps + 1 }, (_, i) => i / steps) }, points);
}

export const describeCurve = ({ curve }: Shape) => +curve!.long.toPrecision(4) + " mm long";

// Fast key for stacking identical spline definitions without serializing sampled paths.
export function curveStackKey({ points, curve }: Shape): string {
  const { degree, closed, knots, weights, ends } = curve!;
  const parts = [
    degree === undefined ? "fit" : String(degree),
    closed ? "1" : "0",
    points.map((p) => p[0] + "," + p[1]).join(";"),
  ];
  if (knots) parts.push(knots.join(","));
  if (weights) parts.push(weights.join(","));
  if (ends) parts.push(ends.map((p) => p[0] + "," + p[1]).join(";"));
  return parts.join("|");
}

// Exact structural key that must match whenever sameShape(a, b) is true for splines.
export const alikeSplineKey = ({ points, curve }: Shape) =>
  `${curve!.degree ?? "fit"},${curve!.closed ? 1 : 0},${points.length}`;

function backward({ points, curve, ...rest }: Shape): Shape {
  const { ends, knots, weights } = curve!;
  return {
    ...rest,
    points: [...points].reverse(),
    curve: {
      ...curve!,
      ends: ends && [...ends].reverse().map(([x, y]) => [-x, -y]),
      knots: knots && [...knots].reverse().map((k) => 1 - k),
      weights: weights && [...weights].reverse(),
    },
  };
}

// Flat 2D BVH over edges of one or more curves, with each edge AABB expanded by its chord slack (+ optional margin).
type EdgeBVH = {
  count: number;
  // Per-edge data
  px: Float64Array;
  py: Float64Array;
  ax: Float64Array;
  ay: Float64Array;
  lenSq: Float64Array;
  slack: Float64Array;
  edgeIndex: Int32Array; // index into owning curve's path/times (or stackId for multi-curve index)
  // Leaf order mapping
  order: Int32Array;
  // BVH nodes: expanded AABB + child/leaf pointers
  minX: Float64Array;
  minY: Float64Array;
  maxX: Float64Array;
  maxY: Float64Array;
  left: Int32Array; // >= 0: left child node; < 0: -(start + 1)
  right: Int32Array; // >= 0: right child node; < 0: count
  nodeCount: number;
  stack: Int32Array; // scratch traversal stack
  distStack: Float64Array;
};

function pointBoxDist(x: number, y: number, minX: number, minY: number, maxX: number, maxY: number): number {
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  return dx === 0 ? dy : dy === 0 ? dx : Math.hypot(dx, dy);
}

function buildBVH(
  count: number,
  px: Float64Array,
  py: Float64Array,
  ax: Float64Array,
  ay: Float64Array,
  lenSq: Float64Array,
  slack: Float64Array,
  edgeIndex: Int32Array,
  extraMargin = 0,
): EdgeBVH {
  const order = new Int32Array(count);
  const midX = new Float64Array(count);
  const midY = new Float64Array(count);
  const eMinX = new Float64Array(count);
  const eMinY = new Float64Array(count);
  const eMaxX = new Float64Array(count);
  const eMaxY = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    order[i] = i;
    const x0 = px[i],
      y0 = py[i],
      x1 = x0 + ax[i],
      y1 = y0 + ay[i],
      s = slack[i] + extraMargin;
    midX[i] = (x0 + x1) * 0.5;
    midY[i] = (y0 + y1) * 0.5;
    eMinX[i] = (x0 < x1 ? x0 : x1) - s;
    eMaxX[i] = (x0 > x1 ? x0 : x1) + s;
    eMinY[i] = (y0 < y1 ? y0 : y1) - s;
    eMaxY[i] = (y0 > y1 ? y0 : y1) + s;
  }

  // Every split produces children of size >= floor((LEAF_SIZE + 1) / 2) = 4, so total nodes <= count / 2 < count.
  const maxNodes = Math.max(1, count);
  const minX = new Float64Array(maxNodes);
  const minY = new Float64Array(maxNodes);
  const maxX = new Float64Array(maxNodes);
  const maxY = new Float64Array(maxNodes);
  const left = new Int32Array(maxNodes);
  const right = new Int32Array(maxNodes);
  let nodeCount = 0;

  // Iterative midpoint/median build to avoid recursion overflow on large curves.
  const bNode = new Int32Array(maxNodes * 2);
  const bStart = new Int32Array(maxNodes * 2);
  const bEnd = new Int32Array(maxNodes * 2);
  let sp = 0;

  const alloc = () => nodeCount++;
  const root = alloc();
  bNode[sp] = root;
  bStart[sp] = 0;
  bEnd[sp] = count;
  sp++;

  // Scratch slice for sorting without closure overhead inside inner loop
  const sortRange = (start: number, end: number, axis: 0 | 1) => {
    const mids = axis === 0 ? midX : midY;
    // Quickselect-style median partition for O(n) average per level
    const target = (start + end) >> 1;
    let lo = start,
      hi = end - 1;
    while (lo < hi) {
      const pivot = mids[order[(lo + hi) >> 1]];
      let i = lo,
        j = hi;
      while (i <= j) {
        while (mids[order[i]] < pivot) i++;
        while (mids[order[j]] > pivot) j--;
        if (i <= j) {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          i++;
          j--;
        }
      }
      if (j < target) lo = i;
      if (target < i) hi = j;
    }
  };

  while (sp > 0) {
    sp--;
    const node = bNode[sp],
      start = bStart[sp],
      end = bEnd[sp];
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    let mx0 = Infinity,
      my0 = Infinity,
      mx1 = -Infinity,
      my1 = -Infinity;
    for (let k = start; k < end; k++) {
      const e = order[k];
      if (eMinX[e] < x0) x0 = eMinX[e];
      if (eMinY[e] < y0) y0 = eMinY[e];
      if (eMaxX[e] > x1) x1 = eMaxX[e];
      if (eMaxY[e] > y1) y1 = eMaxY[e];
      if (midX[e] < mx0) mx0 = midX[e];
      if (midY[e] < my0) my0 = midY[e];
      if (midX[e] > mx1) mx1 = midX[e];
      if (midY[e] > my1) my1 = midY[e];
    }
    minX[node] = x0;
    minY[node] = y0;
    maxX[node] = x1;
    maxY[node] = y1;
    const n = end - start;
    if (n <= LEAF_SIZE) {
      left[node] = -(start + 1);
      right[node] = n;
      continue;
    }
    const axis: 0 | 1 = mx1 - mx0 >= my1 - my0 ? 0 : 1;
    sortRange(start, end, axis);
    const mid = (start + end) >> 1;
    const lc = alloc();
    const rc = alloc();
    left[node] = lc;
    right[node] = rc;
    bNode[sp] = rc;
    bStart[sp] = mid;
    bEnd[sp] = end;
    sp++;
    bNode[sp] = lc;
    bStart[sp] = start;
    bEnd[sp] = mid;
    sp++;
  }

  return {
    count,
    px,
    py,
    ax,
    ay,
    lenSq,
    slack,
    edgeIndex,
    order,
    minX,
    minY,
    maxX,
    maxY,
    left,
    right,
    nodeCount,
    stack: new Int32Array(Math.max(64, nodeCount)),
    distStack: new Float64Array(Math.max(64, nodeCount)),
  };
}

const bvhCache = new WeakMap<Curve, EdgeBVH>();
function getCurveBVH(curve: Curve): EdgeBVH {
  let cached = bvhCache.get(curve);
  if (cached) return cached;
  const path = curve.path,
    count = Math.max(0, path.length - 1);
  const px = new Float64Array(count);
  const py = new Float64Array(count);
  const ax = new Float64Array(count);
  const ay = new Float64Array(count);
  const lenSq = new Float64Array(count);
  const slack = new Float64Array(count);
  const edgeIndex = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const p = path[i],
      q = path[i + 1],
      dx = q[0] - p[0],
      dy = q[1] - p[1],
      l2 = dx * dx + dy * dy;
    px[i] = p[0];
    py[i] = p[1];
    ax[i] = dx;
    ay[i] = dy;
    lenSq[i] = l2;
    // An edge turns by a few degrees, so the curve is much closer to it than this.
    slack[i] = Math.sqrt(l2) / 16 + SLACK_EPS;
    edgeIndex[i] = i;
  }
  cached = buildBVH(count, px, py, ax, ay, lenSq, slack, edgeIndex);
  bvhCache.set(curve, cached);
  return cached;
}

// Unified spatial index over all edges of a group of candidate spline stacks sharing an extents bucket.
export function buildSplineIndex<T extends { shape: Shape }>(stacks: T[][]): ((shape: Shape) => T[][]) | undefined {
  if (stacks.length <= 8) return undefined;
  let totalEdges = 0;
  const roughStacks: T[][] = [];
  const indexed: { stack: T[]; path: Point[] }[] = [];
  for (const stack of stacks) {
    const curve = stack[0].shape.curve!;
    if (curve.rough) {
      roughStacks.push(stack);
      continue;
    }
    const edges = Math.max(0, curve.path.length - 1);
    totalEdges += edges;
    if (totalEdges > MAX_INDEX_EDGES) return undefined;
    indexed.push({ stack, path: curve.path });
  }
  if (!totalEdges) return undefined;

  const px = new Float64Array(totalEdges);
  const py = new Float64Array(totalEdges);
  const ax = new Float64Array(totalEdges);
  const ay = new Float64Array(totalEdges);
  const lenSq = new Float64Array(totalEdges);
  const slack = new Float64Array(totalEdges);
  const stackOfEdge = new Int32Array(totalEdges);
  let cursor = 0;
  for (let s = 0; s < indexed.length; s++) {
    const { path } = indexed[s];
    for (let i = 0; i < path.length - 1; i++) {
      const p = path[i],
        q = path[i + 1],
        dx = q[0] - p[0],
        dy = q[1] - p[1],
        l2 = dx * dx + dy * dy;
      px[cursor] = p[0];
      py[cursor] = p[1];
      ax[cursor] = dx;
      ay[cursor] = dy;
      lenSq[cursor] = l2;
      slack[cursor] = Math.sqrt(l2) / 16 + SLACK_EPS;
      stackOfEdge[cursor] = s;
      cursor++;
    }
  }
  const bvh = buildBVH(totalEdges, px, py, ax, ay, lenSq, slack, stackOfEdge, tolerance);
  const seen = new Int32Array(indexed.length);
  const count = new Int32Array(indexed.length);
  let stamp = 0;

  const probePoint = (x: number, y: number, expected: number, hits: number[]) => {
    const { stack, left, right, minX, minY, maxX, maxY, order, px, py, ax, ay, lenSq, slack, edgeIndex } = bvh;
    let sp = 1;
    stack[0] = 0;
    while (sp > 0) {
      const node = stack[--sp];
      if (x < minX[node] || x > maxX[node] || y < minY[node] || y > maxY[node]) continue;
      const l = left[node];
      if (l < 0) {
        const start = -l - 1,
          end = start + right[node];
        for (let k = start; k < end; k++) {
          const e = order[k],
            sid = edgeIndex[e];
          if (expected > 0 && (seen[sid] !== stamp || count[sid] !== expected)) continue;
          if (seen[sid] === stamp && count[sid] === expected + 1) continue;
          const ox = x - px[e],
            oy = y - py[e],
            l2 = lenSq[e];
          let f = l2 > 0 ? (ox * ax[e] + oy * ay[e]) / l2 : 0;
          if (f < 0) f = 0;
          else if (f > 1) f = 1;
          const d = Math.hypot(ox - f * ax[e], oy - f * ay[e]);
          if (d - slack[e] <= tolerance) {
            if (seen[sid] !== stamp) {
              seen[sid] = stamp;
              count[sid] = 1;
            } else {
              count[sid]++;
            }
            hits.push(sid);
          }
        }
        continue;
      }
      stack[sp++] = l;
      stack[sp++] = right[node];
    }
  };

  return (shape: Shape) => {
    const curve = shape.curve!;
    if (curve.rough) return stacks;
    stamp++;
    if (stamp === 0x7fffffff) {
      seen.fill(0);
      stamp = 1;
    }
    const probes = [0.5, 0.25, 0.75];
    let current: number[] = [];
    for (let i = 0; i < probes.length; i++) {
      const [x, y] = curve.at(probes[i]);
      const next: number[] = [];
      probePoint(x, y, i, next);
      current = next;
      if (!current.length) break;
    }
    if (current.length > 16) {
      const extra = [0.125, 0.375, 0.625, 0.875];
      for (let i = 0; i < extra.length && current.length > 16; i++) {
        const [x, y] = curve.at(extra[i]);
        const next: number[] = [];
        probePoint(x, y, probes.length + i, next);
        current = next;
      }
    }
    const out = roughStacks.slice();
    for (let i = 0; i < current.length; i++) out.push(indexed[current[i]].stack);
    return out;
  };
}

type StrayBudget = {
  nodes: number;
  evals: number;
  checks: number;
  incomplete: boolean;
  stopAt?: number;
};

type NearEdge = { i: number; f: number; least: number };
type Around = { from: Point; best: number; near: NearEdge[]; incomplete: boolean };

// Return an array marking which parameter intervals of `from` may differ from `to` when both
// share the same structural parameterization. Returns undefined when full comparison is needed.
function changedIntervals(
  from: Curve,
  to: Curve,
  fromPts?: Point[],
  toPts?: Point[],
): [number, number][] | undefined {
  if (!fromPts || !toPts || fromPts.length !== toPts.length) return undefined;
  if (from.degree !== to.degree || from.closed !== to.closed) return undefined;
  const n = fromPts.length;
  const moved: number[] = [];
  for (let i = 0; i < n; i++) {
    if (fromPts[i][0] !== toPts[i][0] || fromPts[i][1] !== toPts[i][1]) moved.push(i);
  }
  if (!moved.length && sameNums(from.knots, to.knots) && sameNums(from.weights, to.weights)) return [];

  if (from.degree !== undefined) {
    if (!exactNums(from.knots, to.knots) || !exactNums(from.weights, to.weights)) return undefined;
    const deg = from.degree,
      knots = from.knots!;
    const raw: [number, number][] = [];
    for (const idx of moved) {
      const a = Math.max(deg, idx);
      const b = Math.min(n - 1, idx + deg);
      for (let k = a; k <= b; k++) {
        if (knots[k] < knots[k + 1]) raw.push([knots[k], knots[k + 1]]);
      }
    }
    return mergeIntervals(raw);
  }

  // Fit-point CatmullRomCurve3: segment s depends only on points s-1, s, s+1, s+2 (mod n if closed).
  const segs = from.closed ? n : n - 1;
  const dirty = new Uint8Array(segs);
  for (const idx of moved) {
    for (let d = -2; d <= 1; d++) {
      let s = idx + d;
      if (from.closed) s = ((s % segs) + segs) % segs;
      else if (s < 0 || s >= segs) continue;
      dirty[s] = 1;
    }
  }
  const raw: [number, number][] = [];
  for (let s = 0; s < segs; s++) {
    if (!dirty[s]) continue;
    raw.push([s / segs, (s + 1) / segs]);
  }
  return mergeIntervals(raw);
}

function mergeIntervals(raw: [number, number][]): [number, number][] {
  if (!raw.length) return [];
  raw.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    if (raw[i][0] <= prev[1]) {
      if (raw[i][1] > prev[1]) prev[1] = raw[i][1];
    } else {
      out.push(raw[i]);
    }
  }
  return out;
}

const sameNums = (p: number[] = [], q: number[] = []) =>
  p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) <= 1e-9);
const exactNums = (p: number[] = [], q: number[] = []) =>
  p.length === q.length && p.every((v, i) => v === q[i]);

// Query the BVH of `to` for all edges whose expanded distance from `from` could be <= exact minimum.
function queryAround(bvh: EdgeBVH, from: Point, initBest: number, budget: StrayBudget): Around {
  const near: NearEdge[] = [];
  if (!bvh.count) return { from, best: Infinity, near, incomplete: false };
  const [x, y] = from;
  let best = initBest;
  let incomplete = false;
  const { stack, distStack, left, right, minX, minY, maxX, maxY, order, px, py, ax, ay, lenSq, slack, edgeIndex } = bvh;
  let sp = 1;
  stack[0] = 0;
  distStack[0] = pointBoxDist(x, y, minX[0], minY[0], maxX[0], maxY[0]);
  while (sp > 0) {
    const node = stack[--sp];
    const nd = distStack[sp];
    if (nd > best) continue;
    if (++budget.nodes > MAX_BVH_NODES) {
      budget.incomplete = true;
      incomplete = true;
      break;
    }
    const l = left[node];
    if (l < 0) {
      const start = -l - 1,
        end = start + right[node];
      for (let k = start; k < end; k++) {
        if (++budget.checks > MAX_STRAY_CHECKS) {
          budget.incomplete = true;
          incomplete = true;
          break;
        }
        const e = order[k],
          ox = x - px[e],
          oy = y - py[e],
          l2 = lenSq[e];
        let f = l2 > 0 ? (ox * ax[e] + oy * ay[e]) / l2 : 0;
        if (f < 0) f = 0;
        else if (f > 1) f = 1;
        const d = Math.hypot(ox - f * ax[e], oy - f * ay[e]),
          s = slack[e];
        if (d - s <= best) near.push({ i: edgeIndex[e], f, least: d - s });
        if (d + s < best) best = d + s;
      }
      if (incomplete) break;
      continue;
    }
    const rc = right[node];
    const ld = pointBoxDist(x, y, minX[l], minY[l], maxX[l], maxY[l]);
    const rd = pointBoxDist(x, y, minX[rc], minY[rc], maxX[rc], maxY[rc]);
    // Push the further child first so the closer child is visited first and tightens `best`.
    if (ld <= rd) {
      if (rd <= best) {
        stack[sp] = rc;
        distStack[sp++] = rd;
      }
      if (ld <= best) {
        stack[sp] = l;
        distStack[sp++] = ld;
      }
    } else {
      if (ld <= best) {
        stack[sp] = l;
        distStack[sp++] = ld;
      }
      if (rd <= best) {
        stack[sp] = rc;
        distStack[sp++] = rd;
      }
    }
  }
  return { from, best, near, incomplete };
}

// The edges only come close to the curve, so slide along the curve itself to the nearest point.
function measureAway(
  to: Curve,
  { from, near, incomplete: queryIncomplete }: Around,
  budget: StrayBudget,
  initialExact = Infinity,
): { dist: number; incomplete: boolean } {
  if (queryIncomplete) return { dist: Infinity, incomplete: true };
  let exact = initialExact;
  if (exact < 1e-6) return { dist: exact, incomplete: false };
  near.sort((a, b) => a.least - b.least);
  const [fx, fy] = from;
  let incomplete = false;
  for (let idx = 0; idx < near.length; idx++) {
    const { i, f, least } = near[idx];
    if (least > exact || exact < 1e-6) break;
    if (budget.evals >= MAX_AWAY_EVALS) {
      budget.incomplete = true;
      incomplete = true;
      break;
    }
    const start = to.times[i],
      end = to.times[i + 1],
      span = end - start;
    const distAt = (t: number) => {
      budget.evals++;
      const p = to.at(t);
      return Math.hypot(fx - p[0], fy - p[1]);
    };
    if (!(span > 0)) {
      const cur = distAt(start);
      if (cur < exact) exact = cur;
      continue;
    }
    let t = start + f * span,
      step = Infinity;
    for (let k = 0; k < 6 && Math.abs(step) > 1e-9; k++) {
      if (budget.evals >= MAX_AWAY_EVALS) {
        budget.incomplete = true;
        incomplete = true;
        break;
      }
      budget.evals += 2;
      const p = to.at(t);
      const ox = fx - p[0],
        oy = fy - p[1];
      const cur = Math.hypot(ox, oy);
      if (cur < exact) exact = cur;
      const h = (t - start < end - t ? 1e-4 : -1e-4) * span;
      const p2 = to.at(t + h);
      const sx = (p2[0] - p[0]) / h,
        sy = (p2[1] - p[1]) / h;
      const next = t + (ox * sx + oy * sy) / (sx * sx + sy * sy || 1);
      const clamped = Math.min(end, Math.max(start, next));
      step = clamped - t;
      t = clamped;
    }
    if (incomplete) break;
    if (Math.abs(step) <= 1e-6 * span) continue;
    // The curve turns too sharply here to slide along it, so close in from both sides.
    for (let a = start, b = end, k = 0; k < 40; k++) {
      if (budget.evals >= MAX_AWAY_EVALS) {
        budget.incomplete = true;
        incomplete = true;
        break;
      }
      const u = a + (b - a) / 3,
        v = b - (b - a) / 3;
      const du = distAt(u),
        dv = distAt(v);
      if (du < exact) exact = du;
      if (dv < exact) exact = dv;
      if (du < dv) b = v;
      else a = u;
    }
    if (incomplete) break;
  }
  return { dist: exact, incomplete };
}

function pointCurveDist(to: Curve, bvh: EdgeBVH, from: Point, budget: StrayBudget): { dist: number; incomplete: boolean } {
  const around = queryAround(bvh, from, Infinity, budget);
  return measureAway(to, around, budget);
}

// How far the furthest point of one curve is from the other curve.
function stray(
  fromCurve: Curve,
  toCurve: Curve,
  options: { stopAt?: number; fromPoints?: Point[]; toPoints?: Point[] } = {},
): { far: number; incomplete: boolean } {
  const { at, times } = fromCurve;
  const intervals = changedIntervals(fromCurve, toCurve, options.fromPoints, options.toPoints);
  if (intervals && intervals.length === 0) return { far: 0, incomplete: false };

  const bvh = getCurveBVH(toCurve);
  const budget: StrayBudget = { nodes: 0, evals: 0, checks: 0, incomplete: false, stopAt: options.stopAt };

  const activeSegments: [number, number][] = [];
  if (intervals) {
    let iv = 0;
    for (let i = 1; i < times.length; i++) {
      const a = times[i - 1],
        b = times[i];
      while (iv < intervals.length && intervals[iv][1] <= a) iv++;
      let j = iv;
      while (j < intervals.length && intervals[j][0] < b) {
        const lo = Math.max(a, intervals[j][0]),
          hi = Math.min(b, intervals[j][1]);
        if (hi > lo) activeSegments.push([lo, hi]);
        if (intervals[j][1] > b) break;
        j++;
      }
      iv = j;
    }
  } else {
    for (let i = 1; i < times.length; i++) activeSegments.push([times[i - 1], times[i]]);
  }
  if (!activeSegments.length) return { far: 0, incomplete: false };

  type Sample = { t: number; from: Point; best: number; near: NearEdge[]; incomplete: boolean; seedExact: number };
  const sampleGroups: Sample[][] = [];
  const totalRaw = activeSegments.length * 8;
  const stride = totalRaw > MAX_STRAY_SAMPLES ? Math.ceil(totalRaw / MAX_STRAY_SAMPLES) : 1;
  let overSampled = stride > 1;
  let samplesTaken = 0;

  const makeSample = (t: number): Sample => {
    samplesTaken++;
    const from = at(t);
    let seedExact = Infinity;
    // When both curves share parameterization, the same parameter is usually right next to `from`.
    if (intervals) {
      budget.evals++;
      const q = toCurve.at(t);
      seedExact = Math.hypot(from[0] - q[0], from[1] - q[1]);
    }
    const around = queryAround(bvh, from, seedExact, budget);
    return { t, ...around, seedExact };
  };

  let curGroup: Sample[] = [];
  let prevEnd = -1;
  let seenIdx = 0;
  let groupIdx = 0;
  for (let i = 0; i < activeSegments.length; i++) {
    if (samplesTaken >= MAX_STRAY_SAMPLES) {
      overSampled = true;
      break;
    }
    const [segA, segB] = activeSegments[i];
    if (prevEnd < 0 || segA > prevEnd) {
      if (curGroup.length) sampleGroups.push(curGroup);
      curGroup = [];
      if (stride === 1 || groupIdx === 0 || groupIdx % stride === 0) {
        curGroup.push(makeSample(segA));
      } else {
        overSampled = true;
      }
      groupIdx++;
      if (budget.incomplete) break;
    }
    for (let k = 1; k <= 8; k++) {
      if (samplesTaken >= MAX_STRAY_SAMPLES) {
        overSampled = true;
        break;
      }
      seenIdx++;
      if (stride > 1 && k < 8 && seenIdx % stride !== 0) continue;
      if (stride > 1 && k === 8 && i < activeSegments.length - 1 && seenIdx % stride !== 0) continue;
      const t = segA + ((segB - segA) * k) / 8;
      curGroup.push(makeSample(t));
      if (budget.incomplete) break;
    }
    prevEnd = segB;
    if (budget.incomplete) break;
  }
  if (curGroup.length) sampleGroups.push(curGroup);

  const samples = sampleGroups.flat();
  let most = 0,
    peak = samples[0]?.t ?? 0;
  const measure = (sample: Sample): number | undefined => {
    if (sample.incomplete) return undefined;
    const res = measureAway(toCurve, sample, budget, sample.seedExact);
    if (res.incomplete || !Number.isFinite(res.dist)) return undefined;
    if (res.dist > most) [most, peak] = [res.dist, sample.t];
    return res.dist;
  };
  for (const sample of [...samples].sort((a, b) => b.best - a.best)) {
    if (sample.incomplete) continue;
    if (sample.best <= most) break;
    const d = measure(sample);
    if (d !== undefined && budget.stopAt !== undefined && d > budget.stopAt) {
      return { far: d, incomplete: budget.incomplete || overSampled };
    }
    if (budget.incomplete) break;
  }
  if (budget.incomplete) return { far: most, incomplete: true };

  // Between two points the distance grows by no more than the curve is long. Halve the pieces that could hold
  // a point further away. On long straight pieces the samples are far apart.
  type End = { t: number; from: Point; best: number };
  const piece = (a: End, b: End) => ({ a, b, bound: (a.best + b.best + 1.02 * length(minus(b.from, a.from))) / 2 });
  const pieces: ReturnType<typeof piece>[] = [];
  for (const group of sampleGroups) {
    for (let i = 1; i < group.length; i++) pieces.push(piece(group[i - 1], group[i]));
  }
  for (let i = 0; i < 24 && pieces.length; i++) {
    let open = 0;
    for (let k = 1; k < pieces.length; k++) if (pieces[k].bound > pieces[open].bound) open = k;
    const { a, b, bound } = pieces[open];
    if (bound <= 1.05 * most) break;
    const t = (a.t + b.t) / 2,
      middle = makeSample(t);
    if (middle.incomplete || budget.incomplete) break;
    if (middle.best > most) {
      const measured = measure(middle);
      if (measured === undefined) break;
      middle.best = measured;
    }
    if (budget.stopAt !== undefined && most > budget.stopAt) {
      return { far: most, incomplete: budget.incomplete || overSampled };
    }
    if (budget.incomplete) break;
    pieces[open] = piece(a, middle);
    pieces.push(piece(middle, b));
  }
  if (budget.incomplete) return { far: most, incomplete: true };

  // Then close in on the furthest point itself.
  let low = 0,
    high = 1;
  for (let i = 0; i < pieces.length; i++) {
    const { a, b } = pieces[i];
    if (a.t < peak && a.t > low) low = a.t;
    if (b.t < peak && b.t > low) low = b.t;
    if (a.t > peak && a.t < high) high = a.t;
    if (b.t > peak && b.t < high) high = b.t;
  }
  for (let k = 0; k < 6; k++) {
    const u = low + (high - low) / 3,
      v = high - (high - low) / 3;
    const su = makeSample(u);
    if (su.incomplete || budget.incomplete) break;
    const du = measure(su);
    if (du === undefined || budget.incomplete) break;
    const sv = makeSample(v);
    if (sv.incomplete || budget.incomplete) break;
    const dv = measure(sv);
    if (dv === undefined || budget.incomplete) break;
    if (budget.stopAt !== undefined && most > budget.stopAt) {
      return { far: most, incomplete: budget.incomplete || overSampled };
    }
    if (du > dv) high = v;
    else low = u;
  }
  return { far: most, incomplete: budget.incomplete || overSampled };
}

// Whether two curves can only differ in the places of their control points
export function sameBasis({ points, curve: a }: Shape, { points: others, curve: b }: Shape) {
  return !!a!.degree && a!.degree === b!.degree && points.length === others.length && sameNums(a!.knots, b!.knots) && sameNums(a!.weights, b!.weights);
}

// Fast exact equality check used during entity pairing: returns true only when
// curveLike(a, b) is guaranteed to equal describeCurve(a).
export function sameCurve(a: Shape, b: Shape): boolean {
  const old = a.curve!,
    now = b.curve!;
  if (old.degree !== now.degree || old.closed !== now.closed || a.points.length !== b.points.length) return false;
  const sameEnds = (c: Curve) => sameNums(old.ends?.flat(), c.ends?.flat());
  for (const way of [b, backward(b)]) {
    const curve = way.curve!;
    if (!sameNums(old.knots, curve.knots) || !sameNums(old.weights, curve.weights) || !sameEnds(curve)) continue;
    const by = minus(way.points[0], a.points[0]);
    if (!way.points.every((p, i) => samePoint(minus(p, by), a.points[i]))) continue;
    return samePoint(by, [0, 0]);
  }
  if (old.ends && !sameEnds(now) && !sameEnds(backward(b).curve!)) return false;
  if (old.rough || now.rough) return false;

  // Quick point probes reject distinct curves in microseconds before running full stray().
  const probes = [0, 0.5, 0.25, 0.75, 1, 0.125, 0.375, 0.625, 0.875];
  const budget: StrayBudget = { nodes: 0, evals: 0, checks: 0, incomplete: false };
  const oldBvh = getCurveBVH(old);
  const nowBvh = getCurveBVH(now);
  for (const t of probes) {
    const d1 = pointCurveDist(now, nowBvh, old.at(t), budget);
    if (d1.incomplete || budget.incomplete || !Number.isFinite(d1.dist) || d1.dist > tolerance) return false;
    const d2 = pointCurveDist(old, oldBvh, now.at(t), budget);
    if (d2.incomplete || budget.incomplete || !Number.isFinite(d2.dist) || d2.dist > tolerance) return false;
  }

  const r1 = stray(old, now, { stopAt: tolerance, fromPoints: a.points, toPoints: b.points });
  if (r1.incomplete || r1.far > tolerance) return false;
  const r2 = stray(now, old, { stopAt: tolerance, fromPoints: b.points, toPoints: a.points });
  if (r2.incomplete || r2.far > tolerance) return false;
  return true;
}

// Entities are compared to find their pair, and the pair is described after that.
const compared = new WeakMap<Shape, { b: Shape; words: string }>();
export function curveLike(a: Shape, b: Shape) {
  const last = compared.get(a);
  if (last?.b === b) return last.words;
  const words = became(a, b);
  compared.set(a, { b, words });
  return words;
}

// What became of old curve a, or the words that describe it when nothing did.
function became(a: Shape, b: Shape) {
  const old = a.curve!,
    now = b.curve!,
    text = describeCurve(a);
  const sameEnds = (c: Curve) => sameNums(old.ends?.flat(), c.ends?.flat());
  const alike = old.degree === now.degree && old.closed === now.closed && a.points.length === b.points.length;
  let moved = "";
  if (alike)
    for (const way of [b, backward(b)]) {
      const curve = way.curve!;
      if (!sameNums(old.knots, curve.knots) || !sameNums(old.weights, curve.weights) || !sameEnds(curve)) continue;
      const by = minus(way.points[0], a.points[0]);
      if (!way.points.every((p, i) => samePoint(minus(p, by), a.points[i]))) continue;
      if (samePoint(by, [0, 0])) return text;
      moved ||= "same shape, moved by " + by.map((v) => +v.toFixed(4)).join(", ") + " mm";
    }
  if (moved) return moved;
  const r1 = stray(old, now, { fromPoints: a.points, toPoints: b.points });
  const r2 = stray(now, old, { fromPoints: b.points, toPoints: a.points });
  const far = Math.max(r1.far, r2.far);
  const incomplete = r1.incomplete || r2.incomplete || Boolean(old.rough || now.rough);
  if (Number.isFinite(far) && far > tolerance) {
    if (incomplete) return describeCurve(b) + ", at least about " + +far.toPrecision(2) + " mm from the old curve (" + INCONCLUSIVE + ")";
    return describeCurve(b) + ", up to about " + +far.toPrecision(2) + " mm from the old curve";
  }
  if (incomplete || !Number.isFinite(far)) return INCONCLUSIVE;
  const made = ({ points, curve }: Shape) =>
    points.length + (curve!.degree ? " control points of degree " + curve!.degree : " fit points");
  if (!alike) return "same curve from " + made(b) + " instead of " + made(a);
  return old.ends && !sameEnds(now) && !sameEnds(backward(b).curve!) ? "same fit points, other end directions" : text;
}
