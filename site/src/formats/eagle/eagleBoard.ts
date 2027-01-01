// Read an Eagle board into the same lists as one of KiCad.
import type { Board, Footprint } from "../kicad/board.ts";
import {
  attributes, child, eagle, fieldsOf, graphic, inside, isLabel, labelsOf, layersOf, leave, library, number, placed, point, renameClasses, renamedNets, sharedLayers, variants, versionOf, written, type Layers, type Tag,
} from "./eagle.ts";
import type { Point } from "../entities.ts";
import { along, circle, type Item } from "../kicad/kicad.ts";

const through = "1-16", airwires = "19"; // what is not routed yet, which Eagle computes
const seen = new Set(["1", "16", "20", "21", "22", "46"]); // in a package, where the other layers mostly repeat its outline

// Where the file has no size, the design rules give it. This is only for the view.
function sizes(rules: Tag[]) {
  const words = new Map(rules.map(({ a }) => [a.name, a.value ?? ""]));
  const mm = (name: string, usual: number) => {
    const [, n, unit] = /^([\d.]+)(mm|mil|mic|inch)?$/.exec(words.get(name) ?? "") ?? [];
    return n ? Number(n) * ({ mil: 0.0254, mic: 0.001, inch: 25.4 }[unit] ?? 1) : usual;
  };
  return (tag: Tag, kind: "Pad" | "Via") => {
    const drill = number(tag, "drill"), side = kind === "Pad" ? "PadTop" : "ViaOuter";
    return Math.max(number(tag, "diameter", 0), drill + 2 * Math.min(mm("rlMax" + side, 0.5), Math.max(mm("rlMin" + side, 0.25), drill * mm("rv" + side, 0.25))));
  };
}

function padLines(tag: Tag, size: (tag: Tag, kind: "Pad") => number): Point[][] {
  const smd = tag.name === "smd", { shape = "round" } = tag.a, h = (smd ? number(tag, "dy") : size(tag, "Pad")) / 2;
  const w = smd ? number(tag, "dx") / 2 : /long|offset/.test(shape) ? 2 * h : h, shift = shape === "offset" ? h : 0;
  const round = smd ? (Math.min(w, h) * number(tag, "roundness", 0)) / 100 : shape === "square" ? 0 : shape === "octagon" ? 0.5858 * h : h;
  const steps = !round ? [0] : shape === "octagon" ? [0, 90] : [0, 30, 60, 90];
  const corners = ([[1, 1, 0], [-1, 1, 90], [-1, -1, 180], [1, -1, 270]] as const).flatMap(([x, y, from]) =>
    steps.map((by) => along([x * (w - round) + shift, y * (h - round)], round, ((from + by) * Math.PI) / 180)));
  return [[...corners, corners[0]], ...(smd ? [] : [circle([0, 0], number(tag, "drill") / 2, 8)])];
}

