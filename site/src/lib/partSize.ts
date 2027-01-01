import type { MeshData, Occurrence } from "../types.ts";

type Vec = [number, number, number];
export interface PartSize {
  letters: "XYZ" | "LWH"; // along the axes of the file, or along the part's own edges where it stands at an angle
  mm: Vec;
  corner: Vec; // with `sides`, the box around the part in the coordinates of its file
  sides: [Vec, Vec, Vec];
}

const FILE: [Vec, Vec, Vec] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

// The direction of the largest flat area, and the largest at a right angle to it.
function ownAxes(points: Float64Array, index: ArrayLike<number>): [Vec, Vec, Vec] | null {
  const areas = new Map<string, { sum: Vec; area: number }>();
  const at = (i: number): Vec => [points[3 * i], points[3 * i + 1], points[3 * i + 2]];
  for (let t = 0; t + 2 < index.length; t += 3) {
    const a = at(index[t]), b = at(index[t + 1]), c = at(index[t + 2]);
    let n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const area = Math.hypot(...n);
    if (!area) continue;
    // Opposite faces count as one direction.
    if ((n.find((v) => Math.abs(v) > 1e-3 * area) ?? 1) < 0) n = [-n[0], -n[1], -n[2]];
    const key = n.map((v) => Math.round(200 * v / area)).join();
    const same = areas.get(key) ?? areas.set(key, { sum: [0, 0, 0], area: 0 }).get(key)!;
    same.area += area;
    for (let k = 0; k < 3; k++) same.sum[k] += n[k];
  }
  const flats = [...areas.values()].sort((a, b) => b.area - a.area).map(({ sum }) => unit(sum));
  const up = flats[0], side = up && flats.find((n) => Math.abs(dot(n, up)) < 0.01);
  if (!side) return null;
  const across = unit(cross(up, side));
  return [cross(across, up), across, up];
}

function boxAlong(points: Float64Array, axes: [Vec, Vec, Vec]) {
  const low: Vec = [Infinity, Infinity, Infinity], high: Vec = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = points[i] * axes[k][0] + points[i + 1] * axes[k][1] + points[i + 2] * axes[k][2];
      if (v < low[k]) low[k] = v;
      if (v > high[k]) high[k] = v;
    }
  return { axes, low, mm: [0, 1, 2].map((k) => high[k] - low[k]) as Vec };
}

export function partSize(mesh: Pick<MeshData, "positions" | "index"> | undefined, m: Occurrence["m"]): PartSize | null {
  if (!mesh || mesh.positions.length < 9) return null;
  const from = mesh.positions, points = new Float64Array(from.length);
  for (let i = 0; i < from.length; i += 3)
    for (let k = 0; k < 3; k++) points[i + k] = m[4 * k] * from[i] + m[4 * k + 1] * from[i + 1] + m[4 * k + 2] * from[i + 2] + m[4 * k + 3];
  const along = boxAlong(points, FILE), axes = ownAxes(points, mesh.index), own = axes && boxAlong(points, axes);
  const volume = ({ mm }: typeof along) => mm.reduce((product, v) => product * Math.max(v, 1e-3), 1);
  const tilted = own && volume(own) < 0.97 * volume(along);
  const box = tilted ? own : along;
  const order = tilted ? [0, 1, 2].sort((a, b) => box.mm[b] - box.mm[a]) : [0, 1, 2];
  return {
    letters: tilted ? "LWH" : "XYZ",
    mm: order.map((k) => box.mm[k]) as Vec,
    corner: [0, 1, 2].map((i) => box.axes.reduce((sum, axis, k) => sum + axis[i] * box.low[k], 0)) as Vec,
    sides: order.map((k) => box.axes[k].map((v) => v * box.mm[k])) as [Vec, Vec, Vec],
  };
}
