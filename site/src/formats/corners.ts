// Say in one row how an outline changed. Its corners are matched along the line, from any first corner and in
// both directions, so that a new notch does not renumber the corners after it.
import type { EntityChange } from "../types.ts";
import { arcLength, bounds, tolerance as near, type Entity, type Point, type Shape } from "./entities.ts";
import { count } from "./remarks.ts";

type Corner = { at: Point; round: number; bend: { radius: number; sweep: number }; number: number; exact?: Corner }; // as its file has it
const sharp = { radius: 0, sweep: 0 };
const corners = ({ points, rounds, bends }: Shape, exact?: Shape): Corner[] => {
  const written = exact?.points.length === points.length ? corners(exact) : [];
  return points.map((at, i) => ({ at, round: rounds?.[i] ?? 0, bend: bends?.[i] ?? sharp, number: i + 1, exact: written[i] }));
};
// Read backward, the arc after a corner is the one that came before it.
const backward = (list: Corner[]) =>
  list.map((_, i) => {
    const corner = list[list.length - 1 - i], { radius, sweep } = list.at(list.length - 2 - i)!.bend;
    return { ...corner, bend: { radius, sweep: sweep && -sweep } };
  });
const bothWays = (list: Corner[]) => {
  const exact = list.every((corner) => corner.exact) ? backward(list.map((corner) => corner.exact!)) : [];
  return [list, backward(list).map((corner, i) => ({ ...corner, exact: exact[i] }))];
};
const from = <T>(list: T[], i: number) => [...list.slice(i), ...list.slice(0, i)];

const apart = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mm = (n: number) => +(n < 1 ? n.toPrecision(3) : n.toFixed(3)) + " mm";
const size = (shape: Shape) => {
  const [low, high] = shape.extents ?? bounds(shape.points);
  return { width: high[0] - low[0], height: high[1] - low[1], middle: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2] as Point, low, high };
};

// The corners of both that are at one place, as the longest run that has the same order in both
function kept(a: Corner[], b: Corner[], shift: Point, reach: number) {
  const cell = (v: number) => Math.floor(v / (10 * reach) + 0.37),
    [left, low] = b[0]?.at.map(cell) ?? [0, 0], // counted from here, as large numbers lose their last digits
    place = (x: number, y: number) => (cell(x) - left) * 2 ** 26 + cell(y) - low, // two cells can share a number, so the distance decides
    places = new Map<number, number[]>();
  b.forEach(({ at: [x, y] }, j) => {
    const key = place(x, y);
    if (!places.get(key)?.push(j)) places.set(key, [j]);
  });
  // Several corners at one place say nothing about the order.
  const partner = a.map(({ at: [x, y] }) => {
    const [u, v] = [x + shift[0], y + shift[1]];
    const found = [...new Set([-1, 1].flatMap((s) => [-1, 1].map((t) => place(u + s * reach, v + t * reach))))]
      .flatMap((key) => places.get(key) ?? []).filter((j) => apart(b[j].at, [u, v]) <= reach);
    return found.length === 1 ? found[0] : -1;
  });
  const uses = new Map<number, number>();
  for (const j of partner) uses.set(j, (uses.get(j) ?? 0) + 1);
  return partner.flatMap((j, i): [number, number][] => (j >= 0 && uses.get(j) === 1 ? [[i, j]] : []));
}
function longest(pairs: [number, number][]) {
  const ends: number[] = [], before: number[] = [];
  pairs.forEach(([, j], k) => {
    let low = 0;
    for (let high = ends.length; low < high; ) {
      const half = (low + high) >> 1;
      if (pairs[ends[half]][1] < j) low = half + 1;
      else high = half;
    }
    before[k] = low ? ends[low - 1] : -1;
    ends[low] = k;
  });
  const run: [number, number][] = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = before[k]) run.push(pairs[k]);
  return run.reverse();
}

