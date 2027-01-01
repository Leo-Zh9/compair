// Compare two layouts cell by cell. A cell that changed is listed once, however often it is placed.
import type { Change, EntityChange } from "../../types.ts";
import { elementAt, placesOf, sameGrid, type Cell, type Element, type Layout } from "./gds.ts";
import { areaOf, boxOf, difference, groups, maxWork, Near, shapeBox, tidy, union, type Box, type Ring } from "./gdsShapes.ts";
import { count } from "../remarks.ts";

// A cell in both files, or in one of them
export type Pair = { name: string; old?: Cell; now?: Cell };
type Edit = [field: string, before: string, after: string];
type Found = Element & { at: number; isNew: boolean; known: string }; // the name of a placed cell in the old file, or the words of a text
export type Row = Omit<Change, "level" | "occ"> & { cell?: Pair; layer: string; old: Element[]; now: Element[]; entities?: EntityChange[] };

const maxSingles = 200_000; // placements of arrays that are not the same in both files
const maxPairs = 250_000;
const listed = (all: string[], names = [...new Set(all)]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
const quoted = (text: string) => `“${text.replace(/\s+/g, " ").slice(0, 60)}”`;
const plural: Record<string, string> = { polygon: "shape", box: "box element", path: "path", text: "text", cell: "placed cell" };
function grouped<T>(list: T[], keyOf: (one: T) => string) {
  const found = new Map<string, T[]>();
  for (const one of list) if (!found.get(keyOf(one))?.push(one)) found.set(keyOf(one), [one]);
  return found;
}
const within = (a: Box, b: Box) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
const isShape = ({ kind }: Element) => kind !== "cell" && kind !== "text";
const tally = (list: Element[]) => [...grouped(list, ({ kind }) => plural[kind])].map(([noun, all]) => count(all.length, noun).replace(/boxs|xs$/, "xes")).join(", ");

const placing = ({ mirror, angle, scale, style }: Element) => [+mirror, angle, scale, style].join(" ");
const geometry = ({ points, width, ends, round }: Element) => (width || round ? [width, ends, round, points].join() : points.join());
const keyOf = (one: Found, name = one.known) =>
  one.kind === "cell" ? ["c", name, placing(one), one.columns, one.rows, one.points.join()].join("\n")
    : one.kind === "text" ? ["t", one.layer, name, placing(one), one.points.join()].join("\n")
      : one.kind[0] + one.kind[1] + one.layer + " " + geometry(one);
const fromFirst = ({ points }: Element) => points.map((v, i) => v - points[i % 2]);

function read(layout: Layout, at: number, former?: Map<string, string>): Found {
  const one = tidy(elementAt(layout, at));
  if (one.kind === "cell" && one.columns * one.rows === 1) one.points.length = 2;
  return Object.assign(one, { at, isNew: !!former, known: (one.kind === "cell" && former?.get(one.name)) || one.name });
}

// A number for all that a cell shows, whatever the names and the order in it. Two sums of 32 bits each
type Sign = (cell: Cell) => string;
function signs(layout: Layout): Sign {
  const known = new Map<Cell, string>();
  return function sign(cell) {
    if (known.has(cell)) return known.get(cell)!;
    let [a, b] = [0, 0];
    for (const at of cell.elements) {
      const one = read(layout, at), child = one.kind === "cell" && layout.cells.get(one.name), key = keyOf(one, child ? sign(child) : one.name);
      let [p, q] = [0xdeadbeef, 0x41c6ce57];
      for (let i = 0; i < key.length; i++) {
        p = Math.imul(p ^ key.charCodeAt(i), 2654435761);
        q = Math.imul(q ^ key.charCodeAt(i), 1597334677);
      }
      a = (a + Math.imul(p ^ (p >>> 16), 2246822507)) >>> 0;
      b = (b + Math.imul(q ^ (q >>> 13), 3266489909)) >>> 0;
    }
    known.set(cell, [a, b, cell.elements.length].join("-"));
    return known.get(cell)!;
  };
}

// Cells with the same name belong together, then those with the same contents, and then those that have half of them in
// common. A cell that holds all others can have any other name.
function pairCells(old: Layout, now: Layout, signOld: Sign, signNow: Sign) {
  const pairs: Pair[] = [];
  let gone = [...old.cells.values()].filter(({ name }) => !now.cells.has(name)), come = [...now.cells.values()].filter((cell) => {
    const same = old.cells.get(cell.name);
    if (same) pairs.push({ name: cell.name, old: same, now: cell });
    return !same;
  });
  const match = (found: (cell: Cell) => Cell | undefined) => {
    const taken = new Set<Cell>();
    gone = gone.filter((a) => {
      const b = found(a);
      if (!b || taken.has(b)) return true;
      taken.add(b);
      pairs.push({ name: b.name, old: a, now: b });
      return false;
    });
    come = come.filter((b) => !taken.has(b));
  };
  if (gone.length && come.length) {
    const same = grouped(come, signNow);
    match((a) => (a.elements.length ? same.get(signOld(a))?.shift() : undefined));
  }
  const few = (list: Cell[]) => list.reduce((sum, { elements }) => sum + elements.length, 0) < maxSingles;
  if (gone.length && come.length && few(gone) && few(come)) {
    const contents = (layout: Layout, cell: Cell) => cell.elements.map((at) => read(layout, at)).map((one) => keyOf(one, one.kind === "cell" ? "" : one.known));
    const owners = new Map<string, Map<Cell, number>>();
    for (const b of come) for (const key of contents(now, b)) {
      if (!owners.has(key)) owners.set(key, new Map());
      owners.get(key)!.set(b, (owners.get(key)!.get(b) ?? 0) + 1);
    }
    const likely = gone.flatMap((a) => {
      const shared = new Map<Cell, number>();
      for (const [key, all] of grouped(contents(old, a), (key) => key)) if ((owners.get(key)?.size ?? 0) < 20)
        for (const [b, n] of owners.get(key) ?? []) shared.set(b, (shared.get(b) ?? 0) + Math.min(n, all.length));
      return [...shared].map(([b, n]) => ({ a, b, part: n / Math.max(a.elements.length, b.elements.length) }));
    }).filter(({ part }) => part >= 0.5).sort((p, q) => q.part - p.part);
    const best = new Map<Cell, Cell>(), used = new Set<Cell>();
    for (const { a, b } of likely) if (!best.has(a) && !used.has(b)) {
      best.set(a, b);
      used.add(b);
    }
    match((a) => best.get(a));
  }
  const [[a, ...others], [b, ...more]] = [[gone, old] as const, [come, now] as const].map(([list, layout]) => {
    const inner = tops(layout);
    return list.filter((cell) => inner.has(cell.name));
  });
  if (a && b && !others.length && !more.length) match((cell) => (cell === a ? b : undefined));
  pairs.push(...gone.map((cell) => ({ name: cell.name, old: cell })), ...come.map((cell) => ({ name: cell.name, now: cell })));
  return pairs;
}
export function tops({ cells }: Layout) {
  const found = new Set(cells.keys());
  for (const { places } of cells.values()) for (const name of places.keys()) found.delete(name);
  return found;
}

function sameBytes(a: Layout, p: Cell, i: number, b: Layout, q: Cell, j: number) {
  const [from, other] = [p.elements[i], q.elements[j]], size = (p.elements[i + 1] ?? p.to) - from;
  if (size !== (q.elements[j + 1] ?? q.to) - other) return false;
  for (let k = 0; k < size; k++) if (a.bytes[from + k] !== b.bytes[other + k]) return false;
  return true;
}

// The best partners of the same kind, the closest first. All by the same way, if that is how they differ.
function closest(gone: Found[], come: Found[], alike: (one: Found) => string) {
  const pairs: [Found, Found][] = [], others = grouped(come, alike), done = new Set<Found>();
  for (const [key, as] of grouped(gone, alike)) {
    const bs = others.get(key) ?? [], order = (p: Found, q: Found) => p.points[0] - q.points[0] || p.points[1] - q.points[1];
    as.sort(order);
    bs.sort(order);
    const far = (a: Found, b: Found) => Math.hypot(a.points[0] - b.points[0], a.points[1] - b.points[1]);
    const together = as.length === bs.length && as.every((a, i) => [0, 1].every((k) => bs[i].points[k] - a.points[k] === bs[0].points[k] - as[0].points[k]));
    const all = together ? as.map((a, i) => ({ a, b: bs[i], far: 0 }))
      : as.length * bs.length > maxPairs ? [] : as.flatMap((a) => bs.map((b) => ({ a, b, far: far(a, b) }))).sort((p, q) => p.far - q.far);
    for (const { a, b } of all) if (!done.has(a) && !done.has(b)) {
      pairs.push([a, b]);
      done.add(a).add(b);
    }
  }
  return { pairs, gone: gone.filter((one) => !done.has(one)), come: come.filter((one) => !done.has(one)) };
}

export function compareLayouts(old: Layout, now: Layout) {
  const unit = sameGrid(old, now) * 1e6, signOld = signs(old), signNow = signs(now), pairs = pairCells(old, now, signOld, signNow);
  const former = new Map(pairs.flatMap((pair) => (pair.old && pair.now && pair.old.name !== pair.name ? [[pair.name, pair.old.name] as const] : [])));
  const rows: Row[] = [], changed = new Map<Pair, Set<number>>(); // elements of the new file that have a row
  const work = { left: maxWork };
  let again = 0; // shapes that are written in another way and cover the same area, and repeated things

  const um = (v: number) => String(+(v * unit).toFixed(6)), distance = (v: number) => String(+(v * unit < 0.01 ? (v * unit).toPrecision(2) : (v * unit).toFixed(3)));
  const spot = ({ points }: Element) => um(points[0]) + ", " + um(points[1]);
  const size = (box: Box) => `${um(box[2] - box[0])} × ${um(box[3] - box[1])} µm`;
  const turned = ({ angle, mirror, scale, style }: Element) => [angle + "°", mirror && "mirrored", scale !== 1 && "× " + scale, /absolute.*/.exec(style)?.[0]].filter(Boolean).join(", ");
  const lettering = (one: Element) => {
    const bits = parseInt(one.style) || 0;
    return `${turned(one)}, ${["top", "middle", "bottom"][(bits >> 2) & 3] ?? ""} ${["left", "center", "right"][bits & 3] ?? ""}, font ${bits >> 4}`;
  };
  function outline(list: Element[]) {
    const all = size(union(list.map(shapeBox)));
    if (list.length > 1) return `${tally(list)}, ${all}`;
    const { kind, points, width } = list[0], n = count(points.length / 2, kind === "path" ? "point" : "corner");
    return kind === "path" ? `path, ${um(Math.abs(width))} µm wide, ${n}, ${all}` : `${kind === "box" ? "box element, " : ""}${n}, ${all}`;
  }

  function compareCell(pair: Pair, a: Cell, b: Cell) {
    const partly = new Set<number>(), stayed: Found[] = []; // arrays with placements that did not change, and those placements
    const name = pair.name, add = (row: Omit<Row, "cell">) => {
      rows.push({ ...row, cell: pair });
      if (!changed.has(pair)) changed.set(pair, new Set());
      for (const one of row.now) if (!partly.has((one as Found).at)) changed.get(pair)!.add((one as Found).at);
    };
    // What did not change is mostly at the same place of the list, and is not even read.
    let from = 0, [i, j] = [a.elements.length, b.elements.length];
    if (old.factor === now.factor && !former.size) {
      while (from < i && from < j && sameBytes(old, a, from, now, b, from)) from++;
      while (i > from && j > from && sameBytes(old, a, i - 1, now, b, j - 1)) i--, j--;
    }
    if (from === i && from === j) return;
    const before = new Map<string, number | number[]>(), same: number[] = [];
    for (let k = from; k < i; k++) {
      const key = keyOf(read(old, a.elements[k])), list = before.get(key);
      if (list === undefined) before.set(key, a.elements[k]);
      else if (typeof list === "number") before.set(key, [list, a.elements[k]]);
      else list.push(a.elements[k]);
    }
    let come: Found[] = [];
    for (let k = from; k < j; k++) {
      const one = read(now, b.elements[k], former), key = keyOf(one), list = before.get(key);
      if (list === undefined) come.push(one);
      else {
        same.push(one.at);
        if (typeof list === "number" || list.length < 2) before.delete(key);
        else list.pop();
      }
    }
    let gone = [...before.values()].flat().map((at) => read(old, at));
    if (!gone.length && !come.length) return;

    // Arrays as single placements
    const many = (list: Found[]) => list.reduce((sum, { columns, rows }) => sum + columns * rows, 0);
    if ([...gone, ...come].some(({ columns, rows }) => columns * rows > 1) && many(gone) <= maxSingles && many(come) <= maxSingles) {
      const single = (list: Found[]) => list.flatMap((one) => (one.kind === "cell" ? [...placesOf(one)] : one));
      const rest = grouped(single(gone), (one) => keyOf(one));
      come = single(come).filter((one) => {
        const other = rest.get(keyOf(one))?.pop();
        if (other) {
          partly.add(one.at);
          stayed.push(one);
        }
        return !other;
      });
      gone = [...rest.values()].flat();
    }

    // What lies on top of the same thing, and the shapes around those that differ
    const shapes = [gone, come].map((list) => list.filter(areaOf)), all = shapes.flat(), boxes = all.map(shapeBox);
    const layers = new Map([...grouped(all.map((one, i) => ({ one, i })), ({ one }) => one.layer)].map(([layer, list]) => {
      const own = list.map(({ i }) => boxes[i]), found = groups(own), clusters = found.map((group) => group.map((k) => list[k].i)), cluster = new Map(found.flatMap((group, k) => group.map((i) => [i, k])));
      return [layer, { clusters, near: new Near(own), cluster, both: clusters.map((): Ring[] => []) }];
    }));
    const others = new Map([...gone, ...come].filter((one) => !areaOf(one)).map((one) => [keyOf(one), false]));
    const placed = new Set([...gone, ...come].map(({ kind, known }) => kind === "cell" && known));
    const meet = (one: Found) => {
      const list = one.kind === "cell" && placed.has(one.known) && many([one]) <= maxSingles ? placesOf(one) : [one];
      for (const place of list) if (others.has(keyOf(place))) others.set(keyOf(place), true);
    };
    if (all.length || others.size)
      for (const at of [...b.elements.slice(0, from), ...same, ...b.elements.slice(j)]) {
        const one = read(now, at, former), on = layers.get(one.layer), area = areaOf(one);
        if (on && area) for (const k of new Set([...on.near.touching(shapeBox(one))].map((i) => on.cluster.get(i)!))) on.both[k].push(...area);
        if (!area && others.size) meet(one);
      }
    stayed.forEach(meet);
    [gone, come] = [gone, come].map((list) => list.filter((one) => {
      const repeated = others.get(keyOf(one));
      if (repeated) again++;
      return !repeated;
    }));

    // The same area in other pieces is no change. Of an area that differs, only the pieces at the difference are.
    const settled = new Set<Found>();
    for (const [layer, { clusters, both }] of layers) clusters.forEach((group, k) => {
      const [as, bs] = [false, true].map((side) => group.map((i) => all[i]).filter(({ isNew }) => isNew === side));
      const owner: Found[] = [], [before, after] = [as, bs].map((list) => list.flatMap((one) => areaOf(one)!.map((ring) => (owner.push(one), ring))));
      const found = difference(before, after, both[k], work);
      if (found) {
        const differ = new Set([...found.changed].map((i) => owner[i]));
        // A shape that grew holds the former one, which is part of the same change.
        for (const [inner, outer] of [[as, bs], [bs, as]]) {
          const grown = outer.filter((one) => differ.has(one)).map(shapeBox), near = new Near(grown);
          for (const one of grown.length ? inner : []) {
            const box = shapeBox(one);
            if ([...near.touching(box)].some((i) => within(box, grown[i]))) differ.add(one);
          }
        }
        for (const one of [...as, ...bs]) if (!differ.has(one)) {
          settled.add(one);
          again++;
        }
      } else {
        for (const one of [...as, ...bs]) settled.add(one);
        add({ name: `${tally([...as, ...bs])} on layer ${layer} in ${name}`, category: "geometry_inconclusive", layer, old: as, now: bs });
      }
    });
    [gone, come] = [gone, come].map((list) => list.filter((one) => !settled.has(one)));

    const names = (list: Found[], layer = list[0].layer) => {
      const what = list[0].kind === "cell" ? `${many(list)} × ${listed(list.map((one) => one.name))}`
        : list[0].kind === "text" ? `Text ${listed(list.map((one) => quoted(one.name)))}` : tally(list);
      return `${what}${layer ? " on layer " + layer : ""} in ${name}`;
    };
    // Another property at the same place
    function edited(same: (one: Found) => string, edits: (p: Found, q: Found) => Edit[]) {
      const rest = grouped(come, same), pairs: [Found, Found][] = [], done = new Set<Found>();
      for (const one of gone) {
        const other = rest.get(same(one))?.pop();
        if (!other) continue;
        pairs.push([one, other]);
        done.add(one).add(other);
      }
      [gone, come] = [gone, come].map((list) => list.filter((one) => !done.has(one)));
      const found = pairs.flatMap((pair) => edits(...pair).map((edit) => ({ pair, edit })));
      for (const list of grouped(found, ({ pair: [p, q], edit }) => JSON.stringify([p.kind, edit, edit[0] === "layer" ? "" : q.layer])).values()) {
        const { pair: [, q], edit: [field, before, after] } = list[0], [as, bs] = [0, 1].map((side) => list.map(({ pair }) => pair[side]));
        add({ name: names(bs, field === "layer" ? "" : q.layer), category: "property_changed", field, before, after, layer: q.layer, old: as, now: bs });
      }
    }
    const only = (test: (one: Found) => boolean, key: (one: Found) => string) => (one: Found) => (test(one) ? key(one) : "none " + one.at + one.isNew);
    edited(only(isShape, geometry), (p, q) => [
      ...(p.layer === q.layer ? [] : [["layer", p.layer, q.layer] as Edit]),
      ...(p.kind === q.kind ? [] : [["kind", plural[p.kind], plural[q.kind]] as Edit]),
    ]);
    edited(only(({ kind }) => kind === "cell", (one) => placing(one) + one.points), (p, q) => {
      const [c, d] = [old.cells.get(p.name), now.cells.get(q.name)];
      if (c && d && signOld(c) === signNow(d)) return again++, [];
      return [["cell", p.name, q.name]];
    });
    for (const key of [(one: Found) => one.name + " " + one.points, (one: Found) => one.layer + " " + one.points])
      edited(only(({ kind }) => kind === "text", key), (p, q) => [
        ...(p.layer === q.layer ? [] : [["layer", p.layer, q.layer] as Edit]),
        ...(p.name === q.name ? [] : [["text", p.name, q.name] as Edit]),
        ...(placing(p) === placing(q) ? [] : [["size, turn and alignment", lettering(p), lettering(q)] as Edit]),
      ]);

    // Moved and turned. The same way for several things is one row, and many ways are one too.
    function moved(kind: (one: Found) => boolean, key: (one: Found) => string) {
      const found = closest(gone.filter(kind), come.filter(kind), key);
      const rest = new Set([...found.gone, ...found.come]);
      [gone, come] = [gone, come].map((list) => list.filter((one) => !kind(one) || rest.has(one)));
      for (const pairs of grouped(found.pairs, ([p]) => p.layer).values()) {
        const way = ([p, q]: [Found, Found]) => [q.points[0] - p.points[0], q.points[1] - p.points[1], ...(p.kind === "cell" && turned(p) !== turned(q) ? [turned(p), turned(q)] : [])].join();
        const far = ([p, q]: [Found, Found]) => Math.hypot(q.points[0] - p.points[0], q.points[1] - p.points[1]);
        const ways = grouped(pairs, way), rows = ways.size > 10 ? [pairs] : [...ways.values()];
        for (const list of rows) {
          const [[p, q]] = list, most = list.reduce((n, pair) => Math.max(n, far(pair)), 0), several = rows.length < ways.size;
          const angle = Math.abs((((q.angle - p.angle) % 360) + 540) % 360 - 180), flip = p.mirror !== q.mirror, turn = p.kind === "cell" && turned(p) !== turned(q);
          const how = several ? "" : [turn && !flip && angle && angle + "°", turn && flip && "mirrored", turn && p.scale !== q.scale && "resized"].filter(Boolean).join(" · ");
          const text = most ? `Moved ${several ? "up to " : ""}${distance(most)} µm${how && " · " + how}` : flip ? "Mirrored" : how === "resized" ? "Resized" : "Turned " + how;
          const at = (one: Found) => spot(one) + (turn ? " at " + turned(one) : "");
          add({
            name: names(list.map(([, q]) => q)), category: "position_modified", layer: q.layer, old: list.map(([p]) => p), now: list.map(([, q]) => q), field: "place (µm)",
            ...(list.length === 1 ? { before: at(p), after: at(q) } : several ? { after: `moved by up to ${distance(most)}` }
              : { before: turn ? turned(p) : undefined, after: `moved by ${um(q.points[0] - p.points[0])}, ${um(q.points[1] - p.points[1])}${turn ? " to " + turned(q) : ""}` }),
            evidence: { moved: text },
          });
        }
      }
    }
    moved(({ kind }) => kind === "cell", (one) => one.known + " " + one.columns + " " + one.rows + (one.columns * one.rows > 1 ? " " + fromFirst(one) : ""));
    moved(({ kind }) => kind === "text", (one) => one.layer + " " + placing(one) + " " + one.name);
    moved(isShape, (one) => one.layer + " " + one.kind + " " + geometry({ ...one, points: fromFirst(one) }));

    // Shapes that overlap in the old and the new file are one that got another outline.
    for (const [layer, list] of grouped([...gone, ...come].filter(isShape), (one) => one.layer)) {
      const reshaped = groups(list.map((one) => shapeBox(one))).map((group) => group.map((i) => list[i]))
        .map((group) => [group.filter(({ isNew }) => !isNew), group.filter(({ isNew }) => isNew)]).filter(([as, bs]) => as.length && bs.length);
      const alike = reshaped.length > 10 ? [reshaped] : grouped(reshaped, (pair) => pair.map(outline).join()).values();
      for (const same of alike) {
        const [as, bs] = [0, 1].map((side) => same.flatMap((pair) => pair[side])), [before, after] = reshaped.length > 10 ? [as, bs] : same[0];
        add({ name: names(bs), category: "property_changed", field: "outline", before: outline(before), after: outline(after), layer, old: as, now: bs });
        const done = new Set([...as, ...bs]);
        [gone, come] = [gone, come].map((list) => list.filter((one) => !done.has(one)));
      }
    }
    for (const [list, category] of [[gone, "removed"], [come, "added"]] as const)
      for (const group of grouped(list, (one) => (one.kind === "cell" ? "cell " + one.name : one.kind === "text" ? "text " + one.layer : one.layer)).values())
        add({ name: names(group), category, layer: group[0].layer, old: category === "removed" ? group : [], now: category === "added" ? group : [] });
  }

  const renamed: Pair[] = [];
  for (const pair of pairs) {
    const { old: a, now: b, name } = pair;
    if (a && b) {
      if (a.name !== b.name) renamed.push(pair);
      compareCell(pair, a, b);
    } else {
      const layout = a ? old : now, list = (a ?? b)!.elements.map((at) => read(layout, at));
      rows.push({ name: `Cell ${name}, ${list.length ? tally(list) : "empty"}`, category: a ? "removed" : "added", cell: pair, layer: "", old: a ? list : [], now: b ? list : [] });
      if (b) changed.set(pair, new Set(b.elements));
    }
  }
  const names = (list: Pair[], side: "old" | "now") => listed(list.map((pair) => pair[side]!.name));
  for (const list of renamed.length > 10 ? [renamed] : renamed.map((pair) => [pair]))
    rows.push({ name: list.length > 1 ? count(list.length, "cell") : "Cell " + list[0].old!.name, category: "metadata_changed", field: "name", before: names(list, "old"), after: names(list, "now"), layer: "", old: [], now: [],
      entities: list.map(({ old, now }) => ({ name: old!.name, category: "metadata_changed", field: "name", before: old!.name, after: now!.name })) });
  return { pairs, rows, changed, again, unit };
}
