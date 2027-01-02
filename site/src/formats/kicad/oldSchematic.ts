// Read a schematic of KiCad 5 or older, .sch, line by line. Its symbols have a name and a place, but their drawings and
// pins are in a library beside the file. Places are in mils, with y downward.
import type { Point } from "../entities.ts";
import { damaged } from "../damaged.ts";
import { circle, kicad, number, shortId, turned, type Fields, type Item, type Program } from "./kicad.ts";
import { marked, underlined, type Placed, type Schematic } from "./schematic.ts";

export const oldKicad: Program = {
  ...kicad,
  schematic: "Schematic of KiCad 5 or older in millimeters. Symbols are shown as crosses, labels and texts as lines. Other sheets are listed by name and file, and not opened.",
  missing: "Pins and connections were not compared, because a .sch file of KiCad does not hold the pins of its symbols.",
};

const mm = (mils: string) => +(number(mils) * 0.0254).toFixed(4);
const spot = (x: string, y: string): Point => [mm(x), mm(y)];
const unreadable = () => new Error("A line of the KiCad schematic cannot be read. Save it again in KiCad.");
const said = (word: string) => word.replace(/\\(["\\])/g, "$1");
const quoted = String.raw`"((?:[^"\\]|\\.)*)"`;

const fieldLine = new RegExp(String.raw`^F +(\d+) +${quoted} +([HV]) +(\S+) +(\S+) +(\d+) +(\d+)(?: +([LRCBT]) +([LRCBT])([IN]?)([BN]?))?(?: +${quoted})?\s*$`);
const sheetLine = new RegExp(String.raw`^F(\d+) +${quoted}(?: +([IOBTU]) +([LRTB]) +(\S+) +(\S+))? +\d+\s*$`);
const own = ["Reference", "Value", "Footprint", "Datasheet"]; // the first four have no name in the file
const shapes: Record<string, string> = { Input: "input", Output: "output", BiDi: "bidirectional", "3State": "tri_state", UnSpc: "passive" };
const labels: Record<string, string> = { Label: "label", GLabel: "global_label", HLabel: "hierarchical_label", Notes: "text" };
const titles: Record<string, string> = { Title: "title", Date: "date", Rev: "rev", Comp: "company" };

const item = (kind: string, name: string, points: Point[], lines: Point[][] = [points]): Item =>
  ({ kind, name, layer: "", net: "", id: "", points, turn: 0, fields: new Map(), lines });
const placed = (at: Point): Placed => ({
  id: "", name: "", references: new Map(), value: "", library: "", contents: [], power: false, at, turn: 0, mirrored: false, fields: new Map(), labels: new Map(), pins: [], jumpers: [], lines: [],
});

// The words of a text and how they are written
function styled(one: Item, size: string, italic: boolean) {
  one.fields.set("text size (mm)", [mm(size)]);
  if (italic) one.fields.set("italic", ["yes"]);
  return one;
}

export function oldSchematic(source: string): Schematic {
  const found: Schematic = { program: oldKicad, version: 0, fields: new Map(), symbols: [], sheets: [], wires: [], marks: [], labels: [], texts: [], shapes: [], left: new Map() };
  const lines = source.replace(/^\ufeff/, "").split(/\r?\n/), leave = (noun: string, ...piece: string[]) => {
    if (!found.left.get(noun)?.push(piece)) found.left.set(noun, [piece]);
  };
  let n = 0;
  const words = () => (lines[n++] ?? "").trim().split(/\s+/);
  // The lines up to the end of a block
  function block(end: string) {
    const from = n;
    while (n < lines.length && lines[n][0] !== "$") n++;
    if (lines[n]?.trim() !== end) throw damaged("KiCad"); // its end is missing, and the next one would be taken for it
    return lines.slice(from, n++);
  }

  function page(list: string[], [name, width, height, turn]: string[]) {
    found.fields.set("paper", [name, ...(name === "User" ? spot(width, height) : []), ...(turn ? [turn] : [])]);
    for (const line of list) {
      const [, key, text] = new RegExp(`^(\\w+) +${quoted}\\s*$`).exec(line) ?? [], comment = /^Comment(\d+)$/.exec(key ?? "")?.[1];
      if (key && text) found.fields.set(comment ? "comment " + comment : titles[key] ?? key, [said(text)]);
      else if (line.startsWith("Sheet ")) leave("page number", line.trim());
      else if (!key && !/^encoding /.test(line)) leave("unknown item", line);
    }
  }

  function symbol(list: string[]) {
    const place = list.find((line) => /^P /.test(line))?.trim().split(/\s+/);
    if (place?.length !== 3) throw unreadable();
    const one = placed(spot(place[1], place[2])), [x, y] = one.at, units = new Map<string, string>();
    let whole = 0; // its library, unit, reference and turn
    for (const line of list) {
      const [kind, ...rest] = line.trim().split(/\s+/);
      if (kind === "L" && rest.length) one.library = rest[0], whole++;
      else if (kind === "U" && rest.length === 3) {
        whole++;
        one.fields.set("unit", [number(rest[0])]);
        if (number(rest[1]) !== 1) one.fields.set("body style", [number(rest[1])]);
        one.id = shortId(rest[2]);
      } else if (kind === "AR") { // its reference on each use of this sheet
        const [, path, name, part] = new RegExp(`Path=${quoted} +Ref=${quoted} +Part="(\\d+)"`).exec(line) ?? [];
        if (!path) throw unreadable();
        one.references.set(path, name);
        units.set(path, part);
      } else if (kind === "F") whole += +field(line, one);
      else if (/^\s+-?[01](?: +-?[01]){3}\s*$/.test(line)) { // how it is turned
        whole++;
        const [a, b, c, d] = [kind, ...rest].map(number);
        one.turn = turned(Math.round((Math.atan2(-c, -d) * 180) / Math.PI));
        one.mirrored = a * d - b * c > 0;
      } else if (kind !== "P" && !/^\s+\d+(?: +-?\d+){2}\s*$/.test(line)) leave("unknown item", line); // a line with its unit and place again is known
    }
    if (whole !== 4) throw unreadable();
    const [unit] = one.fields.get("unit")!, others = [...units].filter(([, part]) => +part !== unit);
    if (others.length) one.fields.set("units on other sheets", others.sort(([a], [b]) => (a < b ? -1 : 1)).map(([, part]) => +part));
    one.power = one.name.startsWith("#PWR");
    one.lines = [[[x - 1.27, y], [x + 1.27, y]], [[x, y - 1.27], [x, y + 1.27]]];
    if (one.name.startsWith("#")) leave("power symbol number", one.id, one.name);
    found.symbols.push(one);
  }
  function field(line: string, one: Placed) {
    const [all, n, text, way, x, y, size, hidden, across, down, italic, bold, title] = fieldLine.exec(line) ?? [];
    if (!all) throw unreadable();
    const named = title && !own.includes(title) && !one.fields.has("“" + title + "”") && !one.labels.has(title);
    const key = named ? title : own[+n] ?? [title || "Field", n].join(" "), name = text === "~" ? "" : said(text);
    if (key === "Reference") one.name = name;
    else if (key === "Value") one.value = name;
    else if (name) one.fields.set("“" + key + "”", [name]);
    if (!name || /1$/.test(hidden)) return key === "Reference";
    const label = styled(item("text", name, [[+(mm(x) - one.at[0]).toFixed(4), +(mm(y) - one.at[1]).toFixed(4)]], []), size, italic === "I");
    if (bold === "B") label.fields.set("bold", ["yes"]);
    label.turn = way === "V" ? 90 : 0;
    if (across && across + down !== "CC") label.fields.set("text alignment", [across + down]);
    one.labels.set(key, label);
    return key === "Reference";
  }

  function sheet(list: string[]) {
    const [, left, top, across, down] = list.find((line) => /^S /.test(line))?.trim().split(/\s+/) ?? [];
    if (!down) throw unreadable();
    const one = placed(spot(left, top)), [l, t] = one.at, [width, height] = spot(across, down), [r, b] = [l + width, t + height];
    one.fields.set("size (mm)", [width, height]);
    for (const line of list) {
      if (/^U /.test(line)) one.id = shortId(line.trim().split(/\s+/)[1]);
      else if (!/^[FS]/.test(line)) leave("unknown item", line);
      if (!/^F/.test(line)) continue;
      const [all, n, text, form, , x, y] = sheetLine.exec(line) ?? [];
      if (!all) throw unreadable();
      if (n === "0") one.name = said(text);
      else if (n === "1") one.value = said(text);
      else {
        if (!form) throw unreadable();
        const at = spot(x, y), pin = item("pin", said(text), [[+(at[0] - l).toFixed(4), +(at[1] - t).toFixed(4)]]);
        pin.fields.set("type", [{ I: "input", O: "output", B: "bidirectional", T: "tri_state", U: "passive" }[form]!]);
        one.contents.push(pin);
        one.lines.push(circle(at, 0.5, 4));
      }
    }
    if (!one.id || !one.value) throw unreadable();
    one.lines.push([[l, t], [r, t], [r, b], [l, b], [l, t]]);
    found.sheets.push(one);
  }

  // The shape of a label stands before its style and the thickness of its lines.
  function written([, kind, x, y, way, size, ...rest]: string[]) {
    const name = (lines[n++] ?? "").replaceAll("\\n", "\n"), one = item(labels[kind], name, [spot(x, y)]);
    if (!one.kind || !/^[0-3]$/.test(way)) throw unreadable();
    // A global and a hierarchical label stand on the other side of their place.
    const other = /^[GH]/.test(kind), [style, thickness] = rest.slice(+other);
    one.turn = other ? [180, 90, 0, 270][+way] : +way * 90;
    if (other) one.fields.set("shape", [shapes[rest[0]] ?? rest[0] ?? ""]);
    styled(one, size, style === "Italic");
    if (Number(thickness)) one.fields.set("text thickness (mm)", [mm(thickness)]);
    (kind === "Notes" ? found.texts : found.labels).push(underlined(one, mm(size)));
  }

  function line([first, second, , ...style]: string[]) {
    const ends = words();
    if (ends.length !== 4) throw unreadable();
    const kind = first === "Entry" ? "bus entry" : { Wire: "wire", Bus: "bus", Notes: "line" }[second];
    if (!kind) throw unreadable();
    const one = item(kind, "", [spot(ends[0], ends[1]), spot(ends[2], ends[3])]), look = style.join(" ");
    if (look) one.fields.set("line", [look.replace(/^style /, "")]);
    if (first === "Entry" && second === "Bus") one.fields.set("joins", ["two buses"]);
    (kind === "line" ? found.shapes : found.wires).push(one);
  }

  found.version = number(/^\s*EESchema Schematic File Version (\d+)/.exec(lines[n++])?.[1]);
  for (let ended = false; !ended; ) {
    if (n >= lines.length) throw damaged("KiCad"); // cut off
    const list = words(), [kind] = list;
    if (kind === "$EndSCHEMATC") ended = true;
    else if (kind === "$Descr") page(block("$EndDescr"), list.slice(1));
    else if (kind === "$Comp") symbol(block("$EndComp"));
    else if (kind === "$Sheet") sheet(block("$EndSheet"));
    else if (kind === "$Bitmap") leave("picture", block("$EndBitmap").join("\n"));
    else if (kind === "Text") written(list);
    else if (kind === "Wire" || kind === "Entry") line(list);
    else if (kind === "Connection" || kind === "NoConn") found.marks.push(marked(item(kind === "NoConn" ? "no_connect" : "junction", "", [spot(list[2], list[3])])));
    else if (kind && !/^(?:EELAYER|LIBS:)/.test(kind)) leave("unknown item", list.join(" "));
  }
  return found;
}
