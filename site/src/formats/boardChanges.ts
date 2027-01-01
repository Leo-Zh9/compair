// Compare two boards. A footprint that moved is one change, and tracks that came or went are one for each layer and net.
import type { Change, EntityChange, Remark } from "../types.ts";
import { placeStep, type Board, type Fields, type Footprint, type Item, type Value } from "./board.ts";
import { bounds, cellOf, cellsNear, type Point } from "./entities.ts";
import { maxParts, maxTriangles } from "./limits.ts";
import type { Document, Joined, RecordItem } from "./records.ts";
import { comparePieces, count, notCompared } from "./remarks.ts";
import { segmentsOf, strokes } from "./boardStrokes.ts";

const near = (a: number, b: number) => Math.abs(a - b) <= placeStep;
const nearPoint = (p: Point, q: Point) => near(p[0], q[0]) && near(p[1], q[1]);
const apart = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const turnBetween = (a: number, b: number) => Math.abs(((((b - a) % 360) + 540) % 360) - 180);
const alike = (a: Value | undefined, b: Value | undefined) =>
  a?.length === b?.length && (a ?? []).every((v, i) => v === b![i] || (typeof v === "number" && typeof b![i] === "number" && near(v, b![i] as number)));
const alikeFields = (a: Fields, b: Fields) => a.size === b.size && [...a].every(([key, value]) => b.has(key) && alike(value, b.get(key)));
const show = (value: Value | undefined) => value?.map((v) => (typeof v === "number" ? String(+v.toFixed(6)) : v)).join(", ");
const number = (n: number) => +n.toFixed(3);
function grouped<T>(list: T[], keyOf: (one: T) => string) {
  const groups = new Map<string, T[]>();
  for (const one of list) if (!groups.get(keyOf(one))?.push(one)) groups.set(keyOf(one), [one]);
  return groups;
}

// The same places, also drawn from the other end or from another corner
function sameShape({ points: a, loop, kind, turn, ends }: Item, { points: b, turn: to, ends: others }: Item) {
  const n = a.length;
  if (n !== b.length || String(ends) !== String(others)) return false;
  if (a.every((p, i) => nearPoint(p, b[i]))) return kind !== "text" || turnBetween(turn, to) <= placeStep;
  if (loop) return b.some((q, s) => nearPoint(a[0], q) && [1, -1].some((step) => a.every((p, i) => nearPoint(p, b[(((s + step * i) % n) + n) % n]))));
  return n > 1 && kind !== "zone" && a.every((p, i) => nearPoint(p, b[n - 1 - i]));
}

type Paired = { pairs: [Item, Item][]; gone: Item[]; come: Item[] };
const middle = (points: Point[]) => [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / (points.length || 1));

// Pair what has the same kind, layer and place. Of several on top of each other, those with the same net and the same
// settings go together.
function pairPlaces(old: Item[], now: Item[], tag: (item: Item) => string): Paired {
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

// Pair what has the same key. Of several, those that are closest go together.
function pairKeys<T>(old: T[], now: T[], keys: ((one: T) => string)[], far: (a: T, b: T) => number) {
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
      const all = as.flatMap((a) => bs.map((b) => ({ a, b, far: far(a, b) }))).sort((p, q) => p.far - q.far);
      for (const { a, b } of all) if (!done.has(a) && !done.has(b)) {
        pairs.push([a, b]);
        done.add(a).add(b);
      }
    }
    [old, now] = [old, now].map((list) => list.filter((one) => !done.has(one)));
  }
  return { pairs, gone: old, come: now };
}

// Logos can have the same name and lie on top of each other, so their sides, turns and layers count too.
function pairFootprints(old: Footprint[], now: Footprint[]) {
  const layers = new Map([...old, ...now].map((f) => [f, [...new Set(f.shapes.map(({ layer }) => layer))].sort().join()]));
  return pairKeys(old, now, [(f) => f.id, (f) => f.name && f.name + "\n" + f.library, (f) => f.name, (f) => f.path, (f) => (f.name ? "" : f.library)],
    (a, b) => apart(a.at, b.at) + (a.name === b.name ? 0 : 1e6) + (a.back === b.back ? 0 : 1e5) + (turnBetween(a.turn, b.turn) + +(layers.get(a) !== layers.get(b))) / 1e6);
}

