// Read an Eagle schematic into the same lists as one of KiCad. The file has all sheets, and says which pins are on a net.
import {
  attributes, child, eagle, fieldsOf, graphic, inside, isLabel, labelsOf, layersOf, leave, library, number, placed, point, renameClasses, renamedNets, sharedLayers, variants, versionOf, written, type Layers, type Tag,
} from "./eagle.ts";
import { netClasses, settings } from "./eagleBoard.ts";
import { bounds, type Point } from "../entities.ts";
import { circle, type Item } from "../kicad/kicad.ts";
import type { Pin, Placed, Schematic } from "../kicad/schematic.ts";
import type { Net } from "../schematicNets.ts";

// A sheet is the layer of what is on it. `named` has the nets by name.
export type EagleSchematic = Schematic & { sheetNames: string[]; named: Map<string, Net>; library: { noun: string; name: string; used: boolean; piece: string[] }[] };

const pinLength: Record<string, number> = { point: 0, short: 2.54, middle: 5.08, long: 7.62 };
const sides: Record<string, [x: number, y: number]> = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };

// A line under the words, as far as they go
function underline(item: Item, tag: Tag): Item {
  const { out } = placed(tag), at = item.points[0], words = item.name.split("\n")[0];
  return { ...item, lines: [[at, out([0.8 * Math.max(1, words.length) * number(tag, "size"), 0], at)], circle(at, 0.3, 4)] };
}

