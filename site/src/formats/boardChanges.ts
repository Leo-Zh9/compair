// Compare two boards. A footprint that moved is one change, and tracks that came or went are one for each layer and net.
import type { EntityChange } from "../types.ts";
import type { Board, Footprint, NetClass } from "./kicad/board.ts";
import type { Point } from "./entities.ts";
import { placeStep, type Item } from "./kicad/kicad.ts";
import {
  apart, collect, grouped, leftPieces, listed, middle, nearPoint, nouns, number, pairKeys, pairPlaces, quoted, sameShape, show, size, tally, turnBetween,
  type Edit, type Paired,
} from "./kicadChanges.ts";
import { count, notCompared } from "./remarks.ts";

// Logos can have the same name and lie on top of each other, so their sides, turns and layers count too.
function pairFootprints(old: Footprint[], now: Footprint[]) {
  const layers = new Map([...old, ...now].map((f) => [f, [...new Set(f.shapes.map(({ layer }) => layer))].sort().join()]));
  return pairKeys(old, now, [(f) => f.id, (f) => f.name && f.name + "\n" + f.library, (f) => f.name, (f) => f.path, (f) => (f.name ? "" : f.library),
    // Eagle has no ids, so a new name at the same place. In KiCad a footprint can have neither a name nor a library.
    (f) => (f.id && (f.name || f.library) ? "" : [f.library, f.value, ...f.at, f.turn].join("\n"))],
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

// The whole board at another place of the sheet: at least ten things and half of the smaller board are found again there, and none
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
  const next = spots(b, [0, 0]), after = new Set(next), all = spots(a, best.by);
  const found = all.filter((spot) => after.has(spot)).length, stayed = spots(a, [0, 0]).filter((spot) => after.has(spot)).length;
  if (found < 10 || found < Math.min(all.length, next.length) / 2 || stayed > found / 100) return undefined;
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

const worded = ({ name, value, fields }: Footprint, label: string) => (label === "Reference" ? !!name : label === "Value" ? !!value : fields.has(`“${label}”`));
const perLayer = (items: Item[]) => [...grouped(items, (item) => item.layer)].map(([layer, list]) => `${tally(list)} on ${layer || "no layer"}`).join(", ") || "none";
const net = (name: string) => name || "no net";

export function compareBoards(old: Board, now: Board) {
  const moved = sheetMove(old, now), a = moved?.board ?? old, b = now;
  const sameFormat = a.version === b.version, { program } = b, [front, back] = program.sides, print_ = program.footprint;
  const { draw, row, edited, fieldEdits, documents, versions, skip } = collect(program, sameFormat);

  const shifted = (title: string, from: Point, to: Point): Edit => ({
    field: `${title}place in the ${print_} (mm)`, before: show(from), after: show(to), by: show(from.map((v, k) => number(to[k] - v))),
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

  // The rules that a net class gives to its nets
  const classes = a.classes && b.classes && { old: a.classes, now: b.classes };
  if (classes) {
    const all = (one?: NetClass) => one && [...one.fields].map(([field, value]) => field.replace(" (mm)", "") + " " + show(value)).join(", ");
    const rules = [...new Set([...classes.old.keys(), ...classes.now.keys()])].flatMap((name): Edit[] => {
      const [p, q] = [classes.old.get(name), classes.now.get(name)];
      return p && q ? fieldEdits(p.fields, q.fields, `net class ${name}, `) : [{ field: "net class " + name, before: all(p), after: all(q) }];
    });
    if (rules.length) draw("net classes", "Net classes", [], [], []);
    for (const edit of rules) row("Board", ["net classes"], { category: "property_changed", ...edit });
  }
  const left = (side: Board) => (classes ? new Map([...side.left].filter(([noun]) => noun !== "net class")) : side.left);

  const prints = pairFootprints(a.footprints, b.footprints), swaps: { name: string; id: string; from: string; to: string; details: EntityChange[] }[] = [];
  prints.pairs.forEach(([p, q], i) => {
    const id = "footprint " + i, name = q.name || q.library || "Footprint", flip = p.back !== q.back, from = flip && !program.up ? flipped(p) : p;
    const found: { name: string; edit: Edit }[] = [];
    const say = (edit: Edit, which = name) => found.push({ name: which, edit });
    // The same footprint can come from another library.
    const [[lib, print], [lib2, print2]] = [p, q].map(({ library }) => library.includes(":") ? library.split(/:(.*)/s) : ["", library]), swapped = print !== print2;
    if (!swapped && lib !== lib2) say({ field: print_ + " library", before: lib || "none", after: lib2 || "none" });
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
      if (turnBetween(x.turn, y.turn) > placeStep) detail({ field: `turn in the ${print_} (°)`, before: show([x.turn]), after: show([y.turn]) }, pad);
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
        if (worded(from, key) !== worded(q, key)) continue; // it came or went with its words
        // Without its text there is nothing to see.
        if (sameFormat || program.up || /^(Reference|Value)$/.test(key)) say({ field: title.trim(), before: x ? "shown" : "hidden", after: y ? "shown" : "hidden" });
        else skip();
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
    draw(id, name, [q.back ? back : front], changed ? lines(p) : undefined, lines(q), changed);
    if (went) row(name, [id], {
      category: "position_modified", before: [...p.at, 0], after: [...q.at, 0],
      evidence: { world_translation_mm: +mm.toFixed(6), world_rotation_deg: flip ? 0 : +degrees.toFixed(6) },
    });
    const own = (field: string, before?: string, after?: string, all?: EntityChange[]) => row(name, [id], { category: "property_changed", field, before, after }, all);
    if (flip) own("side", `${p.back ? "back" : "front"}, at ${show([p.turn])}°`, `${q.back ? "back" : "front"}, at ${show([q.turn])}°`);
    if (renamed) own("reference", p.name, q.name);
    if (valued) own("value", p.value || undefined, q.value || undefined);
    if (swapped) swaps.push({ name, id, from: p.library, to: q.library, details: [{ name, category: "property_changed", field: print_, before: p.library, after: q.library }, ...details] });
    for (const { name: which, edit } of found) edited(which, id, edit);
  });
  for (const list of grouped(swaps, ({ from, to, details }) => [from, to, details.length > 1].join("\n")).values()) {
    const [{ from, to, details }] = list;
    row(listed(list.map(({ name }) => name)), list.map(({ id }) => id),
      { category: "property_changed", field: details.length > 1 ? print_ + " and its contents" : print_, before: from, after: to }, list.flatMap(({ details }) => details));
  }
  const linesOf = (items: Item[]) => items.flatMap((item) => item.lines);
  const lone = (f: Footprint) => [f.name || "Footprint", f.value, f.library].filter(Boolean).join(" · ");
  for (const [list, category] of [[prints.gone, "removed"], [prints.come, "added"]] as const)
    list.forEach((f, i) => {
      const lines = linesOf([...f.pads, ...f.shapes]);
      row(lone(f), [draw(category + " footprint " + i, f.name || f.library, [f.back ? back : front], category === "removed" ? lines : undefined, category === "added" ? lines : undefined)], { category });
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
    row(name, [draw(id, name, q.layer ? [q.layer] : [], linesOf(list.map(({ p }) => p)), linesOf(list.map(({ q }) => q)))], { category: "property_changed", ...edit });
  }
  perGroup(tracks, "tracks", (item) => [item.kind === "via" ? "via" : "", item.layer, item.net].join("\n"),
    (items) => `${count(items.length, items[0].kind === "via" ? "via" : "track")}${places(items[0])}, ${net(items[0].net)}`);

  // Graphics. Those on one layer are the outline of the board.
  const graphics = pairPlaces(a.shapes, b.shapes, ({ kind, layer, points }) => [kind, layer, points.length].join("\n"));
  const edge = (item: Item) => item.layer === program.edge;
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
    row("Board outline", [draw("outline", "Board outline", [program.edge], sides[0].lines, sides[1].lines)], { category: "property_changed", field: "shape", before: sides[0].text, after: sides[1].text });
  }
  const others = (list: Item[]) => list.filter((item) => !edge(item));
  perGroup({ pairs: [], gone: others(graphics.gone), come: others(graphics.come) }, "graphics", (item) => item.layer, (items) => tally(items) + on(items[0].layer));

  // Texts
  const sameText = pairPlaces(a.texts, b.texts, ({ name, layer }) => name + "\n" + layer);
  const again = pairPlaces(sameText.gone, sameText.come, ({ layer }) => layer);
  const close = pairKeys(again.gone, again.come, [(t) => t.id, (t) => t.name + "\n" + t.layer, (t) => (t.id ? "" : t.name)], (x, y) => apart(x.points[0], y.points[0]) + (x.name === y.name ? 0 : 1e6));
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
  const single = pairKeys(byId.gone, byId.come, [(z) => (from.has(z) ? onlyOld(z) : onlyNew(z))], () => 0);
  // Of several on one net, those that have half of their corners in common
  const spots = new Map([...single.gone, ...single.come].map((z) => [z, new Set(z.points.map((p) => p.map((v) => v.toFixed(4)).join()))]));
  const last = pairKeys(single.gone, single.come, [(z) => [z.net, z.layer, z.name].join("\n")], (p, q) => {
    const [x, y] = [spots.get(p)!, spots.get(q)!], same = [...x].filter((spot) => y.has(spot)).length / Math.max(x.size, y.size);
    return same < 0.5 ? Infinity : -same;
  });
  const titled = (z: Item) => `${z.fields.has("keepout tracks") || z.fields.has("keepout copperpour") ? "Keep-out zone" : program.zone}${z.name ? " " + quoted(z.name) : ""}${on(z.layer)}${z.net ? ", " + z.net : ""}`;
  const corners = (z: Item) => `${count(z.points.length, "corner")}, ${size(z.points)}`;
  [...zones.pairs, ...byId.pairs, ...single.pairs, ...last.pairs].forEach(([p, q], i) => {
    // Where its arcs are follows from the outline.
    const found = fieldEdits(p.fields, q.fields).filter(({ field }) => field !== "arcs at" || sameShape(p, q)), id = "zone " + i, name = titled(q);
    netOf(p, q, name);
    if (p.layer !== q.layer) found.push({ field: "layers", before: p.layer, after: q.layer });
    if (!sameShape(p, q)) {
      const far = p.points.length === q.points.length ? p.points.map((one, k) => apart(one, q.points[k])).filter((mm) => mm > placeStep) : [];
      found.unshift({ field: "outline", before: corners(p), after: corners(q) + (far.length ? `, ${far.length} moved up to ${number(Math.max(...far))} mm` : "") });
    }
    if (found.length) draw(id, name, [q.layer], p.lines, q.lines);
    else if (p.net === q.net) keep(q.layer, program.zone + "s", q);
    for (const edit of found) row(name, [id], { category: "property_changed", ...edit });
  });
  for (const [list, category] of [[last.gone, "removed"], [last.come, "added"]] as const)
    list.forEach((item, i) => oneSided([item], category, [category, "zone", i].join("\n"), titled(item)));

  // Nets. Where everything on one net is on another now and nothing else is, the net has a new name.
  const made = program.automatic, renumbered: [Item, Item, string][] = [];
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
    row(`${count(automatic, "net")} named by ${program.name}`, [id], { category: "metadata_changed", field: "name", before: all[0][0] + (automatic > 1 ? ", …" : ""), after: all[0][1] + (automatic > 1 ? ", …" : "") },
      all.map(([before, after]) => ({ name: "net", category: "metadata_changed", field: "name", before, after })));
  }

  // Which net is in another class now. A net is the one with the same copper, and without any the one with its name.
  if (classes) {
    const classOf = (side: Map<string, NetClass>) => new Map([...side].flatMap(([name, { nets }]) => [...nets].map((of) => [of, name] as const)));
    const [old, now] = [classOf(classes.old), classOf(classes.now)], moves = new Map<string, { before?: string; after?: string; names: Set<string>; gone: Set<string | undefined>; come: Set<string | undefined> }>();
    // A pad that goes from a net that lives on to a new one, or back, does not make these two the same net. A track in the same place does.
    const copper = new Set([...a.tracks, ...a.zones]);
    for (const { from, to, items } of nets.values()) if (now.has(from) !== old.has(to) && (now.has(from) ? became.get(from)!.has(from) : was.get(to)!.has(to)) && !items.some(([p]) => copper.has(p)))
      for (const [met, name, gone] of [[became, from, to], [was, to, from]] as const) if (met.get(name)!.delete(gone) && !met.get(name)!.size) met.delete(name);
    const other = (name: string, met: typeof was, back: typeof was) => {
      const found = met.get(name);
      return !found ? (back.has(name) ? undefined : name) : found.has(name) ? name : found.size === 1 ? [...found][0] : undefined;
    };
    const pairs = [...now.keys()].map((name) => ({ name, from: other(name, was, became), to: name as string | undefined }));
    // The nets that are gone, or that are now a part of another one
    for (const name of old.keys()) {
      const to = other(name, became, was);
      if (!to || !now.has(to) || other(to, was, became) !== name) pairs.push({ name, from: name, to });
    }
    for (const { name, from, to } of pairs) {
      const before = old.get(from ?? ""), after = now.get(to ?? "");
      if (!name || before === after || ((!before || !after) && ((before ? became : was).has(name) || (before ?? after) === "Default"))) continue;
      const key = before + "\n" + after, move = moves.get(key) ?? { before, after, names: new Set(), gone: new Set(), come: new Set() };
      moves.set(key, move);
      move.names.add("Net " + name), move.gone.add(from), move.come.add(to);
    }
    for (const [key, { before, after, names, gone, come }] of moves) {
      const id = draw("net class\n" + key, "Nets in " + (after ?? before), ["Nets"], linesOf(a.tracks.filter(({ net }) => gone.has(net))), linesOf(b.tracks.filter(({ net }) => come.has(net))));
      const edit = { category: "property_changed", field: "net class", before, after } as const;
      row(listed([...names]), [id], edit, [...names].map((name) => ({ name, ...edit })));
    }
  }

  for (const [key, { path, name, items }] of still) draw("still\n" + key, name, path, undefined, linesOf(items), false);

  const counts = (pieces: Board["left"]) => new Map([...pieces].map(([noun, list]) => [noun, list.length]));
  const unseen = moved && notCompared(counts(left(a)), counts(left(b)));
  return {
    documents: documents("board", program.board),
    remarks: [...(moved ? (unseen ? [unseen] : []) : leftPieces(left(a), left(b))), ...versions()], moved,
  };
}
