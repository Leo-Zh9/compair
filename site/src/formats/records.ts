import { Curve, Matrix4, TubeGeometry, Vector3 } from "three";
import type { ParsedPart } from "../approx/diff.ts";
import type { Change, EntityChange, Report, Scene, Side } from "../types.ts";
import type { Point, Shape } from "./entities.ts";
import { trace } from "./outline.ts";
import { fromGeometry } from "./parts.ts";

export type RecordItem = { name: string; level: string; fields: Map<string, string>; parts: ParsedPart[] };
// One change that stands for those of several items, which its evidence keeps.
export type Joined = EntityChange & { ids: string[]; entities?: EntityChange[] };
export type Document = { items: Map<string, RecordItem>; notes: string[]; joined?: Joined[] };

// Keep near-origin and sheet-shift previews in world space; rebase far-origin
// drawings before Float32 conversion so sub-millimeter geometry stays intact.
const REBASE_AT = 5e4; // mm

type ShapedItem = RecordItem & { shape?: Shape };

class Path extends Curve<Vector3> {
  points: Vector3[];
  constructor(points: Point[]) {
    super();
    this.points = points.map(([x, y]) => new Vector3(x, y, 0));
  }
  getPointAt(u: number, to = new Vector3()) {
    return to.copy(this.points[Math.round(u * (this.points.length - 1))]);
  }
  getTangentAt(u: number, to = new Vector3()) {
    const i = Math.round(u * (this.points.length - 1)),
      at = this.points[i];
    const into = at.clone().sub(this.points[i - 1] ?? at).normalize();
    const out = (this.points[i + 1] ?? at).clone().sub(at).normalize();
    to.addVectors(into, out);
    return (to.lengthSq() < 1e-6 ? to.copy(out) : to).normalize();
  }
}

function shapePath(shape: Shape, cx: number, cy: number): Point[] | undefined {
  const shift = ([x, y]: Point): Point => [x - cx, y - cy];
  if (shape.curve) return shape.curve.path.map(shift);
  if (shape.axes) {
    const center = shift(shape.points[0]);
    const [major, minor] = shape.axes.size;
    const w = (shape.axes.turned * Math.PI) / 180;
    const u: Point = [(major / 2) * Math.cos(w), (major / 2) * Math.sin(w)];
    const v: Point = [(-minor / 2) * Math.sin(w), (minor / 2) * Math.cos(w)];
    const start = shape.start ?? 0,
      span = shape.span ?? 360;
    const steps = Math.max(2, Math.ceil(span / 5.625));
    return Array.from({ length: steps + 1 }, (_, i) => {
      const t = ((start + (span * i) / steps) * Math.PI) / 180;
      return [center[0] + Math.cos(t) * u[0] + Math.sin(t) * v[0], center[1] + Math.cos(t) * u[1] + Math.sin(t) * v[1]] as Point;
    });
  }
  if (shape.radius !== undefined) {
    return trace({
      center: shift(shape.points[0]),
      radius: shape.radius,
      start: shape.start ?? 0,
      sweep: shape.span ?? 360,
    });
  }
  if (shape.kind === "LINE") return shape.points.map(shift);
  if (shape.kind === "LWPOLYLINE") {
    const pts = shape.points.map(shift),
      n = pts.length,
      loop = !!shape.loop;
    const path: Point[] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i],
        roundRadius = shape.rounds?.[i] ?? 0;
      let pushed = false;
      if (roundRadius > 0 && (loop || (i > 0 && i < n - 1))) {
        const prev = pts[(i - 1 + n) % n],
          next = pts[(i + 1) % n];
        const d1 = Math.hypot(prev[0] - p[0], prev[1] - p[1]),
          d2 = Math.hypot(next[0] - p[0], next[1] - p[1]);
        if (d1 > 0 && d2 > 0) {
          const a: Point = [(prev[0] - p[0]) / d1, (prev[1] - p[1]) / d1],
            b: Point = [(next[0] - p[0]) / d2, (next[1] - p[1]) / d2];
          const cos = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]));
          const half = Math.acos(cos) / 2,
            tanHalf = Math.tan(half);
          if (tanHalf > 1e-6) {
            const reach = roundRadius / tanHalf;
            const t1: Point = [p[0] + a[0] * reach, p[1] + a[1] * reach];
            const cross = a[0] * b[1] - a[1] * b[0];
            const nx = cross > 0 ? -a[1] : a[1],
              ny = cross > 0 ? a[0] : -a[0];
            const center: Point = [t1[0] + nx * roundRadius, t1[1] + ny * roundRadius];
            const start = (Math.atan2(t1[1] - center[1], t1[0] - center[0]) * 180) / Math.PI;
            const sweep = (cross > 0 ? -1 : 1) * (180 - (2 * half * 180) / Math.PI);
            path.push(...trace({ center, radius: roundRadius, start, sweep }));
            pushed = true;
          }
        }
      }
      if (!pushed) path.push(p);
      const bend = shape.bends?.[i];
      if (bend && bend.sweep && bend.radius > 0 && (loop || i < n - 1)) {
        const q = pts[(i + 1) % n],
          chord = Math.hypot(q[0] - p[0], q[1] - p[1]),
          bulge = Math.tan((bend.sweep * Math.PI) / 720);
        if (chord > 0 && Math.abs(bulge) > 1e-12) {
          const across = (1 - bulge * bulge) / (4 * bulge);
          const center: Point = [(p[0] + q[0]) / 2 - across * (q[1] - p[1]), (p[1] + q[1]) / 2 + across * (q[0] - p[0])];
          const radius = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
          const start = (Math.atan2(p[1] - center[1], p[0] - center[0]) * 180) / Math.PI;
          path.push(...trace({ center, radius, start, sweep: bend.sweep }).slice(1, -1));
        }
      }
    }
    if (loop && path.length) path.push(path[0]);
    return path;
  }
  return undefined;
}

