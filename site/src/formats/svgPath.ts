// Read the path data, transforms and lengths of an SVG.
import { maxPoints } from "./drawing.ts";
import type { Point } from "./entities.ts";
import { arcSegment, identity, times, type Matrix, type Segment, type Stroke } from "./strokes.ts";
import { Unsupported } from "./unsupported.ts";

const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const damaged = (what: string) => new Error(`Invalid SVG. A ${what} cannot be read. Export the drawing again.`);
const radians = Math.PI / 180;

function finite(text: string, what: string) {
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > 1e9) throw damaged(what);
  return value;
}

export function numbersOf(text: string, what: string): number[] {
  // The group in (?=…) keeps each number whole. Read as 1 and .5 as well, each 1.5 would double the time.
  if (!new RegExp(`^\\s*(?:(?=(${number}))\\1(?:\\s*,\\s*|\\s+|(?=[-+.])|\\s*$))*$`).test(text)) throw damaged(what);
  return (text.match(new RegExp(number, "g")) ?? []).map((one) => finite(one, what));
}

const inPixels: Record<string, number> = { "": 1, px: 1, in: 96, mm: 96 / 25.4, cm: 96 / 2.54, q: 96 / 101.6, pt: 96 / 72, pc: 16 };
export const isReal = (text = "") => /(?:in|mm|cm|q|pt|pc)\s*$/i.test(text);
export const isShare = (text = "") => /^\s*auto\s*$|%\s*$/.test(text);

// A length in the units of the drawing, where whole is what 100% stands for
export function lengthOf(text: string | undefined, whole: number, otherwise = 0) {
  if (text === undefined || /^\s*auto\s*$/.test(text)) return otherwise;
  const [, value, unit] = new RegExp(`^\\s*(${number})\\s*([a-zA-Z%]*)\\s*$`).exec(text) ?? [];
  if (value === undefined) throw damaged("length");
  if (unit === "%") return (finite(value, "length") / 100) * whole;
  const scale = inPixels[unit.toLowerCase()];
  if (!scale) throw new Unsupported("The SVG has lengths that depend on a font or a window. Save it with lengths in mm, in or px.");
  return finite(value, "length") * scale;
}

const turned = (angle: number): Matrix => [Math.cos(angle * radians), Math.sin(angle * radians), -Math.sin(angle * radians), Math.cos(angle * radians), 0, 0];
const transforms: Record<string, [counts: number[], make: (v: number[]) => Matrix]> = {
  matrix: [[6], (v) => v],
  translate: [[1, 2], ([x, y = 0]) => [1, 0, 0, 1, x, y]],
  scale: [[1, 2], ([x, y = x]) => [x, 0, 0, y, 0, 0]],
  rotate: [[1, 3], ([angle, x = 0, y = 0]) => [[1, 0, 0, 1, x, y], turned(angle), [1, 0, 0, 1, -x, -y]].reduce(times)],
  skewX: [[1], ([angle]) => [1, 0, Math.tan(angle * radians), 1, 0, 0]],
  skewY: [[1], ([angle]) => [1, Math.tan(angle * radians), 0, 1, 0, 0]],
};
export function transformOf(text = ""): Matrix {
  let matrix = identity;
  const rest = text.replace(/\s*(\w+)\s*\(([^()]*)\)\s*,?\s*/gy, (_, name: string, values: string) => {
    const list = numbersOf(values, "transform"), known = Object.hasOwn(transforms, name) ? transforms[name] : undefined;
    if (!known?.[0].includes(list.length)) throw damaged("transform");
    matrix = times(matrix, known[1](list));
    return "";
  });
  if (rest.trim() && rest.trim() !== "none") throw damaged("transform");
  return matrix;
}

