// Collect what a Gerber or drill file draws in the drawing that a DXF is read into.
import type { ParsedPart } from "../../approx/diff.ts";
import { cover, samePieces, type Piece, type Tool } from "../apertures.ts";
import { maxPoints, strokePart } from "../drawing.ts";
import { describe, pairEqual, Pairs, tolerance, type Drawing, type Entity, type Point, type Shape } from "../entities.ts";
import { maxShapes } from "../limits.ts";
import { shapeOf, tidy, type Stroke } from "../strokes.ts";
import { ext } from "../settings.ts";
import type { Remark } from "../../types.ts";
import { Unsupported } from "../unsupported.ts";

const reach = 1; // mm that a small pad, hole or track can move and still be the same one

// Flat and convex areas, each as the fan of triangles around its first corner. See fans() in lines.ts.
function fanPart(areas: Point[][], name: string): ParsedPart {
  const positions: number[] = [], index: number[] = [];
  for (const area of areas) {
    const first = positions.length / 3;
    for (const [x, y] of area) positions.push(x, y, 0);
    for (let i = 2; i < area.length; i++) index.push(first, first + i - 1, first + i);
  }
  return { name, path: [], positions: new Float32Array(positions), index: new Uint32Array(index) } as unknown as ParsedPart;
}

export type Look = { pieces: Piece[]; erased?: boolean };
export function boardDrawing(toolOf: (pieces: Piece[]) => Tool, noun: string) {
  const items: Drawing["items"] = new Map(), seen = new Map<string, number>();
  let points = 0;
  const put = (kind: string, shape: Shape, areas: Point[][], outline: Point[], course: () => Point[], pieces?: Piece[], erased = false, pin?: string) => {
    if (items.size >= maxShapes) throw new Error(`Choose a ${noun} with at most 15,000 shapes.`);
    const number = (seen.get(kind) ?? 0) + 1, handle = pin && !items.has(pin) ? pin : `${kind} ${number}`, name = pin ? "pad " + pin : handle;
    seen.set(kind, number);
    points += areas.reduce((sum, area) => sum + area.length, 0) || outline.length;
    if (points > maxPoints) throw new Error(`The ${noun} is too complex. It has too many points to compare.`);
    const layer = erased ? "erased" : "", part = areas.length ? fanPart(areas, name) : strokePart(outline, 0.15, name);
    items.set(handle, { name, level: "entity", fields: describe(layer, shape), parts: [part], handle, layer, shape, course, pieces, named: handle === pin });
  };
  const closed = (list: Point[]) => [...list, list[0]];
  return {
    pad(kind: "pad" | "hole", center: Point, { pieces, erased }: Look, pin?: string) {
      const tool = toolOf(pieces), around = cover(pieces, [center]);
      if (around.length < 3) return; // an aperture without a size draws nothing
      const field = kind === "hole" ? ["diameter (mm)", String(+tool.round!.toFixed(4))] : ["shape", tool.text];
      const spot = center.map((v) => +v.toFixed(6) || 0) as Point;
      put(kind, { kind: "PAD", points: [spot], tool: { field: field[0], text: field[1], size: Math.max(reach, tool.size) } },
        erased ? [] : [around], closed(around), () => [spot], pieces, erased, pin);
    },
    track(kind: "track" | "slot", stroke: Stroke, { pieces, erased }: Look) {
      const tool = toolOf(pieces), line = tidy(stroke), dot = line?.segments.length === 1 && !line.segments[0].arc && apart(line.from, line.segments[0].to) <= tolerance;
      if (!line || dot) return this.pad(kind === "slot" ? "hole" : "pad", stroke.from, { pieces, erased });
      if (!tool.size) return;
      const { shape, path, course } = shapeOf(line, maxPoints);
      const field = tool.round === undefined ? ["drawn with", tool.text] : ["width (mm)", String(+tool.round.toFixed(4))];
      const areas = path.slice(1).map((to, i) => cover(pieces, [path[i], to]));
      put(kind, { ...shape, tool: { field: field[0], text: field[1], size: reach } }, erased ? [] : areas, path, course, pieces, erased);
    },
    area(stroke: Stroke, erased?: boolean) {
      const line = tidy(stroke);
      if (!line) return;
      const { shape, path, course } = shapeOf(line, maxPoints);
      put("area", shape, [], path, course, undefined, erased);
    },
    done(note: string, board: Drawing["board"]): Drawing {
      return { items, left: new Map(), skipped: new Map(), order: [...items.values()], definitions: new Map(), digits: new Map(), scale: 1, notes: [note], board };
    },
  };
}

// The last digit of numbers in mm or inches, in mm. Programs leave zeros out, so "0.5" is not taken as rounded to 0.1.
export const lastDigit = (scale: number, decimals: number) => scale / 10 ** Math.max(decimals, scale === 1 ? 3 : 4);

