import type { ChangeCategory, ChangeRow, RevisionModel } from "./contracts";
import { CATEGORY_COLOR, categoryRank, changeTargets, isUnder, type ModelIndex } from "./model";

export interface ChangeMap {
  targets: Map<number, { base: string[]; head: string[] }>;
  // Leaf occurrence key -> changes touching it, best first.
  headLeaf: Map<string, number[]>;
  baseLeaf: Map<string, number[]>;
  headColor: Map<string, string>;
  baseColor: Map<string, string>;
}

function leafIndex(idx: ModelIndex, changes: ChangeRow[], side: "base" | "head", targets: ChangeMap["targets"]) {
  const byLeaf = new Map<string, number[]>();
  const color = new Map<string, string>();
  const rank = new Map(changes.map((c) => [c.id, categoryRank(c.category)]));
  const cat = new Map<number, ChangeCategory>(changes.map((c) => [c.id, c.category]));
  for (const leaf of idx.leaves) {
    const hits: number[] = [];
    for (const c of changes) {
      const keys = targets.get(c.id)![side];
      if (keys.some((k) => isUnder(leaf.key, k))) hits.push(c.id);
    }
    if (hits.length === 0) continue;
    hits.sort((a, b) => rank.get(a)! - rank.get(b)!);
    byLeaf.set(leaf.key, hits);
    const colored = hits.map((h) => CATEGORY_COLOR[cat.get(h)!]).find(Boolean);
    if (colored) color.set(leaf.key, colored);
  }
  return { byLeaf, color };
}

export function mapChanges(changes: ChangeRow[], base: RevisionModel, baseIdx: ModelIndex, head: RevisionModel, headIdx: ModelIndex): ChangeMap {
  const targets = new Map(changes.map((c) => [c.id, { base: changeTargets(c, "base", base), head: changeTargets(c, "head", head) }]));
  const h = leafIndex(headIdx, changes, "head", targets);
  const b = leafIndex(baseIdx, changes, "base", targets);
  return { targets, headLeaf: h.byLeaf, baseLeaf: b.byLeaf, headColor: h.color, baseColor: b.color };
}

const num = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 3 }) : JSON.stringify(v));

// One-line before/after summary for the change table.
export function changeDetail(c: ChangeRow): string {
  const b = c.before as Record<string, unknown> | number[] | number | null;
  const a = c.after as Record<string, unknown> | number[] | number | null;
  switch (c.category) {
    case "added":
    case "removed":
      return c.level === "instance" ? "placement" : "definition";
    case "quantity_changed":
      return `qty ${num(b ?? 0)} → ${num(a ?? 0)}`;
    case "position_modified": {
      const ev = c.evidence as (Record<string, number | undefined> & { same_shape_after_turn?: boolean }) | null;
      // The only part of a file has no placement of its own.
      const mm = ev?.translation_mm ?? ev?.world_translation_mm, deg = ev?.rotation_deg ?? ev?.world_rotation_deg;
      const parts = [];
      if (Array.isArray(b) && Array.isArray(a)) parts.push(`[${b.map(num).join(", ")}] → [${a.map(num).join(", ")}] mm`);
      if (mm) parts.push(`moved ${num(mm)} mm${ev?.same_shape_after_turn ? " at its centre" : ""}`);
      if (deg) parts.push(`rotated ${num(deg)}°`);
      if (ev?.same_shape_after_turn) parts.push("the shape is the same after this turn, so a hole or other feature may have moved instead");
      return parts.join(", ");
    }
    case "geometry_modified":
    case "geometry_inconclusive": {
      const bo = (b ?? {}) as Record<string, unknown>;
      const ao = (a ?? {}) as Record<string, unknown>;
      const parts = [];
      if (bo.volume_mm3 !== undefined) parts.push(`vol ${num(bo.volume_mm3)} → ${num(ao.volume_mm3)} mm³`);
      if (Array.isArray(bo.dims_mm)) parts.push(`${(bo.dims_mm as number[]).join("×")} → ${((ao.dims_mm as number[]) ?? []).join("×")} mm`);
      return parts.join(", ") || "geometry differs";
    }
    default:
      return `${c.field ? c.field + ": " : ""}${JSON.stringify(b)} → ${JSON.stringify(a)}`;
  }
}
