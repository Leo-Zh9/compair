import type { Report, Scene, Side } from "../../types.ts";
import { UNPAINTED } from "../../lib/partChanges.ts";

type Entry = { index: number; count: number };
type ChangeIndex = Record<Side, Map<number, Entry>>;
const cached = new WeakMap<Report, ChangeIndex>();

type Reviewed = { report: Report; scene: Scene };

// Installed reports are immutable. Prefer the smallest occurrence group and,
// on ties, the first report row, exactly as the previous linear lookup did.
// A rename, quantity or parent edit can name every part of an assembly. It is a
// part's own change only where the scene marks the part with it.
export function prepareChangeIndex({ report, scene }: Reviewed): ChangeIndex {
  const existing = cached.get(report);
  if (existing) return existing;
  const index: ChangeIndex = { base: new Map(), head: new Map() };
  report.changes.forEach((change, row) => {
    const count = change.occ.base.length + change.occ.head.length;
    for (const side of ["base", "head"] as const) {
      for (const occurrence of change.occ[side]) {
        if (UNPAINTED.includes(change.category) && scene[side][occurrence]?.s !== change.category) continue;
        const previous = index[side].get(occurrence);
        if (!previous || count < previous.count) index[side].set(occurrence, { index: row, count });
      }
    }
  });
  cached.set(report, index);
  return index;
}

export function occurrenceChangeIndex(reviewed: Reviewed, side: Side, occurrence: number): number {
  return prepareChangeIndex(reviewed)[side].get(occurrence)?.index ?? -1;
}
