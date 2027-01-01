// The lines of a layout, as it looks with every cell in its places. They are in micrometers.
import { segmentsOf, strokes } from "../kicadStrokes.ts";
import type { Point } from "../entities.ts";
import { elementAt, placesOf, type Cell, type Element, type Layout } from "./gds.ts";
import { tops, type compareLayouts, type Pair } from "./gdsChanges.ts";
import { boxOf, outlines, shapeBox, union, type Box } from "./gdsShapes.ts";
import { maxTriangles } from "../limits.ts";
import type { Document, Joined, RecordItem } from "../records.ts";
import { count } from "../remarks.ts";

type Move = [a: number, b: number, c: number, d: number, x: number, y: number];
type Lines = Map<string, Point[][]>; // for each layer
type Size = { box: Box; own: number; all: number }; // the lines of a cell, and with those of the cells in it
type Sheet = { layout: Layout; sizes: Map<string, Size>; starts: Map<string, Point> }; // the starts are those of the cells in no other

const visits = 300_000; // placements that are followed to find those of some cells
const corner = 4; // lines around a cell

const onto = ([a, b, c, d, x, y]: Move, px: number, py: number): Point => [a * px + c * py + x, b * px + d * py + y];
function within([a, b, c, d, x, y]: Move, { angle, mirror, scale, points }: Element): Move {
  const quarter = angle % 90 ? undefined : angle / 90, turn = (angle * Math.PI) / 180;
  const cos = scale * (quarter === undefined ? Math.cos(turn) : [1, 0, -1, 0][quarter]), sin = scale * (quarter === undefined ? Math.sin(turn) : [0, 1, 0, -1][quarter]), flip = mirror ? -1 : 1;
  const [p, q, r, s] = [cos, sin, -sin * flip, cos * flip];
  return [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s, ...onto([a, b, c, d, x, y], points[0], points[1])];
}
const boxPoints = ([l, b, r, t]: Box) => [l, b, r, b, r, t, l, t];
const empty = ([l, , r]: Box) => l > r;
const segments = ({ kind, points, width }: Element) => (kind === "text" ? 2 : kind === "path" ? (points.length / 2 - 1) * (width ? 4 : 1) : points.length / 2);

function measure(layout: Layout) {
  const sizes = new Map<string, Size>();
  for (const cell of layout.cells.values()) {
    const boxes: Box[] = [];
    let [own, inner] = [0, 0];
    for (const at of cell.elements) {
      const one = elementAt(layout, at);
      if (one.kind !== "cell") {
        own += segments(one);
        boxes.push(one.kind === "text" ? boxOf(one.points) : shapeBox(one));
      } else {
        const size = sizes.get(one.name);
        if (!size || empty(size.box)) continue;
        inner += size.all * one.columns * one.rows;
        const [x, y, ax, ay, bx, by] = one.points, corners = one.columns * one.rows > 1 ? cornersOf(one, [ax - x, ay - y], [bx - x, by - y]) : [[x, y]];
        for (const points of corners) {
          const move = within([1, 0, 0, 1, 0, 0], { ...one, points }), p = boxPoints(size.box);
          boxes.push(boxOf([0, 2, 4, 6].flatMap((i) => onto(move, p[i], p[i + 1]))));
        }
      }
      if (boxes.length > 1000) boxes.splice(0, Infinity, union(boxes));
    }
    sizes.set(cell.name, { box: union(boxes), own, all: own + inner });
  }
  return sizes;
}
function cornersOf({ points: [x, y], columns, rows }: Element, across: number[], up: number[]) {
  const [c, r] = [(columns - 1) / columns, (rows - 1) / rows];
  return [[0, 0], [c, 0], [0, r], [c, r]].map(([p, q]) => [x + across[0] * p + up[0] * q, y + across[1] * p + up[1] * q]);
}

