// Read a KiCad schematic. Each sheet is a file of its own. Places are in millimeters, with y downward.
import type { Point } from "../entities.ts";
import {
  arc, child, circle, fieldsOf, flags, geometry, idOf, lists, number, numbers, outline, point, rotated, shape, shortId, text, turned, words, written,
  kicad, type Fields, type Item, type Program,
} from "./kicad.ts";
import type { Pieces } from "../remarks.ts";
import type { Nets } from "../schematicNets.ts";
import { sexprs, type Sexpr } from "./sexpr.ts";
import { Unsupported } from "../unsupported.ts";

export type Pin = { key: string; at: Point; power?: string; shown?: Point }; // its number or name, the net that it names itself, and its place in the view
// What is in the library: the drawing and the pins of each unit and body style
type Definition = { parts: { unit: number; style: number; item: Item }[]; power: boolean; jumpers: string[][] };
// A symbol, or the box of another sheet
export type Placed = {
  id: string;
  name: string; // the reference of a symbol
  references: Map<string, string>; // for each use of this sheet
  value: string;
  library: string;
  contents: Item[]; // of its unit in the library, in the frame of the symbol
  power: boolean;
  at: Point;
  turn: number;
  mirrored: boolean;
  fields: Fields;
  labels: Map<string, Item>; // the texts of it that can be seen, in its frame
  pins: Pin[];
  jumpers: Pin[][]; // joined inside the part
  lines: Point[][];
};
export type Schematic = {
  program: Program;
  version: number;
  fields: Fields;
  symbols: Placed[];
  sheets: Placed[];
  wires: Item[]; // and buses and their entries
  marks: Item[]; // junctions and no-connect flags
  labels: Item[];
  texts: Item[];
  shapes: Item[];
  left: Pieces;
  nets?: Nets; // where the file says what is connected
  renamed?: { from: string; to: string; lines: [Point[][], Point[][]] }[]; // nets that have a new name and the same pins
};

const oldest = 20211123; // KiCad 6
const tooOld = "The schematic is from before KiCad 6. Open it in a newer KiCad and save it.";

// What is usual is left out, because only some versions write it.
const usual = new Map([["in_bom", "excluded from the parts list"], ["on_board", "excluded from the board"], ["in_pos_files", "excluded from position files"]]);
const plainly = new Map([["dnp", "do not populate"], ["exclude_from_sim", "excluded from simulation"], ["show_name", "name shown"], ["do_not_autoplace", "text stays in place"]]);
function said(items: Sexpr[]): Sexpr[] {
  return items.flatMap((list): Sexpr[] => {
    const not = usual.get(list[0]), name = plainly.get(list[0]);
    if (not) return list[1] === "no" ? [[not, "yes"]] : [];
    return [name ? [name, list[1] ?? "yes"] : list];
  });
}
const unescaped = (word: string) => word.replaceAll("{slash}", "/");
const filled = (word: string) => (word === "~" ? "" : word); // KiCad 6 and 7 write this for nothing

const skipped = new Set([...geometry, "shape", "property", "radius", "size", "fields_autoplaced", "length"]);

function item(list: Sexpr, kind: string, name: string, points: Point[], lines: Point[][] = [points], skip: ReadonlySet<string> = skipped): Item {
  return { kind, name, layer: "", net: "", id: idOf(list), points, turn: turned(numbers(child(list, "at"))[2] ?? 0), fields: fieldsOf(said(lists(list)), skip), lines };
}

function graphic(list: Sexpr): Item | undefined {
  const [kind] = list;
  if (kind === "polyline") {
    const { points, line } = outline(child(list, "pts"));
    return item(list, "line", "", points, [line]);
  }
  if (kind === "circle") {
    const center = point(child(list, "center")), radius = numbers(child(list, "radius"))[0] ?? 0, one = item(list, kind, "", [center], [circle(center, radius)]);
    one.fields.set("radius (mm)", [radius]);
    return one;
  }
  const known = shape({ rectangle: "rect", arc: "arc", bezier: "curve" }[kind] ?? "", list);
  return known && item(list, { rectangle: "rect", bezier: "curve" }[kind] ?? kind, "", known.points, known.lines);
}

// In the library y goes up.
const upright = (one: Item): Item => ({ ...one, points: one.points.map(([x, y]) => [x, -y]), lines: one.lines.map((line) => line.map(([x, y]) => [x, -y])) });

