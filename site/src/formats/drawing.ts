import { Curve, Matrix4, TubeGeometry, Vector3 } from "three";
import { fromGeometry, numbers } from "./parts.ts";
import { describe, marks, sameHeight, type Drawing, type Entity, type Point, type Shape } from "./entities.ts";
import { behind, blockName, counter, face, isDrawn, placed, places, polyline, tooMany, turned, type Block, through, type Insert, type Place, type Raw } from "./blocks.ts";
import { maxParts, maxShapes } from "./limits.ts";
import { ellipse } from "./ellipse.ts";
import { fitted, spline } from "./spline.ts";
import { middle, outline, trace, turn } from "./outline.ts";
import { units, type Unit } from "./settings.ts";
import type { Long, Piece } from "./remarks.ts";
import { sheetPlace, type Sheet } from "./sheet.ts";
import { decimals, shorter, valueOf, type Cut, type Digits, type Fewer } from "./fewer.ts";
import { Unsupported } from "./unsupported.ts";

// The entities whose shape is compared.
const compared = new Set(["LINE", "CIRCLE", "ARC", "ELLIPSE", "LWPOLYLINE", "SPLINE", "INSERT"]);
// The other entities of the DXF reference. Any other name is damage, or an entity of an application.
const known = new Set(
  ("3DSOLID ACAD_PROXY_ENTITY BODY DGNUNDERLAY DWFUNDERLAY EXTRUDEDSURFACE HELIX LIGHT LOFTEDSURFACE " +
    "MESH MLINE NURBSURFACE OLE2FRAME OLEFRAME PDFUNDERLAY PLANESURFACE POLYLINE REGION REVOLVEDSURFACE " +
    "SHAPE SUN SURFACE SWEPTSURFACE VERTEX VIEWPORT").split(" "),
);
// Left out of the comparison of shapes, and compared as they are written, with their lengths in mm.
const annotations = new Map([
  ["TEXT", "text"],
  ["MTEXT", "text"],
  ["DIMENSION", "dimension"],
  ["ARC_DIMENSION", "dimension"],
  ["LARGE_RADIAL_DIMENSION", "dimension"],
  ["TOLERANCE", "tolerance"],
  ["LEADER", "leader"],
  ["MULTILEADER", "leader"],
  ["HATCH", "filled area"],
  ["SOLID", "filled area"],
  ["TRACE", "filled area"],
  ["IMAGE", "image"],
  ["WIPEOUT", "masked area"],
  ["XLINE", "construction line"],
  ["RAY", "construction line"],
  ["POINT", "point"],
  ["ATTRIB", "block attribute"],
  ["ATTDEF", "attribute definition"], // what a block asks for when it is placed
]);
// Not compared at all, because a part of what they show is elsewhere in the file. SEQEND ends the attributes of a block.
const unseen = new Map([["VIEWPORT", "viewport"], ["ACAD_TABLE", "table"], ["SEQEND", ""]]);
// Names that a message may repeat. Any other one is text of the file.
const nameable = new Set([...compared, ...known, ...annotations.keys(), ...unseen.keys(), "BLOCK", "DIMSTYLE"]);
// Handles and references to them differ between two exports of the same drawing.
const reference = (code: number) =>
  [5, 102, 105, 480, 481, 999, 1005].includes(code) || (code >= 320 && code < 370) || (code >= 390 && code < 400);
const fileName = (path: string) => path.replace(/^.*[\\/]/, "");
const numeric = (code: number) => (code >= 10 && code < 100) || (code >= 110 && code < 180) || (code >= 210 && code < 240);
const extra = (code: number) => (code >= 460 && code < 470) || (code >= 1010 && code < 1060); // numbers of color gradients, and those that programs add
// Whether an annotation or a dimension style holds a length under this code, which is then compared in mm. Every
// other number is an angle, a factor, a count or a direction, and is compared as written.
const lengthsUpTo: Record<string, number> = { MTEXT: 1, HATCH: 2, TOLERANCE: 1, XLINE: 1, RAY: 1, IMAGE: 3, WIPEOUT: 3 }; // of the points 10 to 19
function length(type: string, code: number, data: Map<number, string[]>) {
  if (type === "DIMSTYLE") return (code >= 41 && code < 50) || [140, 141, 142, 147].includes(code);
  if (code >= 210) return type === "LEADER" && code % 10 > 1; // offsets; the others are directions
  if (code >= 10 && code < 40) return !(type === "MULTILEADER" && code % 2) && code % 10 < (lengthsUpTo[type] ?? 10);
  if (code === 40) return type !== "HATCH" || data.get(72)?.at(-1) === "2"; // in a filled area, the radius of an arc
  if (type === "MTEXT") return [41, 42, 43, 46].includes(code);
  if (type === "HATCH") return [43, 44, 45, 46, 49].includes(code);
  if (type === "LEADER") return code === 41;
  if (type === "MULTILEADER") return [41, 43, 44, 140, 145].includes(code);
  return type === "DIMENSION" && code === 42 && ![2, 5].includes(Number(data.get(70)?.[0]) & 7); // not an angle
}

