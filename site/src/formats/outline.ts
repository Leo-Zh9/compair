// Read a polyline the way a drafter sees it: corners with a radius, straight edges and arcs.
import { bounds, samePoint, tolerance, type Point, type Shape } from "./entities.ts";

type Arc = { center: Point; radius: number; start: number; sweep: number }; // degrees, clockwise below 0
export const turn = (degrees: number) => ((degrees % 360) + 360) % 360;
const round = (v: number) => +v.toFixed(6);
const degrees = 180 / Math.PI;

export function along({ center, radius, start, sweep }: Arc, t: number): Point {
  const angle = (start + sweep * t) / degrees;
  return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
}
export const trace = (arc: Arc) => {
  const steps = Math.max(2, Math.ceil(Math.abs(arc.sweep) / 5.625));
  return Array.from({ length: steps + 1 }, (_, i) => along(arc, i / steps));
};

// A bulge is the tangent of a quarter of the angle that the arc covers, above 0 when it runs counterclockwise.
export function arcFrom([x, y]: Point, [u, v]: Point, bulge: number): Arc | undefined {
  const chord = Math.hypot(u - x, v - y);
  if ((Math.abs(bulge) * chord) / 2 < 1e-6) return undefined; // straight
  const across = (1 - bulge * bulge) / (4 * bulge);
  const center: Point = [(x + u) / 2 - across * (v - y), (y + v) / 2 + across * (u - x)];
  return {
    center,
    radius: (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge)),
    start: Math.atan2(y - center[1], x - center[0]) * degrees,
    sweep: 4 * Math.atan(bulge) * degrees,
  };
}

// The point halfway along an edge, also when it is an arc
export const middle = ([x, y]: Point, [u, v]: Point, bulge: number): Point =>
  [(x + u) / 2 + (bulge * (v - y)) / 2, (y + v) / 2 - (bulge * (u - x)) / 2];

// Where the straight edges o-p and q-r meet, if the arc from p to q rounds that corner.
function corner(o: Point, p: Point, q: Point, r: Point, { radius, sweep }: Arc, unit: number): Point | undefined {
  if (Math.abs(sweep) > 172) return undefined; // the edges are close to parallel
  const reach = radius * Math.tan(Math.abs(sweep) / 2 / degrees);
  const a = Math.hypot(p[0] - o[0], p[1] - o[1]),
    b = Math.hypot(r[0] - q[0], r[1] - q[1]);
  const [ax, ay, bx, by] = [(p[0] - o[0]) / a, (p[1] - o[1]) / a, (r[0] - q[0]) / b, (r[1] - q[1]) / b];
  const from: Point = [p[0] + ax * reach, p[1] + ay * reach],
    to: Point = [q[0] - bx * reach, q[1] - by * reach];
  // Three decimals in the file can put a tangent point this far off. In micrometers they mean a thousandth of that.
  if (!(Math.hypot(from[0] - to[0], from[1] - to[1]) <= 0.002 * Math.min(1, unit)) || (ax * by - ay * bx) * sweep <= 0) return undefined;
  return [round((from[0] + to[0]) / 2), round((from[1] + to[1]) / 2)];
}

export function outline(points: Point[], bulges: number[], closed: boolean, unit = 1) {
  // A corner that is written twice in a row, up to the last of six decimals, is one corner. So are two within the
  // tolerance, between longer edges. In a closed line the last corner and the first one are in a row as well.
  const gaps = points.map(([x, y], i) => {
    const next = points[i + 1] ?? (closed ? points[0] : [Infinity, 0]);
    return Math.max(Math.abs(next[0] - x), Math.abs(next[1] - y)) * (1 + Math.abs(bulges[i] ?? 0));
  });
  const apart = (i: number) => gaps.at(i % gaps.length)! > tolerance + 1e-8; // 0.3 - 0.2999 is a bit more
  const once = points.flatMap((_, i) => (gaps[i] < 2e-6 || (!apart(i) && apart(i - 1) && apart(i + 1)) ? [] : [i]));
  if (once.length > 1 && once.length < points.length) [points, bulges] = [once.map((i) => points[i]), once.map((i) => bulges[i])];
  const repeats = !closed && points.length > 2 && samePoint(points[0], points.at(-1)!);
  if (repeats) points = points.slice(0, -1);
  const loop = closed || repeats,
    n = points.length;
  const point = (i: number) => (loop ? points[(i + n) % n] : points[i]);
  const arcs = points.map((p, i) => (point(i + 1) ? arcFrom(p, point(i + 1), bulges[i]) : undefined));
  const arc = (i: number) => (loop ? arcs[(i + n) % n] : arcs[i]);

  const path: Point[] = [points[0]],
    extremes: Point[] = [];
  for (let i = 0; i < (loop ? n : n - 1); i++) {
    const bend = arcs[i];
    if (bend) {
      path.push(...trace(bend).slice(1, -1));
      for (const angle of [0, 90, 180, 270])
        if (turn(Math.sign(bend.sweep) * (angle - bend.start)) < Math.abs(bend.sweep))
          extremes.push(along({ ...bend, start: angle }, 0));
    }
    path.push(point(i + 1));
  }

  const corners = arcs.map((bend, i) => {
    const [o, r] = [point(i - 1), point(i + 2)];
    return bend && o && r && !arc(i - 1) && !arc(i + 1) ? corner(o, points[i], point(i + 1), r, bend, unit) : undefined;
  });
  const shape: Shape = {
    kind: "LWPOLYLINE",
    points: [],
    rounds: [],
    bends: [],
    loop,
    closed,
    extents: bounds([...points, ...extremes]),
  };
  points.forEach((p, i) => {
    if (corners.at(i - 1) && (loop || i)) return; // the far end of a rounded corner
    const bend = corners[i] ? undefined : arcs[i];
    shape.points.push(corners[i] ?? p);
    shape.rounds!.push(corners[i] ? round(arcs[i]!.radius) : 0);
    shape.bends!.push({ radius: round(bend?.radius ?? 0), sweep: round(bend?.sweep ?? 0) });
  });
  return { shape, path };
}