function sharedOrigin(base: Document, head: Document): [number, number, number] | null {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  const expand = (x: number, y: number, z = 0) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  let anyShape = false;
  for (const doc of [base, head]) {
    for (const item of doc.items.values() as Iterable<ShapedItem>) {
      if (!item.parts.length) continue;
      if (item.shape) {
        anyShape = true;
        const { extents, radius, points, curve } = item.shape;
        if (extents) {
          expand(extents[0][0], extents[0][1]);
          expand(extents[1][0], extents[1][1]);
        } else if (radius !== undefined) {
          const [x, y] = points[0];
          expand(x - radius, y - radius);
          expand(x + radius, y + radius);
        } else if (curve?.path.length) {
          for (const [x, y] of curve.path) expand(x, y);
        } else {
          for (const [x, y] of points) expand(x, y);
        }
      } else {
        for (const p of item.parts) {
          for (let i = 0; i < p.positions.length; i += 3) {
            expand(p.positions[i], p.positions[i + 1], p.positions[i + 2]);
          }
        }
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  const cx = minX + (maxX - minX) / 2;
  const cy = minY + (maxY - minY) / 2;
  const cz = anyShape ? 0 : minZ + (maxZ - minZ) / 2;
  return Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) >= REBASE_AT ? [cx, cy, cz] : null;
}

export function records(base: Document, head: Document) {
  const origin = sharedOrigin(base, head);
  const tubeRadius = 0.15 * Math.min(1, (base as { scale?: number }).scale ?? 1);
  const identity = new Matrix4();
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
  function attach(item: ShapedItem | undefined, side: Side) {
    return (item?.parts ?? []).map((p, i) => {
      let positions: Float32Array;
      let index = p.index;
      if (origin) {
        const [cx, cy, cz] = origin;
        const pts = i === 0 && item?.shape ? shapePath(item.shape, cx, cy) : undefined;
        if (pts && pts.length >= 2) {
          const rebuilt = fromGeometry(new TubeGeometry(new Path(pts), pts.length - 1, tubeRadius, 6, false), p.name, identity, 1);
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
      const { ids, entities, ...change } = one;
      const all = ids.map((i) => found.get(i)!).filter((f) => f.changes.length);
      add({
        ...change,
        occ: { base: all.flatMap((f) => f.occ.base), head: all.flatMap((f) => f.occ.head) },
        evidence: { entities: entities ?? all.flatMap((f) => f.changes) },
      }, "block");
    }
    if (!rows.has(id)) for (const change of changes) add({ ...change, occ }, level);
  }
  return { scene, report };
}
