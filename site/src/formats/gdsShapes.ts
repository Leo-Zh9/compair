// The shapes of a layout in one way of writing, and whether shapes that are cut in another way cover the same area.
import type { Element } from "./gds.ts";

export type Box = [left: number, bottom: number, right: number, top: number];
export type Ring = number[]; // x and y in turn, without the first point again

const exact = (n: number) => Math.abs(n) <= Number.MAX_SAFE_INTEGER;
function cross(ax: number, ay: number, bx: number, by: number) {
  const p = ax * by, q = ay * bx;
  return exact(p) && exact(q) ? p - q : Number(BigInt(ax) * BigInt(by) - BigInt(ay) * BigInt(bx));
}
const lower = (p: number[], i: number, q: number[], j: number) => p[i] - q[j] || p[i + 1] - q[j + 1];
// Whether the line from a by way of b to c is straight, and b is needless
const straight = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
  (bx - ax) * (cx - bx) + (by - ay) * (cy - by) > 0 && !cross(bx - ax, by - ay, cx - bx, cy - by);

// Points without those that repeat another one or lie on a straight line
function needed(points: number[], closed: boolean): number[] {
  const out: number[] = [], n = points.length;
  for (let i = 0; i < n; i += 2) {
    const [x, y] = [points[i], points[i + 1]], from = out.length ? out.length - 2 : closed ? n - 2 : -1, before = out.length ? out : points;
    if (from >= 0 && n > 2) {
      const [ax, ay] = [before[from], before[from + 1]], next = i + 2 < n ? i + 2 : closed ? 0 : -1;
      if (ax === x && ay === y && (out.length || i < n - 2)) continue;
      if (next >= 0 && straight(ax, ay, x, y, points[next], points[next + 1])) continue;
    }
    out.push(x, y);
  }
  return out.length < n && out.length ? needed(out, closed) : out.length ? out : points.slice(0, 2);
}
function backwards(points: number[]) {
  const out: number[] = [];
  for (let i = points.length - 2; i >= 0; i -= 2) out.push(points[i], points[i + 1]);
  return out;
}
const before = (p: number[], q: number[]) => {
  for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return p[i] < q[i];
  return false;
};

// A polygon from its lowest point on the left, in the direction whose next point is lower
function ring(points: number[]) {
  const p = needed(points, true);
  let first = 0, best: number[] | undefined;
  for (let i = 2; i < p.length; i += 2) if (lower(p, i, p, first) < 0) first = i;
  for (const q of [p, backwards(p)])
    for (let i = 0; i < q.length; i += 2) { // an outline can come back to its lowest point
      if (q[i] !== p[first] || q[i + 1] !== p[first + 1]) continue;
      const turned = i ? [...q.slice(i), ...q.slice(0, i)] : q;
      if (!best || before(turned, best)) best = turned;
    }
  return best!;
}

// Equal shapes have equal points after this, whatever their start, direction and needless points.
export function tidy(one: Element) {
  if (one.kind === "polygon" || one.kind === "box") one.points = ring(one.points);
  else if (one.kind === "path") {
    const line = needed(one.points, false), back = backwards(line);
    const turn = before(back, line) || (!before(line, back) && one.ends[1] < one.ends[0]);
    one.points = turn ? back : line;
    if (turn) one.ends = [one.ends[1], one.ends[0]];
  }
  return one;
}

// Around each line of a path
export function outlines({ points, width, ends }: Element): Ring[] {
  const half = Math.abs(width) / 2, found: Ring[] = [], last = points.length - 4;
  for (let i = 0; i <= last; i += 2) {
    const [x, y, tx, ty] = points.slice(i, i + 4), size = Math.hypot(tx - x, ty - y), [ux, uy] = [(tx - x) / size, (ty - y) / size];
    const [back, on] = [i ? half : ends[0], i < last ? half : ends[1]], [nx, ny] = [-uy * half, ux * half];
    const [ax, ay, bx, by] = [x - ux * back, y - uy * back, tx + ux * on, ty + uy * on];
    found.push([ax + nx, ay + ny, ax - nx, ay - ny, bx - nx, by - ny, bx + nx, by + ny]);
  }
  return found;
}

