import { Box3, Matrix4, Triangle, Vector3 } from "three";
import type { MeshData, Report, Scene, Side } from "../types.ts";
import { CUT } from "./packed.ts";
import { UNPAINTED } from "./partChanges.ts";

// Where on a part the marked surface of one change is. A region is a connected patch of marks, not a feature
// or an edit, and the regions of the two revisions are not paired. The same scene and report give the same
// regions and ids. Raise the version when that no longer holds from one release to the next.
export const REGION_VERSION = 1;

export interface Region {
  id: string; // unique within a report, so keep it with a fingerprint of the report
  change: number; // in report.changes
  side: Side;
  occurrence: number; // in scene[side]
  evidence: "marked" | "occurrence"; // without marks, the whole occurrence
  // bounds in the frame of the old revision, where both are drawn
  min: number[];
  max: number[];
  area?: number; // of the marked surface, in mm²
}

// Why the regions may not show all of a change. Sampled marks prove nothing about the rest of the surface.
export type Limit = "sampled" | "undrawn" | "too_many_marks";

export interface Regions {
  regions: Region[]; // whole occurrences first, then by marked area
  omitted: number; // at least this many more are not listed
  limits: Limit[];
}

const MOST = 64; // regions of a change, and occurrences looked at on each side
const MARKS = 100_000; // marked triangles of a mesh
// Shares of the size of a mesh. Both allow for cuts that are stored in two bytes a number.
const NEAR = 1 / 2000; // corners this close join two triangles
const THIN = 1 / 4000; // cutting leaves triangles no wider than this, which would join patches far apart

