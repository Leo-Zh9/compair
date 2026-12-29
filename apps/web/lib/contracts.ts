// Request and response shapes shared by route handlers, server loaders and client code.

export interface ApiError {
  code: string;
  message: string;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: ApiError };

// Projects and assemblies

export interface AssemblySummary {
  id: number;
  name: string;
  revisions: number;
  latestSeq: number | null;
}

export interface ProjectSummary {
  id: number;
  slug: string;
  name: string;
  createdAt: string;
  assemblies: AssemblySummary[];
}

export interface CreateProjectRequest {
  slug: string;
  name: string;
}

export interface CreateProjectResponse {
  id: number;
  slug: string;
}

export interface CreateAssemblyRequest {
  name: string;
}

export interface CreateAssemblyResponse {
  id: number;
  projectSlug: string;
}

// Revisions and uploads

export type RevisionStatus = "importing" | "ready" | "failed";

export interface RevisionRow {
  id: number;
  seq: number;
  label: string;
  status: RevisionStatus;
  importError: unknown;
  createdAt: string;
  sourceName: string | null;
  sourceSha: string;
}

export interface ComparisonRow {
  id: number;
  baseRevisionId: number;
  headRevisionId: number;
  baseSeq: number;
  headSeq: number;
  status: string;
  summary: { counts?: Record<string, number>; impacted?: number } | null;
  createdAt: string;
}

// The STEP file is the raw request body; label and file name travel in headers.
export const UPLOAD_LABEL_HEADER = "x-compair-label";
export const UPLOAD_FILENAME_HEADER = "x-compair-filename";

export interface UploadRevisionResponse {
  revisionId: number;
  seq: number;
  sha256: string;
  artifactId: number;
  bytes: number;
}

export interface RequestComparisonRequest {
  baseSeq: number;
  headSeq: number;
}

export interface RequestComparisonResponse {
  status: "exists" | "queued";
  comparisonId: number | null;
  headRevisionId: number;
}

// Snapshot published by the Go service on /api/revisions/{id}/state and /stream.
export interface JobState {
  id: number;
  kind: string;
  state: "queued" | "running" | "succeeded" | "failed" | "dead";
  attempts: number;
  error?: unknown;
}

export interface RevisionSnapshot {
  revision_id: number;
  status: RevisionStatus;
  error: unknown;
  jobs: JobState[];
  analysis: Record<string, unknown> | null;
  comparison_id: number | null;
  findings: Record<string, number>;
}

// Revision model (server -> client)

export type DefinitionKind = "part" | "assembly";

export interface Occurrence {
  // component_instances ids from root to this node joined by "."; "" is the root.
  key: string;
  path: number[];
  parentKey: string | null;
  depth: number;
  versionId: number;
  partId: number | null;
  kind: DefinitionKind;
  defName: string;
  instName: string | null;
  // Extraction instance keys joined by "/", the form interference findings use.
  keyPath: string;
  geometryId: number | null;
  // Row-major 4x4 world transform, millimetres.
  world: number[];
}

export interface GeometryInfo {
  id: number;
  meshSha: string | null;
  volume: number;
  area: number;
  faces: number;
  edges: number;
  solids: number;
  dims: number[];
  bbox: number[];
  surfaceTypes: Record<string, number>;
}

export interface BomLine {
  versionId: number;
  partId: number | null;
  name: string;
  kind: DefinitionKind;
  quantity: number;
}

export type FindingState = "clear" | "contact" | "interference" | "inconclusive";

export interface Finding {
  id: number;
  aPath: string;
  bPath: string;
  aVersionId: number;
  bVersionId: number;
  aName: string;
  bName: string;
  state: FindingState;
  commonVolume: number | null;
  minDistance: number | null;
}

export interface RevisionModel {
  revisionId: number;
  occurrences: Occurrence[];
  geometries: Record<number, GeometryInfo>;
  bom: BomLine[];
}

export interface WhereUsedRow {
  versionId: number;
  name: string;
  minDepth: number;
  paths: number;
}

export interface WhereUsedResponse {
  revisionId: number;
  versionId: number;
  rows: WhereUsedRow[];
}

// Change review

export const CHANGE_CATEGORIES = [
  "added",
  "removed",
  "geometry_modified",
  "geometry_inconclusive",
  "position_modified",
  "quantity_changed",
  "metadata_changed",
  "hierarchy_changed",
  "unresolved_identity",
] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];

export const DECISIONS = ["pending", "accepted", "requires_investigation", "rejected"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface ChangeRow {
  id: number;
  category: ChangeCategory;
  level: "definition" | "instance";
  baseRef: number | null;
  headRef: number | null;
  partId: number | null;
  name: string;
  field: string | null;
  before: unknown;
  after: unknown;
  evidence: unknown;
  analysisStatus: string;
  decision: Decision;
  decisionId: number | null;
  reviewer: string | null;
  note: string | null;
  decidedAt: string | null;
  stale: boolean;
  match: MatchEvidence | null;
}

export interface MatchEvidence {
  method: string;
  stage: number;
  score: number;
  status: string;
  evidence: unknown;
}

export interface GeometryPair {
  changeId: number;
  base: GeometryInfo | null;
  head: GeometryInfo | null;
}

export interface BomDiffLine {
  partId: number | null;
  name: string;
  kind: DefinitionKind;
  baseQty: number;
  headQty: number;
  baseName: string | null;
  headName: string | null;
}

export interface ImpactedRow {
  versionId: number;
  name: string;
  changes: number;
  categories: ChangeCategory[];
}

export interface DecisionRecord {
  id: number;
  changeRecordId: number;
  decision: Decision;
  note: string;
  reviewer: string;
  supersedesId: number | null;
  headRevisionId: number;
  createdAt: string;
}

export interface CreateDecisionRequest {
  decision: Decision;
  note: string;
  reviewer: string;
  // The latest decision id the reviewer saw; null when there was none.
  supersedesId: number | null;
}

export interface DecisionHistoryResponse {
  changeRecordId: number;
  decisions: DecisionRecord[];
}
