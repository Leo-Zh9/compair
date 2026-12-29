import { Box3, Matrix4, Triangle, Vector3 } from "three";
import type { MeshData, Report, Scene, Side } from "../types.ts";
import { CUT } from "./packed.ts";
import { UNPAINTED } from "./partChanges.ts";

// Where on a part the marked surface of one change is. A region is a connected patch of marks, not a feature
// or an edit, and the regions of the two revisions are not paired. The same scene and report give the same
// regions and ids. Raise the version when that no longer holds from one release to the next.
export const REGION_VERSION = 2;

export interface Region {
  id: string; // unique within a report, so keep it with a fingerprint of the report
  change: number; // in report.changes
  side: Side;
  occurrence: number; // in scene[side]
  evidence: "marked" | "occurrence"; // without marks, the whole occurrence
  // bounds in the frame of the old revision, where both are drawn
  min: number[];
  max: number[];
  area?: number; // of the marked surface in mm², without any slivers left out of the patch
  facing?: number[]; // the sum of its normals, each as long as its area
}

// Why the regions may not show all of a change. Marks are sampled, and prove nothing about the rest of the surface.
// too_many_marks also covers a mask/cut list too large to inspect within the evidence budget.
export type Limit = "sampled" | "undrawn" | "too_many_marks";

export interface Regions {
  regions: Region[]; // whole occurrences first, then by marked area
  omitted: number; // patches of marks, and occurrences not looked at, that were left out
  limits: Limit[];
}

const MOST = 64; // regions of a change, and occurrences looked at on each side
const MARKS = 100_000; // marked triangles of a change that are grouped
const POINTS = 4_000_000; // corners and vertices of a change that are read for bounds before the rest is left out
const EVIDENCE = 4_000_000; // mask entries and cut rows inspected per change
const NEAR = 1 / 2000; // of the size of a mesh: corners this close join two triangles
// Cutting leaves slivers that reach from patch to patch. They are narrower than both of these.
const THIN = 1 / 4000; // of the size of a mesh, with room for cuts stored in two bytes a number
const SHAPE = 1 / 200; // of their own longest side

// The marked triangles of a mesh, as nine coordinates each.
function marked({ positions, index, changedFaces, changedCuts: cuts = new Float32Array() }: MeshData, most: number) {
  const cut = new Set<number>(), whole: number[] = [], pieces: number[] = [];
  for (let r = 0; r < cuts.length; r += CUT) {
    cut.add(cuts[r]);
    if (cuts[r + 1]) pieces.push(r);
    if (cut.size > MARKS || pieces.length > most) return;
  }
  for (let face = 0; face < changedFaces!.length; face++) {
    if (changedFaces![face] && !cut.has(face)) whole.push(face);
    if (whole.length + pieces.length > most) return;
  }
  const triangles = new Float64Array(9 * (whole.length + pieces.length));
  const at = (face: number, k: number) => 3 * index[3 * face + k];
  let n = 0;
  for (const face of whole)
    for (let k = 0; k < 9; k++) triangles[n++] = positions[at(face, Math.floor(k / 3)) + (k % 3)];
  for (const r of pieces) {
    const [a, b, c] = [0, 1, 2].map((k) => at(cuts[r], k));
    for (let k = 0; k < 3; k++) {
      const u = cuts[r + 2 + 2 * k], v = cuts[r + 3 + 2 * k];
      for (let j = 0; j < 3; j++) triangles[n++] = positions[c + j] + u * (positions[a + j] - positions[c + j]) + v * (positions[b + j] - positions[c + j]);
    }
  }
  return triangles;
}

// Reads the triangle of nine coordinates that starts at `at`.
function read(triangle: Triangle, triangles: Float64Array, at: number) {
  triangle.a.fromArray(triangles, at);
  triangle.b.fromArray(triangles, at + 3);
  triangle.c.fromArray(triangles, at + 6);
  return triangle;
}