function pin(list: Sexpr): Item {
  const at = point(child(list, "at")), length = numbers(child(list, "length"))[0] ?? 0, one = item(list, "pin", text(list, "number"), [at]);
  const a = (one.turn * Math.PI) / 180;
  one.lines = [[at, [at[0] + length * Math.cos(a), at[1] + length * Math.sin(a)]]];
  one.fields = fieldsOf([...lists(list), ["type", String(list[1])], ["style", String(list[2])], ...flags(words(list).slice(2))], new Set(["at", "number", "name", "alternate"]));
  const name = filled(text(list, "name"));
  if (name) one.fields.set("name", [name]);
  const others = lists(list).filter(([name]) => name === "alternate").map((other) => words(other).join(" ")).sort();
  if (others.length) one.fields.set("other functions", others);
  return one;
}

// A line under the words, as far as they go
export function underlined(one: Item, size = 1.27): Item {
  const a = (-one.turn * Math.PI) / 180, [x, y] = one.points[0], length = 0.8 * Math.max(1, one.name.length) * size;
  one.lines = [[[x, y], [x + length * Math.cos(a), y + length * Math.sin(a)]], circle([x, y], 0.3, 4)];
  return one;
}
// A junction is a ring, and a no-connect flag a cross.
export function marked(one: Item): Item {
  const [x, y] = one.points[0];
  one.lines = one.kind === "junction" ? [circle([x, y], 0.4, 8)] : [[[x - 0.6, y - 0.6], [x + 0.6, y + 0.6]], [[x - 0.6, y + 0.6], [x + 0.6, y - 0.6]]];
  return one;
}

