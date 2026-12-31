// Compare two drawings. A block that moved, came or went is one change, and so is an edit of its definition.
import type { Joined, Document, RecordItem } from "./records.ts";
import type { EntityChange } from "../types.ts";
import { outlineChange } from "./corners.ts";
import { count } from "./remarks.ts";
import { noise } from "./noise.ts";
import { bounds, marks, pairEqual, pairRest, Pairs, valuesOf, type Drawing, type Entity, type Point } from "./entities.ts";

// A block that is placed in the drawing itself, not in another block.
export type Placement = {
  key: string; // the name of the block in capitals
  name: string;
  handle: string;
  layer: string;
  matrix: number[]; // from the block to the drawing
  at: Point;
  angle: number;
  scale: Point;
  grid: string; // rows and columns, or empty
  members: Entity[];
  noise?: number; // as of an entity
  exact?: Placement; // as its file has it, when this one was rounded for the comparison
};

const inBlock = (e: Entity) => e.cell + "|" + e.local;

function differences(base: Entity[], head: Entity[], pairs: Pairs) {
  const list: EntityChange[] = [];
  for (const a of base) {
    const b = pairs.get(a);
    if (!b) list.push({ name: a.name, category: "removed" });
    else
      list.push(...changesOf(a, b));
  }
  for (const b of head) if (!pairs.old(b)) list.push({ name: b.name, category: "added" });
  return list;
}
function changesOf(a: Entity, b: Entity): EntityChange[] {
  const { before, after } = valuesOf(a, b);
  return [...new Set([...before.keys(), ...after.keys()])].filter((field) => before.get(field) !== after.get(field))
    .map((field) => ({ name: b.name, category: "property_changed", field, before: before.get(field), after: after.get(field) }));
}

type Twin = { key: string; pairs: Pairs; changes: EntityChange[] };

// The old definition that each new one continues: the one of its name if they share an entity, or an equal one,
// because programs give blocks without a name another number at each export.
function twins(base: Drawing["definitions"], head: Drawing["definitions"]) {
  const content = (list: Entity[]) => JSON.stringify(list.map(({ layer, shape }) => [layer, shape]));
  const free = new Map([...base].filter(([key]) => !head.has(key)).map(([key, list]) => [content(list), key]));
  const found = new Map<string, Twin>();
  for (const [name, now] of head) {
    const key = base.has(name) ? name : free.get(content(now));
    if (key === undefined) continue;
    const old = base.get(key)!,
      pairs = new Pairs();
    pairEqual(old, now, pairs);
    pairRest(old, now, pairs);
    if (pairs.size) found.set(name, { key, pairs, changes: differences(old, now, pairs) });
  }
  return found;
}

// A placement as an entity: its origin and both axes, as long as the block is wide.
function asEntity({ handle, layer, noise, matrix: [a, b, c, d, e, f] }: Placement, key: string, reach: number): Entity {
  const points: Point[] = [[e, f], [e + a * reach, f + b * reach], [e + c * reach, f + d * reach]];
  const fields = new Map(points.map((p, i) => ["point " + (i + 1) + " (mm)", p.join(", ")]));
  return { name: "", level: "block", fields: fields.set("layer", layer), parts: [], handle, layer, noise, shape: { kind: "INSERT " + key, points }, course: () => points };
}
function reach(list: Entity[]) {
  const [low, high] = bounds(list.flatMap(({ shape }) => marks(shape)));
  const widest = list.reduce((most, { shape }) => Math.max(most, shape.start === undefined ? (shape.radius ?? 0) : 0), 0);
  return Math.max(1, Math.hypot(high[0] - low[0], high[1] - low[1]) + 2 * widest);
}

function placeWords(p: Placement, q: Placement) {
  const angle = p.angle !== q.angle,
    scale = p.scale.join() !== q.scale.join(),
    grid = p.grid !== q.grid;
  return [p, q].map((one) =>
    [
      one.at.join(", "),
      angle && "turned " + one.angle + "°",
      scale && "scaled " + (one.scale[0] === one.scale[1] ? one.scale[0] : one.scale.join(" × ")),
      grid && (one.grid || "once"),
    ].filter(Boolean).join(", "));
}