// Corners at a place that several share, such as the ends of a slot that the line enters and leaves
function shared(gone: Corner[], come: Corner[], shift: Point): [number, number][] {
  if (!gone.length || !come.length || gone.length * come.length > 250_000) return [];
  const same = (i: number, j: number) => apart([gone[i].at[0] + shift[0], gone[i].at[1] + shift[1]], come[j].at) <= 2 * near;
  const wide = come.length + 1, length = new Uint32Array((gone.length + 1) * wide); // of the longest run from here
  for (let i = gone.length - 1; i >= 0; i--)
    for (let j = come.length - 1; j >= 0; j--)
      length[i * wide + j] = same(i, j) ? length[(i + 1) * wide + j + 1] + 1 : Math.max(length[(i + 1) * wide + j], length[i * wide + j + 1]);
  const run: [number, number][] = [];
  for (let i = 0, j = 0; i < gone.length && j < come.length; )
    if (same(i, j)) run.push([i++, j++]);
    else if (length[(i + 1) * wide + j] >= length[i * wide + j + 1]) i++;
    else j++;
  return run;
}

type Match = { a: Corner[]; b: Corner[]; run: [number, number][]; shift: Point };
function match(old: Shape, now: Shape, reach: number, exact: (Shape | undefined)[]): Match | undefined {
  const a = corners(old, exact[0]), b = corners(now, exact[1]), [was, is] = [old, now].map(size);
  const shifts: Point[] = [[0, 0], [is.low[0] - was.low[0], is.low[1] - was.low[1]], [is.high[0] - was.high[0], is.high[1] - was.high[1]]];
  let best: Match | undefined;
  const ways = bothWays(b), all = Math.min(a.length, b.length);
  for (const [n, shift] of shifts.entries()) {
    if (best?.run.length === all) break; // no run can be longer
    if (shifts.slice(0, n).some(([x, y]) => x === shift[0] && y === shift[1])) continue;
    const forward = kept(a, b, shift, reach);
    for (const way of ways) {
      if (forward.length <= (best?.run.length ?? 0)) break;
      const pairs = way === b ? forward : forward.map(([p, q]): [number, number] => [p, b.length - 1 - q]);
      // A closed line has no first corner. Begin both at one that is in both.
      const [i, j] = old.loop && now.loop ? pairs[0] : [0, 0];
      const turned = pairs.map(([p, q]): [number, number] => [(p - i + a.length) % a.length, (q - j + b.length) % b.length]);
      const run = longest(turned.sort((p, q) => p[0] - q[0]));
      if (run.length > (best?.run.length ?? 0)) best = { a: from(a, i), b: from(way, j), run, shift };
    }
  }
  // One corner fixes neither the order nor the direction, and few of many can be there by chance.
  return best && best.run.length >= Math.max(2, Math.min(a.length, b.length) / 4) ? best : undefined;
}

const same = (x: Corner, y: Corner, ends: boolean) =>
  Math.abs(x.round - y.round) <= near && arcLength(x.bend.sweep - y.bend.sweep, Math.max(x.bend.radius, y.bend.radius)) <= near &&
  (ends || Math.abs(x.bend.radius - y.bend.radius) <= near);
// How far the middle of the arc after a corner is from the straight line between its ends
const height = ({ bend: { radius, sweep } }: Corner) => Math.sign(sweep) * radius * (1 - Math.cos((sweep * Math.PI) / 360));
const arc = (corner: Corner, { round, bend } = corner.exact ?? corner) => (bend.sweep ? `radius ${bend.radius}, ${bend.sweep}°` : round ? "corner radius " + round : "straight");
const exact = (p: Point) => p.map((v) => String(+v.toFixed(6))).join(", ");
const own = (corner: Corner) => corner.exact ?? corner;
const text = (corner: Corner) => exact(own(corner).at) + (arc(corner) === "straight" ? "" : (corner.round ? ", " : ", then an arc of ") + arc(corner));
// Whether the two have other radii or arcs, wherever these are
function rounded(a: Shape, b: Shape) {
  const list = (shape: Shape) => corners(shape).flatMap(({ round, bend }) => (round || bend.sweep ? [[round, bend.radius, Math.abs(bend.sweep)]] : []))
    .sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  const [old, now] = [list(a), list(b)];
  return old.length !== now.length || old.some((p, i) => p.some((v, k) => Math.abs(v - now[i][k]) > 0.001));
}

