// Pair the entities of two drawings. Many programs number a drawing from scratch at each export,
// so a handle or a place in the file is a hint, never proof.
import type { RecordItem } from "./records.ts";
import type { Piece } from "./apertures.ts";
import type { Placement } from "./placements.ts";
import type { Cut, Digits } from "./fewer.ts";
import type { Piece as Left, Pieces } from "./remarks.ts";
import type { Stroke } from "./strokes.ts";
import { describeEllipse, ellipseLike, type Axes } from "./ellipse.ts";
import { alikeSplineKey, buildSplineIndex, curveLike, curveStackKey, describeCurve, sameCurve, type Curve } from "./spline.ts";

export type Point = [number, number];
export type Shape = {
  kind: string;
  points: Point[]; // ends, corners or center. A loop does not repeat its first corner.
  rounds?: number[]; // the radius at each corner, 0 where it is sharp
  bends?: { radius: number; sweep: number }[]; // the arc after each corner, 0 where the edge is straight
  extents?: [Point, Point];
  curve?: Curve; // a spline, whose points are its control or fit points
  axes?: Axes; // of an ellipse, whose angles are counted from the first one as if it were a circle
  loop?: boolean;
  closed?: boolean; // the flag in the file
  radius?: number;
  start?: number; // degrees, from 0 to 360
  span?: number;
  thickness?: number; // DXF group code 39, in mm
  height?: number; // of a flat shape in mm, when the heights of two drawings are compared
  hidden?: boolean[]; // whether a program hides the edge after each corner of a 3DFACE
  tool?: { field: string; text: string; size: number }; // what a Gerber or drill file draws it with, and how far it can move
};
export type Entity = RecordItem & {
  handle: string;
  layer: string;
  shape: Shape;
  z?: number; // the height that a DXF has it at, in mm
  cell?: string; // for an entity of a block: its place in the grid of the block
  local?: string; // and its handle in the definition
  within?: { key: string; spot: string }[]; // the blocks around it inside that block
  exact?: Entity; // as its file has it, when this one was rounded for the comparison
  cuts?: Cut[]; // the numbers of it that were rounded
  named?: boolean; // the handle is the name of a pin, which stays with it
  pieces?: Piece[]; // what a Gerber or drill file draws it with
  plating?: "plated" | "not plated"; // of a hole. It stays out of the fields, as a hole that changed it is still the same one.
  drawn?: Stroke; // the lines and curves of a cut file that it was read from
  course: () => Point[]; // points of it that show how far the rounding took it, as many in both readings of a file
};
export type Drawing = {
  items: Map<string, Entity>;
  notes: string[];
  left: Pieces;
  skipped: Map<string, number>; // what was not compared at all, by noun
  order: (Entity | Placement)[]; // what the drawing holds itself, as in the file
  definitions: Map<string, Entity[]>; // the entities of each block that is placed, where the block has them
  digits: Digits;
  scale: number; // mm for each unit of the file
  stated?: string; // that unit, when a DXF says it
  height?: number; // where a DXF has its flat drawing, in mm
  several?: boolean; // its shapes lie at more than one height
  lifted?: Map<Left, number>; // the heights of what was left out of raised blocks, in thousandths of a mm
  page?: number; // the height of an SVG page in mm, from which its places are counted
  perInch?: number; // how many units of an SVG were taken for an inch, when it does not say
  settings?: string; // the cut settings of a LightBurn project, as written
  origin?: string; // and the corner of the machine that it counts from
  board?: { about?: string; step: number; toolStep: number }; // a Gerber or drill file: the layer that it names, and the last digit of places and of sizes, in mm
};

// Old entities with the new ones that they became.
export class Pairs {
  #new = new Map<Entity, Entity>();
  #old = new Map<Entity, Entity>();
  get size() {
    return this.#new.size;
  }
  [Symbol.iterator]() {
    return this.#new[Symbol.iterator]();
  }
  get(a: Entity) {
    return this.#new.get(a);
  }
  old(b: Entity) {
    return this.#old.get(b);
  }
  add(a: Entity, b: Entity) {
    this.#new.set(a, b);
    this.#old.set(b, a);
  }
  remove(a: Entity) {
    const b = this.#new.get(a);
    if (!b) return;
    this.#new.delete(a);
    this.#old.delete(b);
  }
}

