// The outlines of cut files as lines, Bézier curves and arcs, and the shape that each of them draws.
import { samePoint, tolerance, type Point, type Shape } from "./entities.ts";
import { ellipse } from "./ellipse.ts";
import { middle, outline, trace, turn } from "./outline.ts";
import { spline } from "./spline.ts";

export type Matrix = number[]; // a, b, c, d, e, f as in SVG
export const identity: Matrix = [1, 0, 0, 1, 0, 0];
export const times = ([a, b, c, d, e, f]: Matrix, [p, q, r, s, t, u]: Matrix): Matrix =>
  [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s, a * t + c * u + e, b * t + d * u + f];
export const at = ([a, b, c, d, e, f]: Matrix, [x, y]: Point): Point => [a * x + c * y + e, b * x + d * y + f];

// The points center + cos t · u + sin t · v, with t in degrees from start to start + sweep. Never backward.
type Arc = { center: Point; u: Point; v: Point; start: number; sweep: number };
export type Segment = { to: Point; curve?: [Point, Point]; arc?: Arc };
export type Stroke = { from: Point; segments: Segment[]; closed: boolean };

const degrees = 180 / Math.PI;
const round = (v: number) => +v.toFixed(6) || 0;
const rounded = ([x, y]: Point): Point => [round(x), round(y)];
const apart = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);

export function arcSegment(center: Point, u: Point, v: Point, start: number, sweep: number, to?: Point): Segment {
  const arc: Arc = sweep < 0 ? { center, u, v: [-v[0], -v[1]], start: -start, sweep: -sweep } : { center, u, v, start, sweep };
  return { to: to ?? onArc(arc, 1), arc };
}
function onArc({ center, u, v, start, sweep }: Arc, t: number): Point {
  const angle = (start + sweep * t) / degrees;
  return [0, 1].map((k) => center[k] + Math.cos(angle) * u[k] + Math.sin(angle) * v[k]) as Point;
}

export function roundStroke([x, y]: Point, rx: number, ry: number): Stroke {
  return { from: [x + rx, y], segments: [arcSegment([x, y], [rx, 0], [0, ry], 0, 360, [x + rx, y])], closed: true };
}
export function rectStroke(x: number, y: number, w: number, h: number, rx = 0, ry = 0): Stroke {
  const corner = (cx: number, cy: number, start: number) => arcSegment([cx, cy], [rx, 0], [0, ry], start, 90);
  const [left, right, top, bottom] = [x + rx, x + w - rx, y + ry, y + h - ry];
  const segments: Segment[] = rx && ry
    ? [{ to: [right, y] }, corner(right, top, -90), { to: [x + w, bottom] }, corner(right, bottom, 0),
      { to: [left, y + h] }, corner(left, bottom, 90), { to: [x, top] }, corner(left, top, 180)]
    : [{ to: [x + w, y] }, { to: [x + w, y + h] }, { to: [x, y + h] }];
  return { from: [rx && ry ? left : x, y], segments, closed: true };
}

export function moved(stroke: Stroke, matrix: Matrix): Stroke {
  const put = (p: Point) => at(matrix, p),
    [a, b, c, d] = matrix,
    turned = (p: Point) => at([a, b, c, d, 0, 0], p);
  return {
    from: put(stroke.from),
    segments: stroke.segments.map(({ to, curve, arc }) => ({
      to: put(to),
      ...(curve && { curve: curve.map(put) as [Point, Point] }),
      ...(arc && { arc: { ...arc, center: put(arc.center), u: turned(arc.u), v: turned(arc.v) } }),
    })),
    closed: stroke.closed,
  };
}

const wound = ({ u, v }: Arc) => Math.sign(u[0] * v[1] - u[1] * v[0]);
const isCircle = ({ u, v }: Arc) =>
  Math.abs(Math.hypot(...u) - Math.hypot(...v)) <= tolerance && Math.abs(u[0] * v[0] + u[1] * v[1]) <= tolerance * Math.hypot(...u);

// A curve whose control points lie on the line between its ends is that line.
function isStraight(from: Point, { to, curve }: Segment) {
  const long = apart(from, to);
  return curve!.every(([x, y]) => {
    const [dx, dy] = [x - from[0], y - from[1]];
    if (long < 1e-6) return Math.hypot(dx, dy) < 1e-6;
    const [ux, uy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long],
      along = dx * ux + dy * uy;
    return Math.abs(dx * uy - dy * ux) < 1e-6 && along > -1e-6 && along < long + 1e-6;
  });
}

