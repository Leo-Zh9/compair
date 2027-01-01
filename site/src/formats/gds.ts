// Read a GDSII layout. An element stays in the bytes of the file until it is needed, because a chip has millions.
import { hole } from "./damaged.ts";
import { Damaged, Unsupported } from "./unsupported.ts";

export type Element = {
  kind: "polygon" | "box" | "path" | "text" | "cell";
  layer: string; // with its datatype, as 68/20
  name: string; // the words of a text, or the cell that is placed
  points: number[]; // x and y in turn, in whole units of the grid that both files share
  width: number; // of a path. Negative when it does not grow with the cell
  ends: [number, number]; // how far a path goes on beyond its first and last point
  round: boolean; // the ends of a path
  mirror: boolean; // at the x axis, before the turn
  angle: number; // degrees
  scale: number;
  columns: number;
  rows: number;
  style: string; // the font and alignment of a text, and whether a placement keeps its own size or angle
};
export type Cell = { name: string; from: number; to: number; elements: number[]; places: Map<string, number> };
export type Layout = {
  bytes: Uint8Array;
  view: DataView;
  unit: number; // meters
  factor: number; // from the units of the file to the shared grid
  cells: Map<string, Cell>; // each after the cells that it holds
  left: Map<string, Map<string, number>>; // what is not compared, and how often the same is there
};

const maxElements = 4_000_000, deepest = 200;
const context = "$$$CONTEXT_INFO$$$"; // where KLayout keeps the settings of its generated cells, which it does not show
const cut = () => new Damaged("The GDSII file is damaged or cut off. Export it again.");
const ENDLIB = 0x04, BGNSTR = 0x05, STRNAME = 0x06, ENDSTR = 0x07, SREF = 0x0a, AREF = 0x0b, LAYER = 0x0d, WIDTH = 0x0f, XY = 0x10, ENDEL = 0x11,
  SNAME = 0x12, COLROW = 0x13, NODE = 0x15, PRESENTATION = 0x17, STRING = 0x19, STRANS = 0x1a, MAG = 0x1b, ANGLE = 0x1c, PATHTYPE = 0x21,
  ELFLAGS = 0x26, PROPATTR = 0x2b, PROPVALUE = 0x2c, PLEX = 0x2f, BGNEXTN = 0x30, ENDEXTN = 0x31;
const kinds: Record<number, Element["kind"]> = { 0x08: "polygon", 0x09: "path", [SREF]: "cell", [AREF]: "cell", 0x0c: "text", 0x2d: "box" };
const typed = new Set([0x0e, 0x16, 0x2a, 0x2e]); // the datatype, or what a text, node or box has for it
const sizes: Record<number, number> = { [LAYER]: 2, 0x0e: 2, 0x16: 2, 0x2e: 2, [WIDTH]: 4, [COLROW]: 4, [PRESENTATION]: 2, [STRANS]: 2, [MAG]: 8, [ANGLE]: 8, [PATHTYPE]: 2, [BGNEXTN]: 4, [ENDEXTN]: 4 };
// What a library says about itself, apart from its dates
const settings: Record<number, string> = { 0x02: "library name", 0x1f: "library setting", 0x20: "library setting", 0x22: "library setting", 0x23: "library setting",
  0x36: "library setting", 0x37: "library setting", 0x39: "library setting", 0x3a: "library setting", 0x3b: "library setting" };

// A number of eight bytes with a base of 16, from before today's standard.
function real(view: DataView, at: number) {
  const first = view.getUint8(at), rest = (view.getUint32(at) & 0xffffff) * 2 ** 32 + view.getUint32(at + 4);
  return (first & 128 ? -1 : 1) * rest * 16 ** ((first & 127) - 78);
}
function words(bytes: Uint8Array, from: number, to: number) {
  while (to > from && !bytes[to - 1]) to--;
  return String.fromCharCode(...bytes.subarray(from, Math.min(to, from + 65536)));
}

