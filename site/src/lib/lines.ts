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
  const rings = count / RING, center = new Float32Array(count * 4), lines = new Float64Array(2 * rings);
  const index = geometry.index?.array ?? [], starts = new Uint8Array(rings).fill(geometry.index ? 1 : 0), points = new Float64Array(2 * rings);
  for (let i = 0; i < rings; i++) for (const k of [0, 1]) points[2 * i + k] = (array[3 * RING * i + k] + array[3 * (RING * i + 3) + k]) / 2;
  for (let t = 0; t < index.length; t += 3) {
    const a = Math.floor(index[t] / RING), b = Math.floor(index[t + 1] / RING), c = Math.floor(index[t + 2] / RING), last = Math.max(a, b, c);
    if (Math.min(a, b, c) < last) starts[last] = 0;
  }
  starts[0] = 1;
  for (let from = 0, to; from < rings; from = to) {
    to = from + 1;
    while (to < rings && !starts[to]) to++;
    if (to > from + 1) edges(points, lines, from, to - 1, center);
  }
  geometry.userData.starts = starts;
  geometry.setAttribute("center", new BufferAttribute(center, 4));
}

// A layout can have a million points, so there is no object for each. All arrays have x and y in turn.
const sides = Array.from({ length: RING }, (_, k) => Math.cos((2 * Math.PI * k) / (RING - 1)));
function edges(points: Float64Array, lines: Float64Array, first: number, end: number, center: Float32Array) {
  let known = -1; // a line with a direction
  for (let i = end - 1; i >= first; i--) {
    const x = points[2 * i + 2] - points[2 * i], y = points[2 * i + 3] - points[2 * i + 1], size = 1 / (Math.sqrt(x * x + y * y) || 1);
    lines[2 * i] = x * size;
    lines[2 * i + 1] = y * size;
    if (x || y) known = i;
  }
  // Far from the origin two points can fall together. They have the direction of the line before them.
  for (let i = first; i < end; i++) {
    if (lines[2 * i] || lines[2 * i + 1]) known = i;
    else [lines[2 * i], lines[2 * i + 1]] = known < 0 ? [1, 0] : [lines[2 * known], lines[2 * known + 1]];
  }
  const closed = Math.hypot(points[2 * first] - points[2 * end], points[2 * first + 1] - points[2 * end + 1]) <= 1e-6 * Math.max(1, Math.hypot(points[2 * first], points[2 * first + 1]));
  for (let i = first; i <= end; i++) {
    const into = 2 * (i > first ? i - 1 : closed ? end - 1 : first), out = 2 * (i < end ? i : closed ? first : end - 1);
    let x = lines[into] + lines[out], y = lines[into + 1] + lines[out + 1];
    const size = 1 / (Math.sqrt(x * x + y * y) || 1);
    [x, y] = x || y ? [x * size, y * size] : [lines[out], lines[out + 1]]; // a line that turns back on itself
    const reach = 1 / Math.max(x * lines[out] + y * lines[out + 1], 0.3); // a corner is wider than the lines that meet in it
    for (let k = 0, at = 4 * RING * i; k < RING; k++, at += 4) {
      const side = reach * sides[k];
      center[at] = points[2 * i];
      center[at + 1] = points[2 * i + 1];
      center[at + 2] = -y * side;
      center[at + 3] = x * side;
    }
  }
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