// Six decimals in inches, centimeters or millimeters round to less than this.
export const tolerance = 1e-4; // mm
const within = (gap: number) => gap <= tolerance + 1e-8; // 0.3 - 0.2999 is a bit more
const equal = (a: number, b: number) => within(Math.abs(a - b));
export const samePoint = (a: Point, b: Point) => equal(a[0], b[0]) && equal(a[1], b[1]);
const tidy = (v: number) => String(+v.toPrecision(12));
// Programs leave less than a thousandth of a millimeter in a flat drawing.
export const sameHeight = (a = 0, b = 0) => Math.abs(a - b) <= 1e-3 + 1e-8;
export const heightText = (height = 0) => String(sameHeight(height) ? 0 : height);

export function describe(layer: string, shape: Shape) {
  const { kind, points, rounds, bends, loop, closed, radius, start = 0, span, thickness, tool, hidden, height } = shape;
  const fields = new Map([["layer", layer]]);
  const withThickness = (map: Map<string, string>) => {
    if (tool) map.set(tool.field, tool.text);
    if (height !== undefined) map.set("height (mm)", heightText(height));
    return thickness !== undefined ? map.set("thickness (mm)", String(thickness)) : map;
  };
  if (kind === "PAD") return withThickness(fields.set("center (mm)", points[0].join(", ")));
  if (shape.curve) return withThickness(fields.set("curve", describeCurve(shape)));
  if (shape.axes) return withThickness(new Map([...fields, ["center (mm)", points[0].join(", ")], ...describeEllipse(shape)]));
  if (radius === undefined) {
    const listed = loop && !closed ? [...points, points[0]] : points;
    listed.forEach((p, i) => {
      const name = "point " + (i + 1);
      fields.set(name + " (mm)", p.join(", "));
      if (i === points.length) return;
      if (rounds?.[i]) fields.set(name + " corner radius (mm)", String(rounds[i]));
      if (bends?.[i].sweep) {
        fields.set("arc after " + name + " radius (mm)", String(bends[i].radius));
        fields.set("arc after " + name + " (°)", String(bends[i].sweep));
      }
    });
    if (kind === "LWPOLYLINE") fields.set("closed", String(!!closed));
    if (hidden?.some((edge) => edge)) fields.set("hidden edges", hidden.flatMap((edge, i) => (edge ? [`${i + 1}–${((i + 1) % points.length) + 1}`] : [])).join(", "));
  } else {
    fields.set("center (mm)", points[0].join(", "));
    fields.set("radius (mm)", String(radius));
    if (span !== undefined) fields.set("arc (°)", tidy(start) + " – " + tidy(start + span));
  }
  return withThickness(fields);
}

// Find equal numbers without comparing all of them. Each entry is stored in one cell and looked up
// in every cell that rounding could have put it in. The offset keeps round numbers off the edges.
const cell = (v: number) => Math.floor(v / (100 * tolerance) + 0.37);
export const cellOf = (values: number[]) => values.map(cell).join();
export const cellsNear = (values: number[]) =>
  values
    .map((v) => [...new Set([cell(v - 5 * tolerance), cell(v + 5 * tolerance)])])
    .reduce<string[]>((keys, cells, i) => cells.flatMap((c) => keys.map((k) => (i ? k + "," : "") + c)), [""]);

export function bounds(points: Point[]): [Point, Point] {
  const low: Point = [Infinity, Infinity],
    high: Point = [-Infinity, -Infinity];
  for (const p of points)
    for (const k of [0, 1]) {
      low[k] = Math.min(low[k], p[k]);
      high[k] = Math.max(high[k], p[k]);
    }
  return [low, high];
}

export const arcLength = (degrees: number, radius: number) => (Math.abs(degrees) * Math.PI * radius) / 180;

// How many corners of b have the radius and the following arc that a has there.
const alike = (a: Shape, b: Shape) =>
  b.points.filter((_, i) => {
    const [old, now] = [a.bends?.[i], b.bends?.[i]];
    return (
      equal(a.rounds?.[i] ?? 0, b.rounds?.[i] ?? 0) &&
      within(arcLength((old?.sweep ?? 0) - (now?.sweep ?? 0), Math.max(old?.radius ?? 0, now?.radius ?? 0)))
    );
  }).length;

