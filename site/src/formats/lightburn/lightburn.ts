// Read a LightBurn project, .lbrn2 or the older .lbrn. There is no public specification of the format, so what is
// not certain is refused or reported, never guessed.
import type { Drawing, Point } from "../entities.ts";
import { sheetPlace, type Sheet } from "../sheet.ts";
import { strokeDrawing } from "../strokeDrawing.ts";
import { at, identity, moved, rectStroke, roundStroke, times, type Matrix, type Segment, type Stroke } from "../strokes.ts";
import { numbersOf } from "../svgPath.ts";
import { Unsupported } from "../unsupported.ts";
import { readXml, type Tag } from "../xml.ts";

const damaged = () => new Error("Invalid LightBurn project. A shape cannot be read. Save the project again.");
const unsure = (what: string) => new Unsupported(`The project has ${what}, which cannot be read exactly. Convert it to a path in LightBurn, or export an SVG or DXF.`);
const child = (tag: Tag, name: string) => tag.children.find((one) => one.name === name);

type Vertex = { at: Point; out?: Point; into?: Point };
type Line = { curved: boolean; from: number; to: number };
const numeral = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;

function value(text: string | undefined) {
  const list = numbersOf(text ?? "", "number");
  if (list.length !== 1) throw damaged();
  return list[0];
}

// c0 is the handle that leaves the point and c1 the one that arrives. A point without one has c0x1 or nothing.
function handle(x: string | undefined, y: string | undefined): Point | undefined {
  if (x === undefined ? y === undefined : y === undefined && value(x) === 1) return undefined;
  if (x === undefined || y === undefined) return [NaN, NaN];
  return [value(x), value(y)];
}
const vertex = (x: string | undefined, y: string | undefined, c: Record<string, string>): Vertex =>
  ({ at: [value(x), value(y)], out: handle(c.c0x, c.c0y), into: handle(c.c1x, c.c1y) });

function verticesOf(text: string) {
  const one = new RegExp(`\\s*V\\s*(${numeral})\\s+(${numeral})((?:\\s*c[01][xy]${numeral})*)\\s*S?`, "y"), list: Vertex[] = [];
  const end = text.trimEnd().length;
  while (one.lastIndex < end) {
    const found = one.exec(text);
    if (!found) throw damaged();
    list.push(vertex(found[1], found[2], Object.fromEntries([...found[3].matchAll(new RegExp(`(c[01][xy])(${numeral})`, "g"))].map(([, key, v]) => [key, v]))));
  }
  return list;
}
function linesOf(text: string, count: number): Line[] {
  const whole = /^\s*Line(Closed|Open)\s*$/.exec(text)?.[1];
  if (whole) return Array.from({ length: whole === "Closed" ? count : count - 1 }, (_, i) => ({ curved: false, from: i, to: (i + 1) % count }));
  const one = /\s*([LB])\s*(\d+)\s+(\d+)/y, list: Line[] = [], end = text.trimEnd().length;
  while (one.lastIndex < end) {
    const found = one.exec(text);
    if (!found) throw damaged();
    list.push({ curved: found[1] === "B", from: +found[2], to: +found[3] });
  }
  return list;
}

// Follow the lines from point to point, whatever their order in the file.
function follow(vertices: Vertex[], lines: Line[]): Stroke[] {
  const leaving = new Map<number, Line[]>(), arriving = new Set(lines.map(({ to }) => to)), used = new Set<Line>(), strokes: Stroke[] = [];
  for (const line of [...lines].reverse()) if (!leaving.get(line.from)?.push(line)) leaving.set(line.from, [line]);
  const first = lines.filter(({ from }) => !arriving.has(from));
  for (const start of [...first, ...lines]) {
    if (used.has(start)) continue;
    const segments: Segment[] = [], from = vertices[start.from]?.at;
    let line: Line | undefined = start, last = start.from;
    while (line) {
      used.add(line);
      const [a, b] = [vertices[line.from], vertices[line.to]];
      if (!a || !b) throw damaged();
      const curve: [Point, Point] | undefined = line.curved ? [a.out ?? a.at, b.into ?? b.at] : undefined;
      if (curve?.flat().some(Number.isNaN)) throw unsure("a curve");
      segments.push({ to: b.at, curve });
      last = line.to;
      if (last === start.from) break;
      const next: Line[] = leaving.get(last) ?? [];
      while (next.length && used.has(next.at(-1)!)) next.pop();
      line = next.pop();
    }
    strokes.push({ from, segments, closed: last === start.from });
  }
  return strokes;
}

