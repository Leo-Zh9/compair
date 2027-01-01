// What the boards and the schematics of Eagle have in common. Since version 6 both are XML with a published DTD. Places
// are in millimeters, with y upward.
import { SaxesParser } from "saxes";
import type { Point } from "../entities.ts";
import { arc, circle, plain, rotated, turned, type Fields, type Item, type Program, type Value } from "../kicad/kicad.ts";
import type { Pieces } from "../remarks.ts";
import { xmlText } from "../text.ts";
import { Damaged, Unsupported } from "../unsupported.ts";

export type Tag = { name: string; a: Record<string, string>; children: Tag[]; text: string };

export const eagle: Program = {
  name: "Eagle", up: true, sides: ["Top", "Bottom"], edge: "Dimension", automatic: /(?:^|:)N\$\d+$/, footprint: "package", zone: "Polygon", box: "Module",
  always: (field) => !field.startsWith("design rule "), // each version adds some
  board: "Eagle board in millimeters, as in the file. Tracks are shown as center lines, and texts as small crosses.",
  schematic: "Eagle schematic in millimeters, as in the file. All sheets are compared and shown below each other. Labels and texts are shown as lines.",
};

const most = 3_000_000, deepest = 64;

export function eagleFile(bytes: Uint8Array, wanted: "board" | "schematic"): Tag {
  if (bytes[0] === 0x10 && !(bytes[1] & 0x7f)) throw new Unsupported("The file is from before Eagle 6. Open it in a newer Eagle or in Fusion and save it.");
  const source = xmlText(bytes), start = source.slice(0, 4096);
  if (/^\s*(?:EESchema|PCBNEW)/i.test(start)) throw new Unsupported(`The ${wanted} is from an old KiCad. Open it in KiCad 6 or later and save it.`);
  if (!/<eagle[\s>]/.test(start)) throw new Unsupported(`The file is not an Eagle ${wanted}. Only files from Eagle 6 or later are read.`);
  const root: Tag = { name: "", a: {}, children: [], text: "" }, stack = [root], parser = new SaxesParser();
  let n = 0;
  parser.on("opentag", ({ name, attributes: a }) => {
    if (stack.length > deepest || ++n > most) throw new Unsupported(`The Eagle ${wanted} has too many parts to read.`);
    const tag: Tag = { name, a, children: [], text: "" };
    stack.at(-1)!.children.push(tag);
    stack.push(tag);
  });
  parser.on("closetag", () => void stack.pop());
  parser.on("text", (text) => void (stack.at(-1)!.text += text));
  parser.on("cdata", (text) => void (stack.at(-1)!.text += text));
  parser.write(source).close();
  const drawing = child(child(root, "eagle"), "drawing");
  if (!child(drawing, wanted)) throw new Unsupported(`The file holds no Eagle ${wanted}${child(drawing, wanted === "board" ? "schematic" : "board") ? `, but a ${wanted === "board" ? "schematic" : "board"}` : ""}.`);
  return child(root, "eagle")!;
}

export const child = (tag: Tag | undefined, name: string) => tag?.children.find((one) => one.name === name);
export const inside = (tag: Tag | undefined, name: string) => child(tag, name)?.children ?? [];
export function number({ a }: Tag, key: string, usual?: number) {
  const word = a[key], n = word === undefined && usual !== undefined ? usual : word && word.length < 40 ? Number(word) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > 1e8) throw new Damaged("A number in the Eagle file cannot be read. Save it again in Eagle.");
  return n;
}
export const point = (tag: Tag, x = "x", y = "y"): Point => [number(tag, x), number(tag, y)];
// What is left out, as the file has it, without the notes of the library that newer versions add
export const written = ({ name, a, children, text }: Tag): string =>
  JSON.stringify([name, Object.entries(a).filter(([key]) => !noted.test(key)), text.trim(), children.map(written)]);
