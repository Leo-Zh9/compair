import { Box3, MathUtils, Matrix4, Sphere, Spherical, Triangle, Vector3 } from "three";
import type { BufferGeometry } from "three";

// A drawn mesh. `hot` marks the triangles that changed, if only some of them did.
export interface Body {
  geometry: BufferGeometry;
  matrix: Matrix4;
  hot?: Uint8Array;
  within?: Box3; // of the marked surface, only what is in here
}

// Things drawn together: what the reader wants to see, and what can stand in front of it.
export interface Subject {
  targets: Body[];
  blockers: Body[];
}

const POINTS = 100;
const SHOWN = 0.05; // of the changed surface, as the camera sees it
const HIDDEN = 0.002;

const SAMPLE = 100000; // triangles, to choose the points from

// Directions spread evenly over a sphere. Straight up and down are left out: orbit controls cannot turn there.
const directions = Array.from({ length: 60 }, (_, i) => {
  const z = 1 - (2 * i + 1) / 60, angle = i * Math.PI * (3 - Math.sqrt(5));
  return new Vector3(Math.cos(angle), Math.sin(angle), 0).multiplyScalar(Math.sqrt(1 - z * z)).setZ(z);
}).filter((v) => Math.abs(v.z) < 0.97);

const corners = (g: BufferGeometry) => (g.index ?? g.getAttribute("position")).count;

// Points spread over the changed surface by area, with the way each one faces.
function spread(bodies: Body[]) {
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  const count = bodies.reduce((n, { geometry }) => n + corners(geometry) / 3, 0);
  const step = 3 * Math.ceil(count / SAMPLE); // a part of a very fine mesh tells as much
  const face = new Box3();
  const visit = (use: (area: number, within?: Box3) => void) => {
    for (const { geometry, matrix, hot, within } of bodies) {
      const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
      const side = Math.sign(matrix.determinant()); // a mirrored placement turns its triangles over
      for (let i = 0, n = corners(geometry); i < n; i += step) {
        if (hot && !hot[i / 3]) continue;
        a.fromArray(array, 3 * (index ? index[i] : i)).applyMatrix4(matrix);
        b.fromArray(array, 3 * (index ? index[i + 1] : i + 1)).applyMatrix4(matrix);
        c.fromArray(array, 3 * (index ? index[i + 2] : i + 2)).applyMatrix4(matrix);
        if (within && !within.intersectsBox(face.setFromPoints([a, b, c]))) continue;
        b.sub(a);
        c.sub(a);
        const length = normal.crossVectors(b, c).length();
        normal.multiplyScalar(side / (length || 1));
        use(length / 2, within);
      }
    }
  };
  let total = 0;
  visit((area) => (total += area));
  const choose = (count: number) => {
    let seen = 0, taken = 0;
    const points: { at: Vector3; normal: Vector3 }[] = [];
    visit((area, within) => {
      seen += area;
      for (; taken < count && (taken + 0.5) * total < seen * count; taken++) {
        let u = (taken * 0.7549) % 1, v = (taken * 0.5698) % 1;
        if (u + v > 1) [u, v] = [1 - u, 1 - v];
        const at = a.clone().addScaledVector(b, u).addScaledVector(c, v);
        if (!within || within.containsPoint(at)) points.push({ at, normal: normal.clone() });
      }
    });
    return points;
  };
  let points = total ? choose(POINTS) : [];
  // Of a long triangle, few points lie in a small box. Then more of them are needed.
  for (let count = 4 * POINTS; total && points.length < POINTS / 2 && count <= 256 * POINTS; count *= 4) points = choose(count);
  return points;
}

interface Dot {
  u: number; // where the camera sees it
  v: number;
  depth: number;
  weight: number;
}