const otherSide = (layer: string) => layer.replace(/\b([FB])\./g, (_, side) => (side === "F" ? "B." : "F.")).split(", ").sort().join(", ");
// A footprint as KiCad would write it on the other side
function flipped(f: Footprint): Footprint {
  const flip = (item: Item): Item => {
    const fields = new Map(item.fields), layers = fields.get("layers"), align = fields.get("text alignment") ?? [];
    if (layers) fields.set("layers", otherSide(layers.join(", ")).split(", "));
    if (item.kind === "text") {
      const other = align.includes("mirror") ? align.filter((word) => word !== "mirror") : [...align, "mirror"];
      if (other.length) fields.set("text alignment", other);
      else fields.delete("text alignment");
    }
    return { ...item, layer: otherSide(item.layer), fields, turn: (360 - item.turn) % 360, points: item.points.map(([x, y]) => [x, -y]) };
  };
  return { ...f, pads: f.pads.map(flip), shapes: f.shapes.map(flip), labels: new Map([...f.labels].map(([key, item]) => [key, flip(item)])) };
}

// The whole board at another place of the sheet: at least ten things and half of all are found again there, and none
// of them stayed. The places of the old one are then given after that move.
function sheetMove(a: Board, b: Board) {
  const moves = new Map<string, { by: Point; n: number }>();
  for (const [p, q] of pairFootprints(a.footprints, b.footprints).pairs) {
    const by = [0, 1].map((k) => +(q.at[k] - p.at[k]).toFixed(5)) as Point, key = by.join();
    if (!moves.has(key)) moves.set(key, { by, n: 0 });
    moves.get(key)!.n++;
  }
  const best = [...moves.values()].sort((p, q) => q.n - p.n)[0];
  if (!best || !(best.by[0] || best.by[1])) return undefined;
  const spots = ({ footprints, tracks, shapes }: Board, [x, y]: Point) => [
    ...footprints.map((f) => [f.library, f.at] as const), ...[...tracks, ...shapes].map((item) => [item.kind + item.layer, middle(item.points)] as const),
  ].map(([what, at]) => what + [at[0] + x, at[1] + y].map((v) => v.toFixed(3)).join());
  const after = new Set(spots(b, [0, 0])), all = spots(a, best.by);
  const found = all.filter((spot) => after.has(spot)).length, stayed = spots(a, [0, 0]).filter((spot) => after.has(spot)).length;
  if (found < 10 || found < all.length / 2 || stayed > found / 100) return undefined;
  const to = ([x, y]: Point): Point => [x + best.by[0], y + best.by[1]];
  const moved = (item: Item, points = item.points.map(to)) => ({ ...item, points, lines: item.lines.map((line) => line.map(to)) });
  const [tracks, zones, texts, lines] = [a.tracks, a.zones, a.texts, a.shapes].map((list) => list.map((item) => moved(item)));
  return {
    ...best, found, of: all.length,
    board: {
      ...a, tracks, zones, texts, shapes: lines,
      footprints: a.footprints.map((f) => ({ ...f, at: to(f.at), pads: f.pads.map((p) => moved(p, p.points)), shapes: f.shapes.map((s) => moved(s, s.points)) })),
    },
  };
}

