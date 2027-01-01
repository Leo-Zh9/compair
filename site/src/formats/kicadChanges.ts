// What the comparisons of boards and schematics have in common: how things are paired, and how the edits become rows.
import type { Change, EntityChange, Remark } from "../types.ts";
import { bounds, cellOf, cellsNear, type Point } from "./entities.ts";
import { placeStep, type Fields, type Item, type Program, type Value } from "./kicad/kicad.ts";
import { segmentsOf, strokes } from "./kicadStrokes.ts";
import { maxParts, maxTriangles } from "./limits.ts";
import type { Document, Joined, RecordItem } from "./records.ts";
import { comparePieces, count, type Pieces } from "./remarks.ts";

export const near = (a: number, b: number) => Math.abs(a - b) <= placeStep;
export const nearPoint = (p: Point, q: Point) => near(p[0], q[0]) && near(p[1], q[1]);
export const apart = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
export const turnBetween = (a: number, b: number) => Math.abs(((((b - a) % 360) + 540) % 360) - 180);
export const alike = (a: Value | undefined, b: Value | undefined) =>
  a?.length === b?.length && (a ?? []).every((v, i) => v === b![i] || (typeof v === "number" && typeof b![i] === "number" && near(v, b![i] as number)));
export const alikeFields = (a: Fields, b: Fields) => a.size === b.size && [...a].every(([key, value]) => b.has(key) && alike(value, b.get(key)));
export const show = (value: Value | undefined) => value?.map((v) => (typeof v === "number" ? String(+v.toFixed(6)) : v)).join(", ");
export const number = (n: number) => +n.toFixed(3);
export function grouped<T>(list: T[], keyOf: (one: T) => string) {
  const groups = new Map<string, T[]>();
  for (const one of list) if (!groups.get(keyOf(one))?.push(one)) groups.set(keyOf(one), [one]);
  return groups;
}

// The same places, also drawn from the other end or from another corner
export function sameShape({ points: a, loop, kind, turn, ends }: Item, { points: b, turn: to, ends: others }: Item) {
  const n = a.length;
  if (n !== b.length || String(ends) !== String(others)) return false;
  if (a.every((p, i) => nearPoint(p, b[i]))) return kind !== "text" || turnBetween(turn, to) <= placeStep;
  if (loop) return b.some((q, s) => nearPoint(a[0], q) && [1, -1].some((step) => a.every((p, i) => nearPoint(p, b[(((s + step * i) % n) + n) % n]))));
  return n > 1 && kind !== "zone" && a.every((p, i) => nearPoint(p, b[n - 1 - i]));
}

export type Paired = { pairs: [Item, Item][]; gone: Item[]; come: Item[] };
export const middle = (points: Point[]) => [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / (points.length || 1));

// Pair what has the same kind, layer and place. Of several on top of each other, those with the same net and the same
// settings go together.
export function pairPlaces(old: Item[], now: Item[], tag: (item: Item) => string): Paired {
  const pairs: [Item, Item][] = [];
  const whole = (item: Item) => JSON.stringify([tag(item), item.net, item.turn, item.points, [...item.fields]]);
  const same = grouped(now, whole);
  const gone = old.filter((a) => {
    const b = same.get(whole(a))?.pop();
    if (b) pairs.push([a, b]);
    return !b;
  });
  const rest = new Set([...same.values()].flat()), cells = grouped([...rest], (b) => tag(b) + cellOf(middle(b.points)));
  const like = gone.map((a) => cellsNear(middle(a.points)).flatMap((cell) => cells.get(tag(a) + cell) ?? []).filter((b) => sameShape(a, b)));
  const found = new Set<Item>();
  for (const wanted of [3, 2, 1, 0])
    gone.forEach((a, i) => {
      const b = like[i].find((b) => rest.has(b) && 2 * +(a.net === b.net) + +alikeFields(a.fields, b.fields) === wanted);
      if (!b) return;
      rest.delete(b);
      like[i] = [];
      found.add(a);
      pairs.push([a, b]);
    });
  return { pairs, gone: gone.filter((a) => !found.has(a)), come: now.filter((b) => rest.has(b)) };
}

// Pair what has the same key. Of several, those that are closest go together, and none that are infinitely far.
export function pairKeys<T>(old: T[], now: T[], keys: ((one: T) => string)[], far: (a: T, b: T) => number) {
  const pairs: [T, T][] = [];
  for (const key of keys) {
    const groups = new Map<string, [T[], T[]]>();
    [old, now].forEach((list, side) => list.forEach((one) => {
      const name = key(one);
      if (!name) return;
      if (!groups.has(name)) groups.set(name, [[], []]);
      groups.get(name)![side].push(one);
    }));
    const done = new Set<T>();
    for (const [as, bs] of groups.values()) {
      const all = as.flatMap((a) => bs.map((b) => ({ a, b, far: far(a, b) }))).filter((one) => one.far < Infinity).sort((p, q) => p.far - q.far);
      for (const { a, b } of all) if (!done.has(a) && !done.has(b)) {
        pairs.push([a, b]);
        done.add(a).add(b);
      }
    }
    [old, now] = [old, now].map((list) => list.filter((one) => !done.has(one)));
  }
  return { pairs, gone: old, come: now };
}

