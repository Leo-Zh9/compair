// The apertures that a Gerber file draws with, as pieces of geometry: equal ones are equal, whatever the file calls them.
import { bounds, tolerance, type Point } from "./entities.ts";
import { at, type Matrix } from "./strokes.ts";
import { Unsupported } from "./unsupported.ts";

// What a circle covers when it moves over a convex piece: a round for one point, an oval for two. Radius 0 is a polygon.
export type Piece = { points: Point[]; radius: number; clear?: true };
export type Tool = { pieces: Piece[]; text: string; size: number; round?: number }; // and the diameter of a round one

const degrees = Math.PI / 180;
const mm = (v: number) => String(+v.toFixed(4) || 0);
const near = (a: number, b: number, within = tolerance) => Math.abs(a - b) <= within;
const samePoint = (a: Point, b: Point, within?: number) => near(a[0], b[0], within) && near(a[1], b[1], within);

export const disc = (diameter: number, center: Point = [0, 0]): Piece => ({ points: [center], radius: diameter / 2 });
export const box = (w: number, h: number, [x, y]: Point = [0, 0]): Piece =>
  ({ points: [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]], radius: 0 });
export function oval(w: number, h: number): Piece {
  const [x, y] = [Math.max(0, w - h) / 2, Math.max(0, h - w) / 2];
  return near(w, h) ? disc(w) : { points: [[-x, -y], [x, y]], radius: Math.min(w, h) / 2 };
}
export const regular = (corners: number, diameter: number, turned = 0, [x, y]: Point = [0, 0]): Piece => ({
  points: Array.from({ length: corners }, (_, i): Point => {
    const angle = (turned + (360 * i) / corners) * degrees;
    return [x + (diameter / 2) * Math.cos(angle), y + (diameter / 2) * Math.sin(angle)];
  }),
  radius: 0,
});

// Mirrored, turned or scaled, but never skewed
export const placed = (pieces: Piece[], [a, b, c, d]: Matrix): Piece[] =>
  a === 1 && !b && !c && d === 1 ? pieces
    : pieces.map((piece) => ({ ...piece, points: piece.points.map((p) => at([a, b, c, d, 0, 0], p)), radius: piece.radius * Math.hypot(a, b) }));

// The corners around points, counterclockwise
export function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: Point[]) => {
    const line: Point[] = [];
    for (const p of list) {
      for (let n = line.length; n > 1; n = line.length) {
        const [o, a] = [line[n - 2], line[n - 1]];
        if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) > 1e-12) break;
        line.pop();
      }
      line.push(p);
    }
    return line.slice(0, -1);
  };
  const around = [...half(sorted), ...half(sorted.reverse())];
  return around.length ? around : sorted.slice(0, 1);
}
const circle = (corners: number) => Array.from({ length: corners }, (_, i): Point => [Math.cos((360 * i * degrees) / corners), Math.sin((360 * i * degrees) / corners)]);
const [fine, coarse] = [circle(32), circle(16)]; // for a pad, and for the ends of a track
export const cover = (pieces: Piece[], places: Point[] = [[0, 0]]) =>
  hull(pieces.filter(({ clear }) => !clear).flatMap(({ points, radius }) => points.flatMap(([x, y]) => places.flatMap(([u, v]) =>
    (radius ? (places.length > 1 ? coarse : fine).map(([p, q]): Point => [u + x + radius * p, v + y + radius * q]) : [[u + x, v + y] as Point])))));

const area = (points: Point[]) => points.reduce((sum, [x, y], i) => { const [u, v] = points[(i + 1) % points.length]; return sum + x * v - u * y; }, 0);
function samePiece(a: Piece, b: Piece, within?: number) {
  const n = a.points.length;
  if (n !== b.points.length || a.clear !== b.clear || !near(a.radius, b.radius, within)) return false;
  const other = area(a.points) * area(b.points) < 0 ? [...b.points].reverse() : b.points;
  return other.some((_, k) => a.points.every((p, i) => samePoint(p, other[(i + k) % n], within)));
}
// The order of the pieces matters only where one of them takes away.
export function samePieces(a: Piece[], b: Piece[], within?: number) {
  if (a.length !== b.length) return false;
  if ([...a, ...b].some(({ clear }) => clear)) return a.every((piece, i) => samePiece(piece, b[i], within));
  const left = [...b];
  return a.every((piece) => {
    const i = left.findIndex((other) => samePiece(piece, other, within));
    return i >= 0 && left.splice(i, 1);
  });
}