// `names` are those of the layers in the other file, if it was read before.
export function eagleSchematic(root: Tag, names: Layers = new Map()): EagleSchematic {
  const named = new Map<string, Net>(), of = new Map<Pin, Net>();
  const found: EagleSchematic = {
    program: eagle, version: versionOf(root.a.version), fields: new Map(), symbols: [], sheets: [], wires: [], marks: [], labels: [], texts: [], shapes: [], left: new Map(),
    sheetNames: [], named, library: [], nets: { of, at: ({ net }) => named.get(net) },
  };
  const holder = child(child(root, "drawing"), "schematic")!, { fields, left } = found, classes = new Map<string, string>();
  const [symbolOf, setOf] = ["symbols", "devicesets"].map((list) => library(holder, list)), packageOf = library(holder, "packages"), inUse = new Set<Tag | undefined>(), drawings = new Map<Tag, Item[]>();
  layersOf(root, names, fields, left);

  // The layer of a graphic is one of its settings here.
  const layered = (item: Item, sheet = ""): Item => {
    if (item.layer) item.fields.set("layer", [item.layer]);
    return { ...item, layer: sheet };
  };
  function drawing(symbol: Tag) {
    const items: Item[] = [];
    for (const part of symbol.children) {
      const graph = graphic(part, names), { out, turn } = placed(part);
      if (part.name === "pin") {
        const at = point(part);
        items.push({ kind: "pin", name: part.a.name, layer: "", net: "", id: "", points: [at], turn, fields: fieldsOf(part), lines: [[at, out([pinLength[part.a.length ?? "long"] ?? 0, 0], at)]] });
      } else if (graph) items.push(layered(graph));
      else if (part.name !== "description") leave(left, part.name === "dimension" ? "dimension" : "unknown item", written(part));
    }
    drawings.set(symbol, items);
    return items;
  }

  // The topmost sheets, or those of a module, whose parts and nets have its name in front
  function read(holder: Tag, module = "") {
    const before = module && module + ":", parts = new Map(inside(holder, "parts").map((tag) => [tag.a.name, tag])), used = new Set<string>();
    const netOf = (name: string) => {
      const key = before + name;
      if (!named.has(key)) {
        named.set(key, { pins: [], names: eagle.automatic.test(key) ? [] : [{ text: key, of: key }] });
        if (eagle.automatic.test(key)) leave(left, "automatic net name", key);
      }
      return named.get(key)!;
    };
    const joined = new Map<string, string>(); // the net of each pin
    const sheets = inside(holder, "sheets");
    for (const sheet of sheets) for (const net of inside(sheet, "nets")) for (const { children } of net.children) for (const { name, a } of children)
      if (name === "pinref") joined.set([a.part, a.gate, a.pin].join("\n"), net.a.name);
      else if (name === "portref") joined.set([a.moduleinst, a.port].join("\n"), net.a.name);
    const join = (pin: Pin, key: string) => {
      const name = joined.get(key), net = name === undefined ? { pins: [], names: [] } : netOf(name);
      net.pins.push(pin);
      of.set(pin, net);
      joined.delete(key);
    };

    function symbol(tag: Tag, sheet: string) {
      const { part: name, gate } = tag.a, part = parts.get(name), at = point(tag), { mirrored, turn, out } = placed(tag);
      const set = part && setOf(part.a.library, part.a.library_urn, part.a.deviceset), uses = inside(set, "gates").find(({ a }) => a.name === gate);
      const symbol = uses && symbolOf(part!.a.library, part!.a.library_urn, uses.a.symbol), device = inside(set, "devices").find(({ a }) => (a.name ?? "") === (part!.a.device ?? ""));
      if (!symbol) leave(left, "symbol without its drawing", name, gate);
      inUse.add(set).add(device?.a.package ? packageOf(part!.a.library, device.a.package_urn ?? part!.a.library_urn, device.a.package) : undefined);
      const pads = new Map(inside(device, "connects").filter(({ a }) => a.gate === gate).map(({ a }) => [a.pin, a.pad]));
      const all = symbol ? drawings.get(symbol) ?? drawing(symbol) : [];
      const contents = all.filter((item) => !isLabel(item)).map((item) => (item.kind === "pin" && pads.has(item.name) ? { ...item, fields: new Map(item.fields).set("pad", [pads.get(item.name)!]) } : item));
      const pins = contents.filter(({ kind }) => kind === "pin"), power = pins.length > 0 && pins.every(({ fields }) => fields.get("direction")?.[0] === "sup");
      const one: Placed = {
        // Eagle numbers the symbols of a supply, so the sign that KiCad gives them stands before the name.
        id: "", name: (power ? "#" : "") + before + name, references: new Map(), value: part?.a.value ?? (power ? pins[0].name : ""), library: `${part?.a.library}:${part?.a.deviceset}`,
        contents, power, at, turn, mirrored, fields: fieldsOf(tag).set("unit", [gate]).set("sheet", [sheet]), labels: new Map(), pins: [], jumpers: [],
        lines: contents.flatMap(({ lines }) => lines.map((line) => line.map((p) => out(p, at)))),
      };
      if (part) {
        if (part.a.device) one.fields.set("device", [part.a.device]);
        if (device?.a.package) one.fields.set("package", [device.a.package]);
        if (part.a.technology) one.fields.set("technology", [part.a.technology]);
        attributes(inside(device, "technologies").find(({ a }) => (a.name ?? "") === (part.a.technology ?? ""))?.children ?? [], one.fields);
        attributes(part.children, one.fields);
        variants(part.children, one.fields);
        for (const key of ["library_urn", "package3d_urn", "override_package3d_urn", "override_package_urn"]) if (part.a[key] && !used.has(name)) leave(left, "library link", before + name, key, part.a[key]);
      }
      used.add(name);
      one.labels = labelsOf(tag, all, (key) => (key === "Name" ? true : key === "Value" ? !!one.value : one.fields.has(`“${key}”`)), names);
      for (const item of one.labels.values()) if (item.layer) item.fields.set("layer", [item.layer]);
      for (const { name: key, points: [p] } of pins) {
        const pin: Pin = { key, at: out(p, at) };
        one.pins.push(pin);
        join(pin, [name, gate, key].join("\n"));
      }
      if (power) leave(left, "power symbol number", before + name);
      found.symbols.push(one);
    }

    function box(tag: Tag, sheet: string) {
      const type = inside(holder, "modules").find(({ a }) => a.name === tag.a.module), at = point(tag), { mirrored, turn, out } = placed(tag);
      if (!type) return leave(left, "module without its contents", tag.a.name);
      const [w, h] = [number(type, "dx") / 2, number(type, "dy") / 2];
      const one: Placed = {
        id: "", name: before + tag.a.name, references: new Map(), value: tag.a.module, library: "", contents: [], power: false, at, turn, mirrored,
        fields: fieldsOf(tag).set("sheet", [sheet]).set("size (mm)", [2 * w, 2 * h]), labels: new Map(), pins: [], jumpers: [], lines: [],
      };
      one.fields.delete("module");
      for (const port of inside(type, "ports")) {
        const [x, y] = sides[port.a.side] ?? [0, 0], along = number(port, "coord", 0), edge: Point = x ? [x * w, along] : [along, y * h], tip: Point = [edge[0] + 5.08 * x, edge[1] + 5.08 * y];
        one.contents.push({ kind: "pin", name: port.a.name, layer: "", net: "", id: "", points: [tip], turn: 0, fields: fieldsOf(port), lines: [[edge, tip]] });
        const pin: Pin = { key: port.a.name, at: out(tip, at) };
        one.pins.push(pin);
        join(pin, [tag.a.name, pin.key].join("\n"));
      }
      one.lines = [[[-w, -h], [w, -h], [w, h], [-w, h], [-w, -h]] as Point[], ...one.contents.flatMap(({ lines }) => lines)].map((line) => line.map((p) => out(p, at)));
      found.sheets.push(one);
    }

    function segment(kind: "wire" | "bus", name: string, parts: Tag[], sheet: string) {
      const net = kind === "wire" ? before + name : "";
      for (const part of parts) {
        const graph = graphic(part, names, net);
        if (graph && part.name === "wire") {
          const line = layered(graph, sheet);
          if (kind === "bus") line.fields.set("name", [before + name]);
          found.wires.push({ ...line, kind });
        } else if (graph && part.name === "label") found.labels.push(underline({ ...layered(graph, sheet), kind: "label", name: before + name }, part));
        else if (part.name === "junction") found.marks.push({ kind: "junction", name: "", layer: sheet, net, id: "", points: [point(part)], turn: 0, fields: fieldsOf(part), lines: [circle(point(part), 0.4, 8)] });
        else if (!/^(?:pin|port)ref$/.test(part.name)) leave(left, part.name === "probe" ? "probe" : "unknown item", written(part));
      }
    }

    sheets.forEach((tag, i) => {
      const sheet = (module && module + " ") + (i + 1);
      found.sheetNames.push(sheet);
      for (const part of tag.children)
        if (part.name === "description") fields.set("description of sheet " + sheet, [part.text.trim()]);
        else if (part.name === "plain") for (const one of part.children) {
          const graph = graphic(one, names);
          if (!graph) leave(left, one.name === "dimension" ? "dimension" : "unknown item", written(one));
          else if (graph.kind === "text") found.texts.push(underline(layered(graph, sheet), one));
          else found.shapes.push(layered(graph, sheet));
        } else if (part.name === "instances") for (const one of part.children) symbol(one, sheet);
        else if (part.name === "moduleinsts") for (const one of part.children) box(one, sheet);
        else if (part.name === "busses" || part.name === "nets") for (const net of part.children) {
          const kind = part.name === "nets" ? "wire" : "bus";
          if (kind === "wire") {
            netOf(net.a.name);
            if (Number(net.a.class ?? 0)) fields.set("net class of " + before + net.a.name, [classes.get(net.a.class) ?? net.a.class]);
          }
          for (const { children } of net.children) segment(kind, net.a.name, children, sheet);
        } else leave(left, "unknown item", written(part));
    });
    if (joined.size) for (const [key, net] of joined) leave(left, "connection of a missing pin", before + key, net);
    for (const [name, tag] of parts) if (!used.has(name)) leave(left, "part without a symbol", before + name, written(tag));
  }

  netClasses(holder, classes, fields);
  read(holder);
  for (const module of inside(holder, "modules")) {
    read(module, module.a.name);
    for (const part of module.children) if (!/^(?:ports|parts|sheets)$/.test(part.name)) settings(part, found);
  }
  for (const part of holder.children) if (!/^(?:libraries|classes|modules|parts|sheets)$/.test(part.name)) settings(part, found);
  for (const lib of inside(holder, "libraries"))
    for (const [list, noun] of [["packages", "library package"], ["devicesets", "library part"]]) for (const tag of inside(lib, list))
      found.library.push({ noun, name: [noun, lib.a.name, tag.a.name].join("\n"), used: inUse.has(tag), piece: [lib.a.name, written(tag)] });
  return found;
}