export function schematic(source: string): Schematic {
  const found: Schematic = { program: kicad, version: 0, fields: new Map(), symbols: [], sheets: [], wires: [], marks: [], labels: [], texts: [], shapes: [], left: new Map() };
  const library = new Map<string, Definition>(), used = new Set<string>(), ids = new Map<string, Placed>(), uses: (readonly [string, Sexpr])[] = [];
  const leave = (noun: string, ...piece: string[]) => found.left.set(noun, [...(found.left.get(noun) ?? []), piece]);

  function define(list: Sexpr) {
    const look: Item = { kind: "pin texts", name: "", layer: "", net: "", id: "", points: [[0, 0]], turn: 0, fields: new Map(), lines: [] };
    for (const [key, title] of [["pin_names", "names"], ["pin_numbers", "numbers"]]) {
      const said = child(list, key) ?? [key], offset = child(said, "offset");
      if (said.includes("hide") || text(said, "hide") === "yes") look.fields.set(title + " hidden", ["yes"]);
      if (offset) look.fields.set(title + " offset (mm)", numbers(offset));
    }
    const one: Definition = {
      parts: [{ unit: 0, style: 0, item: look }], power: !!child(list, "power"), jumpers: lists(child(list, "jumper_pin_groups") ?? [""]).map((group) => group.map(String)),
    };
    for (const unit of lists(list)) {
      if (unit[0] !== "symbol") continue;
      const [, n = "0", style = "0"] = /_(\d+)_(\d+)$/.exec(String(unit[1])) ?? [];
      for (const part of lists(unit)) {
        const drawn = part[0] === "pin" ? pin(part) : part[0] === "text" ? item(part, "text", String(part[1] ?? ""), [point(child(part, "at"))], []) : graphic(part);
        if (drawn) one.parts.push({ unit: number(n), style: number(style), item: upright(drawn) });
        else if (part[0] !== "unit_name") leave("library graphic", written(part));
      }
    }
    if (text(list, "duplicate_pin_numbers_are_jumpers") === "yes") one.jumpers.push(...one.parts.map(({ item }) => [item.name]));
    library.set(String(list[1]), one);
  }

  // A text that belongs to something at `at`
  function label(list: Sexpr, inFrame: (p: Point) => Point): Item {
    const place = child(list, "at");
    return item(list, "text", filled(String(list[2] ?? "")), place ? [inFrame(point(place))] : [], [], new Set(["at", "fields_autoplaced"]));
  }
  function properties(list: Sexpr, one: Placed, inFrame: (p: Point) => Point) {
    const automatic = !!child(list, "fields_autoplaced") && text(list, "fields_autoplaced") !== "no";
    for (const part of lists(list)) {
      if (part[0] !== "property") continue;
      const key = String(part[1]).replace(/^Sheet (name|file)$/, "Sheet$1"), written = label(part, inFrame);
      if (key === "Reference" || key === "Sheetname") one.name = written.name;
      else if (key === "Value" || key === "Sheetfile") one.value = written.name;
      else if (written.name) one.fields.set("“" + key + "”", [written.name]);
      if (!written.points.length || !written.name) continue;
      if (written.fields.has("hide")) continue;
      if (automatic) written.points = []; // where KiCad puts it
      one.labels.set(key.replace("Sheetname", "Name").replace("Sheetfile", "File"), written);
    }
  }

  const ofSymbol = new Set([
    "lib_id", "lib_name", "at", "mirror", "unit", "convert", "body_style", "property", "pin", "instances", "default_instance", "fields_autoplaced",
  ]);
  function symbol(list: Sexpr) {
    const place = child(list, "at"), at = point(place), name = text(list, "lib_id"), cached = text(list, "lib_name") || name;
    // Turned 180° and mirrored along y is mirrored along x.
    const mirror = text(list, "mirror"), mirrored = mirror !== "", turn = turned((numbers(place)[2] ?? 0) + (mirror === "x" ? 180 : 0));
    const side = mirrored ? -1 : 1;
    const onSheet = (p: Point): Point => {
      const [x, y] = rotated(p, turn);
      return [+(at[0] + side * x).toFixed(4), +(at[1] + y).toFixed(4)];
    };
    const unit = number(text(list, "unit") || "1"), style = number(text(list, "convert") || text(list, "body_style") || "1");
    const definition = library.get(cached);
    if (!definition) throw new Error("A symbol of the KiCad schematic is missing in its library section. Save the schematic again in KiCad.");
    used.add(cached);
    const contents = definition.parts.filter((part) => (!part.unit || part.unit === unit) && (!part.style || part.style === style)).map(({ item }) => item);
    const one: Placed = {
      id: idOf(list), name: "", references: new Map(), value: "", library: name, contents, power: definition.power, at, turn, mirrored,
      fields: fieldsOf(said(lists(list)), ofSymbol), labels: new Map(), pins: [], jumpers: [], lines: contents.flatMap((part) => part.lines.map((line) => line.map(onSheet))),
    };
    one.fields.set("unit", [unit]);
    if (style !== 1) one.fields.set("body style", [style]);
    properties(list, one, ([x, y]) => rotated([side * (x - at[0]), y - at[1]], -turn));
    for (const part of lists(list))
      if (part[0] === "pin" && child(part, "alternate")) one.fields.set(`function of pin ${part[1]}`, [text(part, "alternate")]);
      else if (part[0] === "instances")
        for (const project of lists(part)) for (const use of lists(project)) one.references.set(shortId(String(use[1])), text(use, "reference"));
    one.pins = contents.filter(({ kind }) => kind === "pin").map((pin) => {
      // Before KiCad 8 the pin of a power symbol names the net, and later its value.
      const names = pin.fields.get("type")?.[0] === "power_in" && (one.power || pin.fields.has("hide"));
      return { key: pin.name, at: onSheet(pin.points[0]), ...(names && { power: one.power && found.version >= 20230221 ? one.value : String(pin.fields.get("name") ?? "") }) };
    });
    one.jumpers = definition.jumpers.map((group) => one.pins.filter(({ key }) => group.includes(key)));
    found.symbols.push(one);
    ids.set(one.id, one);
  }

  function sheet(list: Sexpr) {
    const at = point(child(list, "at")), [width, height] = point(child(list, "size")), inFrame = ([x, y]: Point): Point => [x - at[0], y - at[1]];
    const one: Placed = {
      id: idOf(list), name: "", references: new Map(), value: "", library: "", contents: [], power: false, at, turn: 0, mirrored: false,
      fields: fieldsOf(said(lists(list)), new Set(["at", "size", "property", "pin", "instances", "fields_autoplaced"])), labels: new Map(), pins: [], jumpers: [], lines: [],
    };
    one.fields.set("size (mm)", [width, height]);
    properties(list, one, inFrame);
    for (const part of lists(list)) {
      if (part[0] !== "pin") continue;
      const place = point(child(part, "at")), own = item(part, "pin", unescaped(String(part[1])), [inFrame(place)]);
      own.fields = new Map([["type", [String(part[2])]]]);
      one.contents.push(own);
      one.pins.push({ key: own.name, at: place });
      one.lines.push(circle(place, 0.5, 4));
    }
    const [[l, t], [r, b]] = [at, [at[0] + width, at[1] + height]];
    one.lines.push([[l, t], [r, t], [r, b], [l, b], [l, t]]);
    found.sheets.push(one);
  }

  const underline = (list: Sexpr, one: Item) => underlined(one, numbers(child(child(child(list, "effects") ?? [""], "font") ?? [""], "size"))[0]);

  for (const list of sexprs(source, "kicad_sch", new Set(["data"]))) {
    const [kind] = list, first = String(list[1] ?? "");
    if (kind === "version") {
      found.version = number(list[1]);
      if (found.version < oldest) throw new Unsupported(tooOld);
    } else if (!found.version) throw new Unsupported("The schematic does not say which KiCad version it is from. Open it in KiCad and save it.");
    else if (/^(generator|generator_version|uuid|embedded_fonts)$/.test(kind)) continue;
    else if (kind === "paper") fieldsOf([list], undefined, found.fields);
    else if (kind === "title_block") {
      for (const one of lists(list)) found.fields.set(one[0] === "comment" ? "comment " + one[1] : one[0], [String(one.at(-1))]);
    } else if (kind === "bus_alias") found.fields.set("bus alias " + first, words(child(list, "members") ?? [""]));
    else if (kind === "lib_symbols") lists(list).forEach(define);
    else if (kind === "symbol") symbol(list);
    else if (kind === "sheet") sheet(list);
    else if (kind === "wire" || kind === "bus") found.wires.push(item(list, kind, "", outline(child(list, "pts")).points));
    else if (kind === "bus_entry") {
      const [x, y] = point(child(list, "at")), [width, height] = point(child(list, "size"));
      found.wires.push(item(list, "bus entry", "", [[x, y], [x + width, y + height]]));
    } else if (kind === "junction" || kind === "no_connect") {
      const one = item(list, kind, "", [point(child(list, "at"))]);
      if (one.fields.get("diameter")?.[0] === 0) one.fields.delete("diameter");
      found.marks.push(marked(one));
    } else if (/^(?:label|global_label|hierarchical_label|netclass_flag|directive_label)$/.test(kind)) {
      const one = item(list, kind === "netclass_flag" ? "directive_label" : kind, unescaped(first), [point(child(list, "at"))]);
      if (child(list, "shape")) one.fields.set("shape", [text(list, "shape")]);
      for (const part of lists(list))
        if (part[0] === "property" && part[2] && !/^Intersheet ?ref/i.test(String(part[1]))) one.fields.set("“" + part[1] + "”", [String(part[2])]);
      found.labels.push(underline(list, one));
    } else if (kind === "text" || kind === "text_box") {
      const one = item(list, "text", first, [point(child(list, "at"))], undefined, geometry);
      found.texts.push(underline(list, one));
    } else if (kind === "sheet_instances" || kind === "symbol_instances") {
      uses.push(...lists(list).map((use) => [kind, use] as const));
    } else if (kind === "embedded_files") for (const file of lists(list)) leave("embedded file", text(file, "name"), text(file, "checksum"));
    else {
      const graph = graphic(list);
      if (graph) found.shapes.push(graph);
      else leave(known.get(kind) ?? "unknown item", written(list));
    }
  }
  if (!found.version) throw new Error("The KiCad schematic is empty.");
  for (const [kind, use] of uses) {
    // KiCad 6 lists the references of all sheets in the topmost one.
    const own = kind === "symbol_instances" && ids.get(shortId(String(use[1]).replace(/^\/(?=[^/]*$)/, "")));
    if (own) own.references.set("/", text(use, "reference"));
    else leave(own === false ? "page number" : "outside reference", written(use));
  }
  for (const one of found.symbols) {
    if (one.references.size === 1) one.name = [...one.references.values()][0];
    if (one.name.startsWith("#")) leave("power symbol number", one.id, one.name);
  }
  for (const name of library.keys()) if (!used.has(name)) leave("unused library symbol", name);
  return found;
}
const known = new Map([["image", "picture"], ["table", "table"], ["group", "group"], ["rule_area", "rule area"]]);