// `names` are those of the layers in the other file, if it was read before.
export function eagleBoard(root: Tag, names: Layers = new Map()): Board {
  const found: Board = { program: eagle, version: versionOf(root.a.version), fields: new Map(), footprints: [], tracks: [], shapes: [], texts: [], zones: [], left: new Map() };
  const holder = child(child(root, "drawing"), "board")!, { fields, left } = found, size = sizes(inside(holder, "designrules"));
  const packageOf = library(holder, "packages"), used = new Set<Tag>(), contents = new Map<Tag, { pads: [Item, Tag][]; shapes: Item[]; drawn: Set<Item> }>();
  const nets = new Map<string, { net: string; route?: string }>(), classes = new Map<string, string>();
  layersOf(root, names, fields, left);

  function read(tag: Tag) {
    const one = { pads: [] as [Item, Tag][], shapes: [] as Item[], drawn: new Set<Item>() };
    for (const part of tag.children) {
      const graph = graphic(part, names), { out, turn } = placed(part);
      if (part.name === "pad" || part.name === "smd") {
        const at = point(part), pad: Item = {
          kind: part.name, name: part.a.name, layer: part.a.layer ? names.get(part.a.layer) ?? part.a.layer : "", net: "", id: "", points: [at], turn,
          fields: fieldsOf(part).set("type", [part.name]), lines: padLines(part, size).map((line) => line.map((p) => out(p, at))),
        };
        if (part.name === "smd") pad.fields.set("size (mm)", [number(part, "dx"), number(part, "dy")]);
        one.pads.push([pad, part]);
      } else if (graph) {
        one.shapes.push(graph);
        if (part.name === "hole" || seen.has(part.a.layer)) one.drawn.add(graph);
      } else if (part.name !== "description") leave(left, part.name === "dimension" ? "dimension" : "unknown item", written(part));
    }
    contents.set(tag, one);
    return one;
  }

  for (const signal of inside(holder, "signals"))
    for (const { name, a } of signal.children) if (name === "contactref") nets.set(a.element + "\n" + a.pad, { net: signal.a.name, route: a.route });

  function element(tag: Tag) {
    const { a } = tag, at = point(tag), { mirrored, turn, out } = placed(tag), print = packageOf(a.library, a.library_urn, a.package);
    const inner = print ? contents.get(print) ?? read(print) : { pads: [], shapes: [], drawn: new Set<Item>() };
    if (print) used.add(print);
    else leave(left, "part without its package", a.name);
    const onBoard = (lines: Point[][]) => lines.map((line) => line.map((p) => out(p, at)));
    const one: Footprint = {
      id: "", path: "", name: a.name, value: a.value ?? "", library: a.library + ":" + a.package, at, turn, back: mirrored, fields: fieldsOf(tag), labels: new Map(),
      pads: inner.pads.map(([pad]) => {
        const { net = "", route = "all" } = nets.get(a.name + "\n" + pad.name) ?? {};
        return { ...pad, net, fields: new Map(pad.fields).set("route", [route]), lines: onBoard(pad.lines) };
      }),
      shapes: inner.shapes.filter((item) => !isLabel(item)).map((item) => ({ ...item, lines: inner.drawn.has(item) ? onBoard(item.lines) : [] })),
    };
    one.fields.delete("value");
    const about = child(print, "description")?.text.trim();
    if (about) one.fields.set("description", [about]);
    attributes(tag.children, one.fields);
    variants(tag.children, one.fields);
    one.labels = labelsOf(tag, inner.shapes, (key) => (key === "Name" ? !!one.name : key === "Value" ? !!one.value : one.fields.has(`“${key}”`)), names);
    for (const key of ["library_urn", "package3d_urn", "override_package3d_urn", "override_package_urn"]) if (a[key]) leave(left, "library link", a.name, key, a[key]);
    found.footprints.push(one);
  }

  function signal(tag: Tag) {
    const net = tag.a.name;
    if (Number(tag.a.class ?? 0)) fields.set("net class of " + net, [classes.get(tag.a.class) ?? tag.a.class]);
    for (const part of tag.children) {
      if (part.name === "contactref") continue;
      if (part.name === "wire" && part.a.layer === airwires) {
        leave(left, "airwire", net, written(part));
        continue;
      }
      if (part.name === "via") {
        const at = point(part), { extent = through } = part.a;
        found.tracks.push({
          kind: "via", name: "", layer: extent === through ? "" : extent.split("-").map((n) => names.get(n) ?? n).join("-"), net, id: "", points: [at], turn: 0,
          fields: fieldsOf(part), lines: [circle(at, size(part, "Via") / 2, 12)],
        });
        continue;
      }
      const graph = graphic(part, names, net);
      if (graph && part.name === "wire") found.tracks.push({ ...graph, kind: graph.kind === "line" ? "track" : "arc" });
      else if (graph) found.zones.push({ ...graph, kind: "zone" });
      else leave(left, "unknown item", written(part));
    }
  }

  function plain(tag: Tag) {
    const graph = graphic(tag, names);
    if (!graph) leave(left, tag.name === "dimension" ? "dimension" : "unknown item", written(tag));
    else if (graph.kind === "text") {
      const half = number(tag, "size") / 2, [x, y] = graph.points[0];
      found.texts.push({ ...graph, lines: [[[x - half, y], [x + half, y]], [[x, y - half], [x, y + half]]] });
    } else found.shapes.push(graph);
  }

  netClasses(holder, classes, fields);
  for (const part of holder.children) {
    if (part.name === "plain") part.children.forEach(plain);
    else if (part.name === "elements") part.children.forEach(element);
    else if (part.name === "signals") part.children.forEach(signal);
    else if (part.name === "designrules") {
      fields.set("design rules", [part.a.name]);
      for (const { name, a } of part.children) if (name === "param") fields.set("design rule " + a.name, [a.value]);
    } else if (!/^(?:libraries|classes)$/.test(part.name)) settings(part, found);
  }
  for (const lib of inside(holder, "libraries")) for (const tag of inside(lib, "packages")) if (!used.has(tag)) leave(left, "unused package", lib.a.name, tag.a.name);
  return found;
}

// Before two boards are compared. A net keeps its class when Eagle gives it another name.
export function sameNames(a: Board, b: Board): [Board, Board] {
  const [old, now] = [a, b].map(({ footprints }) => new Map(footprints.flatMap(({ name, pads }) => pads.filter(({ net }) => net).map((pad) => [name + "\n" + pad.name, pad.net] as const))));
  sharedLayers(a.fields, b.fields);
  renameClasses(a.fields, renamedNets(old, now, [...a.tracks, ...a.zones].map(({ net }) => net).concat([...old.values()])));
  return [a, b];
}

export function netClasses(holder: Tag, classes: Map<string, string>, fields: Board["fields"]) {
  for (const tag of inside(holder, "classes")) classes.set(tag.a.number, tag.a.name || tag.a.number);
  for (const tag of inside(holder, "classes")) {
    const title = `net class ${classes.get(tag.a.number)}, `;
    fieldsOf(tag, fields, title).delete(title + "number");
    for (const { a } of tag.children) fields.set(`${title}clearance to ${classes.get(a.class) ?? a.class} (mm)`, [Number(a.value ?? 0)]);
  }
}

// What a board and a schematic say about themselves
export function settings(tag: Tag, { fields, left }: Pick<Board, "fields" | "left">) {
  const known: Record<string, string> = {
    autorouter: "autorouter setting", errors: "approved error", mfgpreviewcolors: "view setting", fusionsync: "link to Fusion", groups: "group",
  };
  if (tag.name === "description") fields.set("description", [tag.text.trim()]);
  else if (tag.name === "attributes") attributes(tag.children, fields);
  else if (tag.name === "variantdefs") for (const { a } of tag.children) fields.set("variant " + a.name, [a.current === "yes" ? "current" : "yes"]);
  else for (const one of Object.keys(tag.a).length ? [tag] : tag.children) leave(left, known[tag.name] ?? "unknown item", written(one));
}