function pen(unit: number, dot: number) { // the size of the cross for a text
  function draw(one: Element, move: Move, into: Lines) {
    const at = (points: number[], i: number): Point => {
      const [x, y] = onto(move, points[i], points[i + 1]);
      return [x * unit, -y * unit]; // strokes() has y downward, as a board
    };
    const line = (points: number[], closed: boolean) => {
      const all = Array.from({ length: points.length / 2 }, (_, i) => at(points, 2 * i));
      return closed ? [...all, all[0]] : all;
    };
    const { kind, points, width, layer } = one, [x, y] = at(points, 0);
    const lines = kind === "text" ? [[[x - dot, y], [x + dot, y]], [[x, y - dot], [x, y + dot]]] as Point[][]
      : kind === "path" && width ? outlines(one).map((ring) => line(ring, true)) : [line(points, kind !== "path")];
    if (!into.has(layer)) into.set(layer, []);
    for (const one of lines) if (one.length > 1) into.get(layer)!.push(one);
  }
  const around = (box: Box, move: Move, into: Lines) =>
    empty(box) || draw({ kind: "box", layer: "", points: boxPoints(box) } as Element, move, into);

  // A cell with what it holds, down to a depth. Below that there are only outlines.
  function cell({ layout, sizes }: Sheet, name: string, move: Move, depth: number, into: Lines, skip?: Map<string, Set<number>>) {
    const found = layout.cells.get(name), hidden = skip?.get(name);
    if (!found) return;
    if (depth < 0) return around(sizes.get(name)!.box, move, into);
    for (const at of found.elements) {
      if (hidden?.has(at)) continue;
      const one = elementAt(layout, at);
      if (one.kind !== "cell") draw(one, move, into);
      else if (sizes.get(one.name)?.all) for (const place of placesOf(one)) cell({ layout, sizes } as Sheet, one.name, within(move, place), depth - 1, into, skip);
    }
  }
  return { draw, cell };
}

// How deep the cells can be drawn with at most so many lines. Infinity is all, and -1 only the outline of the whole.
function depthFor({ layout, sizes, starts }: Sheet, most: number) {
  const known = new Map<string, number>();
  const lines = (name: string, depth: number): number => {
    const size = sizes.get(name);
    if (!size) return 0;
    if (depth < 0) return corner;
    const key = depth + " " + name;
    if (!known.has(key)) known.set(key, [...layout.cells.get(name)!.places].reduce((sum, [child, n]) => sum + n * lines(child, depth - 1), size.own));
    return known.get(key)!;
  };
  const total = (depth: number) => [...starts.keys()].reduce((sum, name) => sum + lines(name, depth), 0);
  if ([...starts.keys()].reduce((sum, name) => sum + (sizes.get(name)?.all ?? 0), 0) <= most) return Infinity;
  let depth = -1;
  while (depth < 50 && total(depth + 1) <= most) depth++;
  return depth;
}

// Where some cells are placed on the whole, at most so many places each
function placements({ layout, starts }: Sheet, wanted: Set<string>, most: number) {
  const holds = new Set<string>(), found = new Map<string, Move[]>();
  for (const cell of layout.cells.values()) if (wanted.has(cell.name) || [...cell.places.keys()].some((name) => holds.has(name))) holds.add(cell.name);
  const on = new Map<string, number[]>(); // the placements that lead to one of them
  const ways = (cell: Cell) => {
    if (!on.has(cell.name)) on.set(cell.name, cell.elements.filter((at) => holds.has(elementName(layout, at))));
    return on.get(cell.name)!;
  };
  let left = visits;
  const visit = (name: string, move: Move) => {
    if (!holds.has(name) || left-- < 0) return;
    if (wanted.has(name)) {
      if (!found.has(name)) found.set(name, []);
      if (found.get(name)!.length < most) found.get(name)!.push(move);
    }
    for (const at of ways(layout.cells.get(name)!)) {
      const one = elementAt(layout, at);
      for (const place of placesOf(one)) {
        if (left < 0) return;
        visit(one.name, within(move, place));
      }
    }
  };
  for (const [name, [x, y]] of starts) visit(name, [1, 0, 0, 1, x, y]);
  return found;
}
const elementName = (layout: Layout, at: number) => {
  const one = elementAt(layout, at);
  return one.kind === "cell" ? one.name : "";
};

