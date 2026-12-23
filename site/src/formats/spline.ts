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
};
const length = (v: Point) => Math.hypot(v[0], v[1]);
const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];

function sampled(curve: Omit<Curve, "path" | "long">, points: Point[]): Shape {
  const { at } = curve,
    times = [0],
    path = [at(0)];
  let long = 0;
  // Halve each step that bends more than about 14 degrees, as next to a tight corner.
  const add = (to: number, q: Point, depth: number) => {
    const from = times.at(-1)!,
      p = path.at(-1)!,
      middle = (from + to) / 2,
      m = at(middle),
      straight = length(minus(q, p)),
      halves = length(minus(m, p)) + length(minus(q, m));
    if (depth && halves > 1.002 * straight + 1e-6) {
      add(middle, m, depth - 1);
      add(to, q, depth - 1);
      return;
    }
    times.push(to);
    path.push(q);
    long += (4 * halves - straight) / 3; // what ever shorter steps would add up to
  };
  for (const t of curve.times.slice(1)) add(t, at(t), 8);
  // The control points bound the curve, whichever way round it is written.
  return { kind: "SPLINE", points, extents: bounds(points), curve: { ...curve, times, path, long } };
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
    const d: number[] = [];
    for (let i = k - degree; i <= k; i++) d.push(points[i][0] * weights[i], points[i][1] * weights[i], weights[i]);
    for (let r = 1; r <= degree; r++)
      for (let j = degree; j >= r; j--) {
        const i = k - degree + j,
          f = (t - knots[i]) / (knots[i + degree - r + 1] - knots[i]);
        for (let c = 3 * j; c < 3 * j + 3; c++) d[c] = d[c] * f + d[c - 3] * (1 - f);
      }
    const [x, y, w] = d.slice(-3);
    return [x / w, y / w];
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
  const at = (t: number): Point => {
    const { x, y } = smooth.getPoint(t);
    return [x, y];
  };
  return sampled({ closed, ends, at, times: Array.from({ length: steps + 1 }, (_, i) => i / steps) }, points);
}

export const describeCurve = ({ curve }: Shape) => +curve!.long.toPrecision(4) + " mm long";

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