export function gds(bytes: Uint8Array): Layout {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), start = words(bytes, 0, 13);
  if (start.startsWith("%SEMI-OASIS")) throw new Unsupported("The file is an OASIS layout. Save it as GDSII first.");
  if (start.startsWith("\x1f\x8b")) throw new Unsupported("The file is compressed. Unpack it first.");
  if (view.byteLength < 4 || view.getUint16(2) !== 0x0002) throw new Error("This is not a GDSII layout. Export it as GDSII again.");
  const cells = new Map<string, Cell>(), left: Layout["left"] = new Map();
  const leave = (noun: string, what: string) => {
    if (!left.has(noun)) left.set(noun, new Map());
    left.get(noun)!.set(what, (left.get(noun)!.get(what) ?? 0) + 1);
  };
  let unit = 0, at = 0, count = 0, cell: Cell | undefined, ended = false;
  let element = 0, placed = "", needs = 0, times = 1, attribute = 0; // of the element that is open
  while (!ended) {
    if (at + 4 > bytes.length) throw cut();
    const size = view.getUint16(at), type = bytes[at + 2], from = at + 4, to = at + size;
    if (size < 4 || to > bytes.length) throw cut();
    if (element) {
      if (type === ENDEL) {
        if (needs) throw cut();
        if (element === SREF || element === AREF) cell!.places.set(placed, (cell!.places.get(placed) ?? 0) + times);
        element = 0;
      } else if (type === XY) {
        if ((size - 4) % 8 || size === 4 || (element === AREF && size !== 28) || (element === SREF && size !== 12) || hole(bytes, from, to, 8)) throw cut();
        needs &= ~1;
      } else if (type === SNAME) {
        placed = words(bytes, from, to);
        needs &= ~2;
      } else if (type === COLROW && size === 8) {
        times = view.getInt16(from) * view.getInt16(from + 2);
        if (times < 1 || view.getInt16(from) < 1) throw cut();
        needs &= ~4;
      } else if (type === PROPATTR && size === 6) attribute = view.getUint16(from);
      else if (type === PROPVALUE) leave(cell!.name === context ? "KLayout setting" : "attribute", attribute + " " + words(bytes, from, to));
      else if ((type === ELFLAGS || type === PLEX) && bytes.subarray(from, to).some(Boolean)) leave("element flag", type + " " + words(bytes, from, to));
      else if (sizes[type] && size !== sizes[type] + 4) throw cut();
      if (element === NODE && type !== ENDEL) leave("node record", words(bytes, at, to));
    } else if (cell) {
      if (type === ENDSTR) {
        cell.to = at;
        cell = undefined;
      } else if (kinds[type] || type === NODE) {
        element = type;
        needs = type === AREF ? 7 : type === SREF ? 3 : 1;
        times = 1;
        if (type !== NODE) cell.elements.push(at);
        if (++count > maxElements) throw new Error("Choose a layout with at most 4 million elements.");
      } else if (type !== 0x34) throw cut(); // STRCLASS
    } else if (type === BGNSTR) {
      at = to;
      if (at + 4 > bytes.length || bytes[at + 2] !== STRNAME) throw cut();
      const end = at + view.getUint16(at), name = words(bytes, at + 4, Math.min(end, bytes.length));
      if (end > bytes.length || end < at + 4) throw cut();
      if (cells.has(name)) throw new Unsupported("The layout defines a cell twice.");
      cells.set(name, cell = { name, from: end, to: end, elements: [], places: new Map() });
      at = end;
      continue;
    } else if (type === 0x03) {
      if (size !== 20) throw cut();
      unit = real(view, from + 8);
      const user = unit / real(view, from);
      leave("user unit", user.toPrecision(6));
    } else if (type === ENDLIB) ended = true;
    else if (settings[type]) leave(settings[type], type + " " + words(bytes, from, to));
    at = to;
  }
  if (!(unit > 0 && unit < 1)) throw cut();
  cells.delete(context);
  return { bytes, view, unit, factor: 1, cells: sorted(cells), left };
}

