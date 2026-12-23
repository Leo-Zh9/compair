import type { Matrix4 } from "three";

// Copies of one part in a file get the same id, so that the list can show one edit once.

// Mesh formats say which object a copy uses. Its scale and hand are part of its shape.
const objects = new WeakMap<object, number>();
let count = 0;
export function instanceId(object: object, matrix: Matrix4) {
  if (!objects.has(object)) objects.set(object, count++);
  const e = matrix.elements;
  const scale = (a: number, b: number) => Math.round((e[a] * e[b] + e[a + 1] * e[b + 1] + e[a + 2] * e[b + 2]) * 1e5);
  return [objects.get(object), matrix.determinant() < 0, scale(0, 0), scale(4, 4), scale(8, 8), scale(0, 4), scale(0, 8), scale(4, 8)].join();
}

// The CAD reader returns every copy in its place in the assembly. Copies have equal index arrays, and
// equal vertices in a frame of their own. Placing them leaves noise of about 1e-13 mm. A nanometre is
// far above that and far below any edit.
const NOISE = 1e-6;
type Mesh = { position: number[]; index: number[] };

function hash(values: number[]) {
  let h = values.length;
  for (const v of values) h = Math.imul(h ^ v, 16777619);
  return h;
}
function same(a: ArrayLike<number>, b: ArrayLike<number>, limit = 0) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= limit)) return false;
  return true;
}

type Vector = [number, number, number];
const cross = (a: Vector, b: Vector): Vector => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: Vector) => v.map((n) => n / Math.sqrt(dot(v, v))) as Vector;
const fromFirst = (p: number[], i: number): Vector => [p[i] - p[0], p[i + 1] - p[1], p[i + 2] - p[2]];

// The frame of a part goes through its first vertex, the one farthest from it, and the one farthest
// from the line through both. They are chosen once for each index array and then taken by number, so
// it does not matter if a symmetric part has several that are equally far. The third axis is normal
// to the other two: it exists for a flat part, and it turns a mirrored copy into another shape. If
// the three vertices of a part are in line, it has no frame and equals nothing.
function corners(p: number[]) {
  const farthest = (measure: (v: Vector) => number) => {
    let best = 0, most = -1;
    for (let i = 0; i < p.length; i += 3) {
      const value = measure(fromFirst(p, i));
      if (value > most) { most = value; best = i; }
    }
    return best;
  };
  const a = farthest((v) => dot(v, v)), line = fromFirst(p, a);
  return [a, farthest((v) => { const n = cross(line, v); return dot(n, n); })];
}
function inOwnFrame(p: number[], [a, b]: number[]) {
  const x = unit(fromFirst(p, a)), z = unit(cross(x, fromFirst(p, b))), y = cross(z, x);
  const out = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const v = fromFirst(p, i);
    out[i] = dot(v, x);
    out[i + 1] = dot(v, y);
    out[i + 2] = dot(v, z);
  }
  return out;
}

type Shape = { id: string; vertices: Float64Array };
export function shapeIds(meshes: Mesh[]): string[] {
  const surfaces = new Map<number, { index: number[]; size: number; axes: number[]; shapes: Map<number, Shape[]> }[]>();
  return meshes.map(({ position, index }, i) => {
    const key = hash(index), known = surfaces.get(key) ?? [];
    let surface = known.find((s) => s.size === position.length && same(s.index, index));
    if (!surface) known.push((surface = { index, size: position.length, axes: corners(position), shapes: new Map() }));
    surfaces.set(key, known);
    // Parts of other sizes are told apart by one sum, kept in cells of a micron. Copies can fall on
    // both sides of a border, so the next cells count too.
    const vertices = inOwnFrame(position, surface.axes);
    const cell = Math.floor(vertices.reduce((sum, v, k) => sum + v * (1 + (k % 7)), 0) * 1000);
    const near = [cell - 1, cell, cell + 1].flatMap((c) => surface.shapes.get(c) ?? []);
    const copy = near.find((shape) => same(shape.vertices, vertices, NOISE));
    if (copy) return copy.id;
    const shape = { id: String(i), vertices };
    if (!surface.shapes.get(cell)?.push(shape)) surface.shapes.set(cell, [shape]);
    return shape.id;
  });
}