// How far the furthest point of one curve is from the other curve.
function stray({ at, times }: Curve, to: Curve) {
  const [[west, south], [east, north]] = bounds(to.path);
  const axis = east - west > north - south ? 0 : 1;
  const edges = to.path.slice(1).map((q, i) => {
    const p = to.path[i],
      along = minus(q, p);
    // An edge turns by a few degrees, so the curve is much closer to it than this.
    return { i, p, along, slack: length(along) / 16, middle: (p[axis] + q[axis]) / 2 };
  });
  edges.sort((a, b) => a.middle - b.middle);
  const reach = edges.reduce((most, { along, slack }) => Math.max(most, Math.abs(along[axis]) / 2 + slack), 0);

  // The edges near a point, and a distance within which the curve passes it.
  const around = (from: Point) => {
    let right = 0;
    for (let end = edges.length; right < end; ) {
      const middle = (right + end) >> 1;
      if (edges[middle].middle < from[axis]) right = middle + 1;
      else end = middle;
    }
    let left = right - 1,
      best = Infinity; // no point of the curve needs to be sought further away
    const near: { i: number; f: number; least: number }[] = [];
    for (;;) {
      const before = left >= 0 ? from[axis] - edges[left].middle : Infinity,
        after = right < edges.length ? edges[right].middle - from[axis] : Infinity;
      if (Math.min(before, after) === Infinity || Math.min(before, after) - reach > best) break;
      const { i, p, along, slack } = edges[before <= after ? left-- : right++],
        off = minus(from, p);
      const f = Math.min(1, Math.max(0, (off[0] * along[0] + off[1] * along[1]) / (along[0] ** 2 + along[1] ** 2 || 1)));
      const d = Math.hypot(off[0] - f * along[0], off[1] - f * along[1]);
      if (d - slack <= best) near.push({ i, f, least: d - slack });
      best = Math.min(best, d + slack);
    }
    return { from, best, near };
  };
  // The edges only come close to the curve, so slide along the curve itself to the nearest point.
  const away = ({ from, near }: ReturnType<typeof around>) => {
    let exact = Infinity;
    for (const { i, f, least } of near.sort((a, b) => a.least - b.least)) {
      if (least > exact || exact < 1e-6) break;
      const start = to.times[i],
        end = to.times[i + 1];
      const off = (t: number) => minus(from, to.at(t));
      let t = start + f * (end - start),
        step = Infinity;
      for (let k = 0; k < 6 && Math.abs(step) > 1e-9; k++) {
        const now = off(t),
          h = (t - start < end - t ? 1e-4 : -1e-4) * (end - start);
        exact = Math.min(exact, length(now));
        const speed = minus(now, off(t + h)).map((v) => v / h);
        const next = t + (now[0] * speed[0] + now[1] * speed[1]) / (speed[0] ** 2 + speed[1] ** 2 || 1);
        step = Math.min(end, Math.max(start, next)) - t;
        t += step;
      }
      if (Math.abs(step) <= 1e-6 * (end - start)) continue;
      // The curve turns too sharply here to slide along it, so close in from both sides.
      for (let [a, b, k] = [start, end, 0]; k < 40; k++) {
        const [u, v] = [a + (b - a) / 3, b - (b - a) / 3],
          [du, dv] = [length(off(u)), length(off(v))];
        exact = Math.min(exact, du, dv);
        if (du < dv) b = v;
        else a = u;
      }
    }
    return exact;
  };
  const samples = [{ t: 0, ...around(at(0)) }];
  for (let i = 1; i < times.length; i++)
    for (let k = 1; k <= 8; k++) {
      const t = times[i - 1] + ((times[i] - times[i - 1]) * k) / 8;
      samples.push({ t, ...around(at(t)) });
    }
  let most = 0,
    peak = 0;
  const measure = (sample: { t: number } & ReturnType<typeof around>) => {
    const d = away(sample);
    if (d > most) [most, peak] = [d, sample.t];
    return d;
  };
  for (const sample of [...samples].sort((a, b) => b.best - a.best)) {
    if (sample.best <= most) break;
    measure(sample);
  }
  // Between two points the distance grows by no more than the curve is long. Halve the pieces that could hold
  // a point further away. On long straight pieces the samples are far apart.
  type End = { t: number; from: Point; best: number };
  const piece = (a: End, b: End) => ({ a, b, bound: (a.best + b.best + 1.02 * length(minus(b.from, a.from))) / 2 });
  const pieces = samples.slice(1).map((b, i) => piece(samples[i], b));
  for (let i = 0; i < 24; i++) {
    const open = pieces.reduce((far, next, k) => (next.bound > pieces[far].bound ? k : far), 0),
      { a, b, bound } = pieces[open];
    if (bound <= 1.05 * most) break;
    const t = (a.t + b.t) / 2,
      middle = { t, ...around(at(t)) };
    if (middle.best > most) middle.best = measure(middle);
    pieces[open] = piece(a, middle);
    pieces.push(piece(middle, b));
  }
  // Then close in on the furthest point itself.
  const all = pieces.flatMap(({ a, b }) => [a.t, b.t]);
  let low = all.reduce((x, t) => (t < peak ? Math.max(x, t) : x), 0),
    high = all.reduce((x, t) => (t > peak ? Math.min(x, t) : x), 1);
  for (let k = 0; k < 6; k++) {
    const [u, v] = [low + (high - low) / 3, high - (high - low) / 3];
    const [du, dv] = [u, v].map((t) => measure({ t, ...around(at(t)) }));
    if (du > dv) high = v;
    else low = u;
  }
  return most;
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
  const same = (p: number[] = [], q: number[] = []) => p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) <= 1e-9);
  const sameEnds = (c: Curve) => same(old.ends?.flat(), c.ends?.flat());
  const alike = old.degree === now.degree && old.closed === now.closed && a.points.length === b.points.length;
  let moved = "";
  if (alike)
    for (const way of [b, backward(b)]) {
      const curve = way.curve!;
      if (!same(old.knots, curve.knots) || !same(old.weights, curve.weights) || !sameEnds(curve)) continue;
      const by = minus(way.points[0], a.points[0]);
      if (!way.points.every((p, i) => samePoint(minus(p, by), a.points[i]))) continue;
      if (samePoint(by, [0, 0])) return text;
      moved ||= "same shape, moved by " + by.map((v) => +v.toFixed(4)).join(", ") + " mm";
    }
  if (moved) return moved;
  const far = Math.max(stray(old, now), stray(now, old));
  if (far > tolerance) return describeCurve(b) + ", up to about " + +far.toPrecision(2) + " mm from the old curve";
  const made = ({ points, curve }: Shape) =>
    points.length + (curve!.degree ? " control points of degree " + curve!.degree : " fit points");
  if (!alike) return "same curve from " + made(b) + " instead of " + made(a);
  return old.ends && !sameEnds(now) && !sameEnds(backward(b).curve!) ? "same fit points, other end directions" : text;
}