// The units of $INSUNITS in mm. Smaller ones than a micrometer would hide their edits behind the tolerance.
const lengths = new Map<number, [mm: number, name: string]>([[1, [25.4, "inches"]], [2, [304.8, "feet"]], [4, [1, "millimeters"]], [5, [10, "centimeters"]], [6, [1000, "meters"]],
  [9, [0.0254, "mils"]], [10, [914.4, "yards"]], [13, [0.001, "micrometers"]], [14, [100, "decimeters"]]]);
const tooFar = new Map([[3, "miles"], [7, "kilometers"], [8, "microinches"], [11, "angstroms"], [12, "nanometers"]]);
const round = (n: number, step: number) => (Math.abs(n) < 1e9 ? Math.round(n / step + 0.13) * step : n).toPrecision(12);
const maxCorners = 10_000; // of one polyline
const tooManyEntities = "Choose a drawing with at most 15,000 entities.";
export const maxPoints = 325_000; // as many as 5,000 circles take
const longest = 500; // characters of a number or a name. The format allows 255.
const decimalComma = /^[+-]?(?:\d+(?:\.\d{3})*,\d+|,\d+)(?:[eE][+-]?\d+)?$/;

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

export function strokePart(points: Point[], radius: number, name: string) {
  return fromGeometry(new TubeGeometry(new Path(points), points.length - 1, radius, 6, false), name, new Matrix4(), 1);
}