// The changed radii of corners in words, when they changed in one way or in two
function radii(changes: [number, number][], rounds = 0) {
  const kinds = new Map<string, number>();
  for (const [a, b] of changes) {
    const digits = Math.min(a, b) < 0.1 || a.toFixed(3) === b.toFixed(3) ? 6 : 3, kind = `${+a.toFixed(digits)} → ${+b.toFixed(digits)} mm`;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  if (!kinds.size || kinds.size > 2) return undefined;
  if (kinds.size === 1 && changes.length === rounds) return "corner radius " + [...kinds.keys()][0];
  return [...kinds].map(([kind, n]) => `${n} corner ${n === 1 ? "radius" : "radii"} ${kind}`).join(", ");
}

// One row for a pair of outlines, with every edit of a corner as its evidence. Given are the values that changed, corner
// by corner. They are the evidence when the corners do not match. One value alone needs no such row.
export function outlineChange(a: Entity, b: Entity, values: EntityChange[]): (EntityChange & { entities: EntityChange[] }) | undefined {
  const [old, now] = [a.shape, b.shape];
  if (old.kind !== "LWPOLYLINE" || now.kind !== "LWPOLYLINE" || values.length < 2) return undefined;
  const [was, is] = [old, now].map(size), name = b.name;
  const flag = old.closed === now.closed ? "" : now.closed ? ", now closed" : ", now open";
  const say = (field: string, before: string, after: string, entities: EntityChange[]) =>
    ({ name, category: "property_changed" as const, field, before, after: after + flag, entities });
  const written = [a, b].map((e) => e.exact?.shape), found = match(old, now, 2 * near, written) ?? match(old, now, 0.005, written);
  const total = [old, now].map(({ points }) => points.length + " corners"), rounds = old.rounds?.filter((r) => r).length;
  if (!found) {
    const sizes = (digits: number) => [was, is].map(({ width, height }) => [width, height].map((v) => +v.toFixed(digits)).join(" × "));
    const small = Math.min(was.width, was.height, is.width, is.height) < 0.1;
    const measures = small ? sizes(6) : sizes(3)[0] === sizes(3)[1] ? sizes(4) : sizes(3); // a small difference shows
    const about = values.filter(({ field }) => /radius|arc/.test(field!)), both = about.every(({ field, before, after }) => /corner radius/.test(field!) && before && after);
    const same = total[0] === total[1] && both ? radii(about.map(({ before, after }) => [+before!, +after!]), rounds) : undefined;
    const moved = apart(was.middle, is.middle),
      far = (moved > near ? ", center moved " + mm(moved) : "") + (rounded(old, now) ? ", " + (same ?? "other arcs or radii") : "");
    if (old.loop && now.loop && measures[0] !== measures[1] && total[0] === total[1]) return say("size (mm)", measures[0], measures[1] + far, values);
    const [before, after] = [0, 1].map((k) => total[k] + ", " + measures[k] + " mm");
    return say("outline", before, before === after ? after + (far || ", other places") : after + far, values);
  }
  const { a: left, b: right, run, shift } = found, entities: EntityChange[] = [];
  const note = (field: string, before?: string, after?: string) => entities.push({ name, category: "property_changed", field, before, after });
  let [added, removed, arcs] = [0, 0, 0];
  const moves: number[] = [], turns: [number, number][] = []; // how far corners moved, and the radii that corners had and have
  const bulges: number[] = []; // how far the middle of an arc moved when its ends stayed
  const far = Math.hypot(...shift);
  const steps: [number, number][] = [];
  for (const [p, q] of [...run, [left.length, right.length]]) {
    const [i, j] = steps.at(-1) ?? [-1, -1];
    steps.push(...shared(left.slice(i + 1, p), right.slice(j + 1, q), shift).map(([s, t]): [number, number] => [i + 1 + s, j + 1 + t]), [p, q]);
  }
  const stayed = (x: Corner, y: Corner) => [0, 1].every((k) => Math.abs(x.at[k] + shift[k] - y.at[k]) <= (far ? 2 : 1) * near);
  const edit = (x: Corner, y: Corner, ends: boolean) => {
    const round = !same(x, y, ends);
    if (round) arcs++;
    if (round && ends && !x.round && !y.round) bulges.push(Math.abs(height(own(x)) - height(own(y))));
    if (round && x.round && y.round) turns.push([own(x).round, own(y).round]);
    if (stayed(x, y)) {
      const words = (corner: Corner, { round } = own(corner)) => (round ? "radius " + round : "sharp");
      if (round && (x.bend.sweep || y.bend.sweep)) note("arc after point " + x.number, arc(x), arc(y));
      else if (round) note("corner at point " + x.number, words(x), words(y));
      return;
    }
    moves.push(apart([x.at[0] + shift[0], x.at[1] + shift[1]], y.at));
    note(`point ${x.number} (mm)`, text(x), text(y));
  };
  let [i, j] = [0, 0];
  steps.forEach(([p, q], k) => {
    // Between two corners that stayed, as many new ones as old ones are the old ones that moved.
    const [gone, come] = [left.slice(i, p), right.slice(j, q)];
    if (gone.length === come.length) gone.forEach((corner, n) => edit(corner, come[n], false));
    else {
      removed += gone.length;
      added += come.length;
      gone.forEach((corner) => note(`point ${corner.number} (mm)`, text(corner)));
      come.forEach((corner) => note(i ? `new after point ${left[i - 1].number} (mm)` : "new at the start (mm)", undefined, text(corner)));
    }
    if (p < left.length) {
      const [r, s] = steps[k + 1][0] < left.length ? steps[k + 1] : [left.length + steps[0][0], right.length + steps[0][1]];
      const next = r === p + 1 && s === q + 1 && stayed(left[r % left.length], right[s % right.length]);
      edit(left[p], right[q], next && stayed(left[p], right[q]));
    }
    [i, j] = [p + 1, q + 1];
  });
  if (!entities.length && !flag) return far > near ? say("center (mm)", ...([a, b].map((e) => exact(size((e.exact ?? e).shape).middle)) as [string, string]), []) : undefined;
  if (entities.length === 1 && !moves.length && !added && !removed && far <= near && !flag) return { ...entities[0], entities };
  if (far > near) entities.unshift({ name, category: "property_changed", field: "whole outline (mm)", before: "0, 0", after: exact(shift) });
  // What only another way of writing the numbers can do is not worth a word next to an edit. The details have it.
  const large = moves.filter((d) => d >= 0.001), told = large.length || added || removed || arcs || far >= 0.001 ? large : moves;
  const said = [
    far > near && "moved " + mm(far),
    told.length && `${count(told.length, "corner")} moved, up to ${mm(told.reduce((a, b) => Math.max(a, b)))}`,
    added && count(added, "corner") + " added",
    removed && count(removed, "corner") + " removed",
    arcs && (bulges.length === arcs ? `${count(arcs, "arc")} changed, up to ${mm(Math.max(...bulges))}` :
      (turns.length === arcs && radii(turns, rounds)) || (arcs === 1 ? "1 arc or radius" : arcs + " arcs or radii") + " changed"),
  ].filter(Boolean);
  return say("outline", total[0], total[1] + (said.length ? ": " + said.join(", ") : ""), entities);
}
