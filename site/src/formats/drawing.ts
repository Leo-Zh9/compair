import { Matrix4, TubeGeometry, CurvePath, LineCurve3, Vector3 } from "three";
import { fromGeometry, numbers } from "./parts.ts";
import type { Document, RecordItem } from "./records.ts";
import { units, type Unit } from "./settings.ts";

// Restricted ASCII model space reader. Reject unknown entities instead of
// silently treating changes to unsupported objects as a clean comparison.
export function drawing(text: string, unit: Unit): Document {
  const lines = text.trim().split(/\r?\n/);
  let section = "",
    scale = units[unit],
    type = "",
    data = new Map<number, string[]>(),
    seenEnd = false,
    segments = 0;
  const items = new Map<string, RecordItem>();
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
    const fields = new Map([
      ["layer", get(8) ?? "0"],
      ["entity", type],
    ]);
    const points: Vector3[] = [];
    if (type === "LINE" || type === "LWPOLYLINE") {
      const line = type === "LINE";
      const n = line ? 2 : val(90);
      if (!Number.isInteger(n) || n < 2 || n > 10000) throw new Error("Invalid polyline length.");
      for (let i = 0; i < n; i++) {
        const x = line ? mm(10 + i) : mm(10, i),
          y = line ? mm(20 + i) : mm(20, i);
        points.push(new Vector3(x, y, 0));
        fields.set("point " + (i + 1) + " (mm)", x + ", " + y);
      }
      if (!line) {
        const closed = !!(Number(get(70)) & 1);
        fields.set("closed", String(closed));
        if (closed) points.push(points[0]);
      }
    } else {
      const x = mm(10),
        y = mm(20),
        r = mm(40);
      fields.set("center (mm)", x + ", " + y);
      fields.set("radius (mm)", String(r));
      let start = 0,
        end = 360;
      if (type === "ARC") {
        start = val(50);
        end = val(51);
        if (end < start) end += 360;
        fields.set("arc (°)", start + " – " + end);
      }
      for (let i = 0; i <= 64; i++) {
        const a = ((start + ((end - start) * i) / 64) * Math.PI) / 180;
        points.push(new Vector3(x + r * Math.cos(a), y + r * Math.sin(a), 0));
      }
    }
    segments += points.length;
    if (segments > 50000) throw new Error("Drawing is too complex.");
    const path = new CurvePath<Vector3>();
    for (let i = 1; i < points.length; i++) path.add(new LineCurve3(points[i - 1], points[i]));
    const shape = new TubeGeometry(path, points.length - 1, 0.15, 6, false);
    items.set(handle, { name, level: "entity", fields, parts: [fromGeometry(shape, name, new Matrix4(), 1)] });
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
      "DXF centerlines in millimeters. Entities match by handle or file order. The preview uses a fixed stroke width. Styles, dimensions and tolerances are excluded.",
    ],
  };
}
