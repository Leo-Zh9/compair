import { LEGEND } from "../types.ts";

// The legend entries present in a result, with the number of records behind each.
export function legendCounts(counts: Record<string, number>) {
  return LEGEND.map((l) => ({ ...l, n: l.cats.reduce((s, c) => s + (counts[c] ?? 0), 0) })).filter((l) => l.n > 0);
}