// Give what is the same in both files the same name, before they are compared: sheets by what is on them, as their numbers
// shift when one is added, and nets by their pins. All sheets are shown below each other.
export function together(a: EagleSchematic, b: EagleSchematic): [EagleSchematic, EagleSchematic] {
  sharedLayers(a.fields, b.fields);
  // A part that is in one file only is listed already, so what the library has for it is not mentioned again.
  for (const [file, other] of [[a, b], [b, a]]) {
    const names = new Set(other.library.map(({ name }) => name));
    for (const { noun, name, used, piece } of file.library) if (!used || names.has(name)) leave(file.left, noun, ...piece);
  }
  renameNets(a, b);
  const [old, now] = [a, b].map((file) => {
    const on = new Map(file.sheetNames.map((name) => [name, new Set<string>()]));
    for (const one of [...file.symbols, ...file.sheets]) if (!one.name.startsWith("#")) on.get(String(one.fields.get("sheet")![0]))?.add(one.name + "\n" + one.fields.get("unit"));
    for (const item of [...file.wires, ...file.texts]) if (!eagle.automatic.test(item.net)) on.get(item.layer)?.add(item.net || item.name);
    return [...on];
  });
  const scores = old.flatMap(([p, mine]) => now.map(([q, others]) => ({ p, q, n: [...mine].filter((one) => others.has(one)).length + (p === q ? 0.5 : 0) })));
  const pairs = new Map<string, string>(), taken = new Set<string>();
  for (const { p, q, n } of scores.sort((x, y) => y.n - x.n)) if (n && !pairs.has(p) && !taken.has(q)) {
    pairs.set(p, q);
    taken.add(q);
  }
  const order = [...pairs.values()], single = a.sheetNames.length === 1 && b.sheetNames.length === 1;
  const kept = [a.sheetNames.filter((name) => pairs.has(name)), b.sheetNames.filter((name) => taken.has(name)).map((name) => [...pairs].find(([, q]) => q === name)![0])];
  [a, b].forEach((file, i) => {
    file.fields.set("sheets", [file.sheetNames.length]);
    if (kept[0].join() !== kept[1].join()) file.fields.set("order of sheets", [kept[i].join(", ")]);
  });
  const gone = a.sheetNames.filter((name) => !pairs.has(name)), newName = (file: EagleSchematic, name: string) =>
    single ? "" : file === b ? name : pairs.get(name) ?? (order.includes(name) || b.sheetNames.includes(name) ? `${name} of the old file` : name);

  type Shown = { sheet: string; lines: Point[][]; pins: Pin[] };
  const all: Shown[] = [];
  for (const file of [a, b]) {
    for (const item of [...file.wires, ...file.marks, ...file.labels, ...file.texts, ...file.shapes]) all.push({ sheet: (item.layer = newName(file, item.layer)), lines: item.lines, pins: [] });
    for (const one of [...file.symbols, ...file.sheets]) {
      const sheet = newName(file, String(one.fields.get("sheet")![0]));
      one.fields.set("sheet", [sheet]);
      all.push({ sheet, lines: one.lines, pins: one.pins });
    }
  }
  let bottom: number | undefined;
  for (const sheet of [...b.sheetNames.map((name) => newName(b, name)), ...gone.map((name) => newName(a, name))]) {
    const own = all.filter((one) => one.sheet === sheet), [low, high] = [Infinity, -Infinity].map((start, i) =>
      own.reduce((most, { lines }) => lines.reduce((most, line) => line.length ? Math[i ? "max" : "min"](most, bounds(line)[i][1]) : most, most), start));
    if (low > high) continue;
    const by = bottom === undefined ? 0 : bottom - 20 - high, to = ([x, y]: Point): Point => [x, y + by];
    for (const { lines, pins } of own) {
      lines.forEach((line, i) => (lines[i] = line.map(to)));
      for (const pin of pins) pin.shown = to(pin.at);
    }
    bottom = low + by;
  }
  for (const one of b.renamed!) one.lines = [a, b].map(({ wires }) => wires.filter(({ net }) => net === one.to).flatMap(({ lines }) => lines)) as [Point[][], Point[][]];
  return [a, b];
}

