import type { Change, Scene, Side } from "../types.ts";

export type VisibilityAction = "hide" | "show" | "isolate";
// After Isolate, held has the parts that stay hidden when another one is chosen.
export type View = { hidden: Set<number>; held?: Set<number> };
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

// The part of a model that has only this one, in both revisions. There is nothing to list or to hide around it.
export function onlyPart(parts: Part[]) {
  const [part] = parts;
  return parts.length === 1 && part.base !== undefined && part.head !== undefined ? part : undefined;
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

export function changeView(parts: Part[], { hidden, held }: View, action: VisibilityAction, ids: number[]): View {
  const next = updateHidden(parts, hidden, action, ids);
  if (!next.size) return { hidden: next };
  // Isolating a part shows it, also when it was hidden before.
  if (action === "isolate") return { hidden: next, held: updateHidden(parts, held ?? hidden, "show", ids) };
  return { hidden: next, held: held && updateHidden(parts, held, action, ids) };
}

// After Isolate, the part that is chosen next takes the place of the last one.
export function followView(parts: Part[], view: View, ids: number[]): View {
  const { held } = view;
  const shown = held ? ids.filter((i) => !held.has(i)) : [];
  return shown.length ? { hidden: updateHidden(parts, view.hidden, "isolate", shown), held } : view;
}
