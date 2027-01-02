// Place the geometry of DXF blocks. A block can hold other blocks.
import type { Point } from "./entities.ts";
import type { Long } from "./remarks.ts";

// An entity as the file has it: its values by code, and its text when it is compared as written.
// It can be placed thousands of times, so what does not depend on the place is found out once.
export type Raw = { type: string; data: Map<number, string[]>; written: string[]; text?: Long; flat?: boolean; height?: number; label?: string; line?: number };
export type Block = { data: Raw["data"]; entities: Raw[]; line?: number; cut?: boolean }; // cut when it has too many to keep
const deepest = 20; // blocks inside each other
export const blockName = (data: Raw["data"]) => (data.get(2)?.[0] ?? "").toUpperCase();

type Matrix = [number, number, number, number, number, number]; // x' = a x + c y + e, y' = b x + d y + f
export type Place = {
  matrix: Matrix;
  scale: number; // of lengths, or 0 where it depends on the direction and a circle becomes an ellipse
  mirrored: boolean;
  layer: string;
  name: string;
  handle: string;
  cell: string; // the place in the grid of the outermost block
  inner: string; // the handles of the blocks inside that one
  within?: { key: string; spot: string }[]; // their names in capitals, and how each lies in the one around it
  z?: number; // its height in mm
  up?: number; // and the scale of the heights in it, below 0 on the back
  loose?: boolean; // its scale or angle was rounded, so what it holds can be elsewhere
};

const times = ([a, b, c, d, e, f]: Matrix, [u, v, w, x, y, z]: Matrix): Matrix => [
  a * u + c * v, b * u + d * v, a * w + c * x, b * w + d * x, a * y + c * z + e, b * y + d * z + f,
];
const tidy = (v: number) => (Math.abs(v) < 1e-9 ? 0 : +v.toPrecision(12));
export const placed = ({ matrix: [a, b, c, d, e, f] }: Place, [x, y]: Point): Point =>
  [tidy(a * x + c * y + e), tidy(b * x + d * y + f)];
export const turned = ({ matrix: [a, b, c, d] }: Place, [x, y]: Point): Point => [tidy(a * x + c * y), tidy(b * x + d * y)];

// The place of an entity that is drawn on the back of the sheet, where x runs the other way.
export function behind(at?: Place): Place {
  const front = at ?? { matrix: [1, 0, 0, 1, 0, 0] as Matrix, scale: 1, mirrored: false, layer: "0", name: "", handle: "", cell: "", inner: "" };
  return { ...front, matrix: times(front.matrix, [-1, 0, 0, 1, 0, 0]), mirrored: !front.mirrored };
}

// A place, on a sheet that lies somewhere else
export function through(sheet: Place, place: Place): Place {
  return { ...place, matrix: times(sheet.matrix, place.matrix), mirrored: place.mirrored !== sheet.mirrored };
}

const flags = (data: Raw["data"]) => Number(data.get(70)?.[0] ?? 0);
// Bit 4 is a spline: its points are drawn, and the frame that it follows (16) is not.
export const isDrawn = (corner: Raw["data"], { data }: Raw) => !(flags(data) & 4 && flags(corner) & 16);

// A POLYLINE with the VERTEX entities that follow it, as the LWPOLYLINE that says the same.
export function polyline({ data, written, line }: Raw, corners: Raw["data"][]): Raw {
  const kind = flags(data);
  const all = new Map(data);
  for (const code of [10, 20, 42]) all.set(code, corners.map((c) => c.get(code)?.[0] ?? (code === 42 ? "0" : "")));
  for (const code of [30, 40, 41, 70]) all.set(code, [data, ...corners].flatMap((c) => c.get(code) ?? []));
  all.set(90, [String(corners.length)]);
  const wide = [40, 41].some((code) => all.get(code)!.some((v) => Number(v) !== 0));
  // Bit 1 closes a polyline, and bit 128 is about its dashes. 16, 32 and 64 are meshes. The corners say that they come
  // from a fitted curve (2), from a spline or from a polyline with heights (8), which are checked like all others.
  const point = kind & 4 ? 8 : 0, more = (kind & 2 ? 3 : 0) | (kind & 8 ? 32 : 0);
  const plain = !wide && !(kind & 112) && corners.every((c) => (flags(c) & ~more) === point);
  return { type: plain ? "LWPOLYLINE" : "POLYLINE", data: all, written, line, label: "POLYLINE" };
}

