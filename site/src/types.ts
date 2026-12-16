// Shared shapes for precomputed samples and the in-browser approximate diff.

export type Side = "base" | "head";

export type Category =
  | "added"
  | "removed"
  | "geometry_modified"
  | "geometry_inconclusive"
  | "position_modified"
  | "hierarchy_changed"
  | "quantity_changed"
  | "metadata_changed"
  | "unresolved_identity";

export interface MeshData {
  positions: Float32Array;
  index: Uint16Array | Uint32Array;
}

export interface Occurrence {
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
}

export interface Scene {
  registration: number[] | null; // head = G * base, row-major 3x4
  meshes: MeshData[];
  base: Occurrence[];
  head: Occurrence[];
}

export interface SampleInfo {
  name: string;
  project: string;
  title: string;
  summary: string;
  short?: string;
  issue?: { label: string; url: string };
  story?: string;
  focus?: string;
  repo: string;
  repo_url: string;
  license: string;
  license_url: string;
  upstream_label: string;
  base: { commit: string; path: string; url: string };
  head: { commit: string; path: string; url: string };
  counts: Record<string, number>;
  bytes: number;
}

export const COLOR: Partial<Record<Category, string>> = {
  added: "#16a34a",
  removed: "#dc2626",
  geometry_modified: "#ea580c",
  position_modified: "#2563eb",
  hierarchy_changed: "#2563eb",
  geometry_inconclusive: "#9333ea",
  unresolved_identity: "#9333ea",
};

export const NEUTRAL = "#aab0b8";
export const SELECTED = "#facc15";

export const PRIORITY: Category[] = [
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

export const LABEL: Record<Category, string> = {
  added: "added",
  removed: "removed",
  geometry_modified: "geometry changed",
  geometry_inconclusive: "geometry inconclusive",
  position_modified: "moved",
  quantity_changed: "quantity changed",
  metadata_changed: "metadata changed",
  hierarchy_changed: "re-parented",
  unresolved_identity: "unresolved identity",
};
