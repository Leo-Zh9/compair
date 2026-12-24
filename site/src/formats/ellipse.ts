// Read, draw and compare the ellipses of a drawing.
import { arcLength, bounds, tolerance, type Point, type Shape } from "./entities.ts";

export type Axes = {
  size: Point; // both diameters. The first is the longer one, unless an older ellipse says which is which.
  turned: number; // the direction of the first, in degrees from 0 to 180
};
const degrees = 180 / Math.PI;
const round = (v: number) => +v.toFixed(6) || 0;
const turn = (angle: number) => round(((round(angle) % 360) + 360) % 360) % 360;

// The points center + cos t · u + sin t · v, with t from start to start + span. A block or a mirror can have made
// any two vectors of u and v, so the axes are found again.
export function ellipse(center: Point, u: Point, v: Point, start: number, span: number) {
  if (!(Math.abs(u[0] * v[1] - u[1] * v[0]) > 0)) throw new Error("Invalid DXF ellipse.");
  const point = (t: number): Point => [0, 1].map((k) => center[k] + Math.cos(t / degrees) * u[k] + Math.sin(t / degrees) * v[k]) as Point;
  const full = span >= 360,
    along = (steps: number) => Array.from({ length: steps + 1 }, (_, i) => point(start + (span * i) / steps));
  // Seen from here, the longer axis is at t = first.
  const first = Math.atan2(2 * (u[0] * v[0] + u[1] * v[1]), u[0] ** 2 + u[1] ** 2 - v[0] ** 2 - v[1] ** 2) * (degrees / 2);
  const [p, q] = [first, first + 90].map((t) => point(t).map((c, k) => c - center[k])),
    angle = turn(Math.atan2(p[1], p[0]) * degrees),
    clockwise = u[0] * v[1] < u[1] * v[0];
  const shape: Shape = {
    kind: "ELLIPSE",
    points: [center],
    axes: { size: [round(2 * Math.hypot(...p)), round(2 * Math.hypot(...q))], turned: angle % 180 },
  };
  if (!full) {
    shape.start = turn((clockwise ? first - start - span : start - first) + (angle >= 180 ? 180 : 0));
    shape.span = round(span);
  }
  // Where it goes furthest left, right, up and down
  const furthest = [0, 1].flatMap((k) => [0, 180].map((half) => Math.atan2(v[k], u[k]) * degrees + half));
  const reached = furthest.filter((t) => full || (((t - start) % 360) + 360) % 360 <= span).map(point);
  shape.extents = bounds(full ? reached : [point(start), point(start + span), ...reached]);
  return { shape, path: along(Math.max(2, Math.ceil(span / 5.625))), course: along(8) };
}

export function describeEllipse({ axes, start, span }: Shape) {
  const fields = new Map([["size (mm)", axes!.size.join(" × ")], ["turned (°)", String(axes!.turned)]]);
  if (start !== undefined) fields.set("arc (°)", start + " – " + round(start + span!));
  return fields;
}

// How far two ellipses with one center are apart, by how far each goes in every direction
const reach = ({ size: [a, b], turned }: Axes, angle: number) =>
  Math.hypot(a * Math.cos((angle - turned) / degrees), b * Math.sin((angle - turned) / degrees)) / 2;
const apart = (a: Axes, b: Axes) => Array.from({ length: 36 }, (_, i) => Math.abs(reach(a, 5 * i) - reach(b, 5 * i))).reduce((x, y) => Math.max(x, y));

// Ellipse b, written the way a is. Either of its axes can be the first one, so the fewest values change: an ellipse
// that was turned keeps its size, and one that grew to the side keeps its direction.
export function ellipseLike(a: Shape, b: Shape): Shape {
  const old = a.axes!, { size: [p, q], turned: was } = b.axes!, half = (old.turned - was) / 180;
  const ways = [2 * Math.round(half), 2 * Math.round(half - 0.5) + 1].map((quarters) => {
    const size = (quarters % 2 ? [q, p] : [p, q]).map((v, k) => (Math.abs(v - old.size[k]) <= 2 * tolerance ? old.size[k] : v)) as Point;
    const now = round(was + 90 * quarters), same = apart({ size, turned: old.turned }, { size, turned: now }) <= tolerance;
    return { axes: { size, turned: same ? old.turned : now }, kept: +same + size.filter((v, k) => v === old.size[k]).length, by: Math.abs(now - old.turned) };
  });
  const { axes } = ways.sort((x, y) => y.kept - x.kept || x.by - y.by)[0];
  const shape = { ...b, axes };
  if (b.start === undefined) return shape;
  // The angles of an arc are counted from the first axis.
  shape.start = turn(b.start + was - axes.turned);
  if (a.start === undefined) return shape;
  const longest = Math.max(...axes.size) / 2, off = Math.abs(shape.start - a.start);
  if (arcLength(Math.min(off, 360 - off), longest) <= tolerance) shape.start = a.start;
  if (arcLength(b.span! - a.span!, longest) <= tolerance) shape.span = a.span;
  return shape;
}