// The points forward from s. Its complement ~s reads them backward.
function readFrom(b: Shape, s: number): Shape {
  const n = b.points.length,
    at = b.points.map((_, i) => (s < 0 ? (((~s - i) % n) + n) % n : (i + s) % n));
  return {
    ...b,
    points: at.map((i) => b.points[i]),
    rounds: b.rounds && at.map((i) => b.rounds![i]),
    // Read backward, the arc after a corner is the one that came before it.
    bends: b.bends && at.map((i) => {
      const { radius, sweep } = b.bends!.at(s < 0 ? i - 1 : i)!;
      return { radius, sweep: s < 0 && sweep ? -sweep : sweep };
    }),
    hidden: b.hidden && at.map((i) => b.hidden!.at(s < 0 ? i - 1 : i)!),
  };
}

// From which corner and in which direction to read b, so that it agrees with most of a. See readFrom.
function begin(a: Shape, b: Shape): number {
  const n = b.points.length;
  if (a.points.length === n && b.points.every((p, i) => samePoint(p, a.points[i])) && alike(a, b) === n) return 0;
  // Of several ways, the one with most equal arcs, and then the one whose corners stay closer
  const best = (ways: number[]) => {
    const apart = centered(a, b);
    return ways.map((s) => ({ s, shape: readFrom(b, s) }))
      .map(({ s, shape }) => ({ s, arcs: alike(a, shape), far: shape.points.reduce((sum, q, i) => sum + (a.points[i] ? apart(a.points[i], q) : 0), 0) }))
      .reduce((one, next) => (next.arcs > one.arcs || (next.arcs === one.arcs && next.far < one.far) ? next : one)).s;
  };
  // Where nothing agrees, the outline may have moved as a whole.
  for (const [from, to] of [[[0, 0], [0, 0]], [bounds(a.points)[0], bounds(b.points)[0]]]) {
    const places = new Map<string, number[]>();
    a.points.forEach(([x, y], i) => {
      const key = cellOf([x - from[0], y - from[1]]);
      places.set(key, [...(places.get(key) ?? []), i].slice(0, 8));
    });
    // How many corners agree with each way to read b
    const votes = new Map([[0, 0]]);
    const vote = (s: number) => votes.set(s, (votes.get(s) ?? 0) + 1);
    b.points.forEach(([x, y], j) => {
      for (const key of cellsNear([x - to[0], y - to[1]]))
        for (const i of places.get(key) ?? []) {
          if (b.loop || i === j) vote((((j - i) % n) + n) % n);
          if (b.loop || i + j === n - 1) vote(~((i + j) % n));
        }
    });
    const most = Math.max(...votes.values());
    if (!most) continue;
    // Two arcs that close a circle have the same corners both ways round.
    return best([...votes].filter(([, count]) => count === most).slice(0, 16).map(([s]) => s));
  }
  return best(closest(a, b));
}

// The distance between two corners when both outlines have the same middle
function centered(a: Shape, b: Shape) {
  const [[low, high], [from, to]] = [a, b].map(({ points }) => bounds(points));
  const [x, y] = [0, 1].map((k) => (low[k] + high[k] - from[k] - to[k]) / 2);
  return (p: Point, q: Point) => Math.hypot(p[0] - q[0] - x, p[1] - q[1] - y);
}

// Where no corner is found again, begin at the corner closest to the first one of a.
function closest(a: Shape, b: Shape) {
  const apart = centered(a, b);
  const first = b.points.reduce((best, q, j) => (apart(a.points[0], q) < apart(a.points[0], b.points[best]) ? j : best), 0);
  return b.loop ? [first, ~first] : [0, ~(b.points.length - 1)];
}