// A 3DFACE, as the closed LWPOLYLINE around it. A triangle has its last corner twice, or leaves it out.
export function face({ data, written, line }: Raw): Raw {
  const nth = (i: number) => (i === 3 && ![13, 23, 33].some((code) => data.has(code)) ? 2 : i);
  const all = new Map([...data].filter(([code]) => code < 10 || code === 60 || code === 67));
  for (const code of [10, 20, 30]) all.set(code, [0, 1, 2, 3].map((i) => data.get(code + nth(i))?.[0] ?? (code === 30 ? "0" : "")));
  all.set(90, ["4"]).set(70, ["1"]).set(71, data.get(70) ?? ["0"]); // 71 has a bit for each edge that is hidden
  return { type: "LWPOLYLINE", data: all, written, line, label: "3DFACE" };
}

export const tooMany = "Choose a drawing with at most 50,000 entities and 325,000 polyline corners in its blocks.";
// How many shapes one INSERT places, and how many steps that takes.
export function counter(blocks: Map<string, Block>, copies: (raw: Raw) => number) {
  type Count = { shapes: number; steps: number; height: number };
  const known = new Map<string, Count | undefined>();
  return function count(raw: Raw, left: (type: string) => boolean, depth = 1): Count {
    const name = blockName(raw.data),
      block = blocks.get(name);
    if (!block) throw new Error("The drawing places a DXF block that it does not define.");
    if (block.cut) throw new Error(tooMany);
    if (known.has(name) && !known.get(name)) throw new Error("A DXF block contains itself.");
    let all = known.get(name);
    if (depth + (all?.height ?? 0) > deepest) throw new Error("Choose a drawing with at most 20 blocks inside each other.");
    if (!all) {
      known.set(name, undefined);
      all = { shapes: 0, steps: 1, height: 0 };
      for (const entity of block.entities) {
        const more = entity.type === "INSERT" ? count(entity, left, depth + 1) : { shapes: left(entity.type) ? 0 : 1, steps: 1, height: -1 };
        all.shapes += more.shapes;
        all.steps += more.steps;
        all.height = Math.max(all.height, more.height + 1);
      }
      known.set(name, all);
    }
    const n = copies(raw);
    return { shapes: n * all.shapes, steps: n * all.steps, height: all.height };
  };
}

export type Insert = {
  at: Point; // the insertion point
  base: Point; // the point of the block that lands on it
  scale: Point;
  angle: number;
  columns: number;
  rows: number;
  gap: Point;
  layer: string;
  name: string;
  handle: string;
};

// Where one INSERT puts its block, once for each cell of its grid.
export function places(insert: Insert, outer?: Place): Place[] {
  const { at, base, scale: [sx, sy], angle, columns, rows, gap, layer } = insert;
  const cos = Math.cos((angle * Math.PI) / 180),
    sin = Math.sin((angle * Math.PI) / 180);
  const out: Place[] = [];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const [x, y] = [column * gap[0], row * gap[1]]; // the grid is turned with the block, not scaled
      let matrix: Matrix = [cos * sx, sin * sx, -sin * sy, cos * sy, at[0] + cos * x - sin * y, at[1] + sin * x + cos * y];
      matrix = times(matrix, [1, 0, 0, 1, -base[0], -base[1]]);
      const spot = outer && [layer, ...matrix.map((v) => +v.toFixed(6) + 0)].join();
      if (outer) matrix = times(outer.matrix, matrix);
      const [a, b, c, d] = matrix,
        size = Math.hypot(a, b);
      const even = Math.abs(size - Math.hypot(c, d)) <= 1e-9 * size && Math.abs(a * c + b * d) <= 1e-9 * size * size;
      const cell = columns * rows > 1 ? " (" + (column + 1) + ", " + (row + 1) + ")" : "";
      out.push({
        matrix,
        scale: even ? size : 0,
        mirrored: a * d - b * c < 0,
        layer,
        name: (outer?.name ?? "") + insert.name + " " + insert.handle + cell + ", ",
        handle: (outer?.handle ?? "") + insert.handle + cell + "/",
        cell: outer ? outer.cell : cell,
        inner: outer ? outer.inner + insert.handle + cell + "/" : "",
        within: outer && [...(outer.within ?? []), { key: insert.name.toUpperCase(), spot: spot! }],
      });
    }
  return out;
}
