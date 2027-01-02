import type { ParsedPart } from "../approx/diff.ts";
import type { Change, EntityChange, Report, Scene, Side } from "../types.ts";
import { strokePart } from "./drawing.ts";
import type { Unmeasured } from "./helpers.ts";
import type { Point } from "./entities.ts";

export type Stroke = { points: Point[]; radius: number };
export type RecordItem = { name: string; level: string; fields: Map<string, string>; parts: ParsedPart[]; stroke?: Stroke; holds?: string[] }; // holds: the items whose shapes stand where its pose says
// One change that stands for those of several items, which its evidence keeps.
export type Joined = EntityChange & { ids: string[]; entities?: EntityChange[]; evidence?: Change["evidence"] };
export type Document = { items: Map<string, RecordItem>; notes: string[]; joined?: Joined[]; unmeasured?: Unmeasured; unopened?: string };

// Keep near-origin and sheet-shift previews in world space; rebase far-origin
// drawings before Float32 conversion so sub-millimeter geometry stays intact.
const REBASE_AT = 5e4; // mm

function sharedOrigin(base: Document, head: Document): [number, number, number] | null {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  const expand = (x: number, y: number, z = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    return true;
  };
  for (const doc of [base, head]) {
    for (const item of doc.items.values()) {
      if (!item.parts.length) continue;
      if (item.stroke) {
        for (const [x, y] of item.stroke.points) if (!expand(x, y)) return null;
      } else {
        for (const p of item.parts) {
          for (let i = 0; i < p.positions.length; i += 3) {
            if (!expand(p.positions[i], p.positions[i + 1], p.positions[i + 2])) return null;
          }
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  const maxAbs = Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY), Math.abs(minZ), Math.abs(maxZ));
  if (maxAbs < REBASE_AT) return null;
  const cx = minX / 2 + maxX / 2;
  const cy = minY / 2 + maxY / 2;
  const cz = minZ / 2 + maxZ / 2;
  return Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz) ? [cx, cy, cz] : null;
}

export function records(base: Document, head: Document) {
  const origin = sharedOrigin(base, head);
  const scene: Scene = { meshes: [], pairs: [], registration: null, base: [], head: [] };
  const report: Report = {
    mode: "approximate",
    registration: null,
    reframed_placements: 0,
    symmetric_spins: 0,
    counts: {},
    changes: [],
    bom: [],
    geometry_bom: null,
    impacted_assemblies: [],
    notes: [...new Set([...base.notes, ...head.notes])],
  };
  function attach(item: RecordItem | undefined, side: Side) {
    return (item?.parts ?? []).map((p, i) => {
      let positions: Float32Array;
      let index = p.index;
      if (origin) {
        const [cx, cy, cz] = origin;
        if (i === 0 && item?.stroke && item.stroke.points.length >= 2) {
          const shifted: Point[] = item.stroke.points.map(([x, y]) => [x - cx, y - cy]);
          const rebuilt = strokePart(shifted, item.stroke.radius, p.name);
          positions = rebuilt.positions instanceof Float32Array ? rebuilt.positions : new Float32Array(rebuilt.positions);
          index = rebuilt.index;
        } else {
          positions = new Float32Array(p.positions.length);
          for (let k = 0; k < p.positions.length; k += 3) {
            positions[k] = p.positions[k] - cx;
            positions[k + 1] = p.positions[k + 1] - cy;
            positions[k + 2] = p.positions[k + 2] - cz;
          }
        }
      } else {
        positions = p.positions instanceof Float32Array ? p.positions : new Float32Array(p.positions);
      }
      const g = scene.meshes.push({ positions, index }) - 1;
      return (
        scene[side].push({
          g,
          name: p.name,
          id: String(g),
          path: p.path.join(" / "),
          m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
        }) - 1
      );
    });
  }
  const add = ({ name, occ, ...change }: Omit<Change, "level">, level: string) => {
    report.changes.push({ name, level, occ, ...change });
    report.counts[change.category] = (report.counts[change.category] ?? 0) + 1;
  };
  const found = new Map<string, { level: string; occ: Change["occ"]; changes: EntityChange[] }>();
  for (const id of new Set([...base.items.keys(), ...head.items.keys()])) {
    const a = base.items.get(id),
      b = head.items.get(id);
    const { name, level } = b ?? a!;
    const occ = { base: attach(a, "base"), head: attach(b, "head") };
    for (let i = 0; i < Math.min(occ.base.length, occ.head.length); i++) scene.pairs.push([occ.base[i], occ.head[i]]);
    const changes: EntityChange[] = [];
    if (!a || !b) changes.push({ name, category: a ? "removed" : "added" });
    else
      for (const field of new Set([...a.fields.keys(), ...b.fields.keys()])) {
        const before = a.fields.get(field),
          after = b.fields.get(field);
        if (before !== after) changes.push({ name, category: field === "name" ? "metadata_changed" : "property_changed", field, before, after });
      }
    for (const { category } of changes)
      for (const side of ["base", "head"] as const) for (const i of occ[side]) scene[side][i].s = category;
    found.set(id, { level, occ, changes });
  }
  // A model or a joint that moved shows the links that it holds as well. What hangs further on stays gray, so that
  // another edit there can still be seen.
  const held = (id: string, { field = "" }: EntityChange) => !/^(pose|origin|placement_frame)\b/.test(field) ? []
    : (head.items.get(id)?.holds ?? []).filter((one) => base.items.has(one) && head.items.has(one)).map((one) => found.get(one)!);
  // A joined change stands where the first of its items would be. An item without a change of its own is not
  // part of it: a turned block can hold a circle that looks the same.
  const rows = new Map<string, Joined[]>();
  for (const one of head.joined ?? []) for (const id of one.ids) rows.set(id, [...(rows.get(id) ?? []), one]);
  const shown = new Set<Joined>();
  for (const [id, { level, occ, changes }] of found) {
    if (!changes.length) continue;
    for (const one of rows.get(id) ?? []) {
      if (shown.has(one)) continue;
      shown.add(one);
      const { ids, entities, evidence, ...change } = one;
      const all = ids.map((i) => found.get(i)!).filter((f) => f.changes.length);
      const occ = { base: all.flatMap((f) => f.occ.base), head: all.flatMap((f) => f.occ.head) };
      if (one.category === "position_modified") for (const side of ["base", "head"] as const) for (const i of occ[side]) scene[side][i].s = one.category;
      add({ ...change, occ, evidence: { ...evidence, entities: entities ?? all.flatMap((f) => f.changes) } }, "block");
    }
    if (!rows.has(id)) for (const change of changes) {
      const links = held(id, change), all = (side: Side) => [occ, ...links.map((link) => link.occ)].flatMap((one) => one[side]);
      for (const link of links) if (!link.changes.length)
        for (const side of ["base", "head"] as const) for (const i of link.occ[side]) scene[side][i].s = change.category;
      add({ ...change, occ: { base: all("base"), head: all("head") } }, level);
    }
  }
  return { scene, report };
}
