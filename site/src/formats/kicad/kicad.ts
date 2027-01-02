// What the boards and the schematics of KiCad have in common. Places are in millimeters, as KiCad shows them, with y downward.
// Those of Eagle are read into the same lists, see eagle.ts.
import type { Point } from "../entities.ts";
import type { Sexpr } from "./sexpr.ts";
import { Unsupported } from "../unsupported.ts";

export type Value = (string | number)[];
export type Fields = Map<string, Value>;
// A track, via, pad, shape, text or zone. In a footprint its points are in the frame of the footprint.
export type Item = {
  kind: string;
  name: string; // the number of a pad, the words of a text
  layer: string; // or several, with commas
  net: string;
  id: string;
  points: Point[];
  ends?: number[]; // where each outline of several ends in the points
  loop?: boolean;
  turn: number; // degrees
  fields: Fields;
  lines: Point[][]; // to draw it, on the board
};

// What differs between the programs, for the comparison and its words
export type Program = {
  name: string;
  up: boolean; // y goes upward
  sides: [front: string, back: string];
  edge: string; // the layer with the outline of the board
  automatic: RegExp; // names of nets that the program gives
  footprint: string;
  zone: string;
  box: string; // what stands for another sheet
  always: (field: string) => boolean; // fields of a board that mean the same in every version when they are missing
  board: string; // what the report says about the files
  schematic: string;
  missing?: string; // what its schematics do not hold
};
export const kicad: Program = {
  name: "KiCad", up: false, sides: ["F.Cu", "B.Cu"], edge: "Edge.Cuts", automatic: /^(?:Net-\(|unconnected-\()/, footprint: "footprint", zone: "Zone", box: "Sheet",
  always: () => false,
  board: "KiCad board in millimeters, as in the file. Tracks are shown as center lines. Copper fills are not drawn, and texts are small crosses.",
  schematic: "KiCad schematic in millimeters, as in the file. Connections are compared on this sheet only. Other sheets are listed by name and file, and not opened. Labels and texts are shown as lines.",
};

export const placeStep = 1e-5; // mm. KiCad counts boards in nanometers, and a footprint that turned is rounded to them.

export const lists = (list: Sexpr) => list.filter((one): one is Sexpr => typeof one !== "string");
export const words = (list: Sexpr) => list.slice(1).filter((one): one is string => typeof one === "string");
export const child = (list: Sexpr, name: string) => list.find((one): one is Sexpr => typeof one !== "string" && one[0] === name);
export const text = (list: Sexpr, name: string) => String(child(list, name)?.[1] ?? "");
export function number(word: unknown) {
  const n = typeof word === "string" && word.length < 40 ? Number(word) : NaN;
  if (!Number.isFinite(n) || word === "" || Math.abs(n) > 1e8) throw new Error("A number in the KiCad file cannot be read. Save it again in KiCad.");
  return n;
}
export const numbers = (list: Sexpr | undefined) => (list ? words(list).filter((word) => word !== "unlocked").map(number) : []);
export function point(list: Sexpr | undefined): Point {
  const [x, y] = numbers(list);
  if (y === undefined) throw new Error("A place in the KiCad file is missing. Save it again in KiCad.");
  return [x, y];
}

// An id of KiCad 5 has eight digits, which later versions fill up with zeros.
export const shortId = (id: string) => id.toLowerCase().replace(/0{8}-0{4}-0{4}-0{4}-0{4}/g, "").replace(/^0+$/, "");
export const idOf = (list: Sexpr) => shortId(text(list, "uuid") || text(list, "tstamp"));

// Ids, dates of edits and what follows from the rest of the file.
const dropped = new Set(["uuid", "tstamp", "tedit", "id", "net_name", "render_cache", "filled_polygon", "fill_segments", "status", "members"]);
const textual = new Set(["descr", "tags", "pinfunction", "pintype", "name", "model", "sheetname", "sheetfile", "checksum"]);
export const plain = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const lengthy = /(?:clearance|thickness|gap|width|margin|size|drill|radius|offset|length|height|place|max|xy|smoothing)$/;
// The same thing said in other words, mostly in another version of KiCad.
const names = new Map([
  ["stroke width", "width"], ["stroke type", "line type"], ["effects font size", "text size"], ["effects font thickness", "text thickness"],
  ["effects justify", "text alignment"], ["ki description", "Description"], ["descr", "description"], ["model", "3D model"], ["page", "paper"],
]);
// Here "no" is a choice, and "none" or nothing leaves it to the board.
const chosen = /^(?:connect pads|tenting|covering|plugging|capping|filling)/;

// What a list says, each thing by its name: (fill yes (thermal_gap 0.5)) has "fill" and "fill thermal gap (mm)".
// What is off or empty counts as not said, because other versions leave it out.
export function fieldsOf(items: Sexpr[], skip: ReadonlySet<string> = new Set(), into: Fields = new Map(), before = ""): Fields {
  for (const list of items) {
    if (dropped.has(list[0]) || (!before && skip.has(list[0]))) continue;
    let said = words(list), name = before + list[0].replaceAll("_", " ");
    if (before === "stackup ") [name, said] = [name + " " + said[0], said.slice(1)]; // its layers have names
    name = names.get(name) ?? name;
    if (!textual.has(list[0]) && said.includes("hide")) {
      said = said.filter((word) => word !== "hide");
      into.set("hide", ["yes"]);
    }
    if (name === "layers") said = said.flatMap((word) => (word === "F&B.Cu" ? ["F.Cu", "B.Cu"] : word)).sort();
    if (name === "line type" && /^(solid|default)$/.test(said[0])) said = [];
    if (/fill$/.test(name) && said[0] === "solid") said = ["yes"];
    if (name === "attr" && said.includes("virtual")) said = ["exclude_from_pos_files", "exclude_from_bom"];
    const value: Value = textual.has(list[0]) ? said : said.map((word) => (word.length < 40 && plain.test(word) ? Number(word) : word));
    if (value.length && !(value.length === 1 && (value[0] === "none" || value[0] === "" || (value[0] === "no" && !chosen.test(name))))) {
      const key = name + (lengthy.test(name) && value.some((v) => typeof v === "number") ? " (mm)" : "");
      into.set(key, [...(into.get(key) ?? []), ...value]);
    }
    if (said.length < list.length - 1) fieldsOf(name === "primitives gr poly pts" ? sameStart(lists(list)) : lists(list), skip, into, name + " ");
  }
  return into;
}
// KiCad can write the corners of a polygon from another one, or the other way round.
function sameStart(corners: Sexpr[]) {
  const key = (i: number) => words(corners.at(i % corners.length)!).map((word) => Number(word).toFixed(4)).join();
  const first = corners.reduce((best, _, i) => (key(i) < key(best) ? i : best), 0), step = key(first + 1) < key(first - 1) ? 1 : -1;
  return corners.map((_, i) => corners.at((first + step * i) % corners.length)!);
}
export const flags = (found: string[]): Sexpr[] => found.map((word) => [word, "yes"]);

// What is left out, as the file has it, without ids.
export function written(one: string | Sexpr): string {
  if (typeof one === "string") return plain.test(one) ? String(Number(one)) : JSON.stringify(one);
  return "(" + one.filter((part) => typeof part === "string" || !dropped.has(part[0]) || part[0] === "filled_polygon").map(written).join(" ") + ")";
}

export const along = ([x, y]: Point, radius: number, angle: number): Point => [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
export function circle(center: Point, radius: number, steps = 24) {
  return Array.from({ length: steps + 1 }, (_, i) => along(center, radius, (2 * Math.PI * i) / steps));
}
// Points of the arc through three. Where they are in line, it is a straight line.
export function arc(a: Point, b: Point, c: Point): Point[] {
  const [ax, ay, cx, cy] = [a[0] - b[0], a[1] - b[1], c[0] - b[0], c[1] - b[1]];
  const d = 2 * (ax * cy - ay * cx), p = ax * ax + ay * ay, q = cx * cx + cy * cy;
  if (Math.abs(d) < 1e-9 * (p + q)) return [a, b, c];
  const center: Point = [b[0] + (cy * p - ay * q) / d, b[1] + (ax * q - cx * p) / d];
  const [from, to] = [a, c].map(([x, y]) => Math.atan2(y - center[1], x - center[0]));
  const sweep = d > 0 ? -turned(from - to, 2 * Math.PI) : turned(to - from, 2 * Math.PI);
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / 0.3)), radius = Math.hypot(a[0] - center[0], a[1] - center[1]);
  return Array.from({ length: steps + 1 }, (_, i) => (i === steps ? c : i ? along(center, radius, from + (sweep * i) / steps) : a));
}
function curve([a, b, c, d]: Point[]): Point[] {
  return Array.from({ length: 17 }, (_, i) => {
    const t = i / 16, s = 1 - t;
    return [0, 1].map((k) => s * s * s * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t * t * t * d[k]) as Point;
  });
}
export const turned = (angle: number, whole = 360) => ((angle % whole) + whole) % whole;
// An angle in the file runs counterclockwise, and y goes down.
export function rotated([x, y]: Point, degrees: number): Point {
  if (!degrees) return [x, y];
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c + y * s, y * c - x * s];
}

