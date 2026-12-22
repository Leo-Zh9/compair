import { Matrix4, TubeGeometry, CurvePath, LineCurve3, Vector3 } from "three";
import { fromGeometry, numbers } from "./parts.ts";
import { describe, samePoint, type Drawing, type Point, type Shape } from "./entities.ts";
import { units, type Unit } from "./settings.ts";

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
      throw new Error("Unsupported DXF entity " + type + ". Export lines, arcs, circles or straight polylines.");
    const get = (k: number, i = 0) => data.get(k)?.[i];
    const val = (k: number, i = 0) => numbers(get(k, i), 1)[0];
    const mm = (k: number, i = 0) => +(val(k, i) * scale).toPrecision(12);
    if (
      [30, 31, 38, 39, 42, 67, 210, 220].some((k) => data.get(k)?.some((x) => Number(x) !== 0)) ||
      (get(230) && val(230) !== 1)
    )
      throw new Error("Use flat DXF model space without bulges.");
    const handle = get(5) ?? "#" + (items.size + 1);
    if (items.has(handle) || items.size >= 2000) throw new Error("Duplicate DXF handle or too many entities.");
    const name = type + " " + handle;
    const layer = get(8) ?? "0";
    const shape: Shape = { kind: type, points: [] };
    let points: Point[] = [];
    if (type === "LINE" || type === "LWPOLYLINE") {
      const line = type === "LINE";
      const n = line ? 2 : val(90);
      if (!Number.isInteger(n) || n < 2 || n > 10000) throw new Error("Invalid polyline length.");
      for (let i = 0; i < n; i++) points.push(line ? [mm(10 + i), mm(20 + i)] : [mm(10, i), mm(20, i)]);
      if (!line) {
        shape.closed = !!(Number(get(70)) & 1);
        const repeats = n > 2 && samePoint(points[0], points[n - 1]);
        if (repeats) points.pop();
        shape.loop = shape.closed || repeats;
      }
      shape.points = points;
      if (shape.loop) points = [...points, points[0]];
    } else {
      const [x, y] = (shape.points = [[mm(10), mm(20)]])[0];
      const r = (shape.radius = mm(40));
      let start = 0,
        span = 360;
      if (type === "ARC") {
        const turn = (degrees: number) => +(((degrees % 360) + 360) % 360).toPrecision(12);
        shape.start = start = turn(val(50));
        shape.span = span = turn(val(51) - val(50)) || 360;
      }
      for (let i = 0; i <= 64; i++) {
        const a = ((start + (span * i) / 64) * Math.PI) / 180;
        points.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
      }
    }
    segments += points.length;
    if (segments > 50000) throw new Error("Drawing is too complex.");
    const path = new CurvePath<Vector3>();
    for (let i = 1; i < points.length; i++) path.add(new LineCurve3(new Vector3(...points[i - 1]), new Vector3(...points[i])));
    const tube = new TubeGeometry(path, points.length - 1, 0.15, 6, false);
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
      data.get(code)!.push(value);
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