// Cells that no other one holds stand beside each other, when a file has several.
function arranged(pairs: Pair[], old: Layout, now: Layout) {
  const [was, is] = [tops(old), tops(now)], all = pairs.filter((pair) => was.has(pair.old?.name ?? "") || is.has(pair.now?.name ?? "")), several = Math.max(was.size, is.size) > 1;
  const sizes = [old, now].map((layout) => measure(layout)), starts = [new Map<string, Point>(), new Map<string, Point>()];
  const boxes = all.map((pair) => union([pair.old, pair.now].flatMap((cell, side) => (cell ? [sizes[side].get(cell.name)!.box] : []))));
  const width = 1.3 * Math.sqrt(boxes.reduce((sum, [l, b, r, t]) => sum + (l > r ? 0 : 1.2 * (r - l) * 1.2 * (t - b)), 0));
  let [x, y, high] = [0, 0, 0];
  all.forEach((pair, i) => {
    const [l, b, r, t] = boxes[i], place: Point = several && l <= r ? [Math.round(x - l), Math.round(y - b)] : [0, 0];
    if (pair.old) starts[0].set(pair.old.name, place);
    if (pair.now) starts[1].set(pair.now.name, place);
    if (l > r) return;
    x += 1.2 * (r - l);
    high = Math.max(high, 1.2 * (t - b));
    if (x > width) [x, y, high] = [0, y + high, 0];
  });
  return { several, sheets: [old, now].map((layout, side): Sheet => ({ layout, sizes: sizes[side], starts: new Map([...starts[side]].filter(([name]) => [was, is][side].has(name))) })) };
}

const maxRows = 4000, maxLayers = 900, small = 200; // lines of a placed cell that is drawn with what it holds

