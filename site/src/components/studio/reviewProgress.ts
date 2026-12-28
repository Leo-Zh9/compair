import type { Decisions } from "../../lib/review";

type Row = { i: number; uncertain: boolean };

export function reviewProgress(
  rows: readonly Row[],
  visibleIds: readonly number[],
  decisions: Decisions,
  selectedId: number | null,
) {
  const unresolved = new Set<number>();
  let approved = 0, flagged = 0, uncertain = 0;
  for (const row of rows) {
    if (row.uncertain) uncertain++;
    if (!row.uncertain && decisions[row.i] === "accepted") approved++;
    else {
      unresolved.add(row.i);
      if (decisions[row.i] === "investigate") flagged++;
    }
  }
  const visible = visibleIds.filter(id => unresolved.has(id));
  const start = selectedId === null ? -1 : visibleIds.indexOf(selectedId);
  const candidates = new Set(visible);
  function adjacent(direction: -1 | 1): number | null {
    const n = visibleIds.length;
    if (!n) return null;
    const from = start < 0 && direction === -1 ? 0 : start;
    for (let step = 1; step <= n; step++) {
      const id = visibleIds[(from + direction * step + n) % n];
      if (id !== selectedId && candidates.has(id)) return id;
    }
    return null;
  }
  return {
    total: rows.length,
    decided: approved + flagged,
    approved,
    flagged,
    uncertain,
    unresolved: unresolved.size,
    inView: visible.length,
    previous: adjacent(-1),
    next: adjacent(1),
  };
}