function wordsOf(pieces: Piece[]) {
  const [low, high] = bounds(pieces.filter(({ clear }) => !clear)
    .flatMap(({ points, radius }) => points.flatMap(([x, y]): Point[] => [[x - radius, y - radius], [x + radius, y + radius]])));
  const [w, h] = [high[0] - low[0], high[1] - low[1]], size = `${mm(w)} × ${mm(h)} mm`;
  const centered = near(low[0], -high[0]) && near(low[1], -high[1]);
  const is = (piece: Piece) => pieces.length === 1 && samePiece(pieces[0], piece);
  const text = () => {
    if (is(disc(w))) return `round ${mm(w)} mm`;
    if (is(box(w, h))) return "rectangle " + size;
    if (is(oval(w, h))) return "oval " + size;
    // A rounded rectangle is made of a circle in each corner and what is between them.
    const rounds = pieces.filter((one) => one.points.length === 1), radius = rounds[0]?.radius ?? 0, reach: Point = [w / 2 - radius, h / 2 - radius];
    if (centered && !pieces.some(({ clear }) => clear) && rounds.length === 4 && [[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([x, y]) =>
      rounds.some((one) => near(one.radius, radius) && samePoint(one.points[0], [x * reach[0], y * reach[1]]))))
      return `rounded rectangle ${size}, corners ${mm(radius)} mm`;
    return "custom shape " + size;
  };
  return { text: text(), size: Math.max(w, h), ...(is(disc(w)) && { round: w }) };
}

// One tool for equal pieces, in both files. Another shape with the same words gets a number.
export function toolbox() {
  const known = new Map<Piece[], Tool>(), tools: Tool[] = [];
  return (pieces: Piece[]): Tool => {
    const found = known.get(pieces) ?? tools.find((tool) => samePieces(tool.pieces, pieces));
    if (found) {
      known.set(pieces, found);
      return found;
    }
    const words = wordsOf(pieces), twins = tools.filter(({ text }) => text.replace(/, form \d+$/, "") === words.text).length;
    const tool = { pieces, ...words, text: words.text + (twins ? ", form " + (twins + 1) : "") };
    tools.push(tool);
    known.set(pieces, tool);
    return tool;
  };
}

// ---------------------------------------------------------------- macros

const invalid = () => new Error("Invalid Gerber file. An aperture cannot be read. Export it again.");

// + - x / and brackets, with $1 for a value of the aperture. A value that is not given is 0.
function calculate(text: string, values: number[]) {
  const words = text.match(/\$\d+|\d+\.?\d*|\.\d+|[-+xX/()]/g) ?? [];
  if (!words.length || words.join("") !== text) throw invalid();
  let i = 0;
  const one = (): number => {
    const word = words[i++];
    if (word === "-") return -one();
    if (word === "+") return one();
    if (word === "(") {
      const value = sum();
      if (words[i++] !== ")") throw invalid();
      return value;
    }
    if (word?.[0] === "$") return values[+word.slice(1)] ?? 0;
    if (!/^[\d.]/.test(word ?? "")) throw invalid();
    return Number(word);
  };
  const product = () => {
    let value = one();
    while (/^[xX/]$/.test(words[i] ?? "")) value = words[i++] === "/" ? value / one() : value * one();
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (/^[-+]$/.test(words[i] ?? "")) value = words[i++] === "-" ? value - product() : value + product();
    return value;
  };
  const value = sum();
  if (i < words.length || !Number.isFinite(value)) throw invalid();
  return value;
}

export function macro(lines: string[], given: number[], scale: number): Piece[] {
  const values = [0, ...given], pieces: Piece[] = [];
  for (const line of lines) {
    const set = /^\$(\d+)=(.*)$/.exec(line);
    if (set) {
      values[+set[1]] = calculate(set[2], values);
      continue;
    }
    if (/^0/.test(line) || !line) continue; // a comment
    const [code, ...v] = line.split(",").map((part) => calculate(part, values));
    const turned = (angle = 0): Matrix => {
      const [cos, sin] = [Math.cos(angle * degrees), Math.sin(angle * degrees)].map((n) => scale * (Math.abs(n) < 1e-12 ? 0 : n));
      return [cos, sin, -sin, cos, 0, 0];
    };
    const add = (shapes: Piece[], angle?: number, on = 1) => {
      if (shapes.some(({ points }) => points.flat().some((n) => !Number.isFinite(n)))) throw invalid();
      pieces.push(...placed(shapes, turned(angle)).map((piece) => (on && !piece.clear ? piece : { ...piece, clear: true as const })));
    };
    const least = (n: number) => { if (v.length < n) throw invalid(); };
    if (code === 1) {
      least(4);
      add([disc(v[1], [v[2], v[3]])], v[4], v[0]);
    } else if (code === 20 || code === 2) {
      least(6);
      const [on, width, x, y, u, w, angle] = v, long = Math.hypot(u - x, w - y) || 1, [p, q] = [(-(w - y) * width) / 2 / long, ((u - x) * width) / 2 / long];
      add([{ points: [[x + p, y + q], [x - p, y - q], [u - p, w - q], [u + p, w + q]], radius: 0 }], angle, on);
    } else if (code === 21 || code === 22) {
      least(5);
      const [on, w, h, x, y, angle] = v;
      add([box(w, h, code === 21 ? [x, y] : [x + w / 2, y + h / 2])], angle, on);
    } else if (code === 4) {
      const n = v[1];
      if (!Number.isInteger(n) || n < 2) throw invalid();
      least(2 * n + 4);
      add([{ points: Array.from({ length: n }, (_, i): Point => [v[2 * i + 2], v[2 * i + 3]]), radius: 0 }], v[2 * n + 4], v[0]);
    } else if (code === 5) {
      least(5);
      if (!Number.isInteger(v[1]) || v[1] < 3 || v[1] > 12) throw invalid();
      add([regular(v[1], v[4], 0, [v[2], v[3]])], v[5], v[0]);
    } else if (code === 7) {
      least(5);
      const [x, y, outer, inner, gap, angle] = v, away = (piece: Piece): Piece => ({ ...piece, clear: true });
      add([disc(outer, [x, y]), away(disc(inner, [x, y])), away(box(outer, gap, [x, y])), away(box(gap, outer, [x, y]))], angle);
    } else throw new Unsupported("The Gerber file has an aperture that is not supported.");
  }
  return pieces;
}