// From the end points of an arc to its center, as the SVG specification does it
function arcTo([x, y]: Point, [rx, ry, turn, large, sweep]: number[], to: Point): Segment {
  [rx, ry] = [Math.abs(rx), Math.abs(ry)];
  if (!rx || !ry) return { to };
  const [cos, sin] = [Math.cos(turn * radians), Math.sin(turn * radians)];
  const [dx, dy] = [(x - to[0]) / 2, (y - to[1]) / 2];
  const [p, q] = [(cos * dx + sin * dy) / rx, (cos * dy - sin * dx) / ry];
  const short = p * p + q * q;
  if (!short) return { to };
  // Radii that are too small grow until they reach. Half a turn is often a little off by rounding.
  const half = short > 1 - 1e-7, grow = half ? Math.sqrt(short) : 1;
  [rx, ry] = [rx * grow, ry * grow];
  const off = half ? 0 : Math.sqrt(1 / short - 1) * (large === sweep ? -1 : 1);
  const [cx, cy] = [off * q, -off * p];
  const center: Point = [(x + to[0]) / 2 + cos * rx * cx - sin * ry * cy, (y + to[1]) / 2 + sin * rx * cx + cos * ry * cy];
  const [from, until] = [[p / grow - cx, q / grow - cy], [-p / grow - cx, -q / grow - cy]].map(([a, b]) => Math.atan2(b, a) / radians);
  let angle = (until - from) % 360;
  if (sweep && angle < 0) angle += 360;
  if (!sweep && angle > 0) angle -= 360;
  return arcSegment(center, [rx * cos, rx * sin], [-ry * sin, ry * cos], from, angle, to);
}

const sizes: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
export function strokesOf(data: string): Stroke[] {
  const strokes: Stroke[] = [], what = "path",
    value = new RegExp(`[\\s,]*(${number})`, "y"), flag = /[\s,]*([01])/y, letter = /[\s,]*([a-zA-Z])/y, end = /[\s,]*$/y;
  let place = 0, n = 0;
  const next = (pattern: RegExp) => {
    pattern.lastIndex = place;
    const found = pattern.exec(data);
    if (found) place = pattern.lastIndex;
    return found?.[1];
  };
  const need = (pattern: RegExp) => {
    const found = next(pattern);
    if (found === undefined) throw damaged(what);
    return finite(found, what);
  };
  const ended = () => ((end.lastIndex = place), end.test(data));
  let stroke: Stroke | undefined, at: Point = [0, 0], start: Point = at, command = "", handle: Point | undefined, before = "";
  while (!ended()) {
    const written = next(letter);
    if (written) command = written;
    else if (!command || /z/i.test(command)) throw damaged(what);
    else if (command === "M") command = "L";
    else if (command === "m") command = "l";
    const kind = command.toUpperCase(), size = sizes[kind];
    if (size === undefined || (kind !== "M" && !before)) throw damaged(what);
    const v = Array.from({ length: size }, (_, i) => need(kind === "A" && (i === 3 || i === 4) ? flag : value));
    if (++n > maxPoints) throw new Error("Drawing is too complex. It has too many line segments or points to compare. Simplify it and export again.");
    const [x, y] = command === kind ? [0, 0] : at;
    const point = (i: number): Point => [v[i] + x, v[i + 1] + y];
    if (kind === "Z") {
      if (stroke) stroke.closed = true;
      stroke = undefined;
      at = start;
    } else if (kind === "M") {
      at = start = point(0);
      strokes.push((stroke = { from: at, segments: [], closed: false }));
    } else {
      if (!stroke) strokes.push((stroke = { from: at, segments: [], closed: false }));
      // The handle of a smooth curve mirrors the one before it, if that was a curve of the same degree.
      const smooth = (kinds: RegExp): Point => (handle && kinds.test(before) ? [2 * at[0] - handle[0], 2 * at[1] - handle[1]] : at);
      const to: Point = kind === "H" ? [v[0] + x, at[1]] : kind === "V" ? [at[0], v[0] + y] : point(size - 2);
      let curve: [Point, Point] | undefined;
      if (kind === "C" || kind === "S") {
        curve = kind === "C" ? [point(0), point(2)] : [smooth(/[CS]/), point(0)];
        handle = curve[1];
      } else if (kind === "Q" || kind === "T") {
        const tip = (handle = kind === "Q" ? point(0) : smooth(/[QT]/));
        curve = [at, to].map((p) => [0, 1].map((k) => (p[k] + 2 * tip[k]) / 3)) as [Point, Point];
      }
      stroke.segments.push(kind === "A" ? arcTo(at, v, to) : { to, curve });
      at = to;
    }
    before = kind;
  }
  return strokes;
}
