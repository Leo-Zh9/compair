import type { Change, Scene, Side } from "../types.ts";

export type VisibilityAction = "hide" | "show" | "isolate";
export type Mask = Record<Side, Set<number>>;
export interface Part {
  id: number;
  name: string;
  path: string;
  search: string;
  changed: boolean;
  base?: number;
  head?: number;
}

// A placement can have two meshes, one or neither. Never pair by name or array order.
export function indexParts(scene: Scene) {
  const parts: Part[] = [];
  const lookup: Record<Side, number[]> = { base: [], head: [] };
  const matched = new Map((scene.pairs ?? []).map(([b, h]) => [h, b]));
  function add(base?: number, head?: number) {
    const b = base === undefined ? undefined : scene.base[base];
    const h = head === undefined ? undefined : scene.head[head];
    if ((!b || b.g < 0) && (!h || h.g < 0)) return;
    const id = parts.length;
    const { name, path } = (h ?? b)!;
    const search = [b?.name, b?.path, h?.name, h?.path].join(" ").toLowerCase();
    parts.push({ id, base, head, name, path, search, changed: !!(b?.s || h?.s) });
    if (base !== undefined) lookup.base[base] = id;
    if (head !== undefined) lookup.head[head] = id;
  }
  scene.head.forEach((_, i) => add(matched.get(i), i));
  scene.base.forEach((_, i) => {
    if (lookup.base[i] === undefined) add(i);
  });
  function ids(occ: Change["occ"]) {
    return [...new Set([...occ.base.map(i => lookup.base[i]), ...occ.head.map(i => lookup.head[i])])]
      .filter(i => i !== undefined);
  }
  return { parts, lookup, ids };
}

export function maskFor(parts: Part[], ids: Iterable<number>): Mask {
  const mask: Mask = { base: new Set(), head: new Set() };
  for (const id of ids) {
    const part = parts[id];
    if (part.base !== undefined) mask.base.add(part.base);
    if (part.head !== undefined) mask.head.add(part.head);
  }
  return mask;
}

export function updateHidden(parts: Part[], hidden: Set<number>, action: VisibilityAction, ids: number[]) {
  if (!ids.length) return hidden;
  if (action === "isolate") {
    const keep = new Set(ids);
    return new Set(parts.map(p => p.id).filter(i => !keep.has(i)));
  }
  const next = new Set(hidden);
  for (const id of ids) {
    if (action === "hide") next.add(id);
    else next.delete(id);
  }
  return next;
}