const noted = /^(?:library_version|.*_?urn|(?:\w+_)?locally_modified)$/;
// "6.5.0" as a number
export const versionOf = (version = "") => version.split(".").reduce((sum, part, i) => sum + (Number(part) || 0) / 100 ** i, 0);

// What the DTD says about an attribute that is not written. An empty one says nothing.
const lettering = { font: "proportional", ratio: "8", align: "bottom-left" };
const usual: Record<string, Record<string, string>> = {
  wire: { style: "continuous" }, text: { ...lettering, distance: "50" }, label: { ...lettering, xref: "no" }, attribute: { ...lettering, display: "value" },
  pad: { diameter: "0", shape: "round", stop: "yes", thermals: "yes", first: "no" }, smd: { roundness: "0", stop: "yes", thermals: "yes", cream: "yes" },
  via: { diameter: "0", shape: "round", alwaysstop: "no" }, polygon: { pour: "solid", orphans: "no", thermals: "yes", rank: "0" },
  pin: { visible: "both", length: "long", direction: "io", function: "none", swaplevel: "0" }, element: { locked: "no", populate: "yes", smashed: "no" },
  instance: { smashed: "no" }, moduleinst: { smashed: "no", offset: "0" }, variant: { populate: "yes" }, port: { direction: "io" },
  frame: { "border-left": "yes", "border-top": "yes", "border-right": "yes", "border-bottom": "yes" }, class: { width: "0", drill: "0" },
};
// Places and names, which are compared on their own, and what Eagle notes for itself
const own = /^(?:name|[xy]\d?|d[xy]|rot|layer|curve|cap|extent|library|package|deviceset|part|gate|value|constant|grouprefs|library_version|.*_?urn|(?:\w+_)?locally_modified)$/;
const length = /^(?:width|size|drill|diameter|spacing|isolate|radius)$/;
const titles: Record<string, string> = { size: "text size", ratio: "text ratio", font: "text font", align: "text alignment", distance: "line distance", display: "text display" };
const valued = (word: string): Value => [word.length < 40 && plain.test(word) ? Number(word) : word];

export function fieldsOf(tag: Tag, into: Fields = new Map(), before = ""): Fields {
  for (const [key, word] of Object.entries({ ...usual[tag.name], ...tag.a }))
    if (!own.test(key) && word !== "") into.set(before + (titles[key] ?? key) + (length.test(key) ? " (mm)" : ""), valued(word));
  return into;
}
export function attributes(tags: Tag[], into: Fields) {
  for (const { name, a } of tags) if (name === "attribute" && a.value !== undefined) into.set(`“${a.name}”`, [a.value || "(empty)"]);
}
export function variants(tags: Tag[], into: Fields) {
  for (const tag of tags) if (tag.name === "variant") fieldsOf(tag, into, `in variant ${tag.a.name}, `).set(`in variant ${tag.a.name}, value`, valued(tag.a.value ?? ""));
}

// A part is turned counterclockwise first and mirrored then.
export function placed({ a }: Tag) {
  const [, flags, angle] = /^([MS]*)R(-?[\d.]+)$/.exec(a.rot ?? "R0") ?? ["", "", "0"], mirrored = flags.includes("M"), turn = turned(Number(angle) || 0), side = mirrored ? -1 : 1;
  return {
    mirrored, turn, spin: flags.includes("S"),
    out: (p: Point, at: Point = [0, 0]): Point => {
      const [x, y] = rotated(p, -turn);
      return [at[0] + side * x, at[1] + y];
    },
    back: ([x, y]: Point, at: Point): Point => rotated([side * (x - at[0]), y - at[1]], turn),
  };
}

const bent = ([a, b]: Point[], curve: number): Point => {
  const by = Math.tan((curve * Math.PI) / 720) / 2;
  return [(a[0] + b[0]) / 2 + (b[1] - a[1]) * by, (a[1] + b[1]) / 2 - (b[0] - a[0]) * by];
};

