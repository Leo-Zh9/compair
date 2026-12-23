import { Vector3 } from "three";
import { cornerNumbers, mix } from "../approx/corners.ts";
import type { ParsedPart } from "../approx/diff.ts";

type Mesh = Pick<ParsedPart, "positions" | "index">;

// The triangles of each part that the other one does not have. Both have the rest in the same place,
// one for one, so there is nothing to measure. Order and first corner do not matter.
export function ownTriangles(a: Mesh, b: Mesh) {
  const names = ({ positions, index }: Mesh) => {
    const [one, two] = [cornerNumbers(positions), cornerNumbers(positions, 11)], out = new Int32Array((2 * index.length) / 3);
    for (let t = 0, n = 0; t < index.length; t += 3) {
      const i = index[t], j = index[t + 1], k = index[t + 2];
      out[n++] = mix(7, one[i]) + mix(7, one[j]) + mix(7, one[k]);
      out[n++] = mix(7, two[i]) + mix(7, two[j]) + mix(7, two[k]);
    }
    return out;
  };
  const lists = [names(a), names(b)];
  const missing = (list: Int32Array, other: Int32Array) => {
    let size = 16; // a table that is at most half full, with how often each name occurs
    while (size < other.length) size *= 2;
    const table = new Int32Array(2 * size), times = new Uint32Array(size), used = new Uint8Array(size);
    const find = (x: number, y: number) => {
      let at = (x >>> 0) & (size - 1);
      while (used[at] && (table[2 * at] !== x || table[2 * at + 1] !== y)) at = (at + 1) & (size - 1);
      return at;
    };
    for (let i = 0; i < other.length; i += 2) {
      const at = find(other[i], other[i + 1]);
      used[at] = 1;
      times[at]++;
      table[2 * at] = other[i];
      table[2 * at + 1] = other[i + 1];
    }
    const own = new Uint32Array(list.length / 2);
    let n = 0;
    for (let i = 0; i < list.length; i += 2) {
      const at = find(list[i], list[i + 1]);
      if (times[at]) times[at]--;
      else own[n++] = i / 2;
    }
    return own.slice(0, n);
  };
  return [missing(lists[0], lists[1]), missing(lists[1], lists[0])];
}

export const allTriangles = ({ index }: Mesh) => Uint32Array.from({ length: index.length / 3 }, (_, i) => i);

const [a, b, c, point] = Array.from({ length: 4 }, () => new Vector3());
function load({ positions: p, index }: Mesh, triangle: number) {
  a.fromArray(p, 3 * index[3 * triangle]);
  b.fromArray(p, 3 * index[3 * triangle + 1]).sub(a);
  c.fromArray(p, 3 * index[3 * triangle + 2]).sub(a);
  return point.crossVectors(b, c).length() / 2;
}

type Weight = (triangle: number) => number;
const even: Weight = () => 1;

export function areaOf(mesh: Mesh, triangles: Uint32Array = allTriangles(mesh), weight = even) {
  let area = 0;
  for (const t of triangles) area += load(mesh, t) * weight(t);
  return area;
}

// Visits points that lie evenly over a part, or over some of its triangles, each for the same share
// of the area, or closer together where it weighs more. Where they are depends only on the mesh.
// Returns about how far they are apart. The point is used again, so copy it to keep it.
export function spread(
  mesh: Mesh, count: number, visit: (point: Vector3, triangle: number) => void, triangles: Uint32Array = allTriangles(mesh), weight = even,
) {
  const share = areaOf(mesh, triangles, weight) / count;
  if (!(share > 0)) return 0;
  let due = 0.5, n = 0;
  for (const t of triangles) {
    for (due += (load(mesh, t) * weight(t)) / share; due >= 1; due--, n++) {
      // A sequence that fills a square evenly without a grid, folded into the triangle.
      let u = (n * 0.7548776662466927) % 1, v = (n * 0.5698402909980532) % 1;
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      visit(point.copy(a).addScaledVector(b, u).addScaledVector(c, v), t);
    }
  }
  return Math.sqrt(share);
}