// The corners of an outline, with three points for an arc in it, and how to draw it
export function outline(pts: Sexpr | undefined) {
  const points: Point[] = [], line: Point[] = [];
  let corners = "";
  for (const one of lists(pts ?? [""])) {
    if (one[0] === "xy") {
      points.push(point(one));
      line.push(points.at(-1)!);
    } else if (one[0] === "arc") {
      const [a, b, c] = ["start", "mid", "end"].map((name) => point(child(one, name)));
      points.push(a, b, c);
      line.push(...arc(a, b, c));
      corners += points.length + " ";
    } else throw new Unsupported("The KiCad file has an outline of an unknown kind.");
  }
  if (points.length < 2) throw new Error("An outline in the KiCad file has no corners. Save it again in KiCad.");
  return { points, line, corners };
}

export const geometry = new Set(["start", "mid", "end", "center", "angle", "pts", "at", "layer", "net", "polygon"]);

// The shape of a graphic, or nothing when its kind is not known
export function shape(kind: string, list: Sexpr): Pick<Item, "points" | "loop" | "lines"> & { extra?: [string, Value] } | undefined {
  const at = (name: string) => point(child(list, name));
  switch (kind) {
    case "line": {
      const points = [at("start"), at("end")];
      return { points, lines: [points] };
    }
    case "arc": {
      let points: Point[];
      if (child(list, "angle")) { // KiCad 5: the center, the start and the angle
        const [center, start, angle] = [at("start"), at("end"), numbers(child(list, "angle"))[0]];
        const spoke: Point = [start[0] - center[0], start[1] - center[1]];
        points = [0, angle / 2, angle].map((by) => rotated(spoke, -by)).map(([x, y]) => [center[0] + x, center[1] + y]);
      } else points = [at("start"), at("mid"), at("end")];
      return { points, lines: [arc(points[0], points[1], points[2])] };
    }
    case "circle": {
      const [center, end] = [at("center"), at("end")], radius = Math.hypot(end[0] - center[0], end[1] - center[1]);
      return { points: [center], lines: [circle(center, radius)], extra: ["radius (mm)", [+radius.toFixed(6)]] };
    }
    case "rect": {
      const [a, b] = [at("start"), at("end")];
      const points = [Math.min, Math.max].map((most) => [most(a[0], b[0]), most(a[1], b[1])] as Point), [[l, t], [r, d]] = points;
      return { points, lines: [[[l, t], [r, t], [r, d], [l, d], [l, t]]] };
    }
    case "poly": {
      const { points, line, corners } = outline(child(list, "pts"));
      return { points, loop: !corners, lines: [[...line, line[0]]], ...(corners && { extra: ["arcs at", [corners]] as [string, Value] }) };
    }
    case "curve": {
      const { points } = outline(child(list, "pts"));
      return points.length === 4 ? { points, lines: [curve(points)] } : undefined;
    }
  }
}
