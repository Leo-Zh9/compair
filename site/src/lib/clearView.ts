import { Box3, MathUtils, Matrix4, Sphere, Spherical, Vector3 } from "three";
import type { BufferGeometry } from "three";

// A drawn mesh. `hot` marks the triangles that changed, if only some of them did.
export interface Body {
  geometry: BufferGeometry;
  matrix: Matrix4;
  hot?: Uint8Array;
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
const TIME = 100; // ms. The search runs while the page waits, so it gives up rather than take long.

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
  const visit = (use: (area: number) => void) => {
    for (const { geometry, matrix, hot } of bodies) {
      const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
      const side = Math.sign(matrix.determinant()); // a mirrored placement turns its triangles over
      for (let i = 0, n = corners(geometry); i < n; i += step) {
        if (hot && !hot[i / 3]) continue;
        a.fromArray(array, 3 * (index ? index[i] : i)).applyMatrix4(matrix);
        b.fromArray(array, 3 * (index ? index[i + 1] : i + 1)).applyMatrix4(matrix).sub(a);
        c.fromArray(array, 3 * (index ? index[i + 2] : i + 2)).applyMatrix4(matrix).sub(a);
        const length = normal.crossVectors(b, c).length();
        normal.multiplyScalar(side / (length || 1));
        use(length / 2);
      }
    }
  };
  let total = 0, seen = 0;
  visit((area) => (total += area));
  const points: { at: Vector3; normal: Vector3 }[] = [];
  if (total) visit((area) => {
    seen += area;
    while (points.length < POINTS && (points.length + 0.5) * total < seen * POINTS) {
      let u = (points.length * 0.7549) % 1, v = (points.length * 0.5698) % 1;
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      points.push({ at: a.clone().addScaledVector(b, u).addScaledVector(c, v), normal: normal.clone() });
    }
  });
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
// the camera to the dots. False when time is up.
function hide(dots: Dot[], { geometry, matrix, hot }: Body, camera: Matrix4, between: Box3, slack: number, end: number) {
  const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
  const m = new Matrix4().multiplyMatrices(camera, matrix).elements;
  const { min, max } = between.clone().applyMatrix4(matrix.clone().invert());
  const p = new Float64Array(9);
  const low = dots[0].u, scale = 255 / (dots[dots.length - 1].u - low || 1);
  const first = new Uint8Array(257).fill(dots.length); // the first dot in each of 256 columns
  for (let k = dots.length - 1; k >= 0; k--) first[Math.floor((dots[k].u - low) * scale)] = k;
  for (let c = 255; c >= 0; c--) first[c] = Math.min(first[c], first[c + 1]);
  for (let i = 0, n = corners(geometry); i < n; i += 3) {
    if (i % 49152 === 0 && performance.now() > end) return false;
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
  return true;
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
// `current` is kept if it shows them already. Null if they cannot be seen from any side, undefined
// if that would take too long to find out.
export function clearView(subjects: Subject[], { center, radius }: Sphere, distance: number, current: Vector3, time = TIME) {
  const end = performance.now() + time;
  const views = subjects.filter((s) => s.blockers.length).map(({ targets, blockers }) => ({
    points: spread(targets),
    blockers: blockers.map((body) => {
      if (!body.geometry.boundingSphere) body.geometry.computeBoundingSphere();
      return { body, around: body.geometry.boundingSphere!.clone().applyMatrix4(body.matrix) };
    }),
  })).filter((s) => s.points.length);
  if (!views.length) return current;
  const eye = new Vector3(), line = new Vector3(), foot = new Vector3();
  // The share of the changed surface that the camera sees from one side. Undefined when time is up.
  function shown({ points, blockers }: (typeof views)[number], direction: Vector3) {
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
      if (!hide(dots, body, camera, between, radius * 0.001, end)) return undefined;
    }
    return dots.reduce((sum, { weight }) => sum + weight, 0) / points.length;
  }

  // The nearest sides come first, so stopping early still leaves the best ones to choose from.
  const options = [current, ...[...directions].sort((a, b) => b.dot(current) - a.dot(current))];
  const all: number[][] = views.map(() => []);
  let count = 0;
  for (const direction of options) {
    const seen = views.map((s) => shown(s, direction));
    if (seen.includes(undefined)) break;
    seen.forEach((share, i) => all[i].push(share!));
    // Most views are fine as they are.
    if (!count++ && all.every(([share]) => share >= SHOWN)) return current;
  }
  const scores = all.filter((s) => Math.max(...s) > HIDDEN);
  if (!scores.length) return count < options.length ? undefined : null;
  const worst = scores[0].map((_, i) => Math.min(...scores.map((s) => s[i])));
  const best = Math.max(...worst);
  return best > HIDDEN ? options[worst.findIndex((s) => s >= best / 2)] : null;
}
