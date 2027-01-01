// Read a KiCad board. Places are in millimeters, as KiCad shows them, with y downward.
import type { Point } from "./entities.ts";
import type { Piece, Pieces } from "./remarks.ts";
import { sexprs, type Sexpr } from "./sexpr.ts";
import { Unsupported } from "./unsupported.ts";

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
export type Footprint = {
  id: string;
  path: string; // the symbol in the schematic
  name: string; // its reference
  value: string;
  library: string;
  at: Point;
  turn: number;
  back: boolean;
  fields: Fields;
  pads: Item[];
  shapes: Item[]; // graphics, texts that are no property, and zones
  labels: Map<string, Item>; // texts of the reference, the value and other properties that can be seen
};
export type Board = {
  version: number;
  fields: Fields;
  footprints: Footprint[];
  tracks: Item[];
  shapes: Item[];
  texts: Item[];
  zones: Item[];
  left: Pieces;
};

const oldest = 20171130; // KiCad 5
export const placeStep = 1e-5; // mm. KiCad counts in nanometers, and a footprint that turned is rounded to them.

const lists = (list: Sexpr) => list.filter((one): one is Sexpr => typeof one !== "string");
const words = (list: Sexpr) => list.slice(1).filter((one): one is string => typeof one === "string");
const child = (list: Sexpr, name: string) => list.find((one): one is Sexpr => typeof one !== "string" && one[0] === name);
const text = (list: Sexpr, name: string) => String(child(list, name)?.[1] ?? "");
function number(word: unknown) {
  const n = typeof word === "string" && word.length < 40 ? Number(word) : NaN;
  if (!Number.isFinite(n) || word === "" || Math.abs(n) > 1e8) throw new Error("A number in the KiCad board cannot be read. Save the board again in KiCad.");
  return n;
}
const numbers = (list: Sexpr | undefined) => (list ? words(list).filter((word) => word !== "unlocked").map(number) : []);
function point(list: Sexpr | undefined): Point {
  const [x, y] = numbers(list);
  if (y === undefined) throw new Error("A place in the KiCad board is missing. Save the board again in KiCad.");
  return [x, y];
}

// An id of KiCad 5 has eight digits, which later versions fill up with zeros.
const shortId = (id: string) => id.toLowerCase().replace(/0{8}-0{4}-0{4}-0{4}-0{4}/g, "").replace(/^0+$/, "");
const idOf = (list: Sexpr) => shortId(text(list, "uuid") || text(list, "tstamp"));

// Ids, dates of edits and what follows from the rest of the file.
const dropped = new Set(["uuid", "tstamp", "tedit", "id", "net_name", "render_cache", "filled_polygon", "fill_segments", "status", "members"]);
const textual = new Set(["descr", "tags", "pinfunction", "pintype", "name", "model", "sheetname", "sheetfile", "checksum"]);
const plain = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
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
const flags = (found: string[]): Sexpr[] => found.map((word) => [word, "yes"]);

// What is left out, as the file has it, without ids.
function written(one: string | Sexpr): string {
  if (typeof one === "string") return plain.test(one) ? String(Number(one)) : JSON.stringify(one);
  return "(" + one.filter((part) => typeof part === "string" || !dropped.has(part[0]) || part[0] === "filled_polygon").map(written).join(" ") + ")";
}

const along = ([x, y]: Point, radius: number, angle: number): Point => [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
function circle(center: Point, radius: number, steps = 24) {
  return Array.from({ length: steps + 1 }, (_, i) => along(center, radius, (2 * Math.PI * i) / steps));
}
// Points of the arc through three. Where they are in line, it is a straight line.
function arc(a: Point, b: Point, c: Point): Point[] {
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
const turned = (angle: number, whole = 360) => ((angle % whole) + whole) % whole;
// An angle in the file runs counterclockwise, and y goes down.
function rotated([x, y]: Point, degrees: number): Point {
  if (!degrees) return [x, y];
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [x * c + y * s, y * c - x * s];
}

// The corners of an outline, with three points for an arc in it, and how to draw it
function outline(pts: Sexpr | undefined) {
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
    } else throw new Unsupported("The board has an outline of an unknown kind.");
  }
  if (points.length < 2) throw new Error("An outline in the KiCad board has no corners. Save the board again in KiCad.");
  return { points, line, corners };
}

const geometry = new Set(["start", "mid", "end", "center", "angle", "pts", "at", "layer", "net", "polygon"]);

