import type { ChangeCategory, ChangeRow, Occurrence, RevisionModel } from "./contracts";

export const ROOT = "";

export function isUnder(key: string, ancestor: string) {
  return ancestor === ROOT || key === ancestor || key.startsWith(ancestor + ".");
}

export function isVisible(key: string, hidden: string[], isolated: string[] | null) {
  if (hidden.some((h) => isUnder(key, h))) return false;
  return !isolated || isolated.some((i) => isUnder(key, i));
}

// Instance names often repeat the definition name; show both only when they differ.
export function label(o: Occurrence) {
  if (!o.instName || o.instName === o.defName) return o.defName;
  return `${o.instName} (${o.defName})`;
}

export interface ModelIndex {
  byKey: Map<string, Occurrence>;
  children: Map<string, Occurrence[]>;
  byKeyPath: Map<string, Occurrence>;
  leaves: Occurrence[];
}

export function indexModel(model: RevisionModel): ModelIndex {
  const byKey = new Map<string, Occurrence>();
  const children = new Map<string, Occurrence[]>();
  const byKeyPath = new Map<string, Occurrence>();
  const leaves: Occurrence[] = [];
  for (const o of model.occurrences) {
    byKey.set(o.key, o);
    byKeyPath.set(o.keyPath, o);
    if (o.parentKey !== null) {
      const list = children.get(o.parentKey);
      if (list) list.push(o);
      else children.set(o.parentKey, [o]);
    }
    if (o.kind === "part" && o.geometryId !== null) leaves.push(o);
  }
  for (const list of children.values()) list.sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  return { byKey, children, byKeyPath, leaves };
}

export function ancestors(key: string): string[] {
  if (key === ROOT) return [];
  const parts = key.split(".");
  const out = [ROOT];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("."));
  return out;
}

export function pathNames(idx: ModelIndex, key: string) {
  return [...ancestors(key), key]
    .slice(1)
    .map((k) => {
      const o = idx.byKey.get(k);
      return o ? (o.instName ?? o.defName) : "?";
    })
    .join(" / ");
}

export function keyPathNames(idx: ModelIndex, keyPath: string) {
  const o = idx.byKeyPath.get(keyPath);
  return o ? pathNames(idx, o.key) : keyPath;
}

// Semantic colours. Categories without a colour draw as unchanged.
export const CATEGORY_COLOR: Partial<Record<ChangeCategory, string>> = {
  added: "#16a34a",
  removed: "#dc2626",
  geometry_modified: "#ea580c",
  position_modified: "#2563eb",
  geometry_inconclusive: "#9333ea",
  unresolved_identity: "#9333ea",
};

export const NEUTRAL = "#aab0b8";
export const SELECTED = "#facc15";
export const MARKED = "#ef4444";

const PRIORITY: ChangeCategory[] = [
  "removed",
  "added",
  "geometry_modified",
  "geometry_inconclusive",
  "unresolved_identity",
  "position_modified",
  "hierarchy_changed",
  "quantity_changed",
  "metadata_changed",
];
export const categoryRank = (c: ChangeCategory) => PRIORITY.indexOf(c);

export const CATEGORY_LABEL: Record<ChangeCategory, string> = {
  added: "added",
  removed: "removed",
  geometry_modified: "geometry changed",
  geometry_inconclusive: "geometry inconclusive",
  position_modified: "moved",
  quantity_changed: "quantity changed",
  metadata_changed: "metadata changed",
  hierarchy_changed: "hierarchy changed",
  unresolved_identity: "unresolved identity",
};

// Occurrences a change points at on one side: every occurrence of a changed
// definition, or every occurrence of a changed placement edge.
export function changeTargets(change: ChangeRow, side: "base" | "head", model: RevisionModel): string[] {
  const ref = side === "head" ? change.headRef : change.baseRef;
  if (ref === null) return [];
  if (change.level === "definition") return model.occurrences.filter((o) => o.versionId === ref).map((o) => o.key);
  return model.occurrences.filter((o) => o.path[o.path.length - 1] === ref).map((o) => o.key);
}

export function leavesUnder(idx: ModelIndex, keys: string[]): Occurrence[] {
  if (keys.length === 0) return [];
  return idx.leaves.filter((l) => keys.some((k) => isUnder(l.key, k)));
}

// World-space box of a set of leaves from their local bounding boxes, in mm.
export function worldBox(occs: Occurrence[], geometries: RevisionModel["geometries"]): number[] | null {
  let box: number[] | null = null;
  for (const o of occs) {
    const g = o.geometryId === null ? undefined : geometries[o.geometryId];
    if (!g) continue;
    const [x0, y0, z0, x1, y1, z1] = g.bbox;
    const m = o.world;
    for (const x of [x0, x1])
      for (const y of [y0, y1])
        for (const z of [z0, z1]) {
          const wx = m[0] * x + m[1] * y + m[2] * z + m[3];
          const wy = m[4] * x + m[5] * y + m[6] * z + m[7];
          const wz = m[8] * x + m[9] * y + m[10] * z + m[11];
          if (!box) box = [wx, wy, wz, wx, wy, wz];
          else {
            box[0] = Math.min(box[0], wx);
            box[1] = Math.min(box[1], wy);
            box[2] = Math.min(box[2], wz);
            box[3] = Math.max(box[3], wx);
            box[4] = Math.max(box[4], wy);
            box[5] = Math.max(box[5], wz);
          }
        }
  }
  return box;
}

export function unionBox(boxes: (number[] | null)[]): number[] | null {
  const list = boxes.filter((b): b is number[] => b !== null);
  if (list.length === 0) return null;
  return list.reduce((a, b) => [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.max(a[3], b[3]),
    Math.max(a[4], b[4]),
    Math.max(a[5], b[5]),
  ]);
}

export function fmt(v: number | null | undefined, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  const abs = Math.abs(v);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-3)) return v.toExponential(3);
  return v.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export const encodeSel = (key: string) => (key === ROOT ? "root" : key);
export const decodeSel = (raw: string | undefined | null): string | null => {
  if (raw === undefined || raw === null || raw === "") return null;
  if (raw === "root") return ROOT;
  return /^[0-9]+(\.[0-9]+)*$/.test(raw) ? raw : null;
};