// A net that has another name, and all pins that both files have, is the same net. Names that Eagle gives are not mentioned.
function renameNets(a: EagleSchematic, b: EagleSchematic) {
  const [old, now] = [a, b].map((file) => {
    const nets = new Map<string, string>(), names = new Map([...file.named].map(([name, net]) => [net, name]));
    for (const { name, pins, fields } of [...file.symbols, ...file.sheets]) if (!name.startsWith("#"))
      for (const pin of pins) if (names.has(file.nets!.of.get(pin)!)) nets.set([name, fields.get("unit"), pin.key].join("\n"), names.get(file.nets!.of.get(pin)!)!);
    return nets;
  });
  const renames = renamedNets(old, now, a.named.keys());
  renameClasses(a.fields, renames);
  b.renamed = [...renames].filter(([from, to]) => !(eagle.automatic.test(from) && eagle.automatic.test(to))).map(([from, to]) => ({ from, to, lines: [[], []] }));
  for (const item of [...a.wires, ...a.marks, ...a.labels]) if (renames.has(item.net)) {
    if (item.kind === "label") item.name = renames.get(item.net)!;
    item.net = renames.get(item.net)!;
  }
  const nets = [...a.named].map(([name, net]) => {
    const to = renames.get(name);
    if (to) net.names = eagle.automatic.test(to) ? [] : [{ text: to, of: to }];
    return [to ?? name, net] as const;
  });
  a.named.clear();
  for (const [name, net] of nets) a.named.set(name, net);
}
