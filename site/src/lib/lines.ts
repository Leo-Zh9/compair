import { BufferAttribute, Mesh, PerspectiveCamera, Vector2, Vector3 } from "three";
import type { BufferGeometry, Intersection, Material, Raycaster } from "three";

// The lines of a drawing are tubes with seven vertices around each point. They are drawn with a width in pixels,
// whatever the zoom.
const RING = 7;

// Keep with each vertex the point of the line, and which way and how far the edge of the line is from it.
// One geometry can have several lines. A new one starts where no triangle goes back to the point before.
export function centerLine(geometry: BufferGeometry) {
  const { array, count } = geometry.getAttribute("position");
  if (isFlat(array)) return geometry.setAttribute("center", new BufferAttribute(fans(array, geometry), 4));
  const points = Array.from({ length: count / RING }, (_, i) => {
    const [a, b] = [0, 3].map((k) => new Vector2().fromArray(array, 3 * (RING * i + k)));
    return a.add(b).divideScalar(2);
  });
  const center = new Float32Array(count * 4), index = geometry.index, starts = new Uint8Array(points.length).fill(index ? 1 : 0);
  for (let t = 0; t < (index?.count ?? 0); t += 3) {
    const rings = [0, 1, 2].map((k) => Math.floor(index!.getX(t + k) / RING)), last = Math.max(...rings);
    if (Math.min(...rings) < last) starts[last] = 0;
  }
  starts[0] = 1;
  for (let from = 0, to; from < points.length; from = to) {
    to = from + 1;
    while (to < points.length && !starts[to]) to++;
    if (to > from + 1) center.set(edges(points.slice(from, to)), 4 * RING * from);
  }
  geometry.userData.starts = starts;
  geometry.setAttribute("center", new BufferAttribute(center, 4));
}

function edges(points: Vector2[]) {
  const lines = points.slice(1).map((p, i) => p.clone().sub(points[i]).normalize()),
    last = lines.length - 1;
  // Far from the origin two points can fall together. They have the direction of the line before them.
  lines.forEach((line, i) => line.lengthSq() || line.copy(lines[i - 1] ?? lines.find((l) => l.lengthSq()) ?? line.set(1, 0)));
  const [start, end] = [points[0], points[last + 1]];
  const closed = start.distanceTo(end) <= 1e-6 * Math.max(1, start.length());
  const center = new Float32Array(points.length * RING * 4);
  points.forEach((p, i) => {
    const into = lines[i - 1] ?? lines[closed ? last : 0],
      out = lines[i] ?? lines[closed ? 0 : last];
    const along = into.clone().add(out).normalize();
    if (!along.lengthSq()) along.copy(out); // a line that turns back on itself
    const reach = 1 / Math.max(along.dot(out), 0.3); // a corner is wider than the lines that meet in it
    for (let k = 0; k < RING; k++) {
      const side = reach * Math.cos((2 * Math.PI * k) / (RING - 1));
      center.set([p.x, p.y, -along.y * side, along.x * side], 4 * (RING * i + k));
    }
  });
  return center;
}

// The pads and tracks of a board are flat areas: convex, each a fan of triangles around its first corner.
const isFlat = (array: ArrayLike<number>) => { for (let i = 2; i < array.length; i += 3) if (array[i]) return false; return true; };
const cornersOf = (geometry: BufferGeometry, k: number) => geometry.index?.getX(k) ?? k;

// Each corner grows outward by half a line, so that a thin track shows at any zoom.
function fans(array: ArrayLike<number>, geometry: BufferGeometry) {
  const center = new Float32Array((array.length / 3) * 4), ends = geometry.index?.count ?? array.length / 3;
  for (let k = 0; k < ends; ) {
    const first = cornersOf(geometry, k);
    while (k < ends && cornersOf(geometry, k) === first) k += 3;
    const n = cornersOf(geometry, k - 1) - first + 1;
    for (let i = 0; i < n; i++) {
      const [p, a, b] = [i, (i + n - 1) % n, (i + 1) % n].map((j) => new Vector2().fromArray(array, 3 * (first + j)));
      const out = b.sub(a).normalize();
      center.set([p.x, p.y, out.y, -out.x], 4 * (first + i));
    }
  }
  return center;
}

export const viewHeight = { value: 1 }; // of the canvas, in CSS pixels

export function constantWidth(material: Material, width: number) {
  material.customProgramCacheKey = () => "line-" + width;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.viewHeight = viewHeight;
    shader.vertexShader = "attribute vec4 center; uniform float viewHeight;\n" + shader.vertexShader.replace("#include <begin_vertex>", `
      float away = -(modelViewMatrix * vec4(center.xy, 0.0, 1.0)).z;
      float pixel = 2.0 * away / (projectionMatrix[1][1] * viewHeight);
      vec3 transformed = vec3(center.xy + center.zw * pixel * ${(width / 2).toFixed(4)}, 0.0);`);
    // One plain color. Light on a round tube would make its edges dark, and the line thinner.
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
      "outgoingLight = diffuse;\n#include <opaque_fragment>");
  };
}

const REACH = 6; // CSS pixels between the pointer and a line

// Pick a line that is near the pointer. Nobody hits one that is a pixel wide.
export function pickLine(this: Mesh, raycaster: Raycaster, hits: Intersection[]) {
  const { ray, camera } = raycaster;
  if (!(camera instanceof PerspectiveCamera) || !ray.direction.z) return;
  const t = -ray.origin.z / ray.direction.z;
  const reach = (REACH * 2 * t) / (camera.projectionMatrix.elements[5] * viewHeight.value);
  const point = ray.at(t, new Vector3()),
    { center: middle, radius } = this.geometry.boundingSphere!;
  if (Math.hypot(point.x - middle.x, point.y - middle.y) > radius + reach) return;
  const { array, count } = this.geometry.getAttribute("center");
  const at = new Vector2(point.x, point.y), a = new Vector2(), b = new Vector2();
  const starts: Uint8Array = this.geometry.userData.starts;
  let best = Infinity;
  if (isFlat(this.geometry.getAttribute("position").array)) {
    const c = new Vector2(), ends = this.geometry.index?.count ?? count;
    for (let k = 0; k < ends && best; k += 3) {
      [a, b, c].forEach((corner, j) => corner.fromArray(array, 4 * cornersOf(this.geometry, k + j)));
      const sides = [[a, b], [b, c], [c, a]].map(([p, q]) => (q.x - p.x) * (at.y - p.y) - (q.y - p.y) * (at.x - p.x));
      if (sides.every((side) => side >= 0)) best = 0;
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const along = q.clone().sub(p), f = Math.min(1, Math.max(0, at.clone().sub(p).dot(along) / (along.lengthSq() || 1)));
        best = Math.min(best, at.distanceTo(along.multiplyScalar(f).add(p)));
      }
    }
  } else for (let i = RING; i < count; i += RING) {
    if (starts[i / RING]) continue;
    a.fromArray(array, 4 * (i - RING));
    b.fromArray(array, 4 * i).sub(a);
    const f = Math.min(1, Math.max(0, at.clone().sub(a).dot(b) / (b.lengthSq() || 1)));
    best = Math.min(best, at.distanceTo(a.addScaledVector(b, f)));
  }
  if (best <= reach) hits.push({ distance: t + best / reach / 1e6, point, object: this });
}