// The fields of b, written the way a writes them, so that only real differences differ.
export function fieldsLike(a: Entity, b: Entity) {
  if (a.shape.curve && b.shape.curve) {
    const fields = new Map([["layer", b.layer], ["curve", curveLike(a.shape, b.shape)]]);
    const thickness = equal(a.shape.thickness ?? 0, b.shape.thickness ?? 0) ? a.shape.thickness : b.shape.thickness;
    if (thickness !== undefined) fields.set("thickness (mm)", String(thickness));
    const height = sameHeight(a.shape.height, b.shape.height) ? a.shape.height : (b.shape.height ?? 0);
    if (height !== undefined) fields.set("height (mm)", heightText(height));
    return fields;
  }
  const old = a.shape,
    shape = old.axes && b.shape.axes ? ellipseLike(old, b.shape) : { ...readFrom(b.shape, begin(old, b.shape)) };
  shape.points = shape.points.map((p, i) => p.map((v, k) => (old.points[i] && equal(old.points[i][k], v) ? old.points[i][k] : v)) as Point);
  shape.rounds = shape.rounds?.map((r, i) => (equal(old.rounds?.[i] ?? 0, r) ? (old.rounds?.[i] ?? 0) : r));
  shape.bends = shape.bends?.map((bend, i) => {
    const was = old.bends?.[i];
    if (!was) return bend;
    // The radius of a straight edge is 0, which would hide any angle.
    const same = within(arcLength(was.sweep - bend.sweep, Math.max(was.radius, bend.radius)));
    const ends = [i, (i + 1) % old.points.length].every((k) => String(shape.points[k]) === String(old.points[k]));
    return {
      sweep: same ? was.sweep : bend.sweep,
      radius: equal(was.radius, bend.radius) || (same && ends) ? was.radius : bend.radius,
    };
  });
  if (old.radius !== undefined && shape.radius !== undefined) {
    if (equal(old.radius, shape.radius)) shape.radius = old.radius;
    if (old.start !== undefined && shape.start !== undefined) {
      const turn = Math.abs(old.start - shape.start);
      if (within(arcLength(Math.min(turn, 360 - turn), old.radius))) shape.start = old.start;
      if (within(arcLength(old.span! - shape.span!, old.radius))) shape.span = old.span;
    }
  }
  if (equal(old.thickness ?? 0, shape.thickness ?? 0)) shape.thickness = old.thickness;
  if (sameHeight(old.height, shape.height)) shape.height = old.height;
  return describe(b.layer, shape);
}

// What is left out counts with the height of its block.
export function raiseLeft(drawings: Drawing[]) {
  for (const { lifted } of new Set(drawings)) for (const [piece, level] of lifted ?? []) piece.push("height " + level);
}

// Give the shapes of these drawings their heights, so that they count as one of their values.
export function raise(drawings: Drawing[]) {
  const seen = new Set<Entity | Placement>();
  const lift = (one: Entity | Placement | undefined) => {
    if (!one || seen.has(one)) return;
    seen.add(one);
    lift(one.exact);
    const height = one.z ?? 0;
    if ("members" in one) return void (one.height = height);
    one.shape = { ...one.shape, height };
    one.fields = describe(one.layer, one.shape);
  };
  for (const { items, order, definitions } of new Set(drawings))
    for (const list of [items.values(), order, ...definitions.values()]) for (const one of list) lift(one);
}

// The old and the new values as their files have them. Where only the rounding differs, both get the old value.
export function valuesOf(a: Entity, b: Entity): { before: Map<string, string>; after: Map<string, string> } {
  const now = fieldsLike(a, b);
  if (!a.exact && !b.exact) return { before: a.fields, after: now };
  const [old, next] = [a.exact ?? a, b.exact ?? b], before = old.fields;
  const alike = (p: Map<string, string>, q: Map<string, string>) => p.size === q.size && [...p.keys()].every((k) => q.has(k));
  if (alike(a.fields, now) && [...now].every(([k, v]) => a.fields.get(k) === v)) return { before, after: before };
  if (a.shape.curve || a.shape.axes || next.shape.points.length !== b.shape.points.length) return { before, after: fieldsLike(old, next) };
  const written = describe(b.layer, readFrom(next.shape, begin(a.shape, b.shape)));
  if (!alike(before, a.fields) || !alike(written, now)) return { before, after: written };
  return { before, after: new Map([...now].map(([k, v]) => [k, v === a.fields.get(k) ? before.get(k)! : written.get(k)!])) };
}

function sameShape(a: Entity, b: Entity) {
  const fields = fieldsLike(a, b);
  return fields.size === a.fields.size && [...fields].every(([k, v]) => k === "layer" || a.fields.get(k) === v);
}

