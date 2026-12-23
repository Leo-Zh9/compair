import { Curve, Matrix4, TubeGeometry, Vector3 } from "three";
import { fromGeometry, numbers } from "./parts.ts";
import { describe, type Drawing, type Point, type Shape } from "./entities.ts";
import { maxParts } from "./limits.ts";
import { fitted, spline } from "./spline.ts";
import { outline, trace, turn } from "./outline.ts";
import { units, type Unit } from "./settings.ts";
import { Unsupported } from "./unsupported.ts";

// The other entities of the DXF reference. Any other name is damage, or an entity of an application.
const known = new Set(
  ("3DFACE 3DSOLID ACAD_PROXY_ENTITY ACAD_TABLE ATTDEF ATTRIB BODY DGNUNDERLAY DWFUNDERLAY ELLIPSE HELIX " +
    "IMAGE INSERT LIGHT MESH MLINE MULTILEADER OLE2FRAME OLEFRAME PDFUNDERLAY POINT POLYLINE RAY REGION SEQEND " +
    "SHAPE SOLID SUN SURFACE TOLERANCE TRACE VERTEX VIEWPORT WIPEOUT XLINE").split(" "),
);
// Left out of the comparison of shapes, and compared as they are written.
const annotations = new Map([
  ["TEXT", "text"],
  ["MTEXT", "text"],
  ["DIMENSION", "dimension"],
  ["LEADER", "leader"],
  ["HATCH", "filled area"],
]);
// Handles and references to them differ between two exports of the same drawing.
const reference = (code: number) =>
  [5, 102, 105, 480, 481, 999, 1005].includes(code) || (code >= 320 && code < 370) || (code >= 390 && code < 400);
const numeric = (code: number) => (code >= 10 && code < 100) || (code >= 110 && code < 180) || (code >= 210 && code < 240);

export function refuseBinary(bytes: Uint8Array) {
  const text = (part: Uint8Array) => String.fromCharCode(...part);
  if (!text(bytes.subarray(0, 18)).startsWith("AutoCAD Binary DXF")) return;
  if (text(bytes.subarray(18, 22)) !== "\r\n\x1a\0" || text(bytes.subarray(-5)) !== "\0EOF\0") throw new Error("Incomplete binary DXF.");
  throw new Unsupported("Save the drawing as an ASCII DXF.");
}

const maxPoints = 325_000; // as many as 5,000 circles take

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
    segments = 0,
    refused: Unsupported | undefined;
  const items: Drawing["items"] = new Map(),
    left: Drawing["left"] = new Map(),
    styles = new Map<string, string>(); // a dimension takes its tolerance and scale from its style
  let written: string[] = []; // the entity as the file has it
  // Every number of a refused entity must be sound. The others are checked where they are used.
  function sound() {
    for (const [code, values] of data) if (numeric(code)) values.forEach((value) => numbers(value, 1));
  }
  function refuse(reason: string) {
    sound();
    refused ??= new Unsupported(reason);
  }
  const styleName = (code: number) => (data.get(code)?.[0] ?? "").toUpperCase();
  function entity() {
    if (!type) return;
    const noun = annotations.get(type);
    if (noun) {
      sound();
      const style = ["DIMENSION", "LEADER"].includes(type) ? styles.get(styleName(3) || "STANDARD") : ""; // the default of the format
      if (!left.has(noun)) left.set(noun, []);
      left.get(noun)!.push([type, ...written, style].join("\n"));
      return;
    }
    if (!["LINE", "CIRCLE", "ARC", "LWPOLYLINE", "SPLINE"].includes(type)) {
      if (!known.has(type)) throw new Error("Unknown DXF entity.");
      return refuse("Unsupported DXF entity " + type + ". Export lines, arcs, circles, splines or lightweight polylines.");
    }
    const get = (k: number, i = 0) => data.get(k)?.[i];
    const val = (k: number, i = 0) => numbers(get(k, i), 1)[0];
    const mm = (k: number, i = 0) => {
      const v = +(val(k, i) * scale).toPrecision(12);
      return Math.abs(v) < 1e-9 ? 0 : v; // exporters write 0 as 1e-15
    };
    // In a spline 42 is a tolerance, and its normal changes nothing because its points are never mirrored.
    const flat = { LWPOLYLINE: [210, 220], SPLINE: [32, 33] }[type] ?? [42, 210, 220];
    if (
      [30, 31, 38, 39, 67, ...flat].some((k) => data.get(k)?.some((_, i) => mm(k, i) !== 0)) ||
      (type !== "SPLINE" && get(230) && val(230) !== 1)
    )
      refuse("Use flat DXF model space. The file has a " + type + " outside it.");
    const handle = get(5) ?? "#" + (items.size + 1);
    if (items.has(handle)) throw new Error("Duplicate DXF handle.");
    if (items.size >= maxParts) throw new Error("Choose a drawing with at most 5,000 entities.");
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
      const flags = get(70) === undefined ? 0 : val(70);
      ({ shape, path: points } = outline(corners, bulges, !!(flags & 1)));
    } else if (type === "SPLINE") {
      const all = <T>(k: number, read: (k: number, i: number) => T) => (data.get(k) ?? []).map((_, i) => read(k, i));
      const place = (k: number, i: number): Point => [mm(k, i), mm(k + 10, i)];
      const direction = (k: number, i: number): Point => [val(k, i), val(k + 10, i)];
      const control = all(10, place);
      if (Math.max(control.length, data.get(11)?.length ?? 0) > 10000) throw new Error("Invalid DXF spline.");
      const flags = get(70) === undefined ? 0 : val(70);
      shape = control.length
        ? spline(control, val(71), all(40, val), data.has(41) ? all(41, val) : control.map(() => 1))
        : fitted(all(11, place), !!(flags & 1), [12, 13].map((k) => all(k, direction)[0] ?? [0, 0]));
      points = shape.curve!.path;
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
    if (segments > maxPoints) throw new Error("Drawing is too complex.");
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
      else if (type === "DIMSTYLE") styles.set(styleName(2), written.join("\n"));
      data = new Map();
      written = [];
      type = "";
      if (value === "SECTION") section = lines[i + 3]?.trim();
      else if (value === "ENDSEC") section = "";
      else if (value === "EOF") seenEnd = true;
      else if (section === "ENTITIES" || (section === "TABLES" && value === "DIMSTYLE")) type = value;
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
      if (type !== "DIMSTYLE" && !annotations.has(type)) continue;
      // A dimension also names the block that holds its picture, by a number that is made at each export.
      if (reference(code) || (type === "DIMENSION" && code === 2 && value.startsWith("*"))) continue;
      // 1.50 is 1.5, but spaces count in a text.
      const number = numeric(code) ? Number(value) : NaN;
      written.push(code + " " + (Number.isNaN(number) ? (code < 10 ? lines[i + 1] : value) : number));
    }
  }
  // Read to the end first, so that a damaged file is reported as damaged.
  if (!seenEnd || section || !(refused || items.size || left.size)) throw new Error("Incomplete or empty DXF.");
  if (refused) throw refused;
  if (!items.size) throw new Unsupported("The drawing has only texts, dimensions, leaders or filled areas.");
  return {
    items,
    left,
    notes: [
      "DXF centerlines in millimeters. Entities match by geometry, then by handle, then by position. The preview uses a fixed stroke width. Styles, dimensions and tolerances are excluded.",
      ...([...items.values()].some(({ shape }) => shape.curve?.ends)
        ? ["Splines with only fit points are drawn and measured approximately."]
        : []),
    ],
  };
}
