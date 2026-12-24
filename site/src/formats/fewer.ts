// A program that writes fewer decimals moves every corner a little. When that alone explains a difference, it is no edit.
import { pairEqual, Pairs, type Drawing, type Entity, type Point } from "./entities.ts";
import type { Placement } from "./placements.ts";

// How many decimals the numbers of a file have. Lengths share one number, and other values have their own by entity.
export type Digits = Map<string, number>;
export type Cut = [was: number, is: number];
export type Fewer = { digits: Digits; known: Set<number> }; // and the numbers that the shorter file has
export const valueOf = (type: string, code: number) =>
  code < 40 || (code === 40 && ["CIRCLE", "ARC", "TEXT", "MTEXT"].includes(type)) ? "length" : (type === "POLYLINE" || type === "VERTEX" ? "LWPOLYLINE" : type) + " " + code;
export function decimals(text: string) {
  const [, whole = "", power = "0"] = /^[^.eE]*(?:\.(\d*?)0*)?(?:[eE]([+-]?\d+))?$/.exec(text) ?? [];
  return Math.max(0, whole.length - Number(power));
}

// Round as an export does. A number in the middle goes either way, so take the one that the other file has.
export function shorter(text: string, digits: number, known: Set<number>) {
  const value = Number(text), step = 10 ** -digits, scaled = Math.abs(value) / step;
  if (!Number.isFinite(value) || decimals(text) <= digits) return text;
  const usual = value.toFixed(digits);
  if (known.has(+usual) || Math.abs(scaled - Math.floor(scaled) - 0.5) > 1e-6) return usual;
  const other = [Math.floor(scaled), Math.ceil(scaled)].map((n) => (Math.sign(value) * n * step).toFixed(digits)).find((text) => +text !== +usual);
  return other && known.has(+other) ? other : usual;
}

function numbersIn(text: string) {
  const lines = text.split(/\r?\n/), found = new Set<number>();
  for (let i = 0; i < lines.length; i += 2) if (Number(lines[i]) >= 10 && Number(lines[i]) < 60) found.add(Number(lines[i + 1]));
  return found;
}

const coarsest = 0.003; // mm, the step of three decimals of a millimeter or four of an inch
const furthest = 0.005; // mm. A rounded bulge, angle or scale can take a point much further, and then it is listed.
const limit = (most: number, { scale }: Drawing) => most * Math.min(1, scale); // a thousandth of that in micrometers
function shared(old: Drawing, now: Drawing): Digits {
  const digits: Digits = new Map();
  if (old.scale !== now.scale) return digits;
  const least = (value: string) => Math.min(...[old, now].map((file) => file.digits.get(value) ?? 0)), length = least("length");
  for (const [value, n] of old.digits) {
    if (!now.digits.has(value) || now.digits.get(value) === n) continue;
    // Nobody measures how far an arc in a filled area goes, so such a number has to be the same.
    if (/^(HATCH|LEADER|DIMENSION) /.test(value)) continue;
    // A few angles can all end early, so those of a file have no fewer decimals than its lengths.
    if (value === "length" ? old.scale / 10 ** length <= limit(coarsest, old) : Math.max(least(value), length) >= 3) digits.set(value, Math.max(least(value), length));
  }
  return digits;
}

// Whether the points moved like those of a sheet that was shifted, turned or stretched. Rounding moves each one its own way.
function together(points: Point[], moves: Point[]) {
  const middle = (list: Point[], k: number) => list.reduce((sum, p) => sum + p[k], 0) / list.length;
  const flat = (list: Point[]) => [0, 1].map((k) => { const m = middle(list, k); return list.map((p) => p[k] - m); });
  const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  let [x, y] = flat(points);
  const along = dot(x, x) && dot(x, y) / dot(x, x);
  y = y.map((v, i) => v - along * x[i]);
  let [all, left] = [0, 0];
  for (const move of flat(moves)) {
    const [p, q] = [x, y].map((axis) => (dot(axis, axis) > 1e-12 ? dot(move, axis) / dot(axis, axis) : 0));
    const rest = move.map((v, i) => v - p * x[i] - q * y[i]);
    all += dot(move, move);
    left += dot(rest, rest);
  }
  return left <= 0.1 * all;
}

