import type { ParsedPart } from "../approx/diff.ts";
import type { Change, Report, Scene, Side } from "../types.ts";

export type RecordItem = { name: string; level: string; fields: Map<string, string>; parts: ParsedPart[] };
export type Document = { items: Map<string, RecordItem>; notes: string[] };

export function records(base: Document, head: Document) {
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
    return (item?.parts ?? []).map((p) => {
      const g = scene.meshes.push({ positions: p.positions, index: p.index }) - 1;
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
  for (const id of new Set([...base.items.keys(), ...head.items.keys()])) {
    const a = base.items.get(id),
      b = head.items.get(id);
    const { name, level } = b ?? a!;
    const occ = { base: attach(a, "base"), head: attach(b, "head") };
    for (let i = 0; i < Math.min(occ.base.length, occ.head.length); i++) scene.pairs.push([occ.base[i], occ.head[i]]);
    const add = (c: Pick<Change, "category" | "before" | "after" | "field">) => {
      report.changes.push({ name, level, occ, ...c });
      report.counts[c.category] = (report.counts[c.category] ?? 0) + 1;
      for (const side of ["base", "head"] as const) for (const i of occ[side]) scene[side][i].s = c.category;
    };
    if (!a || !b) add({ category: a ? "removed" : "added" });
    else
      for (const field of new Set([...a.fields.keys(), ...b.fields.keys()])) {
        const before = a.fields.get(field),
          after = b.fields.get(field);
        if (before !== after) add({ category: "property_changed", field, before, after });
      }
  }
  return { scene, report };
}
