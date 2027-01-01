import { compact } from "../../approx/precision.ts";
import type { Parsed } from "../../approx/diff.ts";
import { repair } from "../faces.ts";
import { maxTriangles } from "../limits.ts";
import { Damaged, Unsupported } from "../unsupported.ts";

type Property = { name: string; type: string; count?: string }; // a list has the type of its length too
type Element = { name: string; count: number; properties: Property[] };

const sizes: Record<string, number> = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, double: 8 };
const kinds: Record<string, string> = { int8: "char", uint8: "uchar", int16: "short", uint16: "ushort", int32: "int", uint32: "uint", float32: "float", float64: "double" };
const damaged = () => new Damaged("This PLY file is cut off or damaged. Download or export it again.");

function header(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, 65536));
  // Rhino can end the lines with \r alone. A \n after the last one is then the first byte of the data.
  const end = (/^ply\r(?!\n)/.test(text) ? /\rend_header[ \t]*\r/ : /\nend_header[ \t]*\r?\n/).exec(text);
  if (!/^ply\s/.test(text) || !end) throw new Damaged("This is not a PLY file, or it is damaged. Download or export it again.");
  const elements: Element[] = [];
  let format = "";
  for (const line of text.slice(0, end.index).split(/\r\n?|\n/).slice(1)) {
    const [word, ...rest] = line.trim().split(/\s+/), kind = (name: string) => {
      const known = kinds[name] ?? name;
      if (!sizes[known]) throw damaged();
      return known;
    };
    if (word === "format") format = rest[0];
    else if (word === "element") elements.push({ name: rest[0], count: Number(rest[1]), properties: [] });
    else if (word === "property" && elements.length)
      elements.at(-1)!.properties.push(rest[0] === "list" ? { name: rest[3], type: kind(rest[2]), count: kind(rest[1]) } : { name: rest[1], type: kind(rest[0]) });
  }
  if (!elements.every(({ count }) => Number.isSafeInteger(count) && count >= 0)) throw damaged();
  return { format, elements, start: end.index + end[0].length };
}

// Gives the numbers of the file one after the other, in the order of the header. `row` ends each item: in a text file it
// has a line of its own.
function numbers(bytes: Uint8Array, format: string, start: number): { next: (type: string) => number; row: () => void; done: () => boolean } {
  if (format === "ascii") {
    const lines = new TextDecoder("latin1").decode(bytes.subarray(start)).matchAll(/[^\r\n]*\S[^\r\n]*/g);
    let words: string[] = [], at = 0;
    return {
      next() {
        if (!at) words = lines.next().value?.[0].trim().split(/\s+/) ?? [];
        const value = Number(words[at++]);
        if (!Number.isFinite(value)) throw damaged();
        return value;
      },
      row() {
        if (at !== words.length) throw damaged();
        at = 0;
      },
      done: () => !!lines.next().done,
    };
  }
  const little = format === "binary_little_endian", view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!little && format !== "binary_big_endian") throw damaged();
  const read: Record<string, (at: number) => number> = {
    char: (at) => view.getInt8(at), uchar: (at) => view.getUint8(at), short: (at) => view.getInt16(at, little), ushort: (at) => view.getUint16(at, little),
    int: (at) => view.getInt32(at, little), uint: (at) => view.getUint32(at, little), float: (at) => view.getFloat32(at, little), double: (at) => view.getFloat64(at, little),
  };
  let at = start;
  return {
    next(type) {
      if (at + sizes[type] > bytes.length) throw damaged();
      const value = read[type](at);
      at += sizes[type];
      return value;
    },
    row() {},
    done: () => at === bytes.length,
  };
}

// The triangles of a PLY file, as one part. It has no unit and no names.
export function ply(bytes: Uint8Array, scale: number): Parsed {
  const { format, elements, start } = header(bytes), { next, row, done } = numbers(bytes, format, start);
  const of = (name: string) => elements.find((e) => e.name === name);
  const list = of("face")?.properties.find(({ name, count }) => count && /^vertex_ind(?:ex|ices)$/.test(name));
  if (of("tristrips")?.count) throw new Unsupported("Export the PLY with triangles. Its strips cannot be read.");
  if (!of("face")?.count || !list) throw new Unsupported("This PLY file holds only points. Export the surface as a mesh.");
  if (!["x", "y", "z"].every((axis) => of("vertex")?.properties.some(({ name, count }) => name === axis && !count))) throw damaged();
  let corners = new Float64Array(), uses = new Uint32Array(), colored = false;
  const positions: number[] = [];
  for (const { name, count, properties } of elements) {
    if (name === "vertex") corners = new Float64Array(3 * Math.min(count, bytes.length)), uses = new Uint32Array(corners.length / 3);
    colored ||= properties.some((p) => /^(?:red|green|blue|diffuse_red|texcoord|texture_[uv]|[uvst])$/.test(p.name));
    for (let i = 0; i < count; i++, row()) for (const p of properties) {
      const length = p.count ? next(p.count) : 1, axis = name === "vertex" && !p.count ? "xyz".indexOf(p.name) : -1;
      if (length < 0) throw damaged();
      const face: number[] = [];
      for (let k = 0; k < length; k++) {
        const value = next(p.type);
        if (axis >= 0) {
          if (!Number.isFinite(value)) throw damaged();
          corners[3 * i + axis] = value * scale;
        } else if (p === list) face.push(value);
      }
      if (face.length < 3) continue;
      if (!face.every((v) => Number.isInteger(v) && v >= 0 && 3 * v < corners.length)) throw damaged();
      for (const v of face) uses[v]++;
      const fan = new Float64Array(9 * (face.length - 2));
      for (let k = 0; k + 2 < face.length; k++)
        [face[0], face[k + 1], face[k + 2]].forEach((v, c) => fan.set(corners.subarray(3 * v, 3 * v + 3), 9 * k + 3 * c));
      if (face.length > 3) repair(fan);
      for (const value of fan) positions.push(value);
      if (positions.length > 9 * maxTriangles) throw new Error("Choose a smaller PLY.");
    }
  }
  if (!done()) throw damaged();
  // The middle of a round face can be there once for each of its triangles. Corners at zero that more faces share were lost.
  for (let i = 0, run = 0, shared = 0; i < uses.length; i++) {
    if (corners[3 * i] || corners[3 * i + 1] || corners[3 * i + 2]) run = shared = 0;
    else if (run++, (shared += uses[i]) > 3 * run && run >= 6) throw damaged();
  }
  const index = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  return {
    parts: [{ name: "Mesh", node: "Mesh", unnamed: true, path: ["Mesh"], positions: compact(Float64Array.from(positions)), index }],
    unread: colored ? { what: "Colors and textures", text: null } : undefined,
  };
}