export function drawLayouts(old: Layout, now: Layout, { pairs, rows, changed, again, unit }: ReturnType<typeof compareLayouts>): [Document, Document] {
  const { several, sheets } = arranged(pairs, old, now), notes: string[] = [], most = maxTriangles / 12;
  const whole = union([...sheets[1].starts].map(([name, [x, y]]) => sheets[1].sizes.get(name)!.box.map((v, i) => v + (i % 2 ? y : x)) as Box));
  const { draw, cell } = pen(unit, Math.max(0.01, (Math.max(whole[2] - whole[0], whole[3] - whole[1]) * unit) / 400) || 1);

  // The changes come first, each at as many places of its cell as there is room for.
  const sizeOf = (one: Element, side: number) => (one.kind !== "cell" ? segments(one) : Math.min(corner, sheets[side].sizes.get(one.name)?.all ?? 0) && one.columns * one.rows * pictured(one, side));
  const pictured = (one: Element, side: number) => (sheets[side].sizes.get(one.name)!.all <= small ? sheets[side].sizes.get(one.name)!.all : corner);
  const listed = rows.slice(0, maxRows), places = sheets.map((sheet, side) => placements(sheet, new Set(listed.flatMap(({ cell }) => (side ? cell?.now : cell?.old)?.name ?? [])), 500));
  const sums = listed.map((row) => [row.old, row.now].map((list, side) => list.reduce((sum, one) => sum + sizeOf(one, side), 0)));
  const placed = (row: (typeof rows)[number], side: number) => places[side].get((side ? row.cell?.now : row.cell?.old)?.name ?? "") ?? [];
  const need = (n: number) => Math.max(...[0, 1].map((side) => listed.reduce((sum, row, i) => sum + sums[i][side] * Math.min(n, placed(row, side).length), 0)));
  const each = [500, 100, 20, 5].find((n) => need(n) <= most / 2) ?? 1;
  const base = new Map<string, RecordItem>(), head = new Map<string, RecordItem>(), joined: Joined[] = [], used = [0, 0];
  let undrawn = 0, fewer = false;
  listed.forEach((row, i) => {
    const id = "change " + i, name = row.name.slice(0, 300), { category, field, before, after, evidence, layer, entities } = row, path = layer ? ["Layer " + layer] : [];
    const parts = [row.old, row.now].map((list, side) => {
      const into: Lines = new Map(), moves = placed(row, side).slice(0, each);
      if (placed(row, side).length > each) fewer = true;
      if ((list.length && !moves.length) || used[side] + sums[i][side] * moves.length > most / 2) return undrawn++, [];
      used[side] += sums[i][side] * moves.length;
      for (const move of moves) for (const one of list)
        if (one.kind !== "cell") draw(one, move, into);
        else if (sheets[side].sizes.get(one.name)?.all) for (const place of placesOf(one)) cell(sheets[side], one.name, within(move, place), pictured(one, side) === corner ? -1 : Infinity, into);
      const part = strokes([...into.values()].flat(), name, path);
      return part.index.length ? [part] : [];
    });
    if (category !== "added") base.set(id, { name, level: "cell", fields: new Map([["", "old"]]), parts: parts[0] });
    if (category !== "removed") head.set(id, { name, level: "cell", fields: new Map([["", "new"]]), parts: parts[1] });
    joined.push({ name, category, field, before: shown(before), after: shown(after), evidence, ids: [id], entities: entities?.slice(0, 200) ?? [] });
  });
  if (rows.length > maxRows) {
    const id = "more", more = rows.slice(maxRows), name = `${count(more.length, "more change")} in ${count(new Set(more.map(({ cell }) => cell)).size, "cell")}`;
    for (const [side, items] of [base, head].entries()) items.set(id, { name, level: "cell", fields: new Map([["", String(side)]]), parts: [] });
    joined.push({ name, category: "property_changed", field: "not listed one by one", ids: [id], entities: [] });
  }

  // What did not change is one thing for each layer.
  const depth = depthFor(sheets[1], most - Math.max(...used)), still: Lines = new Map();
  const skip = new Map([...changed].map(([{ now }, all]) => [now!.name, all]));
  for (const [name, [x, y]] of sheets[1].starts) cell(sheets[1], name, [1, 0, 0, 1, x, y], depth, still, skip);
  [...still].sort(([p], [q]) => parseInt(p) - parseInt(q)).forEach(([layer, lines], i) => {
    if (!segmentsOf(lines)) return;
    const name = !layer ? "Outlines of cells" : i < maxLayers ? "Layer " + layer : "Other layers", part = strokes(lines, name, layer && i < maxLayers ? [name] : []), id = "still " + layer;
    for (const items of [base, head]) items.set(id, { name, level: "cell", fields: new Map(), parts: [part] });
  });

  notes.push("GDSII layout in micrometers. A cell that changed is listed once, however often it is placed. Texts are shown as small crosses.");
  if (several) notes.push("Cells that are not placed in another one stand beside each other.");
  if (depth !== Infinity) notes.push("The layout has too many lines to show. Cells inside other cells are shown as outlines from some depth on. All of it was compared.");
  if (fewer) notes.push(`Changes in a cell with many placements are shown at ${each === 1 ? "the first one" : "the first " + each}.`);
  if (undrawn) notes.push("Some changes have too many lines to show. They are in the list.");
  if ([old, now].some(({ cells }) => [...cells.values()].some(({ places }) => [...places.keys()].some((name) => !cells.has(name)))))
    notes.push("A cell is placed that is not in the file. Its places were compared, but it cannot be shown.");
  if (again) notes.push(`${count(again, "element")} ${again === 1 ? "is" : "are"} written in another way or repeated, and ${again === 1 ? "covers" : "cover"} the same area as before.`);
  return [{ items: base, notes: [] }, { items: head, notes, joined }];
}
const shown = (side: unknown) => (typeof side === "string" ? side.slice(0, 300) : undefined);
