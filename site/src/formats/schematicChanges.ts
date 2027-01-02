// Compare two schematics. Things that moved together are one change, and a connection is a change of its own only when
// other pins are joined.
import type { EntityChange } from "../types.ts";
import type { Point } from "./entities.ts";
import type { Item } from "./kicad/kicad.ts";
import { apart, collect, grouped, leftPieces, listed, nearPoint, nouns, pairKeys, pairPlaces, quoted, sameShape, show, tally, turnBetween, type Edit } from "./kicadChanges.ts";
import { count } from "./remarks.ts";
import type { Pin, Placed, Schematic } from "./kicad/schematic.ts";
import { netsOf, type Net } from "./schematicNets.ts";

type Pair<T> = [T, T];
const far = (p: Item, q: Item) => apart(p.points[0], q.points[0]);
const titles: Record<string, string> = {
  label: "Label", global_label: "Global label", hierarchical_label: "Hierarchical label", directive_label: "Net class label",
  bus: "bus line", junction: "junction", no_connect: "no-connect flag",
};
const titled = (label: Item) => `${titles[label.kind]} ${label.name || "without text"}`;
const automatic = ({ name }: Placed) => name.startsWith("#"); // a power symbol, which KiCad numbers
const called = (one: Placed) => (automatic(one) ? `Power symbol ${one.value}` : one.name || one.library || "Symbol");
const order = new Intl.Collator("en", { numeric: true }).compare;

// Fields that a person adds, and flags that are not usual. KiCad itself adds the description and writes the simulation anew.
const inEvery = (field: string) => /^(“(?!Description”|Sim\.|Spice_|ki_)|do not populate$|excluded from (?!simulation)|body style$|function of pin )/.test(field);

// A wire that was split or joined where another one begins looks the same. It counts only when a part of it has nothing
// on the other side.
function covered(one: Item, others: Item[]) {
  const { kind, layer, points: [a, b] } = one;
  if (one.points.length > 2) return others.some((other) => other.kind === kind && other.layer === layer && sameShape(one, other));
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]], long = Math.hypot(dx, dy);
  if (!long) return true;
  const on = ([x, y]: Point) => Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / long < 2e-4;
  const along = ([x, y]: Point) => ((x - a[0]) * dx + (y - a[1]) * dy) / long;
  const spans = others.filter((o) => o.kind === kind && o.layer === layer && o.points.every(on)).map(({ points }) => points.map(along).sort((p, q) => p - q)).sort((p, q) => p[0] - q[0]);
  let to = 0;
  for (const [from, end] of spans) if (from <= to + 2e-4) to = Math.max(to, end);
  return to >= long - 2e-4;
}

// The references of a symbol for the uses of this sheet that both files know
function referencesOf(p: Placed, q: Placed) {
  const both = [...p.references.keys()].filter((use) => q.references.has(use)).sort();
  if (!both.length) return [p.name, q.name];
  const [before, after] = [p, q].map(({ references }) => both.map((use) => references.get(use)!)), names = (list: string[]) => [...new Set(list)].sort(order).join(", ");
  // Two uses can swap their references. Then they stand in the order of the uses.
  return names(before) === names(after) ? [before.join(", "), after.join(", ")] : [names(before), names(after)];
}

