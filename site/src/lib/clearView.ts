import { BufferAttribute, BufferGeometry, Box3, DoubleSide, Matrix4, Ray, Sphere, Vector3 } from "three";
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

const POINTS = 160;
const SHOWN = 0.05; // of the changed surface, as the camera sees it
const HIDDEN = 0.002;

// Directions spread evenly over a sphere. Straight up and down are left out: orbit controls cannot turn there.
const directions = Array.from({ length: 80 }, (_, i) => {
  const z = 1 - (2 * i + 1) / 80, angle = i * Math.PI * (3 - Math.sqrt(5));
  return new Vector3(Math.cos(angle), Math.sin(angle), 0).multiplyScalar(Math.sqrt(1 - z * z)).setZ(z);
}).filter((v) => Math.abs(v.z) < 0.97);

const corners = (g: BufferGeometry) => (g.index ?? g.getAttribute("position")).count;

// Points spread over the changed surface by area, with the way each one faces.
function spread(bodies: Body[]) {
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  const visit = (use: (area: number) => void) => {
    for (const { geometry, matrix, hot } of bodies) {
      const p = geometry.getAttribute("position") as BufferAttribute, index = geometry.index;
      const side = Math.sign(matrix.determinant()); // a mirrored placement turns its triangles over
      for (let i = 0, n = corners(geometry); i < n; i += 3) {
        if (hot && !hot[i / 3]) continue;
        const [j, k, l] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2];
        a.fromBufferAttribute(p, j).applyMatrix4(matrix);
        b.fromBufferAttribute(p, k).applyMatrix4(matrix).sub(a);
        c.fromBufferAttribute(p, l).applyMatrix4(matrix).sub(a);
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
function solid(bodies: Body[], box: Box3, origin: Vector3) {
  const near = bodies.filter(({ geometry, matrix }) => {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    return geometry.boundingBox!.clone().applyMatrix4(matrix).intersectsBox(box);
  });
  const total = near.reduce((n, { geometry }) => n + geometry.getAttribute("position").count, 0);
  const positions = new Float32Array(3 * total);
  const index = new Uint32Array(near.reduce((n, { geometry }) => n + corners(geometry), 0));
  const min = box.min.clone().sub(origin).toArray(), max = box.max.clone().sub(origin).toArray();
  let first = 0, length = 0;
  for (const { geometry, matrix, hot } of near) {
    const { array, count } = geometry.getAttribute("position"), order = geometry.index?.array;
    const m = matrix.clone().setPosition(new Vector3().setFromMatrixPosition(matrix).sub(origin)).elements;
    for (let i = 0; i < 3 * count; i += 3) {
      for (let k = 0; k < 3; k++)
        positions[3 * first + i + k] = m[k] * array[i] + m[4 + k] * array[i + 1] + m[8 + k] * array[i + 2] + m[12 + k];
    }
    for (let i = 0, n = corners(geometry); i < n; i += 3) {
      if (hot?.[i / 3]) continue;
      const a = first + (order ? order[i] : i), b = first + (order ? order[i + 1] : i + 1), c = first + (order ? order[i + 2] : i + 2);
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const x = positions[3 * a + k], y = positions[3 * b + k], z = positions[3 * c + k];
        inside = Math.min(x, y, z) <= max[k] && Math.max(x, y, z) >= min[k];
      }
      if (!inside) continue;
      index[length++] = a;
      index[length++] = b;
      index[length++] = c;
    }
    first += count;
  }
  if (!length) return null;
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(positions, 3));
  g.setIndex(new BufferAttribute(index.slice(0, length), 1));
  return new MeshBVH(g);
}

// The direction closest to `current` from which a camera at `distance` shows the subjects.
// `current` is kept if it shows them already. Null if they cannot be seen from any side.
export function clearView(subjects: Subject[], { center, radius }: Sphere, distance: number, current: Vector3) {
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
  if (views.every((s) => shown(s, solid(s.blockers, between, center), current) >= SHOWN)) return current;

  const around = area.expandByScalar(distance);
  const options = [current, ...[...directions].sort((a, b) => b.dot(current) - a.dot(current))];
  const scores = views.map((s) => {
    const tree = solid(s.blockers, around, center);
    return options.map((direction) => shown(s, tree, direction));
  }).filter((s) => Math.max(...s) > HIDDEN);
  if (!scores.length) return null;
  const worst = options.map((_, i) => Math.min(...scores.map((s) => s[i])));
  const best = Math.max(...worst);
  return best > HIDDEN ? options[worst.findIndex((s) => s >= best / 2)] : null;
}