type Edit = { field: string; before?: string; after?: string; by?: string };
const listed = (all: string[], names = [...new Set(all)]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
const nouns: Record<string, string> = { track: "track", poly: "polygon", rect: "rectangle", text: "text", zone: "zone" };
function tally(items: { kind: string }[], other?: string) {
  const all = new Map<string, number>();
  for (const { kind } of items) all.set(other ?? nouns[kind] ?? kind, (all.get(other ?? nouns[kind] ?? kind) ?? 0) + 1);
  return [...all].map(([noun, n]) => count(n, noun)).join(", ");
}
const perLayer = (items: Item[]) => [...grouped(items, (item) => item.layer)].map(([layer, list]) => `${tally(list)} on ${layer || "no layer"}`).join(", ") || "none";
const quoted = (text: string) => `“${text.replace(/\s+/g, " ").slice(0, 60)}”`;
const net = (name: string) => name || "no net";
const size = (points: Point[]) => {
  const [low, high] = bounds(points);
  return `${number(high[0] - low[0])} × ${number(high[1] - low[1])} mm`;
};
// Two long texts from where they differ
function shorter(before: string | undefined, after: string | undefined, most = 300) {
  if (Math.max(before?.length ?? 0, after?.length ?? 0) <= most) return [before, after];
  let same = 0;
  while (before?.[same] !== undefined && before[same] === after?.[same]) same++;
  const from = Math.max(0, same - 40);
  return [before, after].map((text) => text && (from ? "…" : "") + text.slice(from, from + most) + (text.length > from + most ? "…" : ""));
}

export function compareBoards(old: Board, now: Board) {
  const moved = sheetMove(old, now), a = moved?.board ?? old, b = now;
  const sameFormat = a.version === b.version;
  let unsaid = 0; // settings that only the file of another KiCad version has
  const base = new Map<string, RecordItem>(), head = new Map<string, RecordItem>(), joined: Joined[] = [];
  const remarks: Remark[] = [];

  // One thing in the view. Its lines are the same object in both files when they are the same.
  const drawn: { id: string; name: string; path: string[]; before?: Point[][]; after?: Point[][]; changed: boolean }[] = [];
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
  const edits = new Map<string, { edit: Edit; names: string[]; ids: Set<string>; title?: (n: number) => string }>();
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
      if (!sameFormat && (!v || !w)) {
        unsaid++;
        return [];
      }
      return [{ field: before + field, before: show(v), after: show(w) }];
    });
  }

  const shifted = (title: string, from: Point, to: Point): Edit => ({
    field: title + "place in the footprint (mm)", before: show(from), after: show(to), by: show(from.map((v, k) => number(to[k] - v))),
  });

  // What has another net, for each old and new one
  const nets = new Map<string, { from: string; to: string; items: [Item, Item, string][] }>();
  const became = new Map<string, Set<string>>(), was = new Map<string, Set<string>>();
  function netOf(p: Item, q: Item, name: string) {
    became.set(p.net, (became.get(p.net) ?? new Set()).add(q.net));
    was.set(q.net, (was.get(q.net) ?? new Set()).add(p.net));
    if (p.net === q.net) return;
    const key = p.net + "\n" + q.net;
    if (!nets.has(key)) nets.set(key, { from: p.net, to: q.net, items: [] });
    nets.get(key)!.items.push([p, q, name]);
  }

  const boardEdits = fieldEdits(a.fields, b.fields);
  if (boardEdits.length) draw("board", "Board", [], [], []);
  for (const edit of boardEdits) row("Board", ["board"], { category: "property_changed", ...edit });

  const prints = pairFootprints(a.footprints, b.footprints), swaps: { name: string; id: string; from: string; to: string; details: EntityChange[] }[] = [];
  prints.pairs.forEach(([p, q], i) => {
    const id = "footprint " + i, name = q.name || q.library || "Footprint", flip = p.back !== q.back, from = flip ? flipped(p) : p;
    const found: { name: string; edit: Edit }[] = [];
    const say = (edit: Edit, which = name) => found.push({ name: which, edit });
    // The same footprint can come from another library.
    const [[lib, print], [lib2, print2]] = [p, q].map(({ library }) => library.includes(":") ? library.split(/:(.*)/s) : ["", library]), swapped = print !== print2;
    if (!swapped && lib !== lib2) say({ field: "footprint library", before: lib || "none", after: lib2 || "none" });
    const details: EntityChange[] = []; // of another footprint, which is one change
    const detail = (edit: Edit, which = name) => (swapped ? details.push({ name: which, category: "property_changed", ...edit }) : say(edit, which));
    for (const edit of fieldEdits(from.fields, q.fields)) /^(?:description|tags|3D model)/.test(edit.field) ? detail(edit) : say(edit);

    const pads = pairPlaces(from.pads, q.pads, ({ name, layer }) => name + "\n" + layer);
    const more = pairKeys(pads.gone, pads.come, [(pad) => pad.name || " "], (x, y) => apart(x.points[0], y.points[0]));
    for (const [x, y] of [...pads.pairs, ...more.pairs]) {
      const pad = name + " pad " + (y.name || "without a number");
      netOf(x, y, pad);
      for (const edit of fieldEdits(x.fields, y.fields)) detail(edit, pad);
      if (!nearPoint(x.points[0], y.points[0])) detail(shifted("", x.points[0], y.points[0]), pad);
      // A round or square pad looks the same after some turns, but thermal spokes may not.
      if (turnBetween(x.turn, y.turn) > placeStep) detail({ field: "turn in the footprint (°)", before: show([x.turn]), after: show([y.turn]) }, pad);
    }
    if (more.gone.length || more.come.length) {
      const said = (list: Item[], n: number, word: string) => count(n, "pad") + (list.length ? `, ${listed(list.map((pad) => pad.name || "without a number"))} ${word}` : "");
      detail({ field: "pads", before: said(more.gone, p.pads.length, "gone"), after: said(more.come, q.pads.length, "new") });
    }

    const shapes = pairPlaces(from.shapes, q.shapes, ({ kind, layer, name, points }) => [kind, layer, kind === "text" ? name : "", points.length].join("\n"));
    for (const [x, y] of shapes.pairs) {
      if (x.net !== y.net) netOf(x, y, `${name} ${nouns[y.kind] ?? y.kind} on ${y.layer}`);
      for (const edit of fieldEdits(x.fields, y.fields, `${nouns[y.kind] ?? y.kind} on ${y.layer}, `)) detail(edit);
    }
    const [lost, gained] = [shapes.gone, shapes.come].map(perLayer);
    if (shapes.gone.length || shapes.come.length) detail({ field: "graphics that differ", before: lost === gained ? undefined : lost, after: gained });
    for (const key of new Set([...from.labels.keys(), ...q.labels.keys()])) {
      const [x, y] = [from.labels.get(key), q.labels.get(key)];
      const title = key.toLowerCase() + " text ";
      if (!x || !y) {
        // Without its text there is nothing to see.
        if (sameFormat || /^(Reference|Value)$/.test(key)) say({ field: title.trim(), before: x ? "shown" : "hidden", after: y ? "shown" : "hidden" });
        else unsaid++;
        continue;
      }
      if (!nearPoint(x.points[0], y.points[0])) detail(shifted(title, x.points[0], y.points[0]));
      if (turnBetween(x.turn, y.turn) > placeStep) detail({ field: title + "turn (°)", before: show([x.turn]), after: show([y.turn]) });
      if (x.layer !== y.layer) detail({ field: title + "layer", before: x.layer, after: y.layer });
      for (const edit of fieldEdits(x.fields, y.fields, title.replace(/ text $/, " "))) detail(edit);
    }

    const mm = apart(p.at, q.at), degrees = turnBetween(p.turn, q.turn);
    const went = !nearPoint(p.at, q.at) || (!flip && degrees > placeStep), renamed = p.name !== q.name, valued = p.value !== q.value;
    const changed = went || flip || renamed || valued || swapped || found.length > 0;
    const lines = (f: Footprint) => [...f.pads, ...f.shapes].flatMap((item) => item.lines);
    draw(id, name, [q.back ? "B.Cu" : "F.Cu"], changed ? lines(p) : undefined, lines(q), changed);
    if (went) row(name, [id], {
      category: "position_modified", before: [...p.at, 0], after: [...q.at, 0],
      evidence: { world_translation_mm: +mm.toFixed(6), world_rotation_deg: flip ? 0 : +degrees.toFixed(6) },
    });
    const own = (field: string, before: string, after: string, all?: EntityChange[]) => row(name, [id], { category: "property_changed", field, before, after }, all);
    if (flip) own("side", `${p.back ? "back" : "front"}, at ${show([p.turn])}°`, `${q.back ? "back" : "front"}, at ${show([q.turn])}°`);
    if (renamed) own("reference", p.name, q.name);
    if (valued) own("value", p.value, q.value);
    if (swapped) swaps.push({ name, id, from: p.library, to: q.library, details: [{ name, category: "property_changed", field: "footprint", before: p.library, after: q.library }, ...details] });
    for (const { name: which, edit } of found) edited(which, id, edit);
  });
  for (const list of grouped(swaps, ({ from, to, details }) => [from, to, details.length > 1].join("\n")).values()) {
    const [{ from, to, details }] = list;
    row(listed(list.map(({ name }) => name)), list.map(({ id }) => id),
      { category: "property_changed", field: details.length > 1 ? "footprint and its contents" : "footprint", before: from, after: to }, list.flatMap(({ details }) => details));
  }
  const lone = (f: Footprint) => [f.name || "Footprint", f.value, f.library].filter(Boolean).join(" · ");
  const linesOf = (items: Item[]) => items.flatMap((item) => item.lines);
  for (const [list, category] of [[prints.gone, "removed"], [prints.come, "added"]] as const)
    list.forEach((f, i) => {
      const lines = linesOf([...f.pads, ...f.shapes]);
      row(lone(f), [draw(category + " footprint " + i, f.name || f.library, [f.back ? "B.Cu" : "F.Cu"], category === "removed" ? lines : undefined, category === "added" ? lines : undefined)], { category });
    });

  // What did not change is one thing in the view for each layer.
  const still = new Map<string, { path: string[]; name: string; items: Item[] }>();
  const keep = (layer: string, name: string, item: Item) => {
    const key = layer + "\n" + name;
    if (!still.has(key)) still.set(key, { path: layer ? [layer] : [], name, items: [] });
    still.get(key)!.items.push(item);
  };
  const oneSided = (items: Item[], category: "added" | "removed", key: string, name: string) => {
    const lines = linesOf(items), path = items[0].layer ? [items[0].layer] : [];
    const id = draw(key, name, path, category === "removed" ? lines : undefined, category === "added" ? lines : undefined);
    row(name, [id], { category });
  };
  const perGroup = ({ gone, come }: Paired, kind: string, keyOf: (item: Item) => string, name: (items: Item[]) => string) => {
    for (const [list, category] of [[gone, "removed"], [come, "added"]] as const)
      for (const [key, items] of grouped(list, keyOf)) oneSided(items, category, [category, kind, key].join("\n"), name(items));
  };
  const on = (layer: string) => (layer ? " on " + layer : "");

  // Tracks and vias
  const tracks = pairPlaces(a.tracks, b.tracks, ({ kind, layer }) => kind + "\n" + layer);
  const places = (item: Item) => (item.kind === "via" ? (/^B\.Cu, F\.Cu$/.test(item.layer) ? "" : on(item.layer)) : on(item.layer));
  const changes: { p: Item; q: Item; edit: Edit; noun: string }[] = [];
  for (const [p, q] of tracks.pairs) {
    const noun = q.kind === "via" ? "via" : "track", found = fieldEdits(p.fields, q.fields);
    netOf(p, q, count(1, noun) + places(q));
    if (!found.length && p.net === q.net) keep(q.kind === "via" ? "" : q.layer, q.kind === "via" ? "Vias" : "Tracks", q);
    for (const edit of found) changes.push({ p, q, edit, noun });
  }
  for (const [id, list] of grouped(changes, ({ q, edit, noun }) => JSON.stringify([noun, q.layer, q.net, edit]))) {
    const [{ q, edit, noun }] = list, name = `${count(list.length, noun)}${places(q)}, ${net(q.net)}`;
    row(name, [draw(id, name, [q.layer], linesOf(list.map(({ p }) => p)), linesOf(list.map(({ q }) => q)))], { category: "property_changed", ...edit });
  }
  perGroup(tracks, "tracks", (item) => [item.kind === "via" ? "via" : "", item.layer, item.net].join("\n"),
    (items) => `${count(items.length, items[0].kind === "via" ? "via" : "track")}${places(items[0])}, ${net(items[0].net)}`);

  // Graphics. Those on Edge.Cuts are the outline of the board.
  const graphics = pairPlaces(a.shapes, b.shapes, ({ kind, layer, points }) => [kind, layer, points.length].join("\n"));
  const edge = (item: Item) => item.layer === "Edge.Cuts";
  const edges: [Item | undefined, Item | undefined][] = [];
  graphics.pairs.forEach(([p, q], i) => {
    const all = fieldEdits(p.fields, q.fields), name = nouns[q.kind] ?? q.kind;
    const found = all.filter(({ field }) => !edge(q) || field !== "radius (mm)");
    netOf(p, q, count(1, name) + on(q.layer));
    if (!all.length && p.net === q.net) keep(q.layer, edge(q) ? "Board outline" : "Graphics", q);
    if (found.length < all.length) edges.push([p, q]);
    if (found.length) draw("graphic " + i, name, [q.layer], p.lines, q.lines);
    for (const edit of found) edited("", "graphic " + i, edit, (n) => count(n, name) + on(q.layer));
  });
  edges.push(...graphics.gone.filter(edge).map((p) => [p, undefined] as [Item, undefined]), ...graphics.come.filter(edge).map((q) => [undefined, q] as [undefined, Item]));
  if (edges.length) {
    const sides = ([0, 1] as const).map((side) => {
      const all = [a, b][side].shapes.filter(edge), own = edges.flatMap((pair) => pair[side] ?? []);
      return { lines: linesOf(own), text: all.length ? `${size(linesOf(all).flat())}, ${count(all.length, "line")}${own.length ? `, ${own.length} ${side ? "new" : "gone"}` : ""}` : "none" };
    });
    row("Board outline", [draw("outline", "Board outline", ["Edge.Cuts"], sides[0].lines, sides[1].lines)], { category: "property_changed", field: "shape", before: sides[0].text, after: sides[1].text });
  }
  const others = (list: Item[]) => list.filter((item) => !edge(item));
  perGroup({ pairs: [], gone: others(graphics.gone), come: others(graphics.come) }, "graphics", (item) => item.layer, (items) => tally(items) + on(items[0].layer));

  // Texts
  const sameText = pairPlaces(a.texts, b.texts, ({ name, layer }) => name + "\n" + layer);
  const again = pairPlaces(sameText.gone, sameText.come, ({ layer }) => layer);
  const close = pairKeys(again.gone, again.come, [(t) => t.id, (t) => t.name + "\n" + t.layer], (x, y) => apart(x.points[0], y.points[0]) + (x.name === y.name ? 0 : 1e6));
  [...sameText.pairs, ...again.pairs, ...close.pairs].forEach(([p, q], i) => {
    const found = fieldEdits(p.fields, q.fields), name = "Text " + quoted(q.name), id = "text " + i;
    if (p.name !== q.name) found.unshift({ field: "text", before: p.name, after: q.name });
    if (p.layer !== q.layer) found.push({ field: "layer", before: p.layer, after: q.layer });
    const mm = apart(p.points[0], q.points[0]), degrees = turnBetween(p.turn, q.turn), went = !nearPoint(p.points[0], q.points[0]) || degrees > placeStep;
    if (!went && !found.length) return keep(q.layer, "Texts", q);
    draw(id, name, [q.layer], p.lines, q.lines);
    if (went) row(name, [id], {
      category: "position_modified", before: [...p.points[0], 0], after: [...q.points[0], 0],
      evidence: { world_translation_mm: +mm.toFixed(6), world_rotation_deg: +degrees.toFixed(6) },
    });
    for (const edit of found) row(name, [id], { category: "property_changed", ...edit });
  });
  for (const [list, category] of [[close.gone, "removed"], [close.come, "added"]] as const)
    list.forEach((item, i) => oneSided([item], category, [category, "text", i].join("\n"), `Text ${quoted(item.name)}${on(item.layer)}`));

  // Zones, with their outlines and settings
  const zones = pairPlaces(a.zones, b.zones, ({ kind, layer, points }) => [kind, layer, points.length].join("\n"));
  const alone = (list: Item[]) => {
    const all = grouped(list, (z) => [z.net, z.layer, z.name].join("\n"));
    return (z: Item) => (all.get([z.net, z.layer, z.name].join("\n"))?.length === 1 ? [z.net, z.layer, z.name].join("\n") : "");
  };
  const byId = pairKeys(zones.gone, zones.come, [(z) => z.id], () => 0);
  const [onlyOld, onlyNew] = [alone(a.zones), alone(b.zones)], from = new Set(a.zones);
  const last = pairKeys(byId.gone, byId.come, [(z) => (from.has(z) ? onlyOld(z) : onlyNew(z))], () => 0);
  const titled = (z: Item) => `${z.fields.has("keepout tracks") || z.fields.has("keepout copperpour") ? "Keep-out zone" : "Zone"}${z.name ? " " + quoted(z.name) : ""}${on(z.layer)}${z.net ? ", " + z.net : ""}`;
  const corners = (z: Item) => `${count(z.points.length, "corner")}, ${size(z.points)}`;
  [...zones.pairs, ...byId.pairs, ...last.pairs].forEach(([p, q], i) => {
    const found = fieldEdits(p.fields, q.fields), id = "zone " + i, name = titled(q);
    netOf(p, q, name);
    if (p.layer !== q.layer) found.push({ field: "layers", before: p.layer, after: q.layer });
    if (!sameShape(p, q)) {
      const far = p.points.length === q.points.length ? p.points.map((one, k) => apart(one, q.points[k])).filter((mm) => mm > placeStep) : [];
      found.unshift({ field: "outline", before: corners(p), after: corners(q) + (far.length ? `, ${far.length} moved up to ${number(Math.max(...far))} mm` : "") });
    }
    if (found.length) draw(id, name, [q.layer], p.lines, q.lines);
    else if (p.net === q.net) keep(q.layer, "Zones", q);
    for (const edit of found) row(name, [id], { category: "property_changed", ...edit });
  });
  for (const [list, category] of [[last.gone, "removed"], [last.come, "added"]] as const)
    list.forEach((item, i) => oneSided([item], category, [category, "zone", i].join("\n"), titled(item)));

  // Nets. Where everything on one net is on another now and nothing else is, the net has a new name.
  const made = /^(?:Net-\(|unconnected-\()/, renumbered: [Item, Item, string][] = [];
  let automatic = 0;
  for (const [key, { from, to, items }] of nets) {
    const renamed = from && to && became.get(from)!.size === 1 && was.get(to)!.size === 1;
    if (renamed && made.test(from) && made.test(to)) {
      automatic++;
      for (const one of items) renumbered.push(one);
      continue;
    }
    const id = draw("net\n" + key, net(to), ["Nets"], linesOf(items.map(([p]) => p)), linesOf(items.map(([, q]) => q)));
    const all = [...grouped(items, ([, , name]) => name.replace(/^1 /, ""))].map(([name, list]) => (list.length > 1 ? `${list.length} ${name.replace(/^(track|via)/, "$1s")}` : list[0][2]));
    if (renamed) row("Net " + from, [id], { category: "metadata_changed", field: "name", before: from, after: to }, all.map((name) => ({ name, category: "metadata_changed" })));
    else row(listed(all), [id], { category: "property_changed", field: "net", before: net(from), after: net(to) }, all.map((name) => ({ name, category: "property_changed", field: "net", before: net(from), after: net(to) })));
  }
  if (automatic) {
    const id = draw("automatic nets", "Nets with a new automatic name", ["Nets"], linesOf(renumbered.map(([p]) => p)), linesOf(renumbered.map(([, q]) => q)));
    const all = [...new Map(renumbered.map(([p, q]) => [p.net, q.net]))];
    row(`${count(automatic, "net")} named by KiCad`, [id], { category: "metadata_changed", field: "name", before: all[0][0] + (automatic > 1 ? ", …" : ""), after: all[0][1] + (automatic > 1 ? ", …" : "") },
      all.map(([before, after]) => ({ name: "net", category: "metadata_changed", field: "name", before, after })));
  }

  for (const { edit: { by, ...edit }, names, ids, title } of edits.values()) {
    // Those that moved together have different places.
    const all = by && names.length > 1 ? { field: edit.field.replace(" (mm)", ""), before: undefined, after: `moved by ${by} mm` } : edit;
    const alike = ids.size > 1 && new Set(names).size === 1 ? `${ids.size} × ` : "";
    row(title ? title(names.length) : alike + listed(names), [...ids], { category: "property_changed", ...all }, names.slice(0, 200).map((name) => ({ name: name || title!(1), category: "property_changed", ...all })));
  }
  for (const [key, { path, name, items }] of still) draw("still\n" + key, name, path, undefined, linesOf(items), false);

  if (drawn.length > maxParts) throw new Error("Choose a board with at most 5,000 footprints and groups of changes.");
  // Each line has twelve triangles. What only repeats the look of a footprint goes first.
  const room = maxTriangles / 12;
  for (const side of ["before", "after"] as const)
    if (drawn.reduce((sum, one) => sum + segmentsOf(one[side] ?? one.after ?? []), 0) > room) throw new Error("The board has too many lines to show. Choose a smaller board.");
  for (const { id, name, path, before, after, changed } of drawn) {
    const after_ = after && strokes(after, name, path), before_ = changed ? before && strokes(before, name, path) : after_;
    const record = (part: typeof after_, side: string): RecordItem => ({ name, level: "board", fields: new Map(changed ? [["", side]] : []), parts: part?.index.length ? [part] : [] });
    if (before_) base.set(id, record(before_, "old"));
    if (after_) head.set(id, record(after_, "new"));
  }

  const left = moved ? undefined : comparePieces(a.left, b.left);
  // The Action takes at most 600 characters, and there are many kinds of things to leave out.
  const all = [...b.left.values()].reduce((sum, list) => sum + list.length, 0);
  if (left && left.text.length > 600) left.text = `Left out: ${count(all, "thing")} of ${b.left.size} kinds.${left.differs ? " Some of them differ." : ""}`;
  if (left) remarks.push(left);
  const counts = (pieces: Board["left"]) => new Map([...pieces].map(([noun, list]) => [noun, list.length]));
  const unseen = moved && notCompared(counts(a.left), counts(b.left));
  if (unseen) remarks.push(unseen);
  if (!sameFormat) remarks.push({
    kind: "not_compared", differs: unsaid > 0,
    text: "The files are from different KiCad versions." + (unsaid ? ` ${count(unsaid, "setting")} that only one of them has ${unsaid === 1 ? "was" : "were"} not compared.` : ""),
  });
  const notes = ["KiCad board in millimeters, as in the file. Tracks are shown as center lines. Copper fills are not drawn, and texts are small crosses."];
  const documents: [Document, Document] = [{ items: base, notes }, { items: head, notes, joined }];
  return { documents, remarks, moved };
}
