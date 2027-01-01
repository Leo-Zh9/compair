// Find out that a drawing moved as a whole, was turned, or was mirrored, so that edits are measured apart from it.
import type { Place } from "./blocks.ts";
import type { Report } from "../types.ts";
import { bounds, marks, pairEqual, Pairs, type Drawing, type Entity, type Point } from "./entities.ts";

export type Sheet = { turn: 0 | 90 | 180 | 270; mirrored: boolean; move: Point };
const none: Point = [0, 0];

// Where the old sheet is in the new drawing. A mirrored one is flipped top to bottom first, and then turned.
export function sheetPlace({ turn, mirrored, move }: Sheet): Place {
  const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn / 90],
    flip = mirrored ? -1 : 1;
  return { matrix: [cos, sin, -sin * flip, cos * flip, ...move], scale: 1, mirrored, layer: "0", name: "", handle: "", cell: "", inner: "" };
}
const at = ({ matrix: [a, b, c, d, e, f] }: Place, [x, y]: Point): Point => [a * x + c * y + e, b * x + d * y + f];

// What an entity looks like wherever it is, and its lower left corner
const cell = (v: number, size: number) => Math.floor(v / size + 0.37); // the offset keeps round numbers off the edges
function look({ shape }: Entity, place: Place): [string, Point] {
  const [low, high] = bounds(marks(shape).map((p) => at(place, p))),
    [width, height] = [high[0] - low[0], high[1] - low[1]];
  // The points around that corner tell a shape from its mirror image.
  const { kind, points, start, radius = 0, span = 0 } = shape,
    list = (start === undefined ? points : marks(shape)).map((p) => at(place, p)).map(([x, y]) => [x - low[0], y - low[1]]);
  const mean = (value: (p: number[]) => number) => list.reduce((sum, p) => sum + value(p), 0) / list.length;
  const both = cell(mean(([x, y]) => x * y), 1e-3 * (1 + width + height));
  return [[kind, points.length, ...[width, height, radius, span, mean((p) => p[0]), mean((p) => p[1])].map((v) => cell(v, 1e-3)), both].join(), low];
}
const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

const simplest: Sheet[] = [false, true].flatMap((mirrored) => ([0, 90, 180, 270] as const).map((turn) => ({ turn, mirrored, move: none })));
const fewest = 10; // entities. In a smaller drawing they speak for themselves.
const most = 200_000; // votes. Of thousands of equal circles, some from all over the drawing vote for the others.

// Each pair of entities that look alike votes for the move between them. The best moves of all are tried.
function candidates(old: Entity[], now: Entity[]) {
  const found: { sheet: Sheet; votes: number }[] = [];
  const alike = new Map<string, Point[]>();
  for (const b of now) {
    const [key, low] = look(b, sheetPlace(simplest[0]));
    if (!alike.get(key)?.push(low)) alike.set(key, [low]);
  }
  for (const sheet of simplest) {
    const looks = old.map((a) => look(a, sheetPlace(sheet))).filter(([key]) => alike.has(key));
    const cells = new Map<string, { who: Set<number>; moves: Point[] }>();
    let [left, voted] = [most, 0];
    const equal = (i: number) => alike.get(looks[i][0])!.length, mixed = (i: number) => (i * 7919) % looks.length;
    const order = looks.map((_, i) => i).sort((i, k) => equal(i) - equal(k) || mixed(i) - mixed(k)); // the rare ones first
    for (const i of order) {
      const [key, low] = looks[i];
      if ((left -= equal(i)) < 0) break;
      voted++;
      for (const to of alike.get(key)!) {
        const move: Point = [to[0] - low[0], to[1] - low[1]],
          id = move.map((v) => cell(v, 0.01)).join();
        if (!cells.has(id)) cells.set(id, { who: new Set(), moves: [] });
        cells.get(id)!.who.add(i);
        cells.get(id)!.moves.push(move);
      }
    }
    const best = [...cells.values()].reduce((a, b) => (b.who.size > (a?.who.size ?? 0) ? b : a), undefined as { who: Set<number>; moves: Point[] } | undefined);
    if (best) found.push({ sheet: { ...sheet, move: [0, 1].map((k) => middle(best.moves.map((m) => m[k]))) as Point }, votes: (best.who.size * looks.length) / voted });
  }
  return found;
}

// The old entities that are in the new drawing as they are, and those of the new one
const equals = (a: Drawing, b: Drawing) => {
  const pairs = new Pairs();
  pairEqual([...a.items.values()], [...b.items.values()], pairs);
  return { old: new Set([...pairs].map(([old]) => old.handle)), now: new Set([...pairs].map(([, now]) => now.handle)) };
};
const extent = (list: Entity[]) => bounds(list.flatMap(({ shape }) => {
  const { points: [[x, y]], radius: r = 0, start } = shape;
  return r && start === undefined ? [[x - r, y - r], [x + r, y + r]] as Point[] : marks(shape); // a full circle has only its center
})).flat();
const closeTo = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 0.01);
const spots = (list: Entity[]) => new Set(list.flatMap(({ shape }) => shape.points.map((p) => p.map((v) => cell(v, 1e-3)).join())));