export type Edit = { field: string; before?: string; after?: string; by?: string };
export const listed = (all: string[], names = [...new Set(all)]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
export const nouns: Record<string, string> = { track: "track", poly: "polygon", rect: "rectangle", text: "text", zone: "zone" };
export function tally(items: { kind: string }[], other?: string) {
  const all = new Map<string, number>();
  for (const { kind } of items) all.set(other ?? nouns[kind] ?? kind, (all.get(other ?? nouns[kind] ?? kind) ?? 0) + 1);
  return [...all].map(([noun, n]) => count(n, noun)).join(", ");
}
export const quoted = (text: string) => `“${text.replace(/\s+/g, " ").slice(0, 60)}”`;
export const size = (points: Point[]) => {
  const [low, high] = bounds(points);
  return `${number(high[0] - low[0])} × ${number(high[1] - low[1])} mm`;
};
// Two long texts from where they differ
export function shorter(before: string | undefined, after: string | undefined, most = 300) {
  if (Math.max(before?.length ?? 0, after?.length ?? 0) <= most) return [before, after];
  let same = 0;
  while (before?.[same] !== undefined && before[same] === after?.[same]) same++;
  const from = Math.max(0, same - 40);
  return [before, after].map((text) => text && (from ? "…" : "") + text.slice(from, from + most) + (text.length > from + most ? "…" : ""));
}

// The rows of a comparison, and what the view shows for them
// `always` are the fields that mean the same in every version when they are missing.
export function collect(program: Program, sameFormat: boolean, always = program.always) {
  const joined: Joined[] = [], drawn: { id: string; name: string; path: string[]; before?: Point[][]; after?: Point[][]; changed: boolean }[] = [];
  const edits = new Map<string, { edit: Edit; names: string[]; ids: Set<string>; title?: (n: number) => string }>();
  let unsaid = 0; // settings that only the file of another version has

  // One thing in the view. Its lines are the same object in both files when they are the same.
  const draw = (id: string, name: string, path: string[], before: Point[][] | undefined, after: Point[][] | undefined, changed = true) => {
    drawn.push({ id, name: name.slice(0, 200) || "No name", path, before, after, changed });
    return id;
  };
  const row = (name: string, ids: string[], change: Omit<Change, "name" | "level" | "occ">, entities?: EntityChange[]) => {
    const sides = [change.before, change.after], words = sides.filter((side) => typeof side === "string");
    // A list cannot show the end of a line.
    const [before, after] = words.length ? shorter(...(sides.map((side) => (side as string | undefined)?.replaceAll("\n", " ⏎ ")) as [string?, string?])) : sides;
    joined.push({ ...change, before, after, field: change.field?.slice(0, 100), name: name.slice(0, 300), ids, entities: entities?.slice(0, 200) ?? [] });
  };
  // The same edit of several things is one row.
  function edited(name: string, id: string, edit: Edit, title?: (n: number) => string) {
    const key = JSON.stringify([title?.(0), edit.by ? [edit.field, edit.by] : edit]);
    if (!edits.has(key)) edits.set(key, { edit, names: [], ids: new Set(), title });
    edits.get(key)!.names.push(name);
    edits.get(key)!.ids.add(id);
  }
  function fieldEdits(p: Fields, q: Fields, before = ""): Edit[] {
    return [...new Set([...p.keys(), ...q.keys()])].flatMap((field) => {
      const [v, w] = [p.get(field), q.get(field)];
      if (alike(v, w)) return [];
      if (!sameFormat && (!v || !w) && !always(field)) {
        unsaid++;
        return [];
      }
      return [{ field: before + field, before: show(v), after: show(w) }];
    });
  }

  function documents(noun: string, note: string): [Document, Document] {
    for (const { edit: { by, ...edit }, names, ids, title } of edits.values()) {
      // Those that moved together have different places.
      const all = by && names.length > 1 ? { field: edit.field.replace(" (mm)", ""), before: undefined, after: `moved by ${by} mm` } : edit;
      const alike = ids.size > 1 && new Set(names).size === 1 ? `${ids.size} × ` : "";
      row(title ? title(names.length) : alike + listed(names), [...ids], { category: "property_changed", ...all }, names.slice(0, 200).map((name) => ({ name: name || title!(1), category: "property_changed", ...all })));
    }
    if (drawn.length > maxParts) throw new Error(`Choose a ${noun} with at most 5,000 parts and groups of changes.`);
    // Each line has twelve triangles.
    const room = maxTriangles / 12, base: Document["items"] = new Map(), head: Document["items"] = new Map();
    for (const side of ["before", "after"] as const)
      if (drawn.reduce((sum, one) => sum + segmentsOf(one[side] ?? one.after ?? []), 0) > room) throw new Error(`The ${noun} has too many lines to show. Choose a smaller ${noun}.`);
    for (const { id, name, path, before, after, changed } of drawn) {
      const after_ = after && strokes(after, name, path, program.up), before_ = changed ? before && strokes(before, name, path, program.up) : after_;
      const record = (part: typeof after_, side: string): RecordItem => ({ name, level: noun, fields: new Map(changed ? [["", side]] : []), parts: part?.index.length ? [part] : [] });
      if (before_) base.set(id, record(before_, "old"));
      if (after_) head.set(id, record(after_, "new"));
    }
    return [{ items: base, notes: [note] }, { items: head, notes: [note], joined }];
  }

  const versions = (): Remark[] => (sameFormat || (program.up && !unsaid) ? [] : [{
    kind: "not_compared", differs: unsaid > 0,
    text: `The files are from different ${program.name} versions.` + (unsaid ? ` ${count(unsaid, "setting")} that only one of them has ${unsaid === 1 ? "was" : "were"} not compared.` : ""),
  }]);
  return { draw, row, edited, fieldEdits, documents, versions, skip: () => void unsaid++ };
}

export function leftPieces(a: Pieces, b: Pieces) {
  const left = comparePieces(a, b), all = [...b.values()].reduce((sum, list) => sum + list.length, 0);
  // The Action takes at most 600 characters, and there are many kinds of things to leave out.
  if (left && left.text.length > 600) left.text = `Left out: ${count(all, "thing")} of ${b.size} kinds.${left.differs ? " Some of them differ." : ""}`;
  return left ? [left] : [];
}