// Points that say where an entity is: line ends, extents, center, or start, middle and end of an arc.
export function marks({ points, extents, radius = 0, start, span }: Shape): Point[] {
  if (extents) return extents;
  if (start === undefined) return points;
  return [0, 0.5, 1].map((t) => {
    const angle = ((start + span! * t) * Math.PI) / 180;
    return [points[0][0] + radius * Math.cos(angle), points[0][1] + radius * Math.sin(angle)];
  });
}

type Placed = { entity: Entity; marks: Point[]; x: number; size: number };
function place(entity: Entity): Placed {
  const at = marks(entity.shape),
    [low, high] = bounds(at);
  return {
    entity,
    marks: at,
    x: at.reduce((sum, p) => sum + p[0], 0) / at.length,
    size: entity.shape.kind === "PAD" ? entity.shape.tool!.size : entity.shape.kind === "CIRCLE" ? 2 * entity.shape.radius! : Math.hypot(high[0] - low[0], high[1] - low[1]),
  };
}

// The furthest that a mark moved, so never less than the distance in x. Circles of one size go together first.
function distance(a: Placed, b: Placed) {
  const furthest = (to: Point[]) => Math.max(...a.marks.map((p, i) => Math.hypot(p[0] - to[i][0], p[1] - to[i][1])));
  const { kind, radius } = a.entity.shape;
  if (kind === "LINE") return Math.min(furthest(b.marks), furthest([b.marks[1], b.marks[0]]));
  return furthest(b.marks) + (kind === "CIRCLE" ? 3 * Math.abs(radius! - b.entity.shape.radius!) : 0);
}

const group = ({ shape, layer }: Entity) => shape.kind + " " + layer;
function pool(entities: Entity[]) {
  const groups = new Map<string, Placed[]>();
  for (const entity of entities) {
    const key = group(entity);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(place(entity));
  }
  for (const list of groups.values()) list.sort((a, b) => a.x - b.x);
  return groups;
}

// Walk outward in x from the entity until nothing further out can be nearest or second nearest.
function nearest(to: Placed, groups: Map<string, Placed[]>, reach = to.size) {
  const list = groups.get(group(to.entity)) ?? [];
  let right = 0;
  for (let end = list.length; right < end; ) {
    const middle = (right + end) >> 1;
    if (list[middle].x < to.x) right = middle + 1;
    else end = middle;
  }
  let left = right - 1,
    found: Placed | undefined,
    best = Infinity,
    second = Infinity;
  let level: Placed | undefined, // the one at the nearest height, of those that are equal seen from above
    climb = Infinity,
    further = Infinity;
  for (;;) {
    const before = left >= 0 ? to.x - list[left].x : Infinity,
      after = right < list.length ? list[right].x - to.x : Infinity;
    const gap = Math.min(before, after);
    if (gap === Infinity || gap > (best <= reach ? 2 * best : reach)) break;
    const next = list[before <= after ? left-- : right++],
      d = distance(to, next);
    if (d < best) [found, best, second] = [next, d, best];
    else second = Math.min(second, d);
    if (!within(d)) continue;
    const by = Math.abs((to.entity.shape.height ?? 0) - (next.entity.shape.height ?? 0));
    if (by < climb) [level, climb, further] = [next, by, climb];
    else further = Math.min(further, by);
  }
  if (further < Infinity && !sameHeight(climb, further)) return { found: level, best, clear: best <= reach };
  return { found, best, clear: best <= reach && second > 2 * best };
}

