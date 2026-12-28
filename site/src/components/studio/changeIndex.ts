import type { Report, Side } from "@/types";

type Entry = { index: number; count: number };
type ChangeIndex = Record<Side, Map<number, Entry>>;
const cached = new WeakMap<Report, ChangeIndex>();

// Installed reports are immutable. Prefer the smallest occurrence group and,
// on ties, the first report row, exactly as the previous linear lookup did.
export function prepareChangeIndex(report: Report): ChangeIndex {
  const existing = cached.get(report);
  if (existing) return existing;
  const index: ChangeIndex = { base: new Map(), head: new Map() };
  report.changes.forEach((change, row) => {
    const count = change.occ.base.length + change.occ.head.length;
    for (const side of ["base", "head"] as const) {
      for (const occurrence of change.occ[side]) {
        const previous = index[side].get(occurrence);
        if (!previous || count < previous.count) index[side].set(occurrence, { index: row, count });
      }
    }
  });
  cached.set(report, index);
  return index;
}

export function occurrenceChangeIndex(report: Report, side: Side, occurrence: number): number {
  return prepareChangeIndex(report)[side].get(occurrence)?.index ?? -1;
}