// The marked triangles of a mesh, as nine coordinates each.
function marked({ positions, index, changedFaces, changedCuts: cuts = new Float32Array() }: MeshData) {
  const cut = new Set<number>(), whole: number[] = [], pieces: number[] = [];
  for (let r = 0; r < cuts.length; r += CUT) {
    cut.add(cuts[r]);
    if (cuts[r + 1]) pieces.push(r);
  }
  changedFaces!.forEach((hot, face) => {
    if (hot && !cut.has(face)) whole.push(face);
  });
  if (whole.length + pieces.length > MARKS) return;
  const triangles = new Float64Array(9 * (whole.length + pieces.length));
  const at = (face: number, k: number) => 3 * index[3 * face + k];
  let n = 0;
  for (const face of whole)
    for (let k = 0; k < 9; k++) triangles[n++] = positions[at(face, Math.floor(k / 3)) + (k % 3)];
  for (const r of pieces) {
    const [a, b, c] = [0, 1, 2].map((k) => at(cuts[r], k));
    for (let k = 0; k < 3; k++) {
      const u = cuts[r + 2 + 2 * k], v = cuts[r + 3 + 2 * k];
      for (let j = 0; j < 3; j++) triangles[n++] = u * positions[a + j] + v * positions[b + j] + (1 - u - v) * positions[c + j];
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

function withoutSlivers(triangles: Float64Array, thin: number) {
  const triangle = new Triangle(), { a, b, c } = triangle, kept = new Float64Array(triangles.length);
  let n = 0;
  for (let at = 0; at < triangles.length; at += 9) {
    const area = read(triangle, triangles, at).getArea(), long = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
    if (2 * area <= thin * long) continue;
    kept.set(triangles.subarray(at, at + 9), n);
    n += 9;
  }
  // Where nothing else is marked, the slivers are all there is to show.
  return n ? kept.slice(0, n) : triangles;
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
  const cell = (v: number) => Math.floor(v / (2 * near));
  // Two cells can have one key, which only adds corners to compare.
  const keyOf = (x: number, y: number, z: number) => Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  for (let at = 0; at < triangles.length; at += 3) {
    const triangle = Math.floor(at / 9), p = triangles.subarray(at, at + 3);
    let found = false;
    for (let x = cell(p[0] - near); x <= cell(p[0] + near); x++)
      for (let y = cell(p[1] - near); y <= cell(p[1] + near); y++)
        for (let z = cell(p[2] - near); z <= cell(p[2] + near); z++)
          for (const other of cells.get(keyOf(x, y, z)) ?? []) {
            if (p.some((v, j) => Math.abs(v - triangles[other + j]) > near)) continue;
            found = true;
            parent[root(triangle)] = root(Math.floor(other / 9));
          }
    if (found) continue;
    const key = keyOf(cell(p[0]), cell(p[1]), cell(p[2]));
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

const bits = new Int32Array(1), float = new Float32Array(bits.buffer);
function digest(coordinates: Float64Array) {
  let sum = 0x811c9dc5;
  for (const v of coordinates) {
    float[0] = v;
    sum = Math.imul(sum ^ bits[0], 16777619);
  }
  return (sum >>> 0).toString(16).padStart(8, "0");
}

// The largest patches of marks of a mesh, in the frame of the part.
function patches(mesh: MeshData) {
  const all = marked(mesh);
  if (!all) return;
  const size = new Box3().setFromArray(mesh.positions).getSize(new Vector3()).length();
  const triangles = withoutSlivers(all, size * THIN), triangle = new Triangle();
  const found = connected(triangles, size * NEAR || 1).map((group) => ({
    group, area: group.reduce((sum, t) => sum + read(triangle, triangles, 9 * t).getArea(), 0),
  }));
  const largest = found.sort((a, b) => b.area - a.area).slice(0, MOST).map(({ group }) => {
    const coordinates = new Float64Array(9 * group.length);
    group.forEach((t, i) => coordinates.set(triangles.subarray(9 * t, 9 * t + 9), 9 * i));
    return { coordinates, digest: digest(coordinates) };
  });
  return { largest, rest: found.length - largest.length };
}

// The bounds and the area of a patch where `world` puts it.
function measure(coordinates: Float64Array, world: Matrix4) {
  const box = new Box3(), triangle = new Triangle(), corners = [triangle.a, triangle.b, triangle.c];
  let area = 0;
  for (let at = 0; at < coordinates.length; at += 9) {
    read(triangle, coordinates, at);
    for (const corner of corners) box.expandByPoint(corner.applyMatrix4(world));
    area += triangle.getArea();
  }
  return { box, area };
}

const matrix = (rows: number[]) => new Matrix4().fromArray([...rows, 0, 0, 0, 1]).transpose();

// The regions of one change, made when somebody looks at it. The scene and the report stay as they are.
export function changeRegions(scene: Scene, report: Report, change: number): Regions {
  const { category, occ } = report.changes[change];
  const regions: Region[] = [], limits = new Set<Limit>();
  let omitted = 0;
  if (UNPAINTED.includes(category)) return { regions, omitted, limits: [] };
  if (report.mode === "approximate") limits.add("sampled");
  const reshaped = category === "geometry_modified" || category === "geometry_inconclusive";
  const made = new Map<MeshData, ReturnType<typeof patches>>();
  for (const side of ["base", "head"] as const) {
    omitted += Math.max(0, occ[side].length - MOST);
    for (const occurrence of occ[side].slice(0, MOST)) {
      const { g, m, undrawn } = scene[side][occurrence], mesh = scene.meshes[g];
      if (!mesh) continue;
      if (undrawn) limits.add("undrawn");
      const world = matrix(m);
      if (side === "head" && scene.registration) world.premultiply(matrix(scene.registration).invert());
      const add = (box: Box3, patch?: string, area?: number) => regions.push({
        id: [REGION_VERSION, change, side, occurrence, patch].filter((part) => part !== undefined).join("."),
        change, side, occurrence, evidence: patch ? "marked" : "occurrence",
        min: box.min.toArray(), max: box.max.toArray(), ...(area !== undefined && { area }),
      });
      if (reshaped && mesh.changedFaces) {
        if (!made.has(mesh)) made.set(mesh, patches(mesh));
        const found = made.get(mesh);
        if (found) {
          omitted += found.rest;
          for (const { coordinates, digest } of found.largest) {
            const { box, area } = measure(coordinates, world);
            add(box, digest, area);
          }
          continue;
        }
        limits.add("too_many_marks");
      }
      const box = new Box3(), v = new Vector3();
      for (let i = 0; i < mesh.positions.length; i += 3) box.expandByPoint(v.fromArray(mesh.positions, i).applyMatrix4(world));
      if (!box.isEmpty()) add(box);
    }
  }
  regions.sort((a, b) => (b.area ?? Number.MAX_VALUE) - (a.area ?? Number.MAX_VALUE));
  omitted += Math.max(0, regions.length - MOST);
  return { regions: regions.slice(0, MOST), omitted, limits: [...limits] };
}
