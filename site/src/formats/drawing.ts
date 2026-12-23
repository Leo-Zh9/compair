import { Curve, Matrix4, TubeGeometry, Vector3 } from "three";
import { fromGeometry, numbers } from "./parts.ts";
import { describe, type Drawing, type Point, type Shape } from "./entities.ts";
import { outline, trace, turn } from "./outline.ts";
import { units, type Unit } from "./settings.ts";

// Visit the points themselves. A curve in three.js spaces its samples evenly, which cuts corners.
class Path extends Curve<Vector3> {
  points: Vector3[];
  constructor(points: Point[]) {
    super();
    this.points = points.map(([x, y]) => new Vector3(x, y, 0));
  }
  getPointAt(u: number, to = new Vector3()) {
    return to.copy(this.points[Math.round(u * (this.points.length - 1))]);
  }
  getTangentAt(u: number, to = new Vector3()) {
    const i = Math.round(u * (this.points.length - 1)),
      at = this.points[i];
    const into = at.clone().sub(this.points[i - 1] ?? at).normalize();
    const out = (this.points[i + 1] ?? at).clone().sub(at).normalize();
    to.addVectors(into, out);
    return (to.lengthSq() < 1e-6 ? to.copy(out) : to).normalize(); // a path that turns back on itself
  }
}

// Restricted ASCII model space reader. Reject unknown entities instead of
// silently treating changes to unsupported objects as a clean comparison.
export function drawing(text: string, unit: Unit): Drawing {
  const lines = text.trim().split(/\r?\n/);
  let section = "",
    scale = units[unit],
    type = "",
    data = new Map<number, string[]>(),
    seenEnd = false,
    segments = 0;
  const items: Drawing["items"] = new Map();
  function entity() {
    if (!type) return;
    if (!["LINE", "CIRCLE", "ARC", "LWPOLYLINE"].includes(type))
      throw new Error("Unsupported DXF entity " + type + ". Export lines, arcs, circles or lightweight polylines.");
    const get = (k: number, i = 0) => data.get(k)?.[i];
    const val = (k: number, i = 0) => numbers(get(k, i), 1)[0];
    const mm = (k: number, i = 0) => {
      const v = +(val(k, i) * scale).toPrecision(12);
      return Math.abs(v) < 1e-9 ? 0 : v; // exporters write 0 as 1e-15
    };
    if (
      [30, 31, 38, 39, 67, 210, 220, ...(type === "LWPOLYLINE" ? [] : [42])].some((k) => data.get(k)?.some((x) => Number(x) !== 0)) ||
      (get(230) && val(230) !== 1)
    )
      throw new Error("Use flat DXF model space.");
    const handle = get(5) ?? "#" + (items.size + 1);
    if (items.has(handle) || items.size >= 2000) throw new Error("Duplicate DXF handle or too many entities.");
    const name = type + " " + handle;
    const layer = get(8) ?? "0";
    let shape: Shape, points: Point[];
    if (type === "LINE") {
      points = [[mm(10), mm(20)], [mm(11), mm(21)]];
      shape = { kind: type, points };
    } else if (type === "LWPOLYLINE") {
      const n = val(90);
      if (!Number.isInteger(n) || n < 2 || n > 10000) throw new Error("Invalid polyline length.");
      const corners = Array.from({ length: n }, (_, i): Point => [mm(10, i), mm(20, i)]);
      const bulges = corners.map((_, i) => (get(42, i) === undefined ? 0 : val(42, i)));
      ({ shape, path: points } = outline(corners, bulges, !!(Number(get(70)) & 1)));
    } else {
      const center: Point = [mm(10), mm(20)],
        radius = mm(40);
      shape = { kind: type, points: [center], radius };
      if (type === "ARC") {
        shape.start = +turn(val(50)).toPrecision(12);
        shape.span = +turn(val(51) - val(50)).toPrecision(12) || 360;
      }
      points = trace({ center, radius, start: shape.start ?? 0, sweep: shape.span ?? 360 });
    }
    segments += points.length;
    if (segments > 50000) throw new Error("Drawing is too complex.");
    const tube = new TubeGeometry(new Path(points), points.length - 1, 0.15, 6, false);
    items.set(handle, {
      name,
      level: "entity",
      fields: describe(layer, shape),
      parts: [fromGeometry(tube, name, new Matrix4(), 1)],
      handle,
      layer,
      shape,
    });
  }
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i]),
      value = lines[i + 1]?.trim();
    if (!Number.isInteger(code) || value === undefined) throw new Error("Expected ASCII DXF.");
    if (code === 0) {
      if (section === "ENTITIES") entity();
      data = new Map();
      type = "";
      if (value === "SECTION") section = lines[i + 3]?.trim();
      else if (value === "ENDSEC") section = "";
      else if (value === "EOF") seenEnd = true;
      else if (section === "ENTITIES") type = value;
    } else if (section === "HEADER" && code === 9 && value === "$INSUNITS") {
      const id = Number(lines[i + 3]);
      const factor = new Map([
        [0, scale],
        [1, 25.4],
        [2, 304.8],
        [4, 1],
        [5, 10],
        [6, 1000],
      ]).get(id);
      if (!factor) throw new Error("Unsupported DXF units.");
      scale = factor;
    } else if (type) {
      if (!data.has(code)) data.set(code, []);
      const list = data.get(code)!;
      // A bulge belongs to the corner before it, and straight edges may leave theirs out.
      if (type === "LWPOLYLINE" && code === 42) while (list.length < (data.get(10)?.length ?? 0) - 1) list.push("0");
      list.push(value);
    }
  }
  if (!seenEnd || section || !items.size) throw new Error("Incomplete or empty DXF.");
  return {
    items,
    notes: [
      "DXF centerlines in millimeters. Entities match by geometry, then by handle, then by position. The preview uses a fixed stroke width. Styles, dimensions and tolerances are excluded.",
    ],
  };
}