// The exact area of a shape, when it has one: a line has none, and a path with slanted lines has corners between the units of the file.
export function areaOf(one: Element): Ring[] | undefined {
  const { kind, points, width, round, ends } = one;
  if (kind === "polygon" && points.length > 4) return [points];
  if (kind !== "path" || !width || round || points.length < 4 || Math.min(...ends) < 0) return undefined;
  for (let i = 2; i < points.length; i += 2) {
    if (points[i] !== points[i - 2] && points[i + 1] !== points[i - 1]) return undefined;
    if (i > 2 && (points[i] - points[i - 2]) * (points[i - 2] - points[i - 4]) + (points[i + 1] - points[i - 1]) * (points[i - 1] - points[i - 3])) return undefined; // it turns back
  }
  return outlines(one);
}

export function boxOf(points: number[], more = 0): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 2) {
    box[0] = Math.min(box[0], points[i]);
    box[1] = Math.min(box[1], points[i + 1]);
    box[2] = Math.max(box[2], points[i]);
    box[3] = Math.max(box[3], points[i + 1]);
  }
  return [box[0] - more, box[1] - more, box[2] + more, box[3] + more];
}
export const shapeBox = (one: Element) => boxOf(one.points, Math.max(Math.abs(one.width) / 2, ...one.ends));
export const union = (boxes: Box[]): Box => boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity]);

// Finds the boxes of a list that touch another one, without comparing it with all of them.
export class Near {
  private cells = new Map<number, number[]>();
  private wide: number[] = []; // in too many cells
  private size: number;
  private boxes: Box[];
  constructor(boxes: Box[]) {
    this.boxes = boxes;
    this.size = Math.max(1, (2 * boxes.reduce((sum, [l, b, r, t]) => sum + r - l + t - b, 0)) / (boxes.length || 1));
    boxes.forEach((box, i) => {
      if (!this.each(box, (key) => {
        if (!this.cells.get(key)?.push(i)) this.cells.set(key, [i]);
      })) this.wide.push(i);
    });
  }
  private each(box: Box, visit: (key: number) => void) {
    const [l, b, r, t] = box.map((v) => Math.floor(v / this.size));
    if ((r - l + 1) * (t - b + 1) > 64) return false;
    for (let x = l; x <= r; x++) for (let y = b; y <= t; y++) visit(x * 0x4000000 + y);
    return true;
  }
  // Without those that are already seen, which are then left out of the later searches too
  touching(box: Box, seen?: Uint8Array): Set<number> {
    const found = new Set<number>(), test = (i: number) => {
      const other = this.boxes[i];
      if (other[0] <= box[2] && box[0] <= other[2] && other[1] <= box[3] && box[1] <= other[3]) found.add(i);
    };
    if (this.each(box, (key) => {
      if (seen && this.cells.has(key)) this.cells.set(key, this.cells.get(key)!.filter((i) => !seen[i]));
      this.cells.get(key)?.forEach(test);
    })) this.wide.forEach(test);
    else this.boxes.forEach((_, i) => test(i));
    return found;
  }
}

// Groups of boxes that touch, by way of others too
export function groups(boxes: Box[]): number[][] {
  const near = new Near(boxes), seen = new Uint8Array(boxes.length), found: number[][] = [];
  for (let i = 0; i < boxes.length; i++) {
    if (seen[i]) continue;
    const group = [i];
    seen[i] = 1;
    for (const j of group) for (const k of near.touching(boxes[j], seen)) if (!seen[k]) {
      seen[k] = 1;
      group.push(k);
    }
    found.push(group);
  }
  return found;
}

function gcd(a: number, b: number) {
  while (b) [a, b] = [b, a % b];
  return a;
}
const counterclockwise = (p: Ring) => {
  let sum = 0;
  for (let i = 2; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    sum += (p[i] - p[0]) * (p[j + 1] - p[1]) - (p[i + 1] - p[1]) * (p[j] - p[0]);
  }
  return sum >= 0;
};