export type Layers = Map<string, string>; // the names, by number
// Both files use one list, and the old file is read first. So another name of a layer is one change.
export function layersOf(root: Tag, names: Layers, fields: Fields, left: Pieces) {
  for (const tag of inside(child(root, "drawing"), "layers")) {
    const { number, name, ...look } = tag.a;
    if (!names.has(number)) names.set(number, [...names.values()].includes(name) ? `${name} (${number})` : name);
    fields.set("name of layer " + number, [name]);
    leave(left, "view setting", number, JSON.stringify(look));
  }
  for (const name of ["settings", "grid"]) for (const tag of [child(child(root, "drawing"), name)]) if (tag) leave(left, "view setting", written(tag));
}
// Each version and each library add layers, so only another name of one that both files have is a change.
export function sharedLayers(a: Fields, b: Fields) {
  for (const [one, other] of [[a, b], [b, a]]) for (const key of one.keys()) if (key.startsWith("name of layer ") && !other.has(key)) one.delete(key);
}
// The old nets whose pins are all on one net with another name now, and that net has no other pins that both files have
export function renamedNets(old: Map<string, string>, now: Map<string, string>, names: Iterable<string>) {
  const became = new Map<string, Set<string>>(), was = new Map<string, Set<string>>(), renames = new Map<string, string>(), known = new Set(names);
  for (const [pin, from] of old) {
    const to = now.get(pin);
    if (to === undefined) continue;
    became.set(from, (became.get(from) ?? new Set()).add(to));
    was.set(to, (was.get(to) ?? new Set()).add(from));
  }
  for (const [from, [to, ...others]] of became) if (!others.length && from !== to && was.get(to)!.size === 1) renames.set(from, to);
  // An old net without such pins can have that name already.
  for (let n = -1; n !== renames.size; ) {
    n = renames.size;
    for (const [from, to] of renames) if (known.has(to) && !renames.has(to)) renames.delete(from);
  }
  return renames;
}
const classOf = "net class of ";
export function renameClasses(fields: Fields, renames: Map<string, string>) {
  const all = [...fields].filter(([key]) => key.startsWith(classOf));
  for (const [key] of all) fields.delete(key);
  for (const [key, value] of all) fields.set(classOf + (renames.get(key.slice(classOf.length)) ?? key.slice(classOf.length)), value);
}
export const leave = (left: Pieces, noun: string, ...piece: string[]) => void left.set(noun, [...(left.get(noun) ?? []), piece]);

// A graphic in the frame where it is written, or nothing when its kind is not known
export function graphic(tag: Tag, names: Layers, net = ""): Item | undefined {
  const { name: kind, a } = tag;
  const item = (kind: string, points: Point[], lines: Point[][], more?: Partial<Item>): Item =>
    ({ kind, name: "", layer: a.layer ? names.get(a.layer) ?? a.layer : "", net, id: "", points, turn: 0, fields: fieldsOf(tag), lines, ...more });
  switch (kind) {
    case "wire": {
      const ends = [point(tag, "x1", "y1"), point(tag, "x2", "y2")], curve = number(tag, "curve", 0);
      if (!curve) return item("line", ends, [ends]);
      const points = [ends[0], bent(ends, curve), ends[1]], one = item("arc", points, [arc(points[0], points[1], points[2])]);
      one.fields.set("ends", [a.cap ?? "round"]);
      return one;
    }
    case "circle":
      return item(kind, [point(tag)], [circle(point(tag), number(tag, "radius"))]);
    case "hole":
      return item(kind, [point(tag)], [circle(point(tag), number(tag, "drill") / 2, 12)]);
    case "frame":
    case "rectangle": {
      const [[l, b], [r, t]] = [point(tag, "x1", "y1"), point(tag, "x2", "y2")], { out } = placed(tag), at: Point = [(l + r) / 2, (b + t) / 2];
      const points = ([[l, b], [r, b], [r, t], [l, t]] as Point[]).map(([x, y]) => out([x - at[0], y - at[1]], at));
      return item(kind === "frame" ? kind : "rect", points, [[...points, points[0]]], { loop: true });
    }
    case "polygon": {
      const corners = tag.children.filter(({ name }) => name === "vertex"), points: Point[] = [], line: Point[] = [];
      let arcs = "";
      corners.forEach((corner, i) => {
        const ends = [point(corner), point(corners[(i + 1) % corners.length])], curve = number(corner, "curve", 0);
        points.push(ends[0]);
        line.push(ends[0]);
        if (!curve) return;
        points.push(bent(ends, curve));
        line.push(...arc(ends[0], points.at(-1)!, ends[1]));
        arcs += points.length + " ";
      });
      if (points.length < 2) throw new Damaged("A polygon in the Eagle file has no corners. Save it again in Eagle.");
      const one = item("poly", points, [[...line, line[0]]], { loop: !arcs });
      if (arcs) one.fields.set("arcs at", [arcs]);
      return one;
    }
    case "text":
    case "attribute":
    case "label": {
      const { turn, mirrored, spin } = placed(tag), one = item("text", [point(tag)], [], { name: tag.text.trim(), turn });
      if (mirrored) one.fields.set("mirrored", ["yes"]);
      if (spin) one.fields.set("spin", ["yes"]);
      return one;
    }
  }
}