export function lightburnReader(text: string) {
  const root = readXml(text, "LightBurnProject", "This file is not a LightBurn project. Give it its right extension, or save it again.");
  const names = new Map<number, string>(), settings: string[] = [];
  const written = (tag: Tag): string => `${tag.name} ${Object.entries(tag.a).sort().join(" ")} ${tag.children.map(written).sort().join(" ")}`;
  for (const tag of root.children) {
    if (!/^CutSetting(?:_|$)/.test(tag.name)) continue;
    const index = value(child(tag, "index")?.a.Value), name = child(tag, "name")?.a.Value?.trim();
    if (name) names.set(index, name);
    settings.push(written(tag));
  }
  const layerOf = (tag: Tag) => {
    const index = value(tag.a.CutIndex ?? "0"), name = names.get(index);
    const color = index === 30 ? "T1" : index === 31 ? "T2" : "C" + String(index).padStart(2, "0");
    return name && name !== color ? `${color} (${name})` : color;
  };

  return (sheet?: Sheet, placeless = false): Drawing => {
    const drawing = strokeDrawing(placeless);
    const points = new Map<string, Vertex[]>(), prims = new Map<string, string>();
    let n = 0;
    // Equal outlines are stored once and found again by their number.
    function shared<T>(known: Map<string, T>, id: string | undefined, own: T | undefined) {
      if (own !== undefined && id !== undefined) known.set(id, own);
      const found = own ?? (id === undefined ? undefined : known.get(id));
      if (found === undefined) throw damaged();
      return found;
    }
    // The outlines of a text are not drawn, but a later shape can have the same one.
    function remember(tag: Tag) {
      const [list, prim] = ["VertList", "PrimList"].map((name) => child(tag, name)?.text);
      if (list !== undefined) shared(points, tag.a.VertID, verticesOf(list));
      if (prim !== undefined) shared(prims, tag.a.PrimID, prim);
      tag.children.forEach(remember);
    }
    function pathOf(tag: Tag): Stroke[] {
      const old = tag.children.filter(({ name }) => name === "V");
      if (old.length) {
        // The older format writes 1 and 0 for no handle, which can also be a real one.
        const vertices = old.map(({ a }) => vertex(a.vx, a.vy, a));
        const lines = tag.children.filter(({ name }) => name === "P").map(({ a }): Line => {
          if (a.T !== "L" && a.T !== "B") throw damaged();
          return { curved: a.T === "B", from: value(a.p0), to: value(a.p1) };
        });
        const dubious = (p: Point | undefined) => !!p && p[0] === 1 && p[1] === 0;
        if (lines.some(({ curved, from, to }) => curved && (dubious(vertices[from]?.out) || dubious(vertices[to]?.into)))) throw unsure("a curve");
        return follow(vertices, lines);
      }
      const [list, prim] = ["VertList", "PrimList"].map((name) => child(tag, name)?.text);
      const vertices = shared(points, tag.a.VertID, list === undefined ? undefined : verticesOf(list));
      return follow(vertices, linesOf(shared(prims, tag.a.PrimID, prim), vertices.length));
    }
    function draw(tag: Tag, outer: Matrix) {
      const { a } = tag, type = a.Type, place = child(tag, "XForm");
      const own = place ? numbersOf(place.text, "transform") : identity;
      if (own.length !== 6) throw damaged();
      const matrix = times(outer, own), id = "#" + ++n, known = ["XForm", "Children", "V", "P", "VertList", "PrimList", "BackupPath", "Data"];
      const more = tag.children.filter(({ name }) => !known.includes(name)).length;
      if (more) drawing.skip("other shape setting", more);
      if (type === "Group") {
        for (const inner of child(tag, "Children")?.children ?? []) if (inner.name === "Shape") draw(inner, matrix);
        return;
      }
      const layer = layerOf(tag);
      const put = (strokes: Stroke[]) => drawing.add(type.toLowerCase(), id, layer, strokes.map((stroke) => moved(stroke, matrix)));
      if (type === "Rect") {
        const [w, h, corner] = [value(a.W), value(a.H), value(a.Cr ?? "0")];
        if (w < 0 || h < 0) throw damaged();
        if (corner < 0 || corner > Math.min(w, h) / 2 + 1e-6) throw unsure("a rectangle with an unusual corner radius");
        const r = Math.min(corner, w / 2, h / 2);
        return put([rectStroke(-w / 2, -h / 2, w, h, r, r)]);
      }
      if (type === "Ellipse") {
        const [rx, ry] = [value(a.Rx), value(a.Ry)];
        if (rx < 0 || ry < 0) throw damaged();
        return put([roundStroke([0, 0], rx, ry)]);
      }
      if (type === "Path") return put(pathOf(tag));
      // How LightBurn places these is not certain, so they are compared as they are written.
      const noun = ({ Text: "text", Bitmap: "image", Polygon: "polygon" } as Record<string, string>)[type];
      if (!noun) throw unsure("a shape of an unknown type");
      const said = ["Str", "Font", "H", "LS", "LnS", "Ah", "Av", "Weld", "Bold", "Italic", "W", "N", "Rx", "Ry"].map((key) => a[key] ?? "");
      tag.children.filter(({ name }) => name === "BackupPath").forEach(remember);
      const data = a.Data ?? child(tag, "Data")?.text ?? "";
      drawing.leave(noun, layer, [...said, data].join("\n"), ([[0, 0], [1, 0], [0, 1]] as Point[]).map((p) => at(matrix, p)));
    }
    for (const tag of root.children) if (tag.name === "Shape") draw(tag, sheet ? sheetPlace(sheet).matrix : identity);
    return {
      ...drawing.done("LightBurn outlines in millimeters, at the places that the project has for them. Shapes match by geometry, then by position. The preview uses a fixed stroke width."),
      settings: settings.sort().join("\n"),
      origin: [root.a.MirrorX, root.a.MirrorY].join(),
    };
  };
}