const apart = ([x, y]: Point, [u, v]: Point) => Math.max(Math.abs(x - u), Math.abs(y - v));
// How far two outlines are apart that run the same way. Points on top of each other can fall together in one of them.
function between(a: Point[], b: Point[], within: number) {
  let most = 0, [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    const far = i < a.length && j < b.length ? apart(a[i], b[j]) : Infinity;
    if (far <= within) [most, i, j] = [Math.max(most, far), i + 1, j + 1];
    else if (i && i < a.length && apart(a[i], a[i - 1]) <= 3 * within) i++;
    else if (j && j < b.length && apart(b[j], b[j - 1]) <= 3 * within) j++;
    else return Infinity;
  }
  return most;
}

// How far the ends of two arcs around one center are apart
function bent(a: Shape, b: Shape) {
  const [start, span] = (["start", "span"] as const).map((key) => Math.abs(((((a[key] ?? 0) - (b[key] ?? 0)) % 360) + 540) % 360 - 180));
  return (Math.max(start, span) * Math.PI * (a.radius ?? 0)) / 180;
}

// The old drawing with the numbers of the new one where only the last digit of a file differs
export function closer(old: Drawing, now: Drawing, moved: boolean) {
  const like = (["step", "toolStep"] as const).every((key) => Math.abs(old.board![key] - now.board![key]) < 1e-9);
  if (like && !moved) return { drawing: old, count: 0, most: 0 };
  const error = (key: "step" | "toolStep") => (like ? 0 : (old.board![key] + now.board![key]) / 2) + 2e-6;
  const [within, size] = [error("step"), error("toolStep") / 2]; // the pieces of a tool are measured from its middle
  const cell = Math.max(0.05, 4 * within), at = (v: number) => Math.floor(v / cell + 0.37), places = new Map<string, Set<Entity>>();
  const key = (e: Entity, [x, y]: number[]) => [e.shape.kind, e.layer, x, y].join();
  const ends = ({ kind, points }: Shape) => (kind === "LINE" ? [points, [points[1], points[0]]] : [points]);
  for (const b of now.items.values())
    for (const [[x, y]] of ends(b.shape)) {
      const id = key(b, [at(x), at(y)]);
      if (!places.get(id)?.add(b)) places.set(id, new Set([b]));
    }
  let count = 0, most = 0;
  const used = new Set<Entity>();
  const items = new Map([...old.items].map(([handle, a]): [string, Entity] => {
    const [[x, y]] = a.shape.points, cells = new Set([-within, within].flatMap((p) => [-within, within].map((q) => key(a, [at(x + p), at(y + q)]))));
    const value = (one?: number) => one ?? 0;
    let best: Entity | undefined, least = Infinity;
    for (const b of [...cells].flatMap((id) => [...(places.get(id) ?? [])])) {
      if (used.has(b) || !!a.pieces !== !!b.pieces || Math.abs(value(a.shape.radius) - value(b.shape.radius)) > 2 * within) continue;
      if ([a, b].some(({ shape }) => shape.curve || shape.bends?.some(({ sweep }) => sweep))) continue;
      const turned = bent(a.shape, b.shape);
      const near = Math.min(...ends(b.shape).map((points) => between(a.shape.points, points, within))), far = Math.max(near, turned);
      if (near > within || turned > 4 * within || far >= least) continue;
      if (!a.pieces || samePieces(a.pieces, b.pieces!, size)) [best, least] = [b, far];
    }
    if (!best) return [handle, a];
    used.add(best);
    if (least > tolerance || a.shape.tool?.text !== best.shape.tool?.text) count++;
    most = Math.max(most, least);
    return [handle, { ...a, shape: best.shape, fields: best.fields, course: best.course }];
  }));
  return { drawing: { ...old, items, order: [...items.values()] }, count, most };
}

// Where a file erases, the order counts: what is drawn later is not erased.
function sameOrder(a: Drawing, b: Drawing) {
  const [old, now] = [a, b].map(({ items }) => {
    const steps = new Map<Entity, number>();
    let step = 0, last = "";
    for (const item of items.values()) {
      if (item.layer !== last) [step, last] = [step + 1, item.layer];
      steps.set(item, step);
    }
    return steps;
  });
  const pairs = new Pairs();
  pairEqual([...old.keys()], [...now.keys()], pairs);
  let step = 0, before = 0, most = 0; // the last step in the new file of what the old one draws before this step, and until now
  for (const [x, y] of [...pairs].sort(([p], [q]) => old.get(p)! - old.get(q)!)) {
    if (old.get(x)! !== step) [step, before] = [old.get(x)!, most];
    if (now.get(y)! < before) return false;
    most = Math.max(most, now.get(y)!);
  }
  return true;
}

// What a person has to know before they trust the comparison of two layers
export function boardRemarks(a: Drawing, b: Drawing, names: string[]): Remark[] {
  const found: Remark[] = [], types = names.map(ext), own = types.every((type) => !/^(gbr|ger|drl|xln)$/.test(type));
  if (a.board!.about && b.board!.about ? a.board!.about !== b.board!.about : own && types[0] !== types[1])
    found.push({ kind: "check_files", differs: true, text: "The files are for different layers of a board. Check that you chose the same layer twice." });
  if ([a, b].some(({ items }) => [...items.values()].some(({ layer }) => layer)) && !sameOrder(a, b))
    found.push({ kind: "check_files", differs: true, text: "The files draw and erase in another order, so the layers can differ where shapes overlap." });
  return found;
}