// A text such as >NAME shows what the part has. These show something about the drawing.
const ofDrawing = /^>(?:DRAWING_NAME|(?:LAST|PLOT)_DATE_TIME|SHEETS?|SHEETNR|ASSEMBLY_VARIANT|CONTACT_\w+)$/i;
const title = (key: string) => key.toUpperCase().replace(/^(?:NAME|VALUE)$/, (word) => word[0] + word.slice(1).toLowerCase());
// The texts of a part that can be seen, in its own frame. When it is "smashed" the part has them, and its library otherwise.
export function labelsOf(tag: Tag, library: Item[], has: (key: string) => boolean, names: Layers) {
  const labels = new Map<string, Item>(), at = point(tag), { turn, mirrored, back } = placed(tag);
  const add = (key: string, item: Item) => {
    let name = key;
    for (let n = 2; labels.has(name); n++) name = `${key} ${n}`;
    labels.set(name, item);
  };
  if (tag.a.smashed !== "yes") {
    for (const item of library) if (isLabel(item) && has(title(item.name.slice(1)))) add(title(item.name.slice(1)), item);
    return labels;
  }
  for (const one of tag.children) {
    if (one.name !== "attribute" || one.a.x === undefined || one.a.display === "off") continue;
    const item = graphic(one, names)!, flipped = (item.fields.get("mirrored") !== undefined) !== mirrored;
    if (mirrored && one.a.layer) item.layer = names.get(otherSide(one.a.layer)) ?? item.layer;
    item.fields.delete("mirrored");
    if (flipped) item.fields.set("mirrored", ["yes"]);
    add(title(one.a.name), { ...item, points: [back(item.points[0], at)], turn: turned(item.turn - turn) });
  }
  return labels;
}
export const isLabel = ({ kind, name }: Item) => kind === "text" && name.startsWith(">") && !ofDrawing.test(name);
// tPlace and bPlace, tNames and bNames and the like have numbers next to each other.
export function otherSide(layer: string) {
  const n = Number(layer);
  if (n === 1 || n === 16) return String(17 - n);
  return (n >= 21 && n <= 42) || n === 51 || n === 52 ? String(n % 2 ? n + 1 : n - 1) : layer;
}

// The libraries of a file. Two can have the same name.
export function library(holder: Tag, list: string) {
  const all = new Map<string, Tag>();
  for (const lib of inside(holder, "libraries"))
    for (const one of inside(lib, list)) for (const urn of [lib.a.urn ?? "", ""]) {
      const key = [lib.a.name, urn, one.a.name].join("\n");
      if (!all.has(key)) all.set(key, one);
    }
  return (lib: string, urn: string | undefined, name: string) => all.get([lib, urn ?? "", name].join("\n")) ?? all.get([lib, "", name].join("\n"));
}