// Each cell after those that it holds
function sorted(cells: Map<string, Cell>) {
  const done = new Map<string, Cell>(), open = new Map<string, number>();
  const visit = (cell: Cell, depth: number) => {
    if (done.has(cell.name)) return;
    if (open.has(cell.name)) throw new Unsupported("The layout has a cell that is placed inside itself.");
    if (depth > deepest) throw new Error("The cells of this layout are nested too deep to read.");
    open.set(cell.name, depth);
    for (const name of cell.places.keys()) if (cells.has(name)) visit(cells.get(name)!, depth + 1);
    done.set(cell.name, cell);
  };
  for (const cell of cells.values()) visit(cell, 0);
  return done;
}

// The smallest whole numbers p and q with a / b = p / q, so that both files can count in the same unit
export function sameGrid(a: Layout, b: Layout) {
  const ratio = a.unit / b.unit;
  for (let q = 1; q <= 1000; q++) {
    const p = Math.round(ratio * q);
    if (!p || p > 1e5 || Math.abs(p / q / ratio - 1) > 1e-9) continue;
    [a.factor, b.factor] = [p, q];
    return b.unit / q;
  }
  throw new Unsupported("The database units of the two layouts have no common grid, so places cannot be compared.");
}

export function elementAt({ bytes, view, factor }: Layout, at: number): Element {
  const kind = kinds[bytes[at + 2]];
  const found: Element = { kind, layer: "", name: "", points: [], width: 0, ends: [0, 0], round: false, mirror: false, angle: 0, scale: 1, columns: 1, rows: 1, style: "" };
  let layer = 0, datatype = 0, type = 0;
  for (at += view.getUint16(at); bytes[at + 2] !== ENDEL; at += view.getUint16(at)) {
    const record = bytes[at + 2], from = at + 4, to = at + view.getUint16(at);
    if (record === XY) for (let i = from; i < to; i += 4) found.points.push(view.getInt32(i) * factor);
    else if (record === LAYER) layer = view.getUint16(from);
    else if (typed.has(record)) datatype = view.getUint16(from);
    else if (record === SNAME || record === STRING) found.name = words(bytes, from, to);
    else if (record === WIDTH) found.width = view.getInt32(from) * factor;
    else if (record === PATHTYPE) type = view.getUint16(from);
    else if (record === BGNEXTN) found.ends[0] = view.getInt32(from) * factor;
    else if (record === ENDEXTN) found.ends[1] = view.getInt32(from) * factor;
    else if (record === COLROW) [found.columns, found.rows] = [view.getInt16(from), view.getInt16(from + 2)];
    else if (record === MAG) found.scale = +real(view, from).toPrecision(9);
    else if (record === ANGLE) found.angle = +(((real(view, from) % 360) + 360) % 360).toFixed(6) % 360;
    else if (record === STRANS) {
      const bits = view.getUint16(from);
      found.mirror = bits >= 0x8000;
      if (bits & 6) found.style += " absolute " + (bits & 6);
    } else if (record === PRESENTATION) {
      const bits = view.getUint16(from) & 63; // the font, then top, middle or bottom, then left, center or right
      if (bits) found.style = bits + found.style;
    }
  }
  if (kind !== "cell") found.layer = layer + "/" + datatype;
  if (kind === "path") {
    if (type !== 4) found.ends = type === 2 ? [Math.abs(found.width) / 2, Math.abs(found.width) / 2] : [0, 0];
    found.round = type === 1;
  }
  return found;
}

// An array of cells as its single placements, one at a time because a small file can hold millions.
export function* placesOf<T extends Element>(one: T): Generator<T> {
  const { columns, rows, points: [x, y, ax, ay, bx, by] } = one;
  if (columns * rows === 1) yield { ...one, points: [x, y] };
  else for (let i = 0; i < columns * rows; i++) {
    const c = (i % columns) / columns, r = Math.floor(i / columns) / rows;
    yield { ...one, columns: 1, rows: 1, points: [Math.round(x + (ax - x) * c + (bx - x) * r), Math.round(y + (ay - y) * c + (by - y) * r)] };
  }
}
