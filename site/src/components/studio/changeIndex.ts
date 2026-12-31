import type { Category, Report, Scene, Side } from "../../types.ts";
import { UNPAINTED } from "../../lib/partChanges.ts";

type Entry = { index: number; count: number };
type ChangeIndex = Record<Side, Map<number, Entry>>;
const cached = new WeakMap<Report, ChangeIndex>();

type Reviewed = { report: Report; scene: Scene };

// Installed reports are immutable. Prefer the smallest occurrence group and,
// on ties, the first report row, exactly as the previous linear lookup did.
// A rename, quantity or parent edit can name every part of an assembly. It is a
// part's own change only where the scene marks the part with it, or for a rename
// or recolor of one part, in one or several places.
export function prepareChangeIndex({ report, scene }: Reviewed): ChangeIndex {
  const existing = cached.get(report);
  if (existing) return existing;
  const index: ChangeIndex = { base: new Map(), head: new Map() };
  report.changes.forEach((change, row) => {
    const count = change.occ.base.length + change.occ.head.length;
    const onePart = change.category === "metadata_changed" && (["base", "head"] as const).every(
      (side) => new Set(change.occ[side].map((occurrence) => scene[side][occurrence]?.g)).size <= 1);
    for (const side of ["base", "head"] as const) {
      for (const occurrence of change.occ[side]) {
        const status = scene[side][occurrence]?.s;
        if (UNPAINTED.includes(change.category) && status !== change.category && (status || !onePart)) continue;
        const previous = index[side].get(occurrence);
        if (!previous || count < previous.count) index[side].set(occurrence, { index: row, count });
      }
    }
  });
  cached.set(report, index);
  return index;
}

// With a category, the change of that kind.
export function occurrenceChangeIndex(reviewed: Reviewed, side: Side, occurrence: number, category?: Category): number {
  let best = -1, least = Infinity;
  if (category) reviewed.report.changes.forEach(({ category: kind, occ }, row) => {
    const count = occ.base.length + occ.head.length;
    if (kind === category && count < least && occ[side].includes(occurrence)) [best, least] = [row, count];
  });
  return best >= 0 ? best : prepareChangeIndex(reviewed)[side].get(occurrence)?.index ?? -1;
}