export function matchDrawings(base: Drawing, head: Drawing): Document & { noise: number[] } {
  const old = [...base.items.values()],
    now = [...head.items.values()],
    pairs = new Pairs(),
    known = twins(base.definitions, head.definitions);
  const offs: number[] = []; // how far each shape went that differs only by noise
  const joins: { p: Placement; q: Placement; twin: Twin; moved: boolean }[] = [];
  const keyed = (list: Placement) => new Map(list.members.map((e) => [inBlock(e), e]));
  function join(p: Placement, q: Placement, moved: boolean) {
    const twin = known.get(q.key)!,
      [from, to] = [keyed(p), keyed(q)];
    const cells = new Set(p.members.map((e) => e.cell));
    for (const [a, b] of twin.pairs)
      for (const cell of cells) {
        const [x, y] = [from.get(cell + "|" + a.handle), to.get(cell + "|" + b.handle)];
        if (x && y) pairs.add(x, y);
      }
    // The shapes of a block that moved are listed with it, so what is noise in them is told for the block itself.
    if (moved) offs.push(...[...twin.pairs].flatMap(([a, b]) => valuesOf(a, b).off ?? []));
    joins.push({ p, q, twin, moved: moved || p.grid !== q.grid });
  }

  // Pair the placements like entities. Those that stayed in place settle their entities first.
  const units = new Map<Entity, Placement>();
  const sizes = new Map([...base.definitions].map(([key, list]) => [key, list.length ? reach(list) : 1]));
  const top = (order: Drawing["order"], keyOf: (p: Placement) => string) =>
    order.map((one) => {
      if (!("members" in one)) return one;
      const key = keyOf(one),
        unit = asEntity(one, key, sizes.get(key) ?? 1);
      units.set(unit, one);
      return unit;
    });
  const [oldTop, nowTop] = [
    top(base.order, (p) => p.key),
    top(head.order, (p) => known.get(p.key)?.key ?? "new " + p.key),
  ];
  const tops = new Pairs();
  pairEqual(oldTop, nowTop, tops);
  const stayed = new Set([...tops].map(([a]) => a));
  pairRest(oldTop, nowTop, tops);
  const placed = [...tops].filter(([a]) => units.has(a));
  for (const [a, b] of placed) if (stayed.has(a)) join(units.get(a)!, units.get(b)!, false);
  pairEqual(old, now, pairs);
  for (const [a, b] of placed) {
    if (stayed.has(a)) continue;
    const [p, q] = [units.get(a)!, units.get(b)!];
    const [from, to] = [new Set(p.members), new Set(q.members)];
    // What is drawn at the old place now, or was at the new one before, did not move with the block.
    if (p.members.some((e) => pairs.get(e) && !to.has(pairs.get(e)!)) || q.members.some((e) => pairs.old(e) && !from.has(pairs.old(e)!)))
      continue;
    for (const e of p.members) pairs.remove(e);
    join(p, q, noise(a, b) === undefined);
  }

  // A placement of which nothing is left came or went as a whole.
  const settled = new Set(joins.flatMap(({ p, q }) => [p, q]));
  const alone = (list: Entity[], paired: (e: Entity) => unknown) =>
    list.flatMap((e) => units.get(e) ?? []).filter((p) => p.members.length && !settled.has(p) && !p.members.some(paired));
  const gone = alone(oldTop, (e) => pairs.get(e)),
    come = alone(nowTop, (e) => pairs.old(e));
  pairRest(old, now, pairs, new Set([...gone, ...come].flatMap((p) => p.members)));

  const items = new Map<string, RecordItem>();
  for (const [key, a] of base.items) {
    const b = pairs.get(a);
    if (!b) continue;
    const { after, off } = valuesOf(a, b);
    if (off !== undefined) offs.push(off);
    items.set(key, { ...(b.exact ?? b), fields: after });
  }
  for (const b of now) if (!pairs.old(b)) items.set("new " + b.handle, b.exact ?? b);

  const id = (e: Entity) => (base.items.get(e.handle) === e ? e.handle : pairs.old(e) ? pairs.old(e)!.handle : "new " + e.handle);
  const title = (p: Placement) => p.name + " " + p.handle;
  const joined: Joined[] = [];
  const edits = new Map<Twin, { q: Placement; ids: Set<string> }>();
  for (const { p, q, twin, moved } of joins) {
    const mine = new Set([...p.members, ...q.members].map(id)),
      edited = new Set<string>();
    if (twin.changes.length) {
      const changed = new Set<string>();
      for (const e of base.definitions.get(twin.key)!) {
        const b = twin.pairs.get(e);
        if (!b || differences([e], [b], twin.pairs).length) changed.add("old|" + e.handle);
      }
      for (const e of head.definitions.get(q.key)!) {
        const a = twin.pairs.old(e);
        if (!a || changed.has("old|" + a.handle)) changed.add("new|" + e.handle);
      }
      for (const e of p.members) if (changed.has("old|" + e.local)) edited.add(id(e));
      for (const e of q.members) if (changed.has("new|" + e.local)) edited.add(id(e));
      if (!edits.has(twin)) edits.set(twin, { q, ids: new Set() });
      for (const one of edited) edits.get(twin)!.ids.add(one);
    }
    // An entity on one side only belongs to the edit, unless the grid of the block grew or shrank.
    const both = (one: string) => base.items.has(one) && items.has(one);
    const carried = [...mine].filter((one) => both(one) || !edited.has(one));
    if (moved) {
      const [before, after] = placeWords(p.exact ?? p, q.exact ?? q);
      joined.push({ name: title(q), category: "property_changed", field: "place (mm)", before, after, ids: carried });
    }
    if (p.layer !== q.layer)
      joined.push({ name: title(q), category: "property_changed", field: "layer", before: p.layer, after: q.layer, ids: carried.filter(both) });
  }
  const places = new Map<string, number>();
  for (const one of head.order)
    if ("members" in one) places.set(one.key, (places.get(one.key) ?? 0) + new Set(one.members.map((e) => e.cell)).size);
  for (const [{ key, changes }, { q, ids }] of edits) {
    const name = `${q.name} (${count(places.get(q.key)!, "place")})`;
    if (changes.length === 1 && changes[0].category === "property_changed") {
      const { name: entity, ...change } = changes[0];
      joined.push({ ...change, name: name + ", " + entity, ids: [...ids], entities: changes });
      continue;
    }
    const names = (category: string) => [...new Set(changes.filter((c) => c.category === category).map((c) => c.name))];
    const said = (["property_changed", "added", "removed"] as const).flatMap((category) => {
      const list = names(category);
      if (!list.length) return [];
      const more = list.length > 3 ? " and " + (list.length - 3) + " more" : "";
      return [{ property_changed: "changed", added: "added", removed: "removed" }[category] + " " + list.slice(0, 3).join(" + ") + more];
    });
    const size = (list: Entity[]) => list.length + (list.length === 1 ? " entity" : " entities");
    joined.push({
      name,
      category: "property_changed",
      field: "definition",
      before: size(base.definitions.get(key)!),
      after: size(head.definitions.get(q.key)!) + ": " + said.join(", "),
      ids: [...ids],
      entities: changes,
    });
  }
  for (const [list, category] of [[gone, "removed"], [come, "added"]] as const)
    for (const p of list) joined.push({ name: title(p), category, ids: p.members.map(id) });
  // An outline is one row, unless one value says it all or its block does.
  const spoken = new Set(joined.flatMap(({ ids }) => ids));
  for (const [key, a] of base.items) {
    const b = pairs.get(a);
    if (!b || spoken.has(key)) continue;
    const values = changesOf(a, b), row = outlineChange(a, b, values.filter(({ field }) => field !== "layer" && field !== "thickness (mm)"));
    if (!row) continue;
    joined.push({ ...row, ids: [key] });
    if (a.layer !== b.layer) joined.push({ name: b.name, category: "property_changed", field: "layer", before: a.layer, after: b.layer, ids: [key], entities: [] });
    const thickness = values.find(({ field }) => field === "thickness (mm)");
    if (thickness) joined.push({ ...thickness, ids: [key], entities: [] });
  }
  return { items, notes: head.notes, joined, noise: offs };
}