// Groups triangles that have corners at the same place, directly or through other triangles.
function connected(triangles: Float64Array, near: number) {
  const parent = Array.from({ length: triangles.length / 9 }, (_, i) => i);
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  // Only corners apart from all earlier ones are kept, so a cell never holds many.
  const cells = new Map<number, number[]>();
  // Subtract a local origin before finding cells. A small part can be very far from zero.
  const cell = (v: number, axis: number) => Math.floor((v - triangles[axis]) / (2 * near));
  // Two cells can have one key, which only adds corners to compare.
  const keyOf = (x: number, y: number, z: number) => Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  for (let at = 0; at < triangles.length; at += 3) {
    const triangle = Math.floor(at / 9), p = triangles.subarray(at, at + 3);
    let found = false;
    const x = cell(p[0], 0), y = cell(p[1], 1), z = cell(p[2], 2);
    // Count the neighboring cells, never increment a potentially imprecise coordinate.
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const other of cells.get(keyOf(x + dx, y + dy, z + dz)) ?? []) {
            if (p.some((v, j) => Math.abs(v - triangles[other + j]) > near)) continue;
            found = true;
            parent[root(triangle)] = root(Math.floor(other / 9));
          }
    if (found) continue;
    const key = keyOf(x, y, z);
    const here = cells.get(key);
    if (here) here.push(at);
    else cells.set(key, [at]);
  }
  const groups = new Map<number, number[]>();
  parent.forEach((_, i) => {
    const group = groups.get(root(i));
    if (group) group.push(i);
    else groups.set(root(i), [i]);
  });
  return [...groups.values()];
}

const gather = (triangles: Float64Array, list: number[]) => {
  const some = new Float64Array(9 * list.length);
  list.forEach((t, i) => some.set(triangles.subarray(9 * t, 9 * t + 9), 9 * i));
  return some;
};

// Connected patches, each grouped once more without its slivers, unless it has nothing else.
function grouped(triangles: Float64Array, near: number, thin: number) {
  const triangle = new Triangle(), { a, b, c } = triangle;
  const wide = (t: number) => {
    const area = read(triangle, triangles, 9 * t).getArea(), long = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
    return 2 * area > long * Math.min(thin, long * SHAPE);
  };
  return connected(triangles, near).flatMap((group) => {
    const kept = group.filter(wide);
    if (!kept.length || kept.length === group.length) return [group];
    return connected(gather(triangles, kept), near).map((patch) => patch.map((i) => kept[i]));
  });
}

// The largest patches of marks of a mesh, in the frame of the part.
function patches(mesh: MeshData, triangles: Float64Array) {
  if (!triangles.length) return { largest: [], rest: 0, marks: 0 };
  const size = new Box3().setFromArray(mesh.positions).getSize(new Vector3()).length();
  const triangle = new Triangle();
  const found = grouped(triangles, size * NEAR || 1, size * THIN).map((group) => ({
    group, area: group.reduce((sum, t) => sum + read(triangle, triangles, 9 * t).getArea(), 0),
  }));
  const largest = found.sort((a, b) => b.area - a.area).slice(0, MOST).map(({ group }) => gather(triangles, group));
  return { largest, rest: found.length - largest.length, marks: triangles.length / 9 };
}

// The bounds, the area and the facing of a patch where `world` puts it.
function measure(coordinates: Float64Array, world: Matrix4) {
  const box = new Box3(), triangle = new Triangle(), corners = [triangle.a, triangle.b, triangle.c];
  const facing = new Vector3(), normal = new Vector3(), out = Math.sign(world.determinant()) || 1;
  let area = 0;
  for (let at = 0; at < coordinates.length; at += 9) {
    read(triangle, coordinates, at);
    for (const corner of corners) box.expandByPoint(corner.applyMatrix4(world));
    const size = triangle.getArea();
    area += size;
    facing.addScaledVector(triangle.getNormal(normal), out * size);
  }
  return { box, area, facing: facing.toArray() };
}

const matrix = (rows: number[]) => new Matrix4().fromArray([...rows, 0, 0, 0, 1]).transpose();

