import { PRIORITY, type Category, type Report, type Scene, type Side } from "../types.ts";
import { indexParts } from "./visibility.ts";

// A quantity or parent edit can reference every child in an assembly. Those
// records remain in the report, but are not shown on the children.
export const UNPAINTED: Category[] = ["metadata_changed", "hierarchy_changed", "quantity_changed"];

const known = new WeakMap<Report, Record<Side, Category[][]>>();

// The kinds of change of each occurrence, the most important first. A change that is not drawn can name every part of an
// assembly, so it counts only where the scene marks the part with it. A part that is new or gone has no other change.
export function occurrenceChanges(scene: Scene, report: Report) {
  const existing = known.get(report);
  if (existing) return existing;
  const of = (side: Side) => {
    const kinds = scene[side].map(({ s }) => new Set<Category>(s && [s]));
    for (const { category, occ } of report.changes)
      if (!UNPAINTED.includes(category)) for (const i of occ[side]) if (!/^(added|removed)$/.test(scene[side][i]?.s ?? "")) kinds[i]?.add(category);
    return kinds.map((set) => PRIORITY.filter((category) => set.has(category)));
  };
  const all = { base: of("base"), head: of("head") };
  known.set(report, all);
  return all;
}

// The changes that the color of a part shows. Only a reshaped part that also moved shows two: one is where its surface
// changed, the other is the rest of it. A part whose changes are all hidden has none left to show.
export function paintedChanges(changes: Category[], hidden: ReadonlySet<Category> = new Set()): Category[] {
  const [first] = changes;
  if (!first || UNPAINTED.includes(first)) return [];
  const both = first === "geometry_modified" && changes.includes("position_modified");
  return (both ? [first, "position_modified" as const] : [first]).filter((category) => !hidden.has(category));
}

// Whether the hidden groups take a part out of the view. A part shows until all its colors are hidden. One without a color
// always shows. A line of a drawing has a single color.
export function inHiddenGroups(scene: Scene, report: Report, side: Side, i: number, hidden: ReadonlySet<Category>) {
  if (!hidden.size) return false;
  const { s } = scene[side][i];
  if (scene.flat) return !!s && hidden.has(s);
  const changes = occurrenceChanges(scene, report)[side][i];
  return paintedChanges(changes).length > 0 && !paintedChanges(changes, hidden).length;
}

// Some assemblies include alternate hardware at the same location. Group only
// matching shapes with coincident world bounds in the same revision. Keep the
// report, placement IDs and per-face comparisons independent of this display rule.
function overlaps(scene: Scene, side: Side) {
  const stacks = new Map<number, number[]>();
  const buckets = new Map<string, number[]>();
  scene[side].forEach(({ g, s }, i) => {
    const mesh = scene.meshes[g];
    if (!s || !mesh?.positions.length || mesh.changedFaces) return;
    const key = mesh.positions.length + "/" + mesh.index.length;
    const bucket = buckets.get(key) ?? [];
    bucket.push(i);
    buckets.set(key, bucket);
  });

  function bounds(i: number) {
    const { g, m } = scene[side][i];
    const v = scene.meshes[g].positions;
    // Include diagonal extents so crossing rods with equal axis-aligned boxes stay separate.
    const box = Array(14).fill(-Infinity) as number[];
    function extend(axis: number, value: number) {
      box[axis] = Math.max(box[axis], value);
      box[axis + 7] = Math.max(box[axis + 7], -value);
    }
    const point = [0, 0, 0];
    const center = [0, 0, 0];
    for (let j = 0; j < v.length; j += 3) {
      for (let k = 0; k < 3; k++) {
        const t = k * 4;
        const p = m[t] * v[j] + m[t + 1] * v[j + 1] + m[t + 2] * v[j + 2] + m[t + 3];
        extend(k, p);
        point[k] = p;
        center[k] += v[j + k];
      }
      const [x, y, z] = point;
      extend(3, x + y + z);
      extend(4, x + y - z);
      extend(5, x - y + z);
      extend(6, x - y - z);
    }
    const size = Math.max(box[0] + box[7], box[1] + box[8], box[2] + box[9]);
    return { i, box, size, v, center: center.map(n => n / (v.length / 3)) };
  }

  // Matching radii in vertex order allow small differences in angular tessellation
  // around a shared axis. A similar bounding box alone is insufficient.
  type Shape = ReturnType<typeof bounds>;
  function radius({ v, center }: Shape, j: number) {
    return Math.hypot(v[j] - center[0], v[j + 1] - center[1], v[j + 2] - center[2]);
  }
  function matches(a: Shape, b: Shape) {
    if (!a.size || a.box.some((n, k) => Math.abs(n - b.box[k]) > a.size * (k % 7 < 3 ? 0.002 : 0.004))) return false;
    for (let j = 0; j < a.v.length; j += 3)
      if (Math.abs(radius(a, j) - radius(b, j)) > a.size * 0.00001) return false;
    return true;
  }
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const shapes = bucket.map(bounds).sort((a, b) => a.box[0] - b.box[0]);
    for (const [k, a] of shapes.entries()) {
      if (stacks.has(a.i)) continue;
      const stack = [a.i];
      for (let j = k + 1; j < shapes.length; j++) {
        const b = shapes[j];
        if (b.box[0] - a.box[0] > a.size * 0.002) break;
        if (!stacks.has(b.i) && matches(a, b)) stack.push(b.i);
      }
      if (stack.length < 2) continue;
      stack.sort((a, b) => PRIORITY.indexOf(scene[side][a].s!) - PRIORITY.indexOf(scene[side][b].s!));
      for (const i of stack) stacks.set(i, stack);
    }
  }
  return stacks;
}

export function partChanges(scene: Scene, report: Report) {
  const index = indexParts(scene);
  const changes = index.parts.map(() => [] as number[]);
  report.changes.forEach(({ category, occ }, i) => {
    if (UNPAINTED.includes(category)) return;
    for (const id of index.ids(occ)) changes[id].push(i);
  });
  const category = (i: number): Category => report.changes[i].category;
  for (const list of changes)
    list.sort((a, b) => PRIORITY.indexOf(category(a)) - PRIORITY.indexOf(category(b)));
  function paint(side: Side) {
    return scene[side].map((occ, i) => {
      const first = changes[index.lookup[side][i]]?.[0];
      const s = first === undefined ? undefined : category(first);
      return s === occ.s ? occ : { ...occ, s };
    });
  }
  const model = { ...scene, base: paint("base"), head: paint("head") };
  const stacks = { base: overlaps(model, "base"), head: overlaps(model, "head") };
  return { ...index, changes, model, stacks };
}