// Removes the dots that a body hides, seen by a camera at the origin that looks along z. They are
// sorted by u, so each triangle meets only the few in its reach. `between` holds all there is from
// the camera to the dots.
function* hide(dots: Dot[], { geometry, matrix, hot }: Body, camera: Matrix4, between: Box3, slack: number) {
  const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
  const m = new Matrix4().multiplyMatrices(camera, matrix).elements;
  const { min, max } = between.clone().applyMatrix4(matrix.clone().invert());
  const p = new Float64Array(9);
  const low = dots[0].u, scale = 255 / (dots[dots.length - 1].u - low || 1);
  const first = new Uint8Array(257).fill(dots.length); // the first dot in each of 256 columns
  for (let k = dots.length - 1; k >= 0; k--) first[Math.floor((dots[k].u - low) * scale)] = k;
  for (let c = 255; c >= 0; c--) first[c] = Math.min(first[c], first[c + 1]);
  for (let i = 0, n = corners(geometry); i < n; i += 3) {
    if (i % 49152 === 0) yield;
    if (hot?.[i / 3]) continue;
    const a = 3 * (index ? index[i] : i), b = 3 * (index ? index[i + 1] : i + 1), c = 3 * (index ? index[i + 2] : i + 2);
    if (array[a] > max.x && array[b] > max.x && array[c] > max.x) continue;
    if (array[a] < min.x && array[b] < min.x && array[c] < min.x) continue;
    if (array[a + 1] > max.y && array[b + 1] > max.y && array[c + 1] > max.y) continue;
    if (array[a + 1] < min.y && array[b + 1] < min.y && array[c + 1] < min.y) continue;
    if (array[a + 2] > max.z && array[b + 2] > max.z && array[c + 2] > max.z) continue;
    if (array[a + 2] < min.z && array[b + 2] < min.z && array[c + 2] < min.z) continue;
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity, near = Infinity, far = -Infinity;
    for (let k = 0; k < 3; k++) {
      const j = k === 0 ? a : k === 1 ? b : c, x = array[j], y = array[j + 1], z = array[j + 2];
      const w = (p[3 * k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]);
      const u = (p[3 * k] = m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
      const v = (p[3 * k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      left = Math.min(left, u);
      right = Math.max(right, u);
      bottom = Math.min(bottom, v);
      top = Math.max(top, v);
      near = Math.min(near, w);
      far = Math.max(far, w);
    }
    if (far <= 0) continue;
    if (near <= 0) left = bottom = -Infinity, right = top = Infinity; // partly behind the camera
    for (let k = left <= low ? 0 : first[Math.min(256, Math.floor((left - low) * scale))]; k < dots.length && dots[k].u <= right; k++) {
      const { u, v, depth } = dots[k];
      if (!dots[k].weight || v < bottom || v > top || depth - slack <= near) continue;
      // The line to the dot is inside the triangle if it passes all three sides on the same side.
      const side = (a: number, b: number) =>
        u * (p[a + 1] * p[b + 2] - p[a + 2] * p[b + 1]) + v * (p[a + 2] * p[b] - p[a] * p[b + 2]) + p[a] * p[b + 1] - p[a + 1] * p[b];
      const ab = side(0, 3), bc = side(3, 6), ca = side(6, 0), sum = ab + bc + ca;
      if (!sum || ab * sum < 0 || bc * sum < 0 || ca * sum < 0) continue;
      const at = (bc * p[2] + ca * p[5] + ab * p[8]) / sum;
      if (at > 0 && at < depth - slack) dots[k].weight = 0;
    }
  }
}

// A camera's way from one place to another around its target, `t` from 0 to 1. A straight line would
// pass close to the target, or through it. Spherical has y up, the model has z up.
export function arc(from: Vector3, to: Vector3, t: number) {
  const [a, b] = [from, to].map((v) => new Spherical().setFromCartesianCoords(v.y, v.z, v.x));
  const turn = MathUtils.euclideanModulo(b.theta - a.theta + Math.PI, 2 * Math.PI) - Math.PI;
  const [y, z, x] = new Vector3().setFromSphericalCoords(
    MathUtils.lerp(a.radius, b.radius, t), MathUtils.lerp(a.phi, b.phi, t), a.theta + turn * t);
  return new Vector3(x, y, z);
}

// The direction closest to `current` from which a camera at `distance` shows the subjects.
// `current` is kept if it shows them already, `enough` of their surface. Otherwise half of the best is fine, or
// `enough` of it if that is more. Null if they cannot be seen from any side. The search
// yields every few milliseconds, because on a slow computer or a fine mesh it can take seconds.
export function* clearView(subjects: Subject[], { center, radius }: Sphere, distance: number, current: Vector3, enough = SHOWN): Generator<void, { direction: Vector3; share: number } | null> {
  const views = subjects.filter((s) => s.blockers.length).map(({ targets, blockers }) => ({
    points: spread(targets),
    blockers: blockers.map((body) => {
      if (!body.geometry.boundingSphere) body.geometry.computeBoundingSphere();
      return { body, around: body.geometry.boundingSphere!.clone().applyMatrix4(body.matrix) };
    }),
  })).filter((s) => s.points.length);
  if (!views.length) return { direction: current, share: 1 };
  const eye = new Vector3(), line = new Vector3(), foot = new Vector3();
  // The share of the changed surface that the camera sees from one side.
  function* shown({ points, blockers }: (typeof views)[number], direction: Vector3) {
    eye.copy(center).addScaledVector(direction, distance);
    const camera = new Matrix4().lookAt(eye, center, new Vector3(0, 0, 1)).setPosition(eye).invert();
    camera.premultiply(new Matrix4().makeScale(1, 1, -1)); // look along z
    const dots: Dot[] = [];
    for (const { at, normal } of points) {
      const weight = line.subVectors(eye, at).normalize().dot(normal);
      const { x, y, z } = foot.copy(at).applyMatrix4(camera);
      if (weight > 0) dots.push({ u: x / z, v: y / z, depth: z, weight });
    }
    if (!dots.length) return 0;
    dots.sort((a, b) => a.u - b.u);
    const between = new Box3().setFromCenterAndSize(center, line.setScalar(2.01 * radius)).expandByPoint(eye);
    for (const { body, around } of blockers) {
      // Only what is near the line from the camera to the change can be in the way.
      const along = MathUtils.clamp(line.subVectors(around.center, center).dot(direction), 0, distance);
      if (foot.copy(center).addScaledVector(direction, along).distanceTo(around.center) > around.radius + radius) continue;
      yield* hide(dots, body, camera, between, radius * 0.001);
    }
    return dots.reduce((sum, { weight }) => sum + weight, 0) / points.length;
  }

  const options = [current, ...[...directions].sort((a, b) => b.dot(current) - a.dot(current))];
  const all: number[][] = views.map(() => []);
  for (const direction of options) {
    for (const [i, view] of views.entries()) all[i].push(yield* shown(view, direction));
    // Most views are fine as they are.
    if (direction === current && all.every(([share]) => share >= enough)) return { direction, share: Math.min(...all.map(([share]) => share)) };
  }
  const scores = all.filter((s) => Math.max(...s) > HIDDEN);
  if (!scores.length) return null;
  const worst = scores[0].map((_, i) => Math.min(...scores.map((s) => s[i])));
  const best = Math.max(...worst);
  const i = worst.findIndex((s) => s >= best * Math.max(0.5, enough));
  return best > HIDDEN ? { direction: options[i], share: worst[i] } : null;
}

// Runs a search for some milliseconds. Undefined if it needs more.
export function advance<T>(search: Generator<void, T>, time: number) {
  const end = performance.now() + time;
  while (true) {
    const { done, value } = search.next();
    if (done) return { value: value as T };
    if (performance.now() > end) return undefined;
  }
}

export interface Spot {
  box: Box3;
  area: number;
  at: Vector3;
  triangles: Vector3[][]; // of a very fine mesh only some
}

const ROW = 1024; // of cells, more than a mark can have

// The separate places where triangles are marked, the largest first, each with the middle of its largest triangle.
export function spots({ geometry, hot }: Body): Spot[] {
  if (!hot) return [];
  const cached = geometry.userData.spots as Spot[] | undefined;
  if (cached) return cached;
  const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
  const marked: number[] = [];
  hot.forEach((on, i) => on && marked.push(i));
  const step = Math.ceil(marked.length / SAMPLE);
  const corner = (face: number, k: number) => new Vector3().fromArray(array, 3 * (index ? index[3 * face + k] : 3 * face + k));
  const region = new Box3();
  const triangles = marked.filter((_, i) => i % step === 0).map((face) => [0, 1, 2].map((k) => corner(face, k)));
  for (const triangle of triangles) for (const at of triangle) region.expandByPoint(at);
  // What meets in one small cell, or in two cells side by side, belongs together. If a mark goes round the whole part,
  // the cells still have to tell a small hole from it.
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const size = Math.min(region.getSize(new Vector3()).length() / 32, geometry.boundingSphere!.radius / 50) || 1;
  const parent = new Map<number, number>();
  const root = (cell: number): number => {
    let at = cell;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(cell, at);
    return at;
  };
  const cellOf = (at: Vector3) => {
    const [x, y, z] = at.clone().sub(region.min).divideScalar(size).toArray().map(Math.floor);
    const cell = x + 1 + ROW * (y + 1 + ROW * (z + 1));
    if (!parent.has(cell)) parent.set(cell, cell);
    return cell;
  };
  for (const triangle of triangles) {
    const [a, b, c] = triangle.map(cellOf);
    parent.set(root(b), root(a));
    parent.set(root(c), root(a));
  }
  for (const cell of [...parent.keys()])
    for (const x of [-1, 0, 1]) for (const y of [-ROW, 0, ROW]) for (const z of [-ROW * ROW, 0, ROW * ROW])
      if (parent.has(cell + x + y + z)) parent.set(root(cell + x + y + z), root(cell));
  const found = new Map<number, Spot & { largest: number }>();
  for (const triangle of triangles) {
    const [a, b, c] = triangle, key = root(cellOf(a));
    const spot = found.get(key) ?? { box: new Box3(), area: 0, at: a, triangles: [], largest: 0 };
    for (const at of triangle) spot.box.expandByPoint(at);
    spot.triangles.push(triangle);
    const area = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    spot.area += step * area;
    if (area > spot.largest) Object.assign(spot, { largest: area, at: a.clone().add(b).add(c).divideScalar(3) });
    found.set(key, spot);
  }
  return (geometry.userData.spots = [...found.values()].sort((a, b) => b.area - a.area));
}

export interface Place extends Spot {
  base: boolean; // marked in the old revision
  head: boolean; // and in the new one
}

// Whether two marks come this close to each other.
function meet(a: Spot, b: Spot, distance: number) {
  if (!a.box.clone().expandByScalar(distance).intersectsBox(b.box)) return false;
  const near = new Vector3(), triangle = new Triangle();
  return [[a, b], [b, a]].some(([from, to]) => {
    const corners = from.triangles.flat(), step = Math.ceil(corners.length / 300);
    return corners.some((at, i) => i % step === 0 && to.triangles.some(([p, q, r]) =>
      triangle.set(p, q, r).closestPointToPoint(at, near).distanceTo(at) <= distance));
  });
}

// The separate places of a change, the largest first. Each revision marks an edit on its own surface, and the two are
// no further apart than the largest distance that was found, so marks that come that close are one place.
export function places(base: Spot[], head: Spot[], distance: number): Place[] {
  let found: Place[] = base.map((spot) => ({ ...spot, base: true, head: false }));
  for (const spot of head) {
    const near = found.filter((place) => place.base && meet(place, spot, distance));
    const all = [spot, ...near].sort((a, b) => b.area - a.area);
    found = [...found.filter((place) => !near.includes(place)), {
      ...all[0], box: all.reduce((box, one) => box.union(one.box), new Box3()), triangles: all.flatMap((one) => one.triangles),
      base: near.length > 0, head: true,
    }];
  }
  return found.sort((a, b) => b.area - a.area);
}