// The old drawing on the new sheet, when the sheet moved and nothing else can be meant. At least half of the drawing
// is found again there, and that includes everything at its edge. Holes that moved together in a plate, or with
// one end of a plate that became longer, are edits. So nothing may be where it was that the move does not explain,
// no entity and no corner of an edited one. The simplest move is taken, unless another explains clearly more, or all.
function onSheet(old: Drawing, now: Drawing, read: (sheet: Sheet) => Drawing) {
  const total = Math.max(old.items.size, now.items.size),
    stayed = equals(old, now).old;
  if (total < fewest || stayed.size >= 0.8 * total) return undefined;
  const list = candidates([...old.items.values()], [...now.items.values()]);
  const top = Math.max(0, ...list.map(({ votes }) => votes));
  const chosen = list.find(({ votes }) => votes >= (top === total ? top : 0.95 * top));
  if (!chosen || chosen.votes * 2 < total) return undefined;
  const { turn, mirrored, move } = chosen.sheet;
  if (!turn && !mirrored && Math.hypot(...move) < 0.01) return undefined;
  const drawing = read(chosen.sheet),
    agree = equals(drawing, now);
  if (agree.old.size < fewest || agree.old.size * 2 < total || [...stayed].some((handle) => !agree.old.has(handle))) return undefined;
  const split = (d: Drawing, found: Set<string>) => {
    const all = [...d.items.values()];
    return { all, found: all.filter((e) => found.has(e.handle)), rest: all.filter((e) => !found.has(e.handle)) };
  };
  const [before, laid, after] = [split(old, agree.old), split(drawing, agree.old), split(now, agree.now)];
  const edge = extent(after.all);
  // In a layer of a board a few parts at its edge can move as well, when nearly all the others agree.
  if (!(now.board && agree.old.size >= 0.9 * total) && ![laid.all, laid.found, after.found].every((part) => closeTo(extent(part), edge))) return undefined;
  const [was, moved] = [spots(before.rest), spots(laid.rest)];
  if ([...spots(after.rest)].some((spot) => was.has(spot) && !moved.has(spot))) return undefined;
  return { sheet: chosen.sheet, drawing, agree: agree.old.size };
}

type Read = { drawing: Drawing; again: (sheet?: Sheet, placeless?: boolean) => Drawing };
export type Found = Sheet & { by: Point; agree: number }; // how far its middle moved

// Both drawings on the sheet of the new one, and how the old one came there
export function laidOut(old: Read, now: Read): { a: Drawing; b: Drawing; found?: Found } {
  const [a, b] = [old.drawing, now.drawing];
  const found = onSheet(a, b, old.again);
  if (!found) return { a, b };
  const { sheet, drawing, agree } = found;
  const middleOf = (d: Drawing) => {
    const [left, bottom, right, top] = extent([...d.items.values()]);
    return [(left + right) / 2, (bottom + top) / 2];
  };
  const [from, to] = [a, drawing].map(middleOf);
  const how: Found = { ...sheet, by: [0, 1].map((k) => Math.round((to[k] - from[k]) * 1e6) / 1e6) as Point, agree };
  if (!sheet.turn && !sheet.mirrored) return { a: drawing, b, found: how };
  // Texts are written the right way round again, so only what they say is compared. The view shows both as they are.
  const bare = { ...drawing, left: old.again(sheet, true).left };
  for (const [key, item] of bare.items) {
    const original = a.items.get(key)!;
    item.parts = original.parts;
    item.stroke = original.stroke;
  }
  return { a: bare, b: { ...b, left: now.again(undefined, true).left }, found: how };
}

// Say it once for the whole drawing.
export function tellSheet({ report }: { report: Report }, { turn, mirrored, by, agree }: Found) {
  if (!mirrored) {
    report.registration = {
      translation_mm: [...by, 0], rotation_deg: turn > 180 ? 360 - turn : turn,
      agreeing_occurrences: agree, next_largest_group: 0, of_occurrences: agree, drawing: true,
    };
    return;
  }
  const shift = Math.round(Math.hypot(...by) * 1e3) / 1e3;
  const after = { 0: "top to bottom", 180: "left to right", 90: "across a diagonal", 270: "across a diagonal" }[turn] + (shift ? ` and moved ${shift} mm` : "") +
    (report.changes.length ? ". Old places below are mirrored too" : "");
  // It is not in the 3D view, which shows both drawings as they are.
  report.changes.unshift({ name: "Drawing", level: "assembly", category: "property_changed", field: "mirrored", before: "no", after, occ: { base: [], head: [] } });
  report.counts.property_changed = (report.counts.property_changed ?? 0) + 1;
}
