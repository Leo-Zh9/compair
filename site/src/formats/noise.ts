// A program that computes its corners gets other last digits at each export. When both files have long numbers and no
// point of a shape is further away than this, it is no edit. A number that somebody typed is short.
import type { Entity, Point, Shape } from "./entities.ts";
import { sameBasis } from "./spline.ts";
import { decimals } from "./fewer.ts";
import type { Raw } from "./blocks.ts";

export const furthest = 0.001; // mm, which is no move for a text or a height either
const typed = 6; // decimals

export const computed = ({ type, data }: Pick<Raw, "type" | "data">) =>
  [10, 20, 11, 21, ...(type === "CIRCLE" || type === "ARC" ? [40] : [])].some((code) => data.get(code)?.some((value) => decimals(value) > typed));

const apart = (from: Point[], to: Point[], limit: number) => {
  let most = 0;
  for (let i = 0; i < from.length; i++) {
    most = Math.max(most, Math.hypot(from[i][0] - to[i][0], from[i][1] - to[i][1]));
    if (!(most <= limit)) return Infinity;
  }
  return most;
};

// The points of an outline are its corners, each with the middle of the edge after it. A closed one can begin at any
// corner, and each can run either way.
function readings({ kind, closed }: Shape, points: Point[], first: Point, limit: number) {
  if (kind === "LINE") return [points, [...points].reverse()];
  if (kind !== "LWPOLYLINE") return [points];
  const n = points.length, back = [...points].reverse();
  const from = (list: Point[], i: number) => [...list.slice(i), ...list.slice(0, i)];
  if (!closed) return [points, from(back, 1)];
  const starts = Array.from({ length: n / 2 }, (_, i) => 2 * i).filter((i) => apart([first], [points[i]], limit) <= limit).slice(0, 8);
  return starts.flatMap((i) => [from(points, i), from(back, n - 1 - i)]);
}

// How far two shapes are apart in mm when that is only noise
export function noise(a: Entity, b: Entity) {
  if (a.noise === undefined || b.noise === undefined || a.shape.kind !== b.shape.kind || a.shape.closed !== b.shape.closed) return undefined;
  const limit = Math.min(a.noise, b.noise), thick = Math.abs((a.shape.thickness ?? 0) - (b.shape.thickness ?? 0));
  if (a.shape.curve && !sameBasis(a.shape, b.shape)) return undefined;
  const [from, to] = [a, b].map((e) => (e.shape.curve ? e.shape.points : e.course())); // a curve moves no further than its control points
  if (from.length !== to.length) return undefined;
  const most = Math.max(thick, readings(b.shape, to, from[0], limit).reduce((least, way) => Math.min(least, apart(from, way, limit)), Infinity));
  return most <= limit ? most : undefined;
}
