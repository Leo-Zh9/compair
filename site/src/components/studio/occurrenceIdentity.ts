import type { Occurrence, Scene, Side } from "../../types.ts";

type Revision = { id: string; scene: Scene };
type Group = { first: number; indices: number[]; path: string | null };
type SideGroups = { groups: Group[]; byIndex: number[] };
type RevisionKeys = { keys: Record<Side, string[]>; all: Set<string>; legacy: Map<string, Set<string>> };

function groupsFor(occurrences: readonly Occurrence[]): SideGroups {
  const groups: Group[] = [], byIndex: number[] = [];
  const bodies = new Map<number, number>();
  occurrences.forEach((occ, index) => {
    // Only the reader's explicit partOf relationship joins different bodies.
    // A name or path is not proof that two occurrences are the same part.
    let group = occ.partOf === undefined ? undefined : bodies.get(occ.partOf);
    const path = occ.path?.trim() || null;
    if (group === undefined) {
      group = groups.length;
      groups.push({ first: index, indices: [], path });
      if (occ.partOf !== undefined) bodies.set(occ.partOf, group);
    }
    const entry = groups[group];
    entry.indices.push(index);
    if (entry.path !== path) entry.path = null;
    byIndex[index] = group;
  });
  return { groups, byIndex };
}

function uniquePaths(groups: Group[]) {
  const paths = new Map<string, Group | null>();
  for (const group of groups) {
    if (group.path) paths.set(group.path, paths.has(group.path) ? null : group);
  }
  return paths;
}

function legacyKey(occ: Occurrence, side: Side, index: number) {
  return occ.path?.trim() || occ.id?.trim() ||
    (occ.name?.trim() ? `${occ.name.trim()}::${index}` : `${side}:${index}`);
}

export function buildOccurrenceKeys(variants: readonly Revision[]) {
  // Generated keys must never shadow an old path/id/name, even if a file
  // happens to use the same spelling. Choose one deterministic namespace
  // outside all legacy keys before constructing any revision keys.
  const occupiedDepths = new Set<number>();
  for (const { scene } of variants) {
    for (const side of ["base", "head"] as const) {
      scene[side].forEach((occ, index) => {
        const match = /^(_*)o:/.exec(legacyKey(occ, side, index));
        if (match) occupiedDepths.add(match[1].length);
      });
    }
  }
  let depth = 0;
  while (occupiedDepths.has(depth)) depth++;
  const prefix = "_".repeat(depth) + "o:";
  const grouped = variants.map(({ id, scene }) => ({
    id, scene, base: groupsFor(scene.base), head: groupsFor(scene.head),
  }));
  // The same original appears in each comparison. A path can identify it
  // across revisions only if every base has exactly one such whole part.
  // Ambiguous or absent paths never propagate a selection to another pair.
  const common = new Map<string, string>();
  if (grouped.length > 1) {
    const paths = grouped.map(v => uniquePaths(v.base.groups));
    for (const [path, group] of paths[0]) {
      if (group && paths.every(p => p.get(path))) common.set(path, `${prefix}common:b:${group.first}`);
    }
  }

  const revisions = new Map<string, RevisionKeys>();
  for (const { id, scene, base, head } of grouped) {
    const basePaths = uniquePaths(base.groups);
    const baseKeys = base.groups.map(g => (g.path && basePaths.get(g.path) ? common.get(g.path) : undefined) ?? `${prefix}${id}:b:${g.first}`);
    const headKeys = head.groups.map(g => `${prefix}${id}:h:${g.first}`);
    const bLinks = new Map<number, Set<number>>(), hLinks = new Map<number, Set<number>>();
    for (const [bi, hi] of scene.pairs) {
      const b = base.byIndex[bi], h = head.byIndex[hi];
      if (b === undefined || h === undefined) continue;
      if (!bLinks.has(b)) bLinks.set(b, new Set());
      if (!hLinks.has(h)) hLinks.set(h, new Set());
      bLinks.get(b)!.add(h);
      hLinks.get(h)!.add(b);
    }
    // Matched occurrences (including several bodies) share a key only when
    // both logical parts have one counterpart. A split/merge is ambiguous.
    for (const [b, heads] of bLinks) {
      if (heads.size !== 1) continue;
      const h = heads.values().next().value!;
      if (hLinks.get(h)?.size === 1) headKeys[h] = baseKeys[b];
    }
    const keys = { base: base.byIndex.map(i => baseKeys[i]), head: head.byIndex.map(i => headKeys[i]) };
    const all = new Set<string>(), legacy = new Map<string, Set<string>>();
    for (const side of ["base", "head"] as const) {
      scene[side].forEach((occ, index) => {
        if (occ.g < 0) return;
        const key = keys[side][index], old = legacyKey(occ, side, index);
        all.add(key);
        if (!legacy.has(old)) legacy.set(old, new Set());
        legacy.get(old)!.add(key);
      });
    }
    revisions.set(id, { keys, all, legacy });
  }
  return {
    key(id: string, side: Side, index: number) {
      return revisions.get(id)?.keys[side][index] ?? `${prefix}${id}:${side === "base" ? "b" : "h"}:${index}`;
    },
    resolve(id: string, value: string): string | null {
      const revision = revisions.get(id);
      if (revision?.all.has(value)) return value;
      const matches = revision?.legacy.get(value);
      return matches?.size === 1 ? matches.values().next().value! : null;
    },
    restoreHidden(values: readonly string[]): Set<string> {
      const result = new Set<string>();
      for (const value of values) {
        if ([...revisions.values()].some(r => r.all.has(value))) { result.add(value); continue; }
        const matches = new Set<string>();
        revisions.forEach(r => r.legacy.get(value)?.forEach(key => matches.add(key)));
        if (matches.size === 1) result.add(matches.values().next().value!);
      }
      return result;
    },
  };
}

export type OccurrenceKeys = ReturnType<typeof buildOccurrenceKeys>;