// Without what draws nothing, and with the line that closes it. Nothing is left of a stroke without a length.
export function tidy({ from, segments, closed }: Stroke): Stroke | undefined {
  const kept: Segment[] = [];
  let last = from;
  for (const segment of segments) {
    const line = segment.arc ? !wound(segment.arc) : !segment.curve || isStraight(last, segment);
    if (line && apart(last, segment.to) < 1e-6) continue;
    kept.push(line ? { to: segment.to } : segment);
    last = segment.to;
  }
  if (!kept.length) return undefined;
  const meets = samePoint(last, from);
  if (closed && !meets) kept.push({ to: from });
  return { from, segments: kept, closed: closed || (meets && (kept.length > 1 || !!kept[0].curve || !!kept[0].arc)) };
}

// An arc as rational Bézier curves of degree 3, each of at most 90 degrees
function bent(from: Point, { to, curve, arc }: Segment): { points: Point[]; weights: number[] } {
  if (curve) return { points: [...curve, to], weights: [1, 1, 1] };
  if (!arc) return { points: [[1, 2], [2, 1]].map(([p, q]) => [0, 1].map((k) => (q * from[k] + p * to[k]) / 3) as Point).concat([to]), weights: [1, 1, 1] };
  const parts = Math.ceil(arc.sweep / 90 - 1e-9),
    w = Math.cos(arc.sweep / parts / 2 / degrees);
  const ends = Array.from({ length: parts + 1 }, (_, i) => (i ? (i === parts ? to : onArc(arc, i / parts)) : from));
  const points = ends.slice(1).flatMap((q, i) => {
    const halfway = onArc(arc, (i + 0.5) / parts),
      tip = [0, 1].map((k) => arc.center[k] + (halfway[k] - arc.center[k]) / w);
    const near = (end: Point) => [0, 1].map((k) => (end[k] + 2 * w * tip[k]) / (1 + 2 * w)) as Point;
    return [near(ends[i]), near(q), q];
  });
  return { points, weights: ends.slice(1).flatMap(() => [(1 + 2 * w) / 3, (1 + 2 * w) / 3, 1]) };
}

type Drawn = { shape: Shape; path: Point[]; course: () => Point[] };
const most = 10_000; // corners or control points of one outline
const tooLong = "An outline in the drawing has too many points (at most 10,000). Simplify it and export it again.";

// What a tidy stroke draws, in the words of a DXF: equal geometry gives an equal shape, however it is written.
export function shapeOf({ from, segments, closed }: Stroke, limit = most): Drawn {
  if (segments.length > limit) throw new Error(tooLong);
  const [{ arc }] = segments,
    arcs = segments.flatMap((segment) => segment.arc ?? []);
  if (arc && arcs.length === segments.length) {
    const sweep = arcs.reduce((sum, one) => sum + one.sweep, 0),
      same = arcs.every((one) => samePoint(one.center, arc.center) && samePoint(one.u, arc.u) && samePoint(one.v, arc.v)),
      full = closed && same && Math.abs(sweep - 360) < 0.01;
    if (full || segments.length === 1) {
      const center = rounded(arc.center);
      if (!isCircle(arc)) {
        const { shape, path, course } = ellipse(center, arc.u, arc.v, arc.start, full ? 360 : sweep);
        return { shape, path, course: () => course };
      }
      const radius = round((Math.hypot(...arc.u) + Math.hypot(...arc.v)) / 2);
      const shape: Shape = { kind: full ? "CIRCLE" : "ARC", points: [center], radius };
      if (!full) {
        const [x, y] = wound(arc) > 0 ? from : segments[0].to;
        shape.start = round(turn(Math.atan2(y - arc.center[1], x - arc.center[0]) * degrees)) % 360;
        shape.span = round(sweep);
      }
      const path = trace({ center, radius, start: shape.start ?? 0, sweep: shape.span ?? 360 });
      return { shape, path, course: () => path };
    }
  }
  const starts = [from, ...segments.map(({ to }) => to)].map(rounded);
  if (segments.every((one) => !one.curve && (!one.arc || isCircle(one.arc)))) {
    if (segments.length === 1) return { shape: { kind: "LINE", points: starts }, path: starts, course: () => starts };
    const corners = closed ? starts.slice(0, -1) : starts;
    const bulges = corners.map((_, i) => (segments[i]?.arc ? wound(segments[i].arc!) * Math.tan(segments[i].arc!.sweep / 4 / degrees) : 0));
    return {
      ...outline(corners, bulges, closed),
      course: () => corners.flatMap((p, i) => [p, middle(p, corners[(i + 1) % corners.length], bulges[i])]),
    };
  }
  const points = [starts[0]], weights = [1];
  let last = from;
  for (const segment of segments) {
    const part = bent(last, segment);
    points.push(...part.points.map(rounded));
    weights.push(...part.weights);
    last = segment.to;
  }
  if (points.length > limit) throw new Error(tooLong);
  const spans = (points.length - 1) / 3;
  const knots = [0, ...Array.from({ length: spans + 1 }, (_, i) => [i, i, i]).flat(), spans];
  const shape = spline(points, 3, knots, weights);
  return { shape, path: shape.curve!.path, course: () => shape.curve!.path };
}