// Equal geometry is the same entity. Among equals prefer the same layer, then the same numbers, then the same handle.
// Lines as short as the tolerance are equal to their neighbors, and only the numbers tell them apart.
export function pairEqual(old: Entity[], now: Entity[], pairs: Pairs) {
  old = old.filter((a) => !pairs.get(a));
  now = now.filter((b) => !pairs.old(b));
  // Entities on top of each other are grouped, so that a stack of them is compared once.
  const cells = new Map<string, Map<string, Set<Entity>>>();
  const splineCells = new Map<
    string,
    Map<string, { stacks: Map<string, Set<Entity>>; index?: ((shape: Shape) => Set<Entity>[]) | null }>
  >();
  const written = ({ shape }: Entity) => JSON.stringify(shape.kind === "LINE" ? { ...shape, points: [...shape.points].sort() } : shape); // a line has no direction
  // Equal heights can be further apart than equal places, so a quarter of them counts.
  const signature = ({ shape }: Entity) =>
    [...(shape.kind === "LINE" ? bounds(shape.points) : marks(shape)).flat(), shape.radius ?? 0, (shape.height ?? 0) / 4];
  const curveKey = (shape: Shape) => curveStackKey(shape) + "|" + (shape.height ?? "");
  for (const b of now) {
    const key = b.shape.kind + cellOf(signature(b));
    if (b.shape.curve) {
      let groups = splineCells.get(key);
      if (!groups) {
        groups = new Map();
        splineCells.set(key, groups);
      }
      const alike = alikeSplineKey(b.shape);
      let group = groups.get(alike);
      if (!group) {
        group = { stacks: new Map() };
        groups.set(alike, group);
      }
      const shape = curveKey(b.shape);
      if (!group.stacks.has(shape)) group.stacks.set(shape, new Set());
      group.stacks.get(shape)!.add(b);
      continue;
    }
    const shape = written(b);
    if (!cells.has(key)) cells.set(key, new Map());
    const stacks = cells.get(key)!;
    if (!stacks.has(shape)) stacks.set(shape, new Set());
    stacks.get(shape)!.add(b);
  }
  const equals = new Map<string, Set<Entity>[]>();
  const shapes = old.map((a) => (a.shape.curve ? "SPLINE|" + curveKey(a.shape) : written(a)));
  const places = old.map((a, i) => {
    const shape = shapes[i];
    if (!equals.has(shape)) {
      if (a.shape.curve) {
        const alike = alikeSplineKey(a.shape);
        const matches: Set<Entity>[] = [];
        for (const key of cellsNear(signature(a))) {
          const group = splineCells.get(a.shape.kind + key)?.get(alike);
          if (!group) continue;
          if (group.index === undefined) {
            const sets = [...group.stacks.values()];
            const list = sets.map((set) => [...set]);
            const stackOf = new Map(list.map((arr, i) => [arr, sets[i]]));
            const idx = buildSplineIndex(list);
            group.index = idx ? (s: Shape) => idx(s).map((arr) => stackOf.get(arr)!) : null;
          }
          const candidates = group.index ? group.index(a.shape) : [...group.stacks.values()];
          for (const set of candidates) {
            const [b] = set;
            if (b && sameHeight(a.shape.height, b.shape.height) && sameCurve(a.shape, b.shape)) matches.push(set);
          }
        }
        equals.set(shape, matches);
      } else {
        equals.set(shape, cellsNear(signature(a))
          .flatMap((key) => [...(cells.get(a.shape.kind + key)?.values() ?? [])])
          .filter(([b]) => sameShape(a, b)));
      }
    }
    return equals.get(shape)!;
  });
  const same = new Map<Set<Entity>, string>([...cells.values()].flatMap((stacks) => [...stacks].map(([shape, set]) => [set, shape] as const)));
  for (const likeness of [7, 6, 5, 4, 3, 2, 1, 0])
    old.forEach((a, i) => {
      if (pairs.get(a)) return;
      for (const place of places[i]) {
        const exact = a.shape.curve ? 0 : 2 * +(same.get(place) === shapes[i]);
        if ((likeness & 2) === exact) for (const b of place)
          if (4 * +(a.layer === b.layer) + exact + +(a.handle === b.handle) === likeness) {
            place.delete(b);
            return pairs.add(a, b);
          }
      }
    });
}