// The regions of one change, made when somebody looks at it. The scene and the report stay as they are.
export function changeRegions(scene: Scene, report: Report, change: number): Regions {
  const { category, occ } = report.changes[change];
  const regions: Region[] = [], limits = new Set<Limit>();
  if (UNPAINTED.includes(category)) return { regions, omitted: 0, limits: [] };
  const made = new Map<MeshData, ReturnType<typeof patches> | undefined>();
  let omitted = Math.max(0, occ.base.length - MOST) + Math.max(0, occ.head.length - MOST);
  let marks = MARKS, points = POINTS, evidence = EVIDENCE;
  // The sides take turns, so that neither uses up what is left for the other.
  for (let n = 0; n < MOST; n++)
    for (const side of ["base", "head"] as const) {
      const occurrence = occ[side][n];
      if (occurrence === undefined) continue;
      const { g, m, undrawn } = scene[side][occurrence], mesh = scene.meshes[g];
      if (!mesh) continue;
      if (undrawn) limits.add("undrawn");
      if (points <= 0) {
        omitted++;
        continue;
      }
      const world = matrix(m);
      if (side === "head" && scene.registration) world.premultiply(matrix(scene.registration).invert());
      const add = (box: Box3, patch?: number, area?: number, facing?: number[]) => regions.push({
        id: [REGION_VERSION, change, side, occurrence, patch].filter((part) => part !== undefined).join("."),
        change, side, occurrence, evidence: patch === undefined ? "occurrence" : "marked",
        min: box.min.toArray(), max: box.max.toArray(), ...(area !== undefined && { area, facing }),
      });
      // The viewers paint a whole part whose shape is inconclusive.
      if (category === "geometry_modified" && mesh.changedFaces) {
        if (!made.has(mesh)) {
          const scans = mesh.changedFaces.length + (mesh.changedCuts?.length ?? 0) / CUT;
          // Never scan an oversized mesh for scale or an oversized mask/cut list for marks.
          const vertices = mesh.positions.length / 3;
          if (vertices > points) {
            omitted++;
            continue;
          }
          let found;
          if (scans <= evidence) {
            evidence -= scans;
            const triangles = marked(mesh, marks);
            if (triangles) {
              if (triangles.length) points -= vertices;
              found = patches(mesh, triangles);
              marks -= found.marks;
            }
          }
          made.set(mesh, found);
        }
        const found = made.get(mesh);
        if (found) {
          limits.add("sampled");
          omitted += found.rest;
          found.largest.forEach((coordinates, patch) => {
            const corners = coordinates.length / 3;
            if (corners > points) {
              omitted++;
              return;
            }
            points -= corners;
            const { box, area, facing } = measure(coordinates, world);
            add(box, patch, area, facing);
          });
          continue;
        }
        limits.add("too_many_marks");
      }
      const vertices = mesh.positions.length / 3;
      if (vertices > points) {
        omitted++;
        continue;
      }
      const box = new Box3(), v = new Vector3();
      for (let i = 0; i < mesh.positions.length; i += 3) box.expandByPoint(v.fromArray(mesh.positions, i).applyMatrix4(world));
      points -= vertices;
      if (!box.isEmpty()) add(box);
    }
  regions.sort((a, b) => (b.area ?? Number.MAX_VALUE) - (a.area ?? Number.MAX_VALUE));
  omitted += Math.max(0, regions.length - MOST);
  return { regions: regions.slice(0, MOST), omitted, limits: [...limits] };
}

export interface Spot {
  min: number[];
  max: number[];
  facing: number[]; // where its marks can be seen from, or zero when they face all ways
}

// Whether two patches are marks of one place: they touch, and are about as long along two axes or more.
// The outline of a plate reaches around its holes, but is not where they are.
type Bounds = Pick<Spot, "min" | "max">;
function together(a: Bounds, b: Bounds) {
  const size = (box: Bounds, k: number) => box.max[k] - box.min[k];
  const near = [0, 1, 2].reduce((sum, k) => sum + size(a, k) + size(b, k), 0) / 1000;
  const touch = [0, 1, 2].every((k) => a.min[k] <= b.max[k] + near && b.min[k] <= a.max[k] + near);
  const alike = [0, 1, 2].filter((k) => Math.max(size(a, k), size(b, k)) <= 2 * Math.min(size(a, k), size(b, k)) + near);
  return touch && alike.length > 1;
}

// The places to look at on a reshaped part, with the most marked surface first. Patches are only put together by
// where they are, so a spot is not a feature either, and a hole that moved has two.
export function changeSpots(scene: Scene, report: Report, change: number): { spots: Spot[]; omitted: number } {
  const { regions, omitted } = changeRegions(scene, report, change);
  const spots: (Spot & { area: number })[] = [];
  for (const { min, max, area, facing } of regions) {
    if (area === undefined || !facing) continue;
    const spot = spots.find((s) => together(s, { min, max }));
    if (!spot) {
      spots.push({ min: [...min], max: [...max], facing: [...facing], area });
      continue;
    }
    spot.area += area;
    for (let k = 0; k < 3; k++) {
      spot.min[k] = Math.min(spot.min[k], min[k]);
      spot.max[k] = Math.max(spot.max[k], max[k]);
      spot.facing[k] += facing[k];
    }
  }
  return { spots: spots.map(({ min, max, facing, area }) =>
    ({ min, max, facing: Math.hypot(...facing) > area / 4 ? facing : [0, 0, 0] })), omitted };
}