// Whether every place is covered as many times by the one shapes as by the others. Then their edges cancel out, each on
// its line, wherever they are cut. This needs no rounding, whatever the angles.
function sameEdges(old: Ring[], now: Ring[]) {
  const sums = new Map<string, number>();
  const add = (key: string, by: number) => sums.set(key, (sums.get(key) ?? 0) + by);
  for (const [list, side] of [[old, 1], [now, -1]] as const)
    for (const p of list) {
      const way = counterclockwise(p) ? side : -side;
      for (let i = 0; i < p.length; i += 2) {
        const j = (i + 2) % p.length, [dx, dy] = [p[j] - p[i], p[j + 1] - p[i + 1]], size = gcd(Math.abs(dx), Math.abs(dy)) * (dx < 0 || (!dx && dy < 0) ? -1 : 1);
        if (!size) continue;
        const line = dx / size + "," + dy / size + " ";
        add(line + p[i] + "," + p[i + 1], way);
        add(line + p[j] + "," + p[j + 1], -way);
      }
    }
  return [...sums.values()].every((sum) => !sum);
}

type Edge = { x: number; y: number; to: number; slope: number; up: number; ring: number; at: number };
export const maxWork = 1e8; // steps for all shapes of two files, ten times what the largest chips needed

// What one list covers and the other does not, beside what is in both. Nothing when that takes too long to find out.
// Between two heights where edges start, end or cross, they have an order. With slopes of 0, 45 and 90 degrees all
// numbers are whole or halves and quarters, so nothing is rounded.
export function difference(old: Ring[], now: Ring[], both: Ring[], work: { left: number }) {
  if (sameEdges(old, now)) return { lost: 0, gained: 0, changed: new Set<number>() };
  const edges: Edge[] = [], heights = new Set<number>();
  [...old, ...now, ...both].forEach((p, ring) => {
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length, up = p[j + 1] > p[i + 1] ? 1 : -1, [a, b] = up > 0 ? [i, j] : [j, i];
      if (p[a + 1] === p[b + 1]) continue;
      edges.push({ x: p[a], y: p[a + 1], to: p[b + 1], slope: (p[b] - p[a]) / (p[b + 1] - p[a + 1]), up, ring, at: 0 });
      heights.add(p[a + 1]).add(p[b + 1]);
    }
  });
  edges.sort((p, q) => p.y - q.y);
  const slanted = edges.filter(({ slope }) => slope), rounded = slanted.some(({ slope }) => Math.abs(slope) !== 1), least = rounded ? 1e-6 : 0;
  // Each edge with those that start beside it
  for (const [list, others] of [[slanted, edges], [edges.filter(({ slope }) => !slope), slanted]]) {
    let first = 0;
    for (const e of list) {
      while (first < others.length && others[first].y < e.y) first++;
      for (let k = first; k < others.length && others[k].y < e.to; k++) {
        const f = others[k], y = (f.x - f.slope * f.y - e.x + e.slope * e.y) / (e.slope - f.slope);
        if (y > f.y && y < Math.min(e.to, f.to)) heights.add(y);
        if (--work.left < 0) return undefined;
      }
    }
  }
  const levels = [...heights].sort((p, q) => p - q), turns = new Int32Array(old.length + now.length + both.length), changed = new Set<number>();
  let active: Edge[] = [], next = 0, lost = 0, gained = 0;
  for (let i = 1; i < levels.length; i++) {
    const [low, high] = [levels[i - 1], levels[i]], middle = (low + high) / 2;
    active = active.filter(({ to }) => to > low);
    while (next < edges.length && edges[next].y <= low) active.push(edges[next++]);
    work.left -= 10 * active.length;
    if (work.left < 0) return undefined;
    if (high - low <= least) continue;
    for (const e of active) e.at = e.x + e.slope * (middle - e.y);
    for (let k = 1; k < active.length; k++) { // mostly in order already
      const e = active[k];
      let m = k;
      for (; m && active[m - 1].at > e.at; m--) active[m] = active[m - 1];
      active[m] = e;
      work.left -= k - m;
    }
    const inside = new Set<number>();
    let [before, after, from] = [0, 0, 0];
    for (const { at, up, ring } of active) {
      if (!before !== !after && at - from > least) {
        const size = (at - from) * (high - low);
        if (before) lost += size;
        else gained += size;
        for (const one of inside) changed.add(one);
      }
      from = at;
      const was = turns[ring];
      turns[ring] += up;
      if (was && turns[ring]) continue;
      if (was) inside.delete(ring);
      else inside.add(ring);
      if (ring < old.length || ring >= old.length + now.length) before += was ? -1 : 1;
      if (ring >= old.length) after += was ? -1 : 1;
    }
  }
  return { lost, gained, changed };
}
