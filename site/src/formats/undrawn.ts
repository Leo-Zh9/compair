import { Line3, Vector3 } from "three";
import { cornerNumbers, mix } from "../approx/corners.ts";
import type { Coordinates } from "../approx/precision.ts";

// The CAD kernel cannot make triangles for every face, and says so only by an empty range. Some of
// these faces are slivers that nobody can see, and those leave no hole that is worth a word.
const VISIBLE = 0.01; // mm²
// Two faces that follow the same arc with other points leave cracks too. They are narrower than this.
const CRACK = 0.05; // mm

type Triangles = { positions: Coordinates; index: Uint32Array };

export function undrawnFaces(mesh: Triangles, ranges: { first: number; last: number }[] = []) {
  const empty = ranges.filter(({ first, last }) => last < first).length;
  return empty && hasHole(mesh) ? empty : 0;
}

// Whether a closed solid has a hole, so that the kernel lost a surface without a word.
export const torn = (mesh: Triangles) => openEdges(mesh).size > 0 && hasHole(mesh);

// The edges that one triangle uses alone, by the place of their ends to 0.0001 mm.
export function openEdges({ positions, index }: { positions: ArrayLike<number>; index: ArrayLike<number> }) {
  const place = cornerNumbers(Float64Array.from(positions, (v) => Math.round(v * 1e4))), edges = new Set<number>();
  for (let i = 0; i < index.length; i++) {
    const [a, b] = [place[index[i]], place[index[i % 3 === 2 ? i - 2 : i + 1]]].sort((x, y) => x - y), edge = mix(mix(7, a), b);
    if (a !== b && !edges.delete(edge)) edges.add(edge);
  }
  return edges;
}

function hasHole({ positions, index }: Triangles) {
  const numbers = new Map<string, number>(), points: Vector3[] = [];
  const corners = Array.from(index, (i) => {
    const p = new Vector3().fromArray(positions, 3 * i);
    const key = p.toArray().map((v) => Math.round(v * 1e4) + 0).join();
    if (!numbers.has(key)) numbers.set(key, points.push(p) - 1);
    return numbers.get(key)!;
  });
  // Two triangles use the edge between them once in each direction. At a hole it is used once.
  const uses = new Map<string, number>();
  corners.forEach((from, i) => {
    const to = corners[i % 3 === 2 ? i - 2 : i + 1];
    const key = Math.min(from, to) + "," + Math.max(from, to);
    uses.set(key, (uses.get(key) ?? 0) + Math.sign(to - from));
  });
  const rim = [...uses].filter(([, times]) => times).map(([key]) => {
    const [from, to] = key.split(",").map((i) => points[+i]);
    return new Line3(from, to);
  });
  // Half of the rim's length times the way across is about the area, or less.
  const middle = new Vector3(), other = new Vector3();
  let area = 0;
  return rim.some((edge) => {
    edge.getCenter(middle);
    let across = edge.distance();
    for (const e of rim) if (e !== edge) across = Math.min(across, e.closestPointToPoint(middle, true, other).distanceTo(middle));
    if (across > CRACK) area += (edge.distance() * across) / 2;
    return area > VISIBLE;
  });
}