export function compareSchematics(a: Schematic, b: Schematic) {
  const { program } = b, { box } = program, sameFormat = a.version === b.version || program.up || !!program.missing; // KiCad 5 and older write the same fields
  const { draw, row, edited, fieldEdits, documents, versions, skip } = collect(program, sameFormat, inEvery);
  const onSheet = (layer: string) => (layer ? " on sheet " + layer : ""); // where the file has several

  // What moved by the same distance is one row.
  const moves = new Map<string, { mm: number; by: Point; things: { name: string; id: string; from: Point; to: Point; last: number }[] }>();
  function moved(name: string, id: string, from: Point, to: Point, last = 0) {
    const by = [0, 1].map((k) => +(to[k] - from[k]).toFixed(4)) as Point;
    if (!moves.has(by.join())) moves.set(by.join(), { mm: apart(from, to), by, things: [] });
    moves.get(by.join())!.things.push({ name, id, from, to, last });
  }

  const sheetEdits = fieldEdits(a.fields, b.fields);
  const whole = program.up ? "Schematic" : "Sheet"; // what one file is
  if (sheetEdits.length) draw("sheet", whole, [], [], []);
  for (const edit of sheetEdits) row(whole, ["sheet"], { category: "property_changed", ...edit });

  // Symbols and the boxes of other sheets
  const farther = (p: Placed, q: Placed) => apart(p.at, q.at) + (p.library === q.library ? 0 : 1e5) + (p.name === q.name ? 0 : 1e4);
  const unit = (one: Placed) => String(one.fields.get("unit"));
  const symbols = pairKeys(a.symbols, b.symbols, [
    (s) => s.id, (s) => (automatic(s) ? s.value : s.name + "\n" + s.library) + "\n" + unit(s), (s) => (automatic(s) ? "" : s.name + "\n" + unit(s)),
    (s) => (s.id ? "" : [s.library, unit(s), show(s.fields.get("sheet")), ...s.at].join("\n")), // Eagle has no ids, so a new name at the same place
  ], farther);
  const sheets = pairKeys(a.sheets, b.sheets, [(s) => s.id, (s) => s.name, (s) => s.value], farther);
  const partners = new Map<Pin, Pin>(), owners = new Map<Pin, string>(), libraries = new Map<string, { names: string[]; ids: string[]; details: Map<string, Edit> }>();

  const layout: { name: string; id: string; details: EntityChange[] }[] = [];
  function placed([p, q]: Pair<Placed>, id: string, kind: "symbol" | "sheet") {
    const name = kind === "sheet" ? `${box} ${q.name || q.value}` : called(q), found: Edit[] = [], looks: Edit[] = [];
    const turn = p.mirrored === q.mirrored ? turnBetween(p.turn, q.turn) : 0;
    const side = (one: Placed) => `${one.turn}°${one.mirrored ? ", mirrored" : ""}`;
    if (p.mirrored !== q.mirrored) found.push({ field: "orientation", before: side(p), after: side(q) });
    if (kind === "symbol") {
      const [before, after] = referencesOf(p, q);
      if (before !== after && !(automatic(p) && automatic(q))) found.push({ field: "reference", before, after });
    } else if (p.name !== q.name) found.push({ field: "name", before: p.name, after: q.name });
    if (p.value !== q.value) found.push({ field: kind === "sheet" ? (program.up ? "module" : "file") : "value", before: p.value || undefined, after: q.value || undefined });
    if (p.library !== q.library) {
      // The same symbol can come from another library.
      const [[lib, symbol], [lib2, symbol2]] = [p, q].map(({ library }) => library.split(/:(.*)/s));
      found.push(symbol === symbol2 ? { field: "symbol library", before: lib, after: lib2 } : { field: "library symbol", before: p.library, after: q.library });
    }
    for (const edit of fieldEdits(p.fields, q.fields)) (edit.field === "size (mm)" ? looks : found).push(edit);
    for (const key of new Set([...p.labels.keys(), ...q.labels.keys()])) {
      const [x, y] = [p.labels.get(key), q.labels.get(key)], title = key.toLowerCase() + " text ";
      if (!x || !y) {
        // Without its text there is nothing to see, and the text itself is an edit of its own.
        const other = x ? q : p;
        if (/^(Reference|Name)$/.test(key) ? other.name : /^(Value|File)$/.test(key) ? other.value : other.fields.has(`“${key}”`))
          sameFormat ? looks.push({ field: title.trim(), before: x ? "shown" : "hidden", after: y ? "shown" : "hidden" }) : skip();
        continue;
      }
      if (x.points.length && y.points.length) {
        const [from, to] = [x.points[0], y.points[0]];
        if (!nearPoint(from, to)) looks.push({ field: title + "place (mm)", before: show(from), after: show(to) });
        if (turnBetween(x.turn, y.turn)) looks.push({ field: title + "turn (°)", before: show([x.turn]), after: show([y.turn]) });
      }
      looks.push(...fieldEdits(x.fields, y.fields, key.toLowerCase() + " "));
    }

    // The drawing and the pins. Those of a symbol come from the library, so they are one change for all its uses.
    const parts = pairPlaces(p.contents, q.contents, ({ kind, name, points }) => [kind, kind === "line" || kind === "rect" ? "" : name, points.length].join("\n"));
    const more = pairKeys(parts.gone, parts.come, [({ kind, name }) => (kind === "pin" ? name : "")], (x, y) => apart(x.points[0], y.points[0]));
    const details: Edit[] = [], went = new Set(more.pairs.filter(([x, y]) => !nearPoint(x.points[0], y.points[0])).map(([x]) => x));
    for (const [x, y] of [...parts.pairs, ...more.pairs]) {
      const title = y.kind === "pin" ? `pin ${y.name || "without a number"} ` : (nouns[y.kind] ?? y.kind) + " ";
      if (went.has(x)) (kind === "sheet" ? looks : details).push({ field: title + "place (mm)", before: show(x.points[0]), after: show(y.points[0]) });
      if (y.kind === "pin" && kind === "symbol" && turnBetween(x.turn, y.turn)) details.push({ field: title + "direction (°)", before: show([x.turn]), after: show([y.turn]) });
      details.push(...fieldEdits(x.fields, y.fields, title));
    }
    const pinsOf = (list: Item[]) => list.filter(({ kind }) => kind === "pin").map(({ name }) => name).sort(order);
    const [lost, gained] = [more.gone, more.come].map(pinsOf);
    if (lost.length || gained.length) details.push({ field: "pins", before: lost.length ? `${listed(lost)} gone` : undefined, after: gained.length ? `${listed(gained)} new` : undefined });
    const [less, added] = [more.gone, more.come].map((list) => list.filter(({ kind }) => kind !== "pin"));
    if (less.length || added.length) {
      const [before, after] = [less, added].map((list) => tally(list) || undefined);
      details.push(before === after ? { field: "drawing", before: undefined, after: before + " changed" } : { field: "drawing", before, after });
    }
    if (kind === "sheet") found.push(...details);
    else if (details.length) {
      const key = p.library + "\n" + q.library;
      if (!libraries.has(key)) libraries.set(key, { names: [], ids: [], details: new Map() });
      const same = libraries.get(key)!;
      same.names.push(name);
      same.ids.push(id);
      for (const edit of details) same.details.set(JSON.stringify(edit), edit);
    }

    if (looks.length) layout.push({ name, id, details: looks.map((edit) => ({ name, category: "property_changed", ...edit })) });

    const pins = new Map<string, Pin[]>();
    for (const pin of q.pins) pins.set(pin.key, [...(pins.get(pin.key) ?? []), pin]);
    for (const pin of p.pins) {
      const other = pins.get(pin.key)?.shift();
      if (other) partners.set(pin, other);
    }
    for (const pin of [...p.pins, ...q.pins]) owners.set(pin, `${name} pin ${pin.key}`);

    const moving = !nearPoint(p.at, q.at) && show(p.fields.get("sheet")) === show(q.fields.get("sheet"));
    draw(id, kind === "sheet" ? `${name} (${q.value})` : automatic(q) ? name : [name, q.value].filter(Boolean).join(" · "),
      [kind === "sheet" ? box + "s" : q.power ? "Power" : "Symbols"], p.lines, q.lines, moving || turn > 0 || found.length + looks.length + details.length > 0);
    if (turn) row(name, [id], {
      category: "position_modified", before: [...p.at, 0], after: [...q.at, 0],
      evidence: { world_translation_mm: +apart(p.at, q.at).toFixed(6), world_rotation_deg: turn },
    });
    else if (moving) moved(name, id, p.at, q.at, +automatic(q));
    for (const edit of found) edited(name, id, edit);
  }
  symbols.pairs.forEach((pair, i) => placed(pair, "symbol " + i, "symbol"));
  sheets.pairs.forEach((pair, i) => placed(pair, "sheet " + i, "sheet"));
  // Where texts and the pins of a sheet stand changes nothing else, so it is one row.
  if (layout.length) row(listed(layout.map(({ name }) => name)), layout.map(({ id }) => id), { category: "property_changed", field: "layout", after: "texts or sheet pins placed or styled differently" }, layout.flatMap(({ details }) => details));
  for (const [key, { names, ids, details }] of libraries) {
    const library = key.split("\n")[1], all = [...details.values()];
    row(`Library symbol ${library}, ${listed(names)}`, ids, { category: "property_changed", ...(all.length === 1 ? all[0] : { field: "contents", after: `${all.length} differences: ${listed(all.map(({ field }) => field))}` }) },
      all.map((edit) => ({ name: library, category: "property_changed", ...edit })));
  }

  // Labels and texts, each with its place. Those that name another net now are kept.
  const renamed = new Set<unknown>();
  const texts = (from: Item[], to: Item[], tag: (item: Item) => string, name: (item: Item) => string, path: string) => {
    const known = pairKeys(from, to, [(item) => item.id], far);
    const spot = pairPlaces(known.gone, known.come, (item) => tag(item) + "\n" + item.name), again = pairPlaces(spot.gone, spot.come, tag);
    const close = pairKeys(again.gone, again.come, [(item) => tag(item) + "\n" + item.name], far);
    [...known.pairs, ...spot.pairs, ...again.pairs, ...close.pairs].forEach(([p, q], i) => {
      const id = path + i, turn = turnBetween(p.turn, q.turn), went = !nearPoint(p.points[0], q.points[0]);
      const found = fieldEdits(p.fields, q.fields).filter(({ field }) => !turn || field !== "text alignment");
      if (p.name !== q.name) {
        found.unshift({ field: "text", before: p.name, after: q.name });
        renamed.add(p).add(q);
      }
      if (p.kind !== q.kind) found.unshift({ field: "kind", before: titles[p.kind], after: titles[q.kind] });
      if (turn) found.push({ field: "turn (°)", before: show([p.turn]), after: show([q.turn]) });
      draw(id, name(q), [path], p.lines, q.lines, went || found.length > 0);
      if (went) moved(name(q), id, p.points[0], q.points[0]);
      for (const edit of found) edited(edit.field === "text" ? name(p) : name(q), id, edit);
    });
    for (const item of [...close.gone, ...close.come]) renamed.add(item);
    for (const [list, category] of [[close.gone, "removed"], [close.come, "added"]] as const)
      for (const [key, same] of grouped(list, (item) => tag(item) + "\n" + item.name)) {
        const lines = same.flatMap((item) => item.lines), id = draw([category, path, key].join("\n"), name(same[0]), [path], category === "removed" ? lines : undefined, category === "added" ? lines : undefined);
        row((same.length > 1 ? `${same.length} × ` : "") + name(same[0]) + onSheet(same[0].layer), [id], { category });
      }
  };
  texts(a.labels, b.labels, ({ kind, layer }) => kind + layer, titled, "Labels");

  // Connections. Nets are paired by the pins that both files have, and a pin that is now in the partner of another net has
  // another connection. Nets with the same name go first.
  const before = a.nets ?? netsOf(a), after = b.nets ?? netsOf(b), [old, now] = [before.of, after.of];
  const shared = new Map<Net, Map<Net, number>>();
  for (const [p, q] of partners) {
    const [from, to] = [old.get(p)!, now.get(q)!];
    if (!shared.has(from)) shared.set(from, new Map());
    shared.get(from)!.set(to, (shared.get(from)!.get(to) ?? 0) + 1);
  }
  const known = new Set(partners.values()), same = new Map<Net, Net>(), taken = new Set<Net>();
  const named = (p: Net, q: Net) => +p.names.some(({ text }) => q.names.some((other) => other.text === text));
  for (const [from, to] of [...shared].flatMap(([from, all]) => [...all].map(([to, n]) => [from, to, n, named(from, to)] as const)).sort((x, y) => y[3] - x[3] || y[2] - x[2]))
    if (!same.has(from) && !taken.has(to)) {
      same.set(from, to);
      taken.add(to);
    }
  for (const [nets, list, kind] of [[old, [symbols.gone, sheets.gone], "-"], [now, [symbols.come, sheets.come], "+"]] as const)
    list.forEach((all, i) => all.forEach((one) => one.pins.forEach((pin) => nets.has(pin) && owners.set(pin, `${i ? `${box} ${one.name}` : called(one)} pin ${pin.key}`))));
  const other = new Set([...partners].flatMap(([p, q]) => (same.get(old.get(p)!) === now.get(q) ? [] : [p, q])));
  // A net can also get another name without an edit of a label, when a label is on another wire now.
  for (const [p, q] of partners) if (p.power && q.power && p.power !== q.power) renamed.add(p).add(q);
  for (const pin of [...old.keys(), ...now.keys()]) if (!partners.has(pin) && !known.has(pin)) renamed.add(pin);
  const less = (one: Net, two: Net) => one.names.some(({ text, of }) => !renamed.has(of) && !two.names.some((name) => name.text === text));
  const elsewhere = new Set([...same].filter(([from, to]) => less(from, to) || less(to, from)).map(([from]) => from));
  const title = ({ names, pins }: Net) => {
    if (names.length) return [...new Set(names.map(({ text }) => text))].sort(order).join(", ");
    if (pins.length < 2) return "not connected";
    const stayed = pins.filter((pin) => !other.has(pin)), [first] = (stayed.length ? stayed : pins).map((pin) => owners.get(pin)!).sort(order);
    return "net of " + first;
  };
  const joined = new Map<string, { before: string; after: string; pins: Pair<Pin>[] }>();
  for (const [p, q] of partners) {
    if (!other.has(p) && !elsewhere.has(old.get(p)!)) continue;
    const [before, after] = [title(old.get(p)!), title(now.get(q)!)], key = before + "\n" + after;
    if (!joined.has(key)) joined.set(key, { before, after, pins: [] });
    joined.get(key)!.pins.push([p, q]);
  }
  for (const { from, to, lines } of b.renamed ?? [])
    row("Net " + from, [draw("name\n" + to, to, ["Connections"], ...lines)], { category: "metadata_changed", field: "name", before: from, after: to });
  const ring = ({ at, shown: [x, y] = at }: Pin): Point[] => [[x - 1, y], [x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]];
  for (const [key, { before, after, pins }] of joined) {
    const all = pins.map(([, q]) => owners.get(q)!).sort(order);
    row(listed(all), [draw("net\n" + key, after, ["Connections"], pins.map(([p]) => ring(p)), pins.map(([, q]) => ring(q)))],
      { category: "property_changed", field: "connection", before, after }, all.map((name) => ({ name, category: "property_changed", field: "connection", before, after })));
  }

  // What came or went, with what it is connected to
  const lone = (one: Placed) => (automatic(one) ? called(one) : [one.name || "Symbol", one.value, one.library].filter(Boolean).join(" · "));
  for (const [lists, category, nets] of [[[symbols.gone, sheets.gone], "removed", old], [[symbols.come, sheets.come], "added", now]] as const)
    lists.forEach((list, i) => {
      const all = list.map((one, n) => ({ one, key: [category, i ? "sheet" : "symbol", n].join(" "), name: i ? `${box} ${one.name} (${one.value})` : lone(one) }));
      for (const [name, same] of grouped(all, ({ name, key, one }) => (i || !automatic(one) ? key : name))) {
        const ids = same.map(({ one, key }) => draw(key, same[0].name, [i ? box + "s" : one.power ? "Power" : "Symbols"], category === "removed" ? one.lines : undefined, category === "added" ? one.lines : undefined));
        row((same.length > 1 ? `${same.length} × ` : "") + same[0].name, ids, { category },
          same.flatMap(({ one }) => one.pins.map((pin) => ({ name: owners.get(pin) ?? name, category, field: "connection", [category === "added" ? "after" : "before"]: title(nets.get(pin)!) }))));
      }
    });

  texts(a.texts, b.texts, ({ layer }) => layer, ({ name }) => "Text " + quoted(name), "Texts");

  // Wires, buses, junctions, no-connect flags and graphics
  const spots = [old, now].map((nets) => new Map([...nets.keys()].map((pin) => [pin.at.join(), owners.get(pin)!])));
  const belongs = (kind: string, sides: Pair<Item[]>) => listed(sides.flatMap((items, i) => items.flatMap((item) => {
    const net = kind === "wire" && [before, after][i].at(item);
    return net && (net.names.length || net.pins.length > 1) ? title(net) : kind === "no_connect" ? spots[i].get(item.points[0].join()) ?? [] : [];
  })));
  const drawing = (from: Item[], to: Item[], path: string, join: boolean) => {
    const known = pairKeys(from, to, [(item) => item.id && item.kind + item.id], far), spot = pairPlaces(known.gone, known.come, ({ kind, layer, points }) => [kind, layer, points.length].join());
    const there = (one: Item, others: Item[]) => (join ? covered(one, others) : others.some((other) => other.kind === one.kind && other.layer === one.layer && sameShape(one, other)));
    const [gone, come] = [spot.gone.filter((p) => !there(p, to)), spot.come.filter((q) => !there(q, from))];
    const noun = (kind: string) => (titles[kind] ?? nouns[kind] ?? kind).toLowerCase();
    const say = (kind: string, n: number, list: Pair<Item[]>) => [count(n, noun(kind)) + onSheet(list.flat()[0].layer), belongs(kind, list)].filter(Boolean).join(", ");
    const changed = new Set(come);
    const edits = new Map<string, { kind: string; edit: Edit; items: Pair<Item>[] }>();
    for (const [p, q] of [...known.pairs, ...spot.pairs]) {
      const found = fieldEdits(p.fields, q.fields), went = !sameShape(p, q) && !(there(p, to) && there(q, from));
      const shift = p.points.length === q.points.length && p.points.every((one, i) => nearPoint([one[0] + q.points[0][0] - p.points[0][0], one[1] + q.points[0][1] - p.points[0][1]], q.points[i]));
      if (went) found.push(shift ? { field: "moved", by: show(q.points[0].map((v, k) => +(v - p.points[0][k]).toFixed(4))) } : { field: "place", before: undefined, after: "drawn differently" });
      if (found.length) changed.add(q);
      for (const edit of found) {
        const key = JSON.stringify([q.kind, q.layer, edit]);
        if (!edits.has(key)) edits.set(key, { kind: q.kind, edit, items: [] });
        edits.get(key)!.items.push([p, q]);
      }
    }
    for (const [key, { kind, edit, items }] of edits) {
      const sides = [items.map(([p]) => p), items.map(([, q]) => q)] as Pair<Item[]>, name = say(kind, items.length, sides);
      const id = draw(path + key, name, [path], sides[0].flatMap(({ lines }) => lines), sides[1].flatMap(({ lines }) => lines));
      if (edit.field === "moved") moved(name, id, items[0][0].points[0], items[0][1].points[0]);
      else row(name, [id], { category: "property_changed", ...edit });
    }
    for (const [list, category] of [[gone, "removed"], [come, "added"]] as const)
      for (const [key, items] of grouped(list, ({ kind, layer }) => kind + layer)) {
        const lines = items.flatMap((item) => item.lines), [{ kind }] = items, name = say(kind, items.length, category === "removed" ? [items, []] : [[], items]);
        row(name, [draw([category, path, key].join("\n"), name, [path], category === "removed" ? lines : undefined, category === "added" ? lines : undefined)], { category });
      }
    for (const [kind, items] of grouped(to.filter((q) => !changed.has(q)), ({ kind }) => kind)) draw("still\n" + path + kind, noun(kind)[0].toUpperCase() + noun(kind).slice(1) + "s", [path], undefined, items.flatMap(({ lines }) => lines), false);
  };
  drawing(a.wires, b.wires, "Wires", true);
  drawing(a.marks, b.marks, "Junctions", false);
  drawing(a.shapes, b.shapes, "Graphics", false);

  for (const { mm, by, things } of moves.values()) {
    things.sort((p, q) => p.last - q.last); // parts are named before power symbols
    row(listed(things.map(({ name }) => name)), things.map(({ id }) => id), {
      category: "position_modified", evidence: { world_translation_mm: +mm.toFixed(6), world_rotation_deg: 0 },
      ...(things.length === 1 && { before: [...things[0].from, 0], after: [...things[0].to, 0] }),
    }, things.map(({ name, from, to }) => ({ name, category: "position_modified", field: "moved by", before: show(from), after: `${show(to)} (${show(by)} mm)` })));
  }

  // These are usual in every schematic, so they are only mentioned when they differ.
  const left = [a, b].map((one) => new Map(one.left)) as Pair<Schematic["left"]>;
  for (const noun of ["page number", "power symbol number", "automatic net name"])
    if (!leftPieces(...(left.map((all) => new Map([[noun, all.get(noun) ?? []]])) as typeof left))[0]?.differs) for (const all of left) all.delete(noun);
  return { documents: documents("schematic", program.schematic), remarks: [...(program.missing ? [{ kind: "not_compared" as const, text: program.missing, differs: false }] : []), ...leftPieces(...left), ...versions()] };
}