const furthestMove = (from: Point[], to: Point[]) => from.reduce((most, p, i) => Math.max(most, Math.hypot(p[0] - to[i][0], p[1] - to[i][1])), 0);
const equal = (a: Drawing, b: Drawing) => {
  const pairs = new Pairs();
  pairEqual([...a.items.values()], [...b.items.values()], pairs);
  return { old: new Set([...pairs].map(([a]) => a.handle)), now: new Set([...pairs].map(([, b]) => b.handle)) };
};
const fewest = 8; // different numbers that rounding has to explain. Fewer can be an edit.

export type Rounded = { a: Drawing; b: Drawing; side: "old" | "new"; count: number; most: number };
type Read = { drawing: Drawing; text: string; again: (sheet: undefined, placeless: false, fewer: Fewer) => Drawing };

// Both drawings with the decimals that both files have, or nothing when that explains too little
export function sameDecimals(old: Read, now: Read): Rounded | undefined {
  const digits = shared(old.drawing, now.drawing);
  if (!digits.size) return undefined;
  const before = equal(old.drawing, now.drawing);
  if (before.old.size === old.drawing.items.size && before.now.size === now.drawing.items.size) return undefined;
  const key = digits.has("length") ? "length" : [...digits.keys()][0], side = now.drawing.digits.get(key)! < old.drawing.digits.get(key)! ? "new" : "old";
  const fewer = { digits, known: numbersIn((side === "new" ? now : old).text) };
  const [a, b] = [old, now].map((file) => file.again(undefined, false, fewer)), far = limit(furthest, old.drawing);
  for (const [short, long] of [[a, old.drawing], [b, now.drawing]]) {
    const link = (e: Entity, exact?: Entity) => {
      if (!exact) return;
      if (furthestMove(exact.course(), e.course()) > far) Object.assign(e, { shape: exact.shape, fields: exact.fields, course: exact.course, cuts: undefined });
      else e.exact = exact;
    };
    for (const e of short.items.values()) link(e, long.items.get(e.handle));
    short.order.forEach((one, i) => {
      const exact = long.order[i];
      if (!("members" in one) || !("members" in exact)) return;
      const place = ({ matrix: [a, b, c, d, e, f] }: Placement) => (long.definitions.get(one.key) ?? []).flatMap((part) => part.course().map(([x, y]): Point => [a * x + c * y + e, b * x + d * y + f]));
      if (furthestMove(place(exact), place(one)) > far) Object.assign(one, { matrix: exact.matrix, at: exact.at, scale: exact.scale, angle: exact.angle, grid: exact.grid });
      else one.exact = exact;
    });
    for (const [name, list] of short.definitions) list.forEach((e, i) => link(e, long.definitions.get(name)?.[i]));
  }
  const after = equal(a, b), explained = new Set<number>(), apart = new Set<number>(), points = new Map<string, [Point, Point]>();
  let most = 0;
  for (const [short, found, was] of [[a, after.old, before.old], [b, after.now, before.now]] as const)
    for (const e of short.items.values()) {
      if (!e.exact || !found.has(e.handle) || was.has(e.handle)) continue;
      for (const [was, is] of e.cuts ?? []) {
        if (Math.abs(was - is) < 1e-6) continue; // noise in the last digits is no sign of it
        explained.add(was);
        apart.add(Math.round((was - is) * 1e8));
      }
      const [from, to] = [e.exact.course(), e.course()];
      most = Math.max(most, furthestMove(from, to));
      from.forEach((p, k) => points.set(p.join(), [p, [p[0] - to[k][0], p[1] - to[k][1]]]));
    }
  if (explained.size < fewest) return undefined;
  const count = [...after.old].filter((handle) => !before.old.has(handle)).length;
  if (!count) return undefined;
  // A new file with fewer decimals has lost what it does not show. With more decimals, the difference can be a small
  // edit, so most of the drawing has to need them, and each number in its own way.
  const moves = [...points.values()].filter(([, move]) => Math.hypot(...move) > 1e-9);
  if (side === "old" && (apart.size < fewest || 2 * count < old.drawing.items.size)) return undefined;
  if (moves.length > 3 && together(moves.map(([p]) => p), moves.map(([, move]) => move))) return undefined;
  return { a, b, side, count, most };
}
