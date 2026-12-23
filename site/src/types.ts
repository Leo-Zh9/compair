// Shared report and scene types for samples, browser review and CI comparisons.

export type Side = "base" | "head";

export type Category =
  | "added"
  | "removed"
  | "geometry_modified"
  | "geometry_inconclusive"
  | "position_modified"
  | "hierarchy_changed"
  | "quantity_changed"
  | "property_changed"
  | "metadata_changed"
  | "unresolved_identity";

export interface MeshData {
  positions: Float32Array;
  changedFaces?: Uint8Array; // 1 for each triangle with a change on it
  changedCuts?: Float32Array; // the pieces of triangles that changed only in part, see formats/cuts.ts
  index: Uint16Array | Uint32Array;
}

export interface Occurrence {
  def?: string;
  id: string;
  name: string;
  path: string;
  // row-major 3x4 world transform; mesh vertices are in the part frame
  m: number[];
  g: number; // mesh index, -1 if none
  s?: Category; // highest-priority change touching this occurrence
}

export interface Change {
  category: Category;
  level: string;
  base?: string;
  head?: string;
  name: string;
  field?: string;
  before?: unknown;
  after?: unknown;
  evidence?: Record<string, unknown> | null;
  occ: { base: number[]; head: number[] };
}

export interface BOMLine {
  name: string;
  kind: string;
  base_qty: number;
  head_qty: number;
  delta: number;
}

export interface Impact {
  head: string;
  name: string;
  because: string[];
}

export interface Registration {
  translation_mm: number[];
  rotation_deg: number;
  agreeing_occurrences: number;
  next_largest_group: number;
  of_occurrences: number;
}

// Something to say that is not in the list of changes.
export interface Remark {
  kind: "below_threshold" | "left_out";
  text: string;
  differs: boolean; // a difference was found or cannot be ruled out, so no text may say "no changes"
}

export interface Report {
  mode: "exact" | "approximate";
  registration: Registration | null;
  reframed_placements: number;
  symmetric_spins: number;
  counts: Record<string, number>;
  changes: Change[];
  bom: BOMLine[];
  geometry_bom: BOMLine[] | null;
  impacted_assemblies: Impact[];
  notes?: string[];
  remarks?: Remark[];
}

export interface Scene {
  pairs: [number, number][]; // matched base and head occurrence indices
  registration: number[] | null; // head = G * base, row-major 3x4
  meshes: MeshData[];
  base: Occurrence[];
  head: Occurrence[];
}

export interface SampleInfo {
  source?: "demo";
  name: string;
  project: string;
  title: string;
  summary: string;
  hook?: string;
  label?: string;
  focus?: string;
  repo: string;
  license: string;
  license_url: string;
  upstream_label: string;
  base: { commit: string; path: string };
  head: { commit: string; path: string };
  counts: Record<string, number>;
  bytes: number;
}

// Change colours: the only colour on the site. Tuned for the near-black page; each is
// at least 4.5:1 against it, so a swatch or a label in that colour stays readable.
export const COLOR: Partial<Record<Category, string>> = {
  added: "#51c6a0",
  removed: "#f47e78",
  geometry_modified: "#eeb36c",
  position_modified: "#74aff6",
  quantity_changed: "#e0e0e0",
  property_changed: "#eeb36c",
  metadata_changed: "#c0c0c0",
  hierarchy_changed: "#c0c0c0",
  geometry_inconclusive: "#b59aeb",
  unresolved_identity: "#b59aeb",
};

export const NEUTRAL = "#a3a8af";
export const SELECTED = "#ffffff";

export const PRIORITY: Category[] = [
  "removed",
  "added",
  "geometry_modified",
  "geometry_inconclusive",
  "unresolved_identity",
  "position_modified",
  "hierarchy_changed",
  "quantity_changed",
  "property_changed",
  "metadata_changed",
];

export const LABEL: Record<Category, string> = {
  added: "added",
  removed: "removed",
  geometry_modified: "reshaped",
  geometry_inconclusive: "shape inconclusive",
  position_modified: "moved",
  quantity_changed: "quantity changed",
  property_changed: "property changed",
  metadata_changed: "metadata changed",
  hierarchy_changed: "re-parented",
  unresolved_identity: "match inconclusive",
};

// The colours the 3D view uses, with the record categories each one stands for.
export const LEGEND: { key: string; label: string; color: string; cats: Category[] }[] = [
  { key: "added", label: "added", color: COLOR.added!, cats: ["added"] },
  { key: "removed", label: "removed", color: COLOR.removed!, cats: ["removed"] },
  { key: "reshaped", label: "reshaped", color: COLOR.geometry_modified!, cats: ["geometry_modified"] },
  { key: "moved", label: "moved", color: COLOR.position_modified!, cats: ["position_modified"] },
  { key: "property", label: "property", color: COLOR.property_changed!, cats: ["property_changed"] },
  { key: "inconclusive", label: "inconclusive", color: COLOR.unresolved_identity!, cats: ["geometry_inconclusive", "unresolved_identity"] },
];