// The shape of a graphic, or nothing when its kind is not known
function shape(kind: string, list: Sexpr): Pick<Item, "points" | "loop" | "lines"> & { extra?: [string, Value] } | undefined {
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

// The outline of a pad around its own place. A custom pad has more shapes.
function padLines(list: Sexpr, kind: string): Point[][] {
  const [w, h = w] = numbers(child(list, "size")), [x, y] = [w / 2, h / 2];
  const drill = child(list, "drill"), offset = drill && child(drill, "offset"), [dx, dy] = offset ? point(offset) : [0, 0];
  const round = kind === "circle" ? Math.min(x, y) : kind === "oval" ? Math.min(x, y)
    : kind === "roundrect" ? Math.min(x, y) * 2 * number(text(list, "roundrect_rratio") || "0") : 0;
  const steps = round > 0 ? [0, 30, 60, 90] : [0];
  const corners = ([[x, y, 0], [-x, y, 90], [-x, -y, 180], [x, -y, 270]] as const).flatMap(([cx, cy, from]) =>
    steps.map((by) => along([cx - Math.sign(cx) * round, cy - Math.sign(cy) * round], round, ((from + by) * Math.PI) / 180)));
  const lines = [[...corners, corners[0]].map(([px, py]) => [px + dx, py + dy] as Point)];
  for (const one of lists(child(list, "primitives") ?? [""])) lines.push(...(shape(one[0].replace("gr_", ""), one)?.lines ?? []));
  const hole = drill && words(drill).filter((word) => word !== "oval").map(number);
  if (hole?.length) lines.push(circle([0, 0], Math.min(...hole) / 2, 8));
  return lines;
}

const usual = /^(?:Datasheet|Description|Footprint|ki_\w+)$/; // KiCad writes these also where they are empty
const drawnLayers = /(?:SilkS|\.Cu|Edge\.Cuts)$/; // in a footprint, where the others only repeat its outline

export function board(source: string): Board {
  const found: Board = { version: 0, fields: new Map(), footprints: [], tracks: [], shapes: [], texts: [], zones: [], left: new Map() };
  const nets = new Map<string, string>();
  const renamed = new Map<string, string>(); // KiCad 5 writes the name that the user gave to a copper layer
  const leave = (noun: string, ...piece: Piece) => found.left.set(noun, [...(found.left.get(noun) ?? []), piece]);
  // KiCad 10 writes the name of a net where others write its number.
  const netOf = (list: Sexpr) => {
    const [, one = "", name] = child(list, "net") ?? [""];
    return String(name ?? nets.get(String(one)) ?? (nets.size ? "" : one)).replaceAll("{slash}", "/");
  };
  const layerOf = (list: Sexpr) => {
    const named = child(list, "layers") ?? child(list, "layer");
    return named ? (fieldsOf([["layers", ...words(named).filter((word) => word !== "knockout").map((word) => renamed.get(word) ?? word)]]).get("layers") ?? []).join(", ") : "";
  };
  const item = (list: Sexpr, kind: string, name: string, points: Point[], lines: Point[][], more: string[] = [], skip = geometry): Item => ({
    kind, name, layer: layerOf(list), net: netOf(list), id: idOf(list), points, turn: 0, lines,
    fields: fieldsOf([...lists(list), ...flags(more)], skip),
  });

  function graphic(list: Sexpr, kind: string): Item | undefined {
    const known = shape(kind, list);
    if (!known) return undefined;
    const one = item(list, kind, "", known.points, known.lines, words(list));
    if (known.loop) one.loop = true;
    if (known.extra) one.fields.set(...known.extra);
    return one;
  }
  const textSkip = new Set([...geometry, "layers"]);
  function label(list: Sexpr, name: string, more: string[]): Item {
    const at = child(list, "at");
    const one = item(list, "text", name, at ? [point(at)] : [], [], more.filter((word) => word !== "unlocked"), textSkip);
    one.fields.delete("unlocked");
    if (words(child(list, "layer") ?? [""]).includes("knockout")) one.fields.set("knockout", ["yes"]);
    one.turn = turned(numbers(at)[2] ?? 0);
    return one;
  }

  const zoneSkip = new Set([...geometry, "layers", "fill", "attr"]);
  function zone(list: Sexpr, owner = ""): Item | undefined {
    const outlines = lists(list).filter(([name]) => name === "polygon").map((one) => outline(child(one, "pts")));
    if (!outlines.length) throw new Error("A zone in the KiCad board has no outline. Save the board again in KiCad.");
    const layer = layerOf(list);
    const fills = lists(list).filter(([name]) => name === "filled_polygon" || name === "fill_segments");
    if (child(list, "attr") && child(child(list, "attr")!, "teardrop")) {
      leave("teardrop", layer, netOf(list), { text: written(child(list, "polygon")!) });
      return undefined;
    }
    for (const one of fills) leave("copper fill", owner, netOf(list), { text: words(one).join(" ") });
    const one = item(list, "zone", text(list, "name"), outlines.flatMap(({ points }) => points), outlines.map(({ line }) => [...line, line[0]]), [], zoneSkip);
    // Whether it is filled now is not a setting.
    fieldsOf([["fill", ...(child(list, "fill") ?? [""]).slice(1).filter((part) => part !== "yes")]], undefined, one.fields);
    const arcs = outlines.map(({ corners }) => corners).join("/").replace(/^\/*$/, "");
    if (arcs) one.fields.set("arcs at", [arcs]);
    if (outlines.length > 1) one.ends = outlines.map((_, i) => outlines.slice(0, i + 1).reduce((sum, { points }) => sum + points.length, 0));
    else one.loop = !arcs;
    return one;
  }

  const own = new Set(["at", "layer", "path", "property", "fp_text", "pad", "zone", "group", "sheetname", "sheetfile", "embedded_files", "model"]);
  function footprint(list: Sexpr) {
    const [library = "", ...more] = words(list), place = child(list, "at");
    const at = point(place), turn = turned(numbers(place)[2] ?? 0), back = layerOf(list).startsWith("B.");
    const onBoard = (lines: Point[][], local = 0) => lines.map((line) => line.map((p) => {
      const [x, y] = rotated(p, turn + local);
      return [x + at[0], y + at[1]] as Point;
    }));
    const one: Footprint = {
      id: idOf(list), path: shortId(text(list, "path")), name: "", value: "", library, at, turn, back,
      fields: fieldsOf([...lists(list).filter(([name]) => !name.startsWith("fp_")), ...flags(more)], own), pads: [], shapes: [], labels: new Map(),
    };
    // The file has the angle of a text or a pad on the board.
    const relative = (part: Item) => Object.assign(part, { turn: turned(part.turn - turn) });
    const hidden: [string, Item][] = [], sheet: string[] = [];
    const named = (key: string, part: Item) => {
      if (!part.points.length) return;
      if (part.fields.has("hide")) hidden.push([key, part]);
      else if (part.name) one.labels.set(key, relative(part));
    };
    for (const part of lists(list)) {
      const [kind, ...rest] = part;
      const [first = "", second = "", ...others] = words(part);
      if (kind === "property" || (kind === "fp_text" && first !== "user")) {
        const key = kind === "fp_text" ? first[0].toUpperCase() + first.slice(1) : first;
        if (key === "Reference") one.name = second;
        else if (key === "Value") one.value = second;
        else if (/^Sheet(name|file)$/.test(key)) sheet.push(second);
        else if (second || !usual.test(key)) one.fields.set("“" + key + "”", [second || "(empty)"]);
        named(key, label(part, second, others));
      } else if (kind === "fp_text") {
        const user = label(part, second.replace(/%R/g, "${REFERENCE}").replace(/%V/g, "${VALUE}"), others);
        if (user.fields.has("hide")) hidden.push(["", user]);
        else one.shapes.push(relative(user));
      } else if (kind === "sheetname" || kind === "sheetfile") sheet.push(first);
      else if (kind === "pad") {
        const form = others[0] ?? "", spot = point(child(part, "at"));
        const pad = item(part, form, first, [spot], padLines(part, form), others.slice(1));
        pad.fields.set("type", [second]).set("shape", [pad.kind]);
        const angle = turned((numbers(child(part, "at"))[2] ?? 0) - turn);
        one.pads.push({ ...pad, turn: angle,
          lines: onBoard(pad.lines.map((line) => line.map((p) => rotated(p, angle)).map(([x, y]) => [x + spot[0], y + spot[1]] as Point))) });
      } else if (kind === "zone") {
        const area = zone(part, one.name);
        // Its corners are places on the board.
        if (area) one.shapes.push({ ...area, points: area.points.map(([x, y]) => rotated([x - at[0], y - at[1]], -turn)) });
      } else if (kind === "group") leave("group", first, String(words(child(part, "members") ?? [""]).length));
      else if (kind === "model") fieldsOf(lists(part), undefined, one.fields.set("3D model", [...(one.fields.get("3D model") ?? []), ...words(part)]), "3D model ");
      else if (kind === "embedded_files") for (const file of lists(part)) leave("embedded file", text(file, "name"), text(file, "checksum"));
      else if (kind.startsWith("fp_")) {
        const graph = graphic(part, kind.slice(3));
        if (graph) one.shapes.push({ ...graph, lines: drawnLayers.test(graph.layer) ? onBoard(graph.lines) : [] });
        else leave(kind === "fp_text_box" ? "text box" : "other graphic", one.name, { text: written([kind, ...rest]) });
      }
    }
    // The description of the symbol, which KiCad 8 and later write as the property when that is empty.
    const symbol = one.fields.get("“ki_description”");
    if (symbol && !one.fields.has("“Description”")) {
      one.fields.delete("“ki_description”");
      one.fields.set("“Description”", symbol);
    }
    for (const [key, part] of hidden) leave("hidden text", one.name, key, { text: JSON.stringify([key ? "" : part.name, part.layer, part.points, relative(part).turn, [...part.fields]]) });
    // Another name of the schematic or of its sheet changes nothing on the board.
    if (one.path || sheet.length) leave("schematic link", one.name, one.path, ...sheet.sort());
    found.footprints.push(one);
  }

  for (const list of sexprs(source, "kicad_pcb", new Set(["filled_polygon", "fill_segments", "data"]))) {
    const [kind, ...rest] = list;
    if (kind === "version") {
      found.version = number(list[1]);
      if (found.version < oldest) throw new Unsupported("The board is from KiCad 4 or older. Open it in a newer KiCad and save it.");
    } else if (!found.version) throw new Unsupported("The board does not say which KiCad version it is from. Open it in KiCad and save it.");
    else if (/^(host|generator|generator_version|embedded_fonts)$/.test(kind)) continue;
    else if (kind === "general") fieldsOf(lists(list).filter(([name]) => name === "thickness"), undefined, found.fields);
    else if (kind === "paper" || kind === "page") fieldsOf([list], undefined, found.fields);
    else if (kind === "title_block") {
      for (const one of lists(list)) found.fields.set(one[0] === "comment" ? "comment " + one[1] : one[0], [String(one.at(-1))]);
    } else if (kind === "property") found.fields.set("“" + String(list[1]) + "”", [String(list[2] ?? "")]);
    else if (kind === "layers") {
      for (const [id, written, type, other] of lists(list)) {
        const n = Number(id), name = found.version > 2020e4 || n > 31 ? String(written) : n === 0 ? "F.Cu" : n === 31 ? "B.Cu" : `In${n}.Cu`;
        const user = name === written ? other : written;
        if (user !== other) renamed.set(String(written), name);
        if (type !== "user") found.fields.set("layer " + name, [String(type)]);
        if (user && user !== "hide") found.fields.set("name of layer " + name, [String(user)]);
      }
    } else if (kind === "setup") {
      fieldsOf(lists(list), new Set(["pcbplotparams"]), found.fields);
      for (const one of lists(list)) if (one[0] === "pcbplotparams") for (const option of lists(one)) leave("plot setting", written(option));
    } else if (kind === "net") nets.set(String(list[1]), String(list[2] ?? ""));
    else if (kind === "net_class") leave("net class", { text: written(list) });
    else if (kind === "footprint" || kind === "module") footprint(list);
    else if (kind === "segment") {
      const points = [point(child(list, "start")), point(child(list, "end"))];
      found.tracks.push(item(list, "track", "", points, [points], words(list)));
    } else if (kind === "arc") {
      const points = ["start", "mid", "end"].map((name) => point(child(list, name)));
      found.tracks.push(item(list, "arc", "", points, [arc(points[0], points[1], points[2])], words(list)));
    } else if (kind === "via") {
      const at = point(child(list, "at")), via = item(list, "via", "", [at], [circle(at, number(text(list, "size")) / 2, 12)], words(list));
      via.fields.delete("layers");
      found.tracks.push(via);
    } else if (kind === "zone") {
      const area = zone(list);
      if (area) found.zones.push(area);
    } else if (kind === "gr_text") {
      const one = label(list, String(list[1] ?? ""), words(list).slice(1)), size = Math.max(0.5, numbers(child(child(child(list, "effects") ?? [""], "font") ?? [""], "size"))[0] ?? 1) / 2;
      const [x, y] = one.points[0] ?? point(undefined);
      one.lines = [[[x - size, y], [x + size, y]], [[x, y - size], [x, y + size]]];
      found.texts.push(one);
    } else if (kind === "group") leave("group", String(list[1] ?? ""), String(words(child(list, "members") ?? [""]).length));
    else if (kind === "embedded_files") for (const file of lists(list)) leave("embedded file", text(file, "name"), text(file, "checksum"));
    else {
      const graph = kind.startsWith("gr_") ? graphic(list, kind.slice(3)) : undefined;
      if (graph) found.shapes.push(graph);
      else leave(known.get(kind) ?? (kind.startsWith("gr_") ? "other graphic" : "unknown item"), { text: written([kind, ...rest]) });
    }
  }
  if (!found.version) throw new Error("The KiCad board is empty.");
  return found;
}
const known = new Map([["dimension", "dimension"], ["image", "picture"], ["table", "table"], ["target", "alignment target"], ["generated", "tuning pattern"], ["gr_text_box", "text box"]]);