// Restricted ASCII model space reader. Reject unknown entities instead of
// silently treating changes to unsupported objects as a clean comparison.
// With a sheet, the drawing is read as it lies on that one, and with fewer decimals, as if the file had no more.
// `layers` holds the first spelling of each layer name. As in AutoCAD, another use of capitals is the same layer.
export function drawing(text: string, unit: Unit | number, sheet?: Sheet, placeless = false, fewer?: Fewer, layers = new Map<string, string>()): Drawing {
  const whole = sheet && sheetPlace(sheet);
  const lines = text.trim().split(/\r?\n/), above = /^\s*/.exec(text)![0].split("\n").length;
  let section = "",
    scale = typeof unit === "number" ? unit : units[unit],
    stated: string | undefined,
    type = "",
    start = 0, // its line in the file
    now: Pick<Raw, "type" | "label" | "line"> = { type }, // what is being read
    data = new Map<number, string[]>(),
    seenEnd = false,
    listed = false, // it has the section for the shapes
    block: Block | undefined,
    chain: { raw: Raw; corners: Raw["data"][] } | undefined, // a POLYLINE that is not complete yet
    segments = 0,
    work = 0,
    held = 0, // entities in blocks
    corners = 0, // and of old-style polylines there
    refused: Unsupported | undefined,
    height: number | undefined, // of the first shape. Mostly the whole drawing lies there
    several = false;
  let items: Drawing["items"] = new Map(),
    reading = false, // true for a block by itself, not where it is placed
    members: Entity[] = []; // the entities of the block that is being placed
  const order: Drawing["order"] = [],
    definitions: Drawing["definitions"] = new Map(),
    left: Drawing["left"] = new Map(),
    lifted: NonNullable<Drawing["lifted"]> = new Map(),
    skipped: Drawing["skipped"] = new Map(),
    digits: Digits = new Map(),
    cuts = new Map<Raw["data"], Cut[]>(),
    loose = new Set<Raw["data"]>(), // placed blocks whose scale or angle was rounded
    blocks = new Map<string, Block>(),
    styles = new Map<string, Long>(), // a dimension takes its tolerance and scale from its style
    pictures = new Map<string, Long>(), // the file name of each picture, by its handle
    sounds = new Set<Raw["data"]>();
  let written: string[] = []; // the entity as the file has it
  // The words of the file are not repeated, as a program can put anything there.
  const fault = (what: string) => new Error(`${what} (${nameable.has(now.type) ? (now.label ?? now.type) + ", " : ""}line ${now.line}). Export it again.`);
  function readNumber(value: string | undefined, code: number) {
    if (!value?.trim()) throw fault(`A shape in the DXF lacks ${code === 90 && now.type === "LWPOLYLINE" ? "the number of its corners" : code >= 10 && code < 38 ? "a coordinate" : "a value"}`);
    if (decimalComma.test(value.trim())) throw new Error("A number in the DXF uses a decimal comma, as in 4,2. Export the drawing with decimal points (4.2).");
    const n = Number(value);
    if (/[^-+.\deE\s]/.test(value) || !Number.isFinite(n)) throw fault("A number in the DXF cannot be read");
    return n;
  }
  // Every number of a refused entity must be sound. The others are checked where they are used.
  function sound() {
    if (sounds.has(data)) return;
    sounds.add(data);
    for (const [code, values] of data) if (numeric(code)) values.forEach((value) => readNumber(value, code));
  }
  function refuse(reason: string) {
    sound();
    refused ??= new Unsupported(reason);
  }
  const layerOf = (name = "0") => layers.get(name.toUpperCase()) ?? (layers.set(name.toUpperCase(), name), name);
  // Too much for the blocks of a drawing. The end of a polyline comes with its start.
  const full = (type: string) =>
    type === "VERTEX" ? ++corners > maxPoints : type !== "SEQEND" && ++held > 10 * maxParts;
  // Points that do not go with the sheet: a direction or the side of a picture, and in a filled area the one before
  // its outline (91), which is a height, the axis of an ellipse (an edge of kind 3) and the directions at the ends of a spline.
  const free = (nth: number) => (type === "MULTILEADER" ? nth % 2 > 0 : type !== "HATCH" && lengthsUpTo[type] ? nth > 0 : type === "HATCH" && (nth > 1 || (nth ? data.get(72)?.at(-1) === "3" : !data.has(91))));
  const styleName = (code: number) => (data.get(code)?.[0] ?? "").toUpperCase();
  const pictureOf = (handle = "") => pictures.get(handle) ?? (pictures.set(handle, { text: "" }), pictures.get(handle)!);
  const grid = (code: number) => {
    const n = data.has(code) ? readNumber(data.get(code)![0], code) : 1;
    if (!Number.isInteger(n) || n < 0) throw new Error("Invalid DXF block. A block grid has an invalid row or column count. Export the drawing again.");
    return n || 1;
  };
  const count = counter(blocks, (raw) => {
    data = raw.data;
    now = raw;
    return grid(70) * grid(71);
  });
  function skip(noun: string) {
    sound();
    if (noun && !reading) skipped.set(noun, (skipped.get(noun) ?? 0) + 1);
  }
  // A paper layout has its own shapes, such as the frame around the views. Only the layout that was open last is
  // among the entities. The others are stored as blocks that nothing places.
  let stored = false,
    sheets = 0; // viewports with number 1. The first one of a layout is the sheet itself.
  const onPaper = () => stored || Number(data.get(67)?.[0] ?? 0) !== 0;
  function layouts() {
    stored = true;
    for (const [name, { entities, cut }] of blocks) {
      if (!/^[*$]PAPER_SPACE/.test(name)) continue;
      if (cut) throw new Error(tooMany);
      sheets = 0;
      for (const raw of entities) entity(raw);
    }
  }
  // A piece that is not among the shapes. In a block it has a place.
  function leave(noun: string, piece: Piece, at?: Place) {
    if (reading) return;
    if (!left.has(noun)) left.set(noun, []);
    // A thousandth of a millimeter is no move. The offset keeps round numbers off the edges.
    const place = at?.matrix.map((v, i) => Math.floor(v * (i < 4 ? 1e6 : 1e3) + 0.37)).join();
    const all = at ? [...piece, at.layer, place!, ...(at.loose ? ["rounded"] : [])] : piece;
    left.get(noun)!.push(all);
    const level = Math.floor((at?.z ?? 0) * 1e3 + 0.37);
    if (level) lifted.set(all, level);
  }
  // A block from another file, which is not opened: the name of that file, and how it is placed.
  function linked(raw: Raw, at?: Place) {
    const base = blocks.get(blockName(data));
    if (!base || base.entities.length || !(Number(base.data.get(70)?.[0]) & 12)) return;
    const all = (from: Raw["data"], codes: number[], otherwise = 0) => codes.map((code) => (from.has(code) ? readNumber(from.get(code)![0], code) : otherwise));
    const sizes = all(data, [41, 42], 1), times = [grid(70), grid(71)], lengths = [...all(data, [44, 45]).map((gap, i) => (times[i] > 1 ? gap : 0)), ...sizes];
    const place = all(data, [10, 20]).map((v, i) => v * scale + (sheet && !at && !onPaper() ? sheet.move[i] : 0));
    raw.text ??= { text: [
      fileName(base.data.get(1)?.[0] || data.get(2)![0]).toUpperCase(), (data.get(8)?.[0] ?? "0").toUpperCase(), ...times,
      ...[...lengths.map((v) => (placeless ? Math.abs(v) : v) * scale), ...all(base.data, [10, 20]).map((v) => v * scale),
        ...(placeless ? [] : [...place, ...all(data, [50, 30]), ...all(data, [230], 1)])].map((v) => +round(v, 1e-4)),
    ].join("\n") };
    return raw.text;
  }
  // Read one entity. Inside a block, at says where the block puts it and index is its place there.
  function entity(raw: Raw, at?: Place, index = items.size) {
    ({ type, data, written } = raw);
    now = raw;
    const noun = annotations.get(type);
    if (noun) {
      sound();
      raw.text ??= { text: [type, ...written].join("\n") };
      const style = type === "IMAGE" ? pictureOf(data.get(340)?.[0])
        : [/DIMENSION$/, /^LEADER$/, /^TOLERANCE$/].some((kind) => kind.test(type)) && styles.get(styleName(3) || "STANDARD"); // the default of the format
      return leave(noun, style ? [raw.text, style] : [raw.text], at);
    }
    const file = type === "INSERT" && linked(raw, at);
    if (file) {
      sound();
      return leave("external reference", [file], at);
    }
    const other = unseen.get(type);
    if (other !== undefined && (type !== "VIEWPORT" || (!at && onPaper())))
      return skip(type === "VIEWPORT" && Number(data.get(69)?.[0]) === 1 && !sheets++ ? "" : other);
    const shown = compared.has(type);
    if (!at && onPaper()) return skip("layout shape");
    if (Number(data.get(60)?.[0]) === 1) return skip("hidden shape"); // such as those of the other states of a dynamic block
    if (!shown && !known.has(type)) throw new Error("Unknown DXF entity. Export the file again.");
    if (!shown) {
      const what = "DXF entity " + type + (type === "POLYLINE" ? " that is a mesh or has a width" : type === "VIEWPORT" ? " in model space or a block" : "");
      return refuse("Unsupported " + what + ". Export lines, arcs, circles, ellipses, splines or lightweight polylines.");
    }
    const get = (k: number, i = 0) => data.get(k)?.[i];
    const val = (k: number, i = 0) => readNumber(get(k, i), k);
    const mm = (k: number, i = 0) => {
      const v = +(val(k, i) * scale).toPrecision(12);
      return Math.abs(v) < 1e-9 ? 0 : v; // exporters write 0 as 1e-15
    };
    // In a spline 42 is a tolerance, and its normal changes nothing because its points are never mirrored.
    const flat = { LWPOLYLINE: [210, 220], ELLIPSE: [210, 220], SPLINE: [32, 33], INSERT: [210, 220] }[type] ?? [42, 210, 220];
    // Programs leave heights of less than a thousandth of a millimeter in a flat drawing, and as little of a tilt.
    // Thickness (39) is compared as a property on flat entities rather than refused, except on INSERT.
    // Keep the raw DXF group 39 value as-is (not negated when 230 < 0) so reported changes match the file.
    const thicknesses = data.has(39) ? data.get(39)!.map((_, i) => mm(39, i)) : [];
    if (thicknesses.some((t) => Math.abs(t - thicknesses[0]) > 1e-3))
      throw new Error("A " + (raw.label ?? type) + " in the DXF lists conflicting thickness values. Export the drawing again.");
    // Mirroring a part turns its entities to the back. Lines, ellipses and splines have their real coordinates anyway.
    const flipped = get(230) !== undefined && val(230) < 0,
      back = flipped && !["LINE", "ELLIPSE", "SPLINE"].includes(type);
    if (raw.flat === undefined) {
      const levels = type === "LINE" ? [30, 31].map((k) => (data.has(k) ? mm(k) : 0))
        : [30, 38, ...(type === "SPLINE" ? [31] : [])].flatMap((k) => (data.get(k) ?? []).map((_, i) => mm(k, i)));
      if (raw.label && levels.length > val(90) && !levels[0]) levels.shift(); // only the corners of this one have the height
      raw.height = (levels[0] ?? 0) * (back ? -1 : 1);
      raw.flat = !(
        levels.some((z) => Math.abs(z - levels[0]) > 1e-3) ||
        [67, ...(type === "ELLIPSE" ? [31] : type === "INSERT" ? [39] : []), ...flat].some((k) => data.get(k)?.some((_, i) => Math.abs(mm(k, i)) > (k < 40 ? 1e-3 : k > 200 ? 1e-6 : 0))) ||
        (type !== "SPLINE" && get(230) && Math.abs(Math.abs(val(230)) - 1) > 1e-9)
      );
    }
    // Some programs draw a flat part at the height where it is cut. Then everything has that height.
    const z = +((at?.z ?? 0) + (at?.up ?? 1) * raw.height!).toPrecision(12);
    if (!raw.flat) refuse("Use flat DXF model space. The file has a " + (raw.label ?? type) + " outside it.");
    const here = at ?? whole,
      to = back ? behind(here) : here;
    const own = get(5) ?? "#" + (index + 1),
      handle = (at?.handle ?? "") + own;
    let layer = layerOf(get(8));
    // Each entity of a block repeats these.
    if ([own, layer, type === "INSERT" ? get(2) : ""].some((name) => name && name.length > longest)) throw new Error("A DXF name is too long. A layer, handle or block name cannot be read.");
    if (at && layer === "0") layer = at.layer; // such an entity is on the layer of its block
    if (type === "INSERT") return insert(own, layer, back, z, at);
    if (type === "LWPOLYLINE" && val(90) !== data.get(10)?.length) throw new Error("A polyline in the DXF lists the wrong number of corners. Export the drawing again."); // corners would be lost
    // A polyline with one corner draws nothing.
    if (type === "LWPOLYLINE" && val(90) === 1) return leave("single-point polyline", [[layerOf(get(8)), mm(10), mm(20)].join("\n")], at);
    if (type === "ELLIPSE" && !mm(11) && !mm(21)) return leave("single-point ellipse", [[layerOf(get(8)), mm(10), mm(20)].join("\n")], at);
    if (items.has(handle)) throw new Error("Two items in the DXF share the same ID (handle). Export the drawing again.");
    if (items.size >= maxShapes) throw new Error(tooManyEntities);
    const name = (at?.name ?? "") + (raw.label ?? type) + " " + own;
    const put = (p: Point) => (to ? placed(to, p) : p),
      scaled = to?.scale ?? 1;
    const round = () => {
      if (!scaled) refuse("A block is stretched in one direction. That makes an ellipse of its " + type + ".");
    };
    const stretched = !scaled && (type === "CIRCLE" || type === "ARC"); // to an ellipse
    let shape: Shape, points: Point[], course = () => marks(shape);
    if (type === "LINE") {
      points = [put([mm(10), mm(20)]), put([mm(11), mm(21)])];
      shape = { kind: type, points };
    } else if (type === "LWPOLYLINE") {
      const n = val(90);
      if (!Number.isInteger(n) || n < 2) throw new Error("A polyline in the DXF lists the wrong number of corners. Export the drawing again.");
      if (n > maxCorners) throw new Error("A polyline in the DXF has too many corners (at most 10,000). Simplify the outline or export it again.");
      const corners = Array.from({ length: n }, (_, i) => put([mm(10, i), mm(20, i)]));
      const bulges = corners.map((_, i) => (get(42, i) === undefined ? 0 : val(42, i) * (to?.mirrored ? -1 : 1)));
      if (bulges.some((b) => b)) round();
      const flags = get(70) === undefined ? 0 : val(70);
      ({ shape, path: points } = outline(corners, bulges, !!(flags & 1), scale));
      const hides = raw.label === "3DFACE" ? val(71) : 0, near = ([x, y]: Point, [u, v]: Point) => Math.hypot(x - u, y - v) < 1e-5;
      if (hides) {
        const list = shape.points;
        shape.hidden = list.map((p, i) => corners.some((q, k) => hides & (1 << k) && near(p, q) && near(list[(i + 1) % list.length], corners[(k + 1) % n])));
      }
      course = () => corners.flatMap((p, i) => [p, middle(p, corners[(i + 1) % n], bulges[i])]);
    } else if (type === "SPLINE") {
      const all = <T>(k: number, read: (k: number, i: number) => T) => (data.get(k) ?? []).map((_, i) => read(k, i));
      const place = (k: number, i: number) => put([mm(k, i), mm(k + 10, i)]);
      const direction = (k: number, i: number): Point => {
        const d: Point = [val(k, i), val(k + 10, i)];
        return here ? turned(here, d) : d;
      };
      const control = all(10, place);
      if (Math.max(control.length, data.get(11)?.length ?? 0) > 10000) throw new Error("Invalid DXF spline. It has too many points (at most 10,000). Simplify the curve or export it again.");
      const flags = get(70) === undefined ? 0 : val(70);
      if (control.length) {
        const degree = val(71), knots = all(40, val), weights = data.has(41) ? all(41, val) : control.map(() => 1);
        if (knots.length < control.length + degree + 1) throw fault("A spline in the DXF lacks knots");
        try {
          shape = spline(control, degree, knots, weights);
        } catch {
          throw fault("A spline in the DXF cannot be read");
        }
      } else {
        const fit = all(11, place);
        if (fit.length < 2) throw fault("A spline in the DXF lacks points");
        shape = fitted(fit, !!(flags & 1), [12, 13].map((k) => (data.has(k) ? direction(k, 0) : [0, 0])));
      }
      points = shape.curve!.path;
      course = () => Array.from({ length: 33 }, (_, i) => shape.curve!.at(i / 32));
    } else if (type === "ELLIPSE" || stretched) {
      const [x, y] = stretched ? [mm(40), 0] : [mm(11), mm(21)], ratio = stretched ? 1 : val(40) * (flipped ? -1 : 1), // seen from the back it runs the other way
        [from, end] = type === "ARC" ? [val(50), val(51)] : [41, 42].map((k) => (stretched || get(k) === undefined ? (k === 41 ? 0 : 360) : (val(k) * 180) / Math.PI));
      const [u, v] = ([[x, y], [-y * ratio, x * ratio]] as Point[]).map((p) => (to ? turned(to, p) : p));
      const sweep = turn(end - from), closed = sweep < 1e-3 || sweep > 360 - 1e-3;
      const read = ellipse(put([mm(10), mm(20)]), u, v, from, closed ? 360 : sweep);
      ({ shape, path: points } = read);
      course = () => read.course;
    } else {
      const center = put([mm(10), mm(20)]),
        radius = to ? +(mm(40) * scaled).toPrecision(12) : mm(40);
      shape = { kind: type, points: [center], radius };
      if (type === "ARC") {
        let start = val(50);
        if (to) {
          // A mirrored arc starts where the drawn one ends.
          const from = ((to.mirrored ? val(51) : start) * Math.PI) / 180,
            [x, y] = turned(to, [Math.cos(from), Math.sin(from)]);
          start = +((Math.atan2(y, x) * 180) / Math.PI).toPrecision(12);
        }
        shape.start = +turn(start).toPrecision(12);
        shape.span = +turn(val(51) - val(50)).toPrecision(12) || 360;
      }
      if (type === "CIRCLE") course = () => [[-radius, 0], [radius, 0], [0, -radius], [0, radius]].map(([x, y]) => [center[0] + x, center[1] + y]);
      points = trace({ center, radius, start: shape.start ?? 0, sweep: shape.span ?? 360 });
    }
    const thickness = thicknesses[0] ?? 0;
    if (Math.abs(thickness) > 1e-3) shape.thickness = thickness;
    if (!reading) segments += Math.max(points.length, data.get(10)?.length ?? 0);
    if (segments > maxPoints) throw new Error("Drawing is too complex. It has too many line segments or points to compare. Simplify it and export again.");
    const radius = 0.15 * Math.min(1, scale);
    const item: Entity = {
      name,
      level: "entity",
      fields: describe(layer, shape),
      parts: reading ? [] : [strokePart(points, radius, name)],
      stroke: reading ? undefined : { points, radius },
      handle,
      layer,
      shape, z,
      cuts: cuts.get(raw.data),
      course,
      cell: at?.cell,
      local: at && at.inner + own,
      within: at?.within,
    };
    items.set(handle, item);
    if (!reading && !sameHeight(z, (height ??= z))) several = true;
    if (!at) order.push(item);
    else if (!reading) members.push(item);
  }
  function insert(own: string, layer: string, back: boolean, z: number, outer?: Place) {
    const raw = { type, data, written, line: now.line },
      definition = blocks.get(blockName(data));
    if (!blocks.size && lines.some((line, i) => line.trim() === "BLOCK" && lines[i - 1]?.trim() === "0"))
      throw new Error("The drawing has its blocks after the entities that use them. Save it again in the CAD program.");
    // Count first, because a small file can place a block a million times.
    const { shapes, steps } = count(raw, (type) => annotations.has(type) || unseen.has(type));
    if (!outer) work += steps;
    if (items.size + shapes > maxShapes || work > 10 * maxParts) throw new Error(tooManyEntities);
    const base = definition!.data;
    const read = (from: Raw["data"], code: number, otherwise = 0) => {
      now = from === base ? { type: "BLOCK", line: definition!.line } : raw;
      const n = from.has(code) ? readNumber(from.get(code)![0], code) : otherwise;
      now = raw;
      return n;
    };
    data = raw.data;
    if (read(base, 70) & 60) return refuse("A block of the drawing is in another file.");
    if (Math.abs(read(base, 30) * scale) > 1e-9) return refuse("Use flat DXF model space. The file has a block outside it.");
    const across = [read(data, 41, 1), read(data, 42, 1)] as Point;
    if (!across[0] || !across[1]) throw new Error("Invalid DXF block. A block has a scale of zero. Export the drawing again.");
    // On the back, x runs the other way: for the place, the turn, the scale and the grid.
    const side = back ? -1 : 1;
    const placed: Insert = {
      at: [side * read(data, 10) * scale, read(data, 20) * scale],
      base: [read(base, 10) * scale, read(base, 20) * scale],
      scale: [side * across[0], across[1]],
      angle: side * read(data, 50),
      columns: grid(70),
      rows: grid(71),
      gap: [side * read(data, 44) * scale, read(data, 45) * scale],
      layer,
      name: data.get(2)![0],
      handle: own,
    };
    const key = blockName(data);
    if (!outer) members = [];
    const up = (outer?.up ?? 1) * side * read(data, 43, 1);
    const level = +(z - (outer?.z ?? 0)).toFixed(3) + 0; // in the block around it
    const laid = (place: Place) => ({ ...(whole && !outer ? through(whole, place) : place), z, up,
      within: place.within?.map((one, i, { length }) => (i === length - 1 ? { ...one, spot: one.spot + "," + level } : one)), loose: outer?.loose || loose.has(raw.data) });
    for (const at of places(placed, outer).map(laid)) definition!.entities.forEach((raw, i) => entity(raw, at, i));
    if (outer || !members.length) return;
    const { columns, rows, name } = placed,
      flip = sheet?.mirrored ? -1 : 1,
      angle = flip * placed.angle + (sheet?.turn ?? 0);
    const { matrix } = laid(places({ ...placed, base: [0, 0], columns: 1, rows: 1 })[0]);
    const [at, gap] = [matrix.slice(4), [placed.gap[0], flip * placed.gap[1]]].map(([x, y]): Point => [+x.toPrecision(12), +y.toPrecision(12)]);
    order.push({
      key, name, handle: own, layer, matrix, at, scale: [placed.scale[0], flip * placed.scale[1]],
      angle: +turn(angle).toPrecision(12),
      grid: columns * rows > 1 ? `${columns} × ${rows} every ${gap.join(", ")}` : "",
      members, z,
    });
    if (!definitions.has(key)) definitions.set(key, define(definition!, placed.base));
  }
  // The entities of a block from its base point, without a place in the drawing.
  function define({ entities }: Block, [x, y]: Point) {
    const drawing = items;
    items = new Map();
    reading = true;
    const at: Place = { matrix: [1, 0, 0, 1, -x, -y], scale: 1, mirrored: false, layer: "0", name: "", handle: "", cell: "", inner: "" };
    entities.forEach((raw, i) => entity(raw, at, i));
    const list = [...items.values()];
    [items, reading] = [drawing, false];
    return list;
  }
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i]);
    let value = lines[i + 1]?.trim();
    if (!Number.isInteger(code) || value === undefined) throw new Error("This is not a DXF file, or it is damaged. Export the drawing again.");
    if (code === 0) {
      let raw: Raw = { type, data, written, line: start };
      if (chain && type === "SEQEND") {
        raw = polyline(chain.raw, chain.corners);
        if (cuts.size) cuts.set(raw.data, [chain.raw.data, ...chain.corners].flatMap((from) => cuts.get(from) ?? []));
        chain = undefined;
      } else if (chain && type !== "VERTEX") throw new Error("Incomplete DXF polyline. Its end marker (SEQEND) is missing. Export the drawing again.");
      if (type === "3DFACE") {
        raw = face(raw);
        if (cuts.has(data)) cuts.set(raw.data, cuts.get(data)!);
      }
      if (chain) {
        if (chain.corners.length <= maxCorners && isDrawn(data, chain.raw)) chain.corners.push(data); // one too many is enough to refuse it
      } else if (type === "POLYLINE") chain = { raw, corners: [] };
      else if (type && section === "ENTITIES") {
        entity(raw);
      }
      else if (type === "BLOCK") {
        if (blocks.has(blockName(data))) throw new Error("The drawing defines a DXF block twice.");
        blocks.set(blockName(data), (block = { data, entities: [], line: start }));
      }
      else if (type === "ENDBLK") block = undefined;
      else if (type && section === "BLOCKS") block?.entities.push(raw);
      else if (type === "IMAGEDEF") pictureOf(data.get(5)?.[0]).text = fileName(data.get(1)?.[0] ?? "");
      else if (type === "DIMSTYLE") styles.set(styleName(2), { text: written.join("\n") });
      data = new Map();
      written = [];
      type = "";
      start = above + i + 1;
      if (value === "SECTION") {
        section = lines[i + 3]?.trim();
        listed ||= section === "ENTITIES";
      } else if (value === "ENDSEC") section = "";
      else if (value === "EOF") seenEnd = true;
      else if (block && value !== "ENDBLK" && (block.cut || full(value))) {
        block.cut = true;
        chain = undefined;
      }
      else if (section === "ENTITIES" || section === "BLOCKS" || (section === "TABLES" && value === "DIMSTYLE") || (section === "OBJECTS" && value === "IMAGEDEF")) type = value;
    } else if (section === "HEADER" && code === 9 && value === "$INSUNITS") {
      const id = Number(lines[i + 3]);
      const other = tooFar.get(id);
      if (id !== 0 && !lengths.has(id) && !other) throw new Error("Unsupported DXF units. The file uses a unit code that cannot be read. Export it in millimeters, inches or micrometers.");
      if (other) refused ??= new Unsupported(`The drawing is in ${other}. Export it in millimeters or micrometers.`);
      [scale, stated] = lengths.get(id) ?? [scale];
    } else if (type) {
      if (value.length > longest && numeric(code)) throw new Error("Missing or invalid numeric value. A number in the DXF is too long to read. Export the file again.");
      if (code >= 10 && code < 60 && type !== "DIMSTYLE") {
        const name = valueOf(type, code), short = fewer?.digits.get(name);
        const whole = value;
        if (short !== undefined) value = shorter(value, short, fewer!.known);
        if (Number(value) !== Number(whole) && type === "INSERT" && code > 40) loose.add(data);
        if (Number(value) !== Number(whole) && !cuts.get(data)?.push([Number(whole), Number(value)])) cuts.set(data, [[Number(whole), Number(value)]]);
        digits.set(name, Math.max(digits.get(name) ?? 0, decimals(value)));
      }
      if (!data.has(code)) data.set(code, []);
      const list = data.get(code)!;
      // A bulge belongs to the corner before it, and straight edges may leave theirs out.
      if (type === "LWPOLYLINE" && code === 42) while (list.length < (data.get(10)?.length ?? 0) - 1) list.push("0");
      list.push(value);
      if (type !== "DIMSTYLE" && !annotations.has(type)) continue;
      // A dimension also names the block that holds its picture, by a number that is made at each export.
      if (reference(code) || (type === "DIMENSION" && code === 2 && value.startsWith("*"))) continue;
      // 1.50 is 1.5, but spaces count in a text.
      let number = numeric(code) ? Number(value) : NaN;
      if (type === "MULTILEADER" && code >= 110 && code < 140) continue; // the plane that it lies in
      if (placeless && !Number.isNaN(number) && (type === "HATCH" || code < 30 || code === 50 || code >= 210)) continue;
      const axis = Math.floor(code / 10) - 1;
      if (sheet && section === "ENTITIES" && (axis === 0 || axis === 1) && !free(code % 10) && !onPaper()) number += sheet.move[axis] / scale;
      // Another export can differ in the last digits.
      const long = !Number.isNaN(number) && length(type, code, data), far = /^(IMAGE|WIPEOUT|XLINE|RAY)$/.test(type) && code % 10 > 0; // a direction, or the size of one pixel
      written.push(code + " " + (long ? +round(number * scale, far ? 1e-7 : 1e-4) : !Number.isNaN(number) ? +round(number, far ? 1e-7 : code < 40 ? 1e-4 : 1e-6)
        : code === 8 ? value.toUpperCase() : code < 10 ? lines[i + 1] : extra(code) && Number.isFinite(+value) ? +(+value).toPrecision(12) : value));
    }
  }
  // Read to the end first, so that a damaged file is reported as damaged.
  if (!seenEnd || section || !listed) throw new Error("Incomplete DXF. Its end marker (EOF) or list of shapes is missing. Export the drawing again.");
  layouts();
  if (refused) throw refused;
  if (!items.size)
    throw new Unsupported(left.size + skipped.size ? "The drawing has only " + [...left.keys(), ...skipped.keys()].map((noun) => noun + "s").join(", ") + "." : "The drawing is empty.");
  return {
    items,
    left,
    skipped,
    order,
    definitions,
    digits,
    scale,
    stated,
    height, several, lifted,
    notes: [
      "DXF centerlines in millimeters. Entities match by geometry, then by handle, then by position. The preview uses a fixed stroke width. Styles, dimensions and tolerances are excluded.",
      ...([...items.values()].some(({ shape }) => shape.curve?.ends)
        ? ["Splines with only fit points are drawn and measured approximately."]
        : []),
    ],
  };
}