// Pair what is left by handle, and then by place. The entities apart are not to be paired.
export function pairRest(old: Entity[], now: Entity[], pairs: Pairs, apart = new Set<Entity>()) {
  // A handle explains an edit only where the unchanged entities around it kept theirs, in both files.
  const byHandle = new Map(now.map((b) => [b.handle, b])),
    handles = new Set(old.map((a) => a.handle));
  const anyKept = [...pairs].some(([a, b]) => a.handle === b.handle);
  const around = (list: Entity[], mate: (e: Entity) => Entity | undefined, gone: (e: Entity, other: Entity) => boolean) => {
    const kept = list.map((e) => {
      const other = mate(e);
      if (!other) return undefined;
      if (e.handle === other.handle) return true;
      // A new handle on an entity that was drawn again says nothing about the others.
      return anyKept && gone(e, other) ? undefined : false;
    });
    const carry = (one: (boolean | undefined)[]) => {
      let last: boolean | undefined;
      return one.map((k) => (last = k ?? last));
    };
    const before = carry(kept), after = carry([...kept].reverse()).reverse();
    return new Map(list.map((e, i) => [e, { before: before[i], after: after[i] }]));
  };
  const [inOld, inNew] = [
    around(old, (a) => pairs.get(a), (a, b) => !byHandle.has(a.handle) && !handles.has(b.handle)),
    around(now, (b) => pairs.old(b), (b, a) => !byHandle.has(a.handle) && !handles.has(b.handle)),
  ];
  const tail = (list: Entity[], done: (e: Entity) => boolean) => [...list].reverse().findIndex(done);
  const sameTail = tail(old, (a) => !!pairs.get(a)) === tail(now, (b) => !!pairs.old(b)) &&
    (pairs.size > 0 || old.length === now.length);
  const open = () => pool(now.filter((b) => !pairs.old(b) && !apart.has(b))),
    left = () => pool(old.filter((a) => !pairs.get(a) && !apart.has(a)));
  const added = open(), missing = left();
  const edits: [Entity, Entity][] = [];
  const free = (a: Entity, b?: Entity) => a.named && b?.named && !pairs.get(a) && !pairs.old(b);
  old.forEach((a) => {
    const b = byHandle.get(a.handle);
    if (free(a, b)) return void edits.push([a, b!]);
    if (pairs.get(a) || !b || pairs.old(b) || apart.has(a) || apart.has(b) || a.shape.kind !== b.shape.kind) return;
    const sides = [inOld.get(a)!, inNew.get(b)!];
    if (sides.some(({ before, after }) => before === false || after === false)) return;
    // Nothing after it kept its handle, and entities were added or removed there. The numbers may have shifted.
    if (sides.some(({ after }) => after === undefined) && !sameTail) {
      const [from, to] = [place(a), place(b)],
        moved = distance(from, to);
      const other = nearest(from, added, moved).best < moved, rival = nearest(to, missing, moved).best < moved;
      // A short move has a nearer one in one file also when its neighbour was added or removed.
      if (moved <= Math.min(from.size, to.size) ? other && rival : other || rival) return;
    }
    edits.push([a, b]);
  });
  for (const [a, b] of edits) pairs.add(a, b);

  // What lies at other heights and is equal seen from above goes together from the bottom up, as in a plate that got
  // thicker. Drawings can have two shapes at one place, and then none of them is nearer than the other.
  const stacks = new Map<string, { from: Entity[]; to: Entity[] }>();
  const stack = (e: Entity) => {
    const { points, radius = 0, start = 0, span = 0 } = e.shape, at = points.map((p) => p.map((v) => v.toFixed(3)).join());
    const key = [group(e), ...(e.shape.kind === "LINE" ? at.sort() : at), ...[radius, start, span].map((v) => v.toFixed(3))].join("|");
    if (!stacks.has(key)) stacks.set(key, { from: [], to: [] });
    return stacks.get(key)!;
  };
  const loose = (e: Entity) => e.shape.height !== undefined && !apart.has(e);
  for (const a of old) if (!pairs.get(a) && loose(a)) stack(a).from.push(a);
  for (const b of now) if (!pairs.old(b) && loose(b)) stack(b).to.push(b);
  for (const { from, to } of stacks.values()) {
    const height = (e: Entity) => e.shape.height!, [few, many] = [from, to].sort((a, b) => a.length - b.length), even = few.length === many.length;
    for (const list of [few, many]) list.sort((a, b) => height(a) - height(b));
    for (const one of few) {
      const gap = (e: Entity) => Math.abs(height(e) - height(one));
      const [other] = many.splice(even ? 0 : many.reduce((best, e, i) => (gap(e) < gap(many[best]) ? i : best), 0), 1);
      if (few === from) pairs.add(one, other);
      else pairs.add(other, one);
    }
  }

  // Pair the rest only when each is clearly the nearest to the other and moved by no more than its size.
  const removed = left(),
    rest = open();
  for (const list of removed.values())
    for (const a of list) {
      const to = nearest(a, rest);
      if (!to.clear) continue;
      const back = nearest(to.found!, removed);
      if (back.clear && back.found === a) pairs.add(a.entity, to.found!.entity);
    }
}
