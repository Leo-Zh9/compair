import { BufferAttribute, BufferGeometry, Box3, DoubleSide, MathUtils, Matrix4, Ray, Sphere, Spherical, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";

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

// The search runs while the page waits, so it gives up rather than take long. Building the tree is
// the one step that cannot stop halfway, which is why the number of triangles has a limit too.
const TRIANGLES = 100000, TIME = 100; // ms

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
  const step = 3 * Math.ceil(count / TRIANGLES); // a part of a very fine mesh tells as much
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

// The unchanged surface inside a box, ready for casting rays. Positions are relative to `origin`.
// Null if there is none, undefined if there is too much of it.
function solid(bodies: Body[], box: Box3, origin: Vector3) {
  const found: number[] = [], v = new Vector3();
  for (const { geometry, matrix, hot } of bodies) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox!.clone().applyMatrix4(matrix).intersectsBox(box)) continue;
    const { array } = geometry.getAttribute("position"), index = geometry.index?.array;
    const local = box.clone().applyMatrix4(matrix.clone().invert());
    const min = local.min.toArray(), max = local.max.toArray();
    for (let i = 0, n = corners(geometry); i < n; i += 3) {
      if (hot?.[i / 3]) continue;
      const a = 3 * (index ? index[i] : i), b = 3 * (index ? index[i + 1] : i + 1), c = 3 * (index ? index[i + 2] : i + 2);
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const x = array[a + k], y = array[b + k], z = array[c + k];
        inside = (x <= max[k] || y <= max[k] || z <= max[k]) && (x >= min[k] || y >= min[k] || z >= min[k]);
      }
      if (!inside) continue;
      if (found.length === 9 * TRIANGLES) return undefined;
      for (const k of [a, b, c]) {
        v.fromArray(array, k).applyMatrix4(matrix).sub(origin);
        found.push(v.x, v.y, v.z);
      }
    }
  }
  if (!found.length) return null;
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(found), 3));
  return new MeshBVH(g, { maxLeafTris: 40 });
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
  const views = subjects.filter((s) => s.blockers.length)
    .map(({ targets, blockers }) => ({ blockers, points: spread(targets) })).filter((s) => s.points.length);
  if (!views.length) return current;
  const ray = new Ray(), eye = new Vector3(), toEye = new Vector3();
  function shown({ points }: (typeof views)[number], tree: MeshBVH | null, direction: Vector3) {
    eye.copy(center).addScaledVector(direction, distance);
    let sum = 0;
    for (const { at, normal } of points) {
      const length = toEye.subVectors(eye, at).length();
      const facing = toEye.divideScalar(length).dot(normal);
      if (facing <= 0) continue;
      ray.origin.copy(eye).sub(center);
      ray.direction.copy(toEye).negate();
      if (!tree?.raycastFirst(ray, DoubleSide, 0, length - radius * 0.001)) sum += facing;
    }
    return sum / points.length;
  }
  // Most views are fine as they are, and then only what is between the camera and the change matters.
  const area = new Box3().setFromCenterAndSize(center, new Vector3().setScalar(2 * radius));
  const between = area.clone().expandByPoint(center.clone().addScaledVector(current, distance));
  let kept = true;
  for (const s of views) {
    const tree = performance.now() < end ? solid(s.blockers, between, center) : undefined;
    if (tree === undefined) return undefined;
    kept &&= shown(s, tree, current) >= SHOWN;
  }
  if (kept) return current;

  const around = area.expandByScalar(distance);
  const options = [current, ...[...directions].sort((a, b) => b.dot(current) - a.dot(current))];
  const trees: (MeshBVH | null)[] = [];
  for (const s of views) {
    const tree = performance.now() < end ? solid(s.blockers, around, center) : undefined;
    if (tree === undefined) return undefined;
    trees.push(tree);
  }
  // The nearest sides come first, so stopping early still leaves the best ones to choose from.
  const all: number[][] = views.map(() => []);
  for (const direction of options) {
    if (performance.now() > end) break;
    views.forEach((s, i) => all[i].push(shown(s, trees[i], direction)));
  }
  const scores = all.filter((s) => Math.max(...s) > HIDDEN);
  if (!scores.length) return all[0].length < options.length ? undefined : null;
  const worst = all[0].map((_, i) => Math.min(...scores.map((s) => s[i])));
  const best = Math.max(...worst);
  return best > HIDDEN ? options[worst.findIndex((s) => s >= best / 2)] : null;
}
