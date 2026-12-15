// Relational model. Stable identities (projects, assemblies, parts) are separate from
// immutable per-revision rows (revisions, part_versions, component_instances).
// Functions, views and triggers live in the hand-written SQL migration.
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => bigserial("id", { mode: "number" }).primaryKey();
const ref = (name: string) => bigint(name, { mode: "number" });
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const changeCategory = pgEnum("change_category", [
  "added",
  "removed",
  "geometry_modified",
  "geometry_inconclusive",
  "position_modified",
  "quantity_changed",
  "metadata_changed",
  "hierarchy_changed",
  "unresolved_identity",
]);
export const reviewDecision = pgEnum("review_decision", ["pending", "accepted", "requires_investigation", "rejected"]);
export const jobState = pgEnum("job_state", ["queued", "running", "succeeded", "failed", "dead"]);

export const projects = pgTable("projects", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  createdAt: created(),
});

export const assemblies = pgTable(
  "assemblies",
  {
    id: id(),
    projectId: ref("project_id").notNull().references(() => projects.id),
    name: text("name").notNull(),
    createdAt: created(),
  },
  (t) => [unique("assemblies_project_name").on(t.projectId, t.name)],
);

// Original files and generated artifacts, content-addressed and never rewritten.
export const artifacts = pgTable(
  "artifacts",
  {
    id: id(),
    kind: text("kind").notNull(),
    sha256: text("sha256").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull(),
    originalName: text("original_name"),
    createdAt: created(),
  },
  (t) => [
    unique("artifacts_kind_sha").on(t.kind, t.sha256),
    check("artifacts_kind", sql`${t.kind} in ('step', 'brep', 'glb', 'extraction')`),
    check("artifacts_sha", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const revisions = pgTable(
  "revisions",
  {
    id: id(),
    assemblyId: ref("assembly_id").notNull().references(() => assemblies.id),
    seq: integer("seq").notNull(),
    label: text("label").notNull(),
    sourceArtifactId: ref("source_artifact_id").notNull().references(() => artifacts.id),
    extractionArtifactId: ref("extraction_artifact_id").references(() => artifacts.id),
    status: text("status").notNull().default("importing"),
    importError: jsonb("import_error"),
    declaredUnits: text("declared_units").array(),
    rootVersionId: ref("root_version_id"),
    createdAt: created(),
  },
  (t) => [
    unique("revisions_assembly_seq").on(t.assemblyId, t.seq),
    check("revisions_status", sql`${t.status} in ('importing', 'ready', 'failed')`),
    check("revisions_seq_positive", sql`${t.seq} > 0`),
  ],
);

// One row per distinct B-rep. Shared by every definition and revision that uses it.
export const geometries = pgTable(
  "geometries",
  {
    id: id(),
    brepSha256: text("brep_sha256").notNull().unique(),
    brepArtifactId: ref("brep_artifact_id").notNull().references(() => artifacts.id),
    meshArtifactId: ref("mesh_artifact_id").references(() => artifacts.id),
    volume: doublePrecision("volume").notNull(),
    area: doublePrecision("area").notNull(),
    faces: integer("faces").notNull(),
    edges: integer("edges").notNull(),
    solids: integer("solids").notNull(),
    dims: doublePrecision("dims").array().notNull(),
    bbox: doublePrecision("bbox").array().notNull(),
    props: jsonb("props").notNull(),
    algo: text("algo").notNull(),
    createdAt: created(),
  },
  (t) => [check("geometries_bbox_len", sql`array_length(${t.bbox}, 1) = 6`)],
);

// Stable logical identity of a definition across revisions. Revision matching
// links each new part_version to an existing part or starts a new one.
export const parts = pgTable(
  "parts",
  {
    id: id(),
    assemblyId: ref("assembly_id").notNull().references(() => assemblies.id),
    kind: text("kind").notNull(),
    firstRevisionId: ref("first_revision_id").notNull().references(() => revisions.id),
    createdAt: created(),
  },
  (t) => [check("parts_kind", sql`${t.kind} in ('part', 'assembly')`)],
);

export const partVersions = pgTable(
  "part_versions",
  {
    id: id(),
    revisionId: ref("revision_id").notNull().references(() => revisions.id),
    partId: ref("part_id").references(() => parts.id),
    defKey: text("def_key").notNull(),
    name: text("name").notNull(),
    sourceId: text("source_id"),
    kind: text("kind").notNull(),
    geometryId: ref("geometry_id").references(() => geometries.id),
    color: real("color").array(),
    contentHash: text("content_hash").notNull(),
  },
  (t) => [
    unique("part_versions_revision_key").on(t.revisionId, t.defKey),
    unique("part_versions_revision_id").on(t.revisionId, t.id),
    unique("part_versions_revision_part").on(t.revisionId, t.partId),
    index("part_versions_part").on(t.partId),
    index("part_versions_geometry").on(t.geometryId),
    check("part_versions_kind", sql`${t.kind} in ('part', 'assembly')`),
    check("part_versions_geometry_iff_part", sql`(${t.kind} = 'part') = (${t.geometryId} is not null)`),
  ],
);

// Placement edges. Both ends must belong to the same revision (composite FKs).
export const componentInstances = pgTable(
  "component_instances",
  {
    id: id(),
    revisionId: ref("revision_id").notNull().references(() => revisions.id),
    parentVersionId: ref("parent_version_id").notNull(),
    childVersionId: ref("child_version_id").notNull(),
    instKey: text("inst_key").notNull(),
    name: text("name").notNull(),
    transform: doublePrecision("transform").array().notNull(),
  },
  (t) => [
    unique("component_instances_revision_key").on(t.revisionId, t.instKey),
    foreignKey({
      name: "component_instances_parent_same_revision",
      columns: [t.revisionId, t.parentVersionId],
      foreignColumns: [partVersions.revisionId, partVersions.id],
    }),
    foreignKey({
      name: "component_instances_child_same_revision",
      columns: [t.revisionId, t.childVersionId],
      foreignColumns: [partVersions.revisionId, partVersions.id],
    }),
    index("component_instances_child").on(t.childVersionId),
    index("component_instances_parent").on(t.parentVersionId),
    check("component_instances_transform_len", sql`array_length(${t.transform}, 1) = 16`),
    check("component_instances_no_self", sql`${t.parentVersionId} <> ${t.childVersionId}`),
  ],
);

export const comparisons = pgTable(
  "comparisons",
  {
    id: id(),
    baseRevisionId: ref("base_revision_id").notNull().references(() => revisions.id),
    headRevisionId: ref("head_revision_id").notNull().references(() => revisions.id),
    matcher: text("matcher").notNull(),
    algo: text("algo").notNull(),
    status: text("status").notNull().default("ready"),
    summary: jsonb("summary").notNull(),
    createdAt: created(),
  },
  (t) => [
    unique("comparisons_unique").on(t.baseRevisionId, t.headRevisionId, t.matcher, t.algo),
    check("comparisons_distinct", sql`${t.baseRevisionId} <> ${t.headRevisionId}`),
  ],
);

// Every match records the evidence behind it. One-to-one is enforced by the two
// partial unique indexes: a version can be in at most one accepted match.
export const matches = pgTable(
  "matches",
  {
    id: id(),
    comparisonId: ref("comparison_id").notNull().references(() => comparisons.id),
    level: text("level").notNull(),
    baseRef: ref("base_ref"),
    headRef: ref("head_ref"),
    stage: integer("stage").notNull(),
    method: text("method").notNull(),
    score: doublePrecision("score").notNull(),
    status: text("status").notNull(),
    evidence: jsonb("evidence").notNull().default(sql`'[]'::jsonb`),
    candidates: jsonb("candidates"),
    decidedBy: text("decided_by"),
    createdAt: created(),
  },
  (t) => [
    check("matches_level", sql`${t.level} in ('definition', 'instance')`),
    check("matches_status", sql`${t.status} in ('matched', 'reparented', 'ambiguous', 'unresolved', 'added', 'removed', 'confirmed', 'rejected')`),
    uniqueIndex("matches_one_base")
      .on(t.comparisonId, t.level, t.baseRef)
      .where(sql`${t.status} in ('matched', 'reparented', 'confirmed') and ${t.baseRef} is not null`),
    uniqueIndex("matches_one_head")
      .on(t.comparisonId, t.level, t.headRef)
      .where(sql`${t.status} in ('matched', 'reparented', 'confirmed') and ${t.headRef} is not null`),
  ],
);

export const changeRecords = pgTable(
  "change_records",
  {
    id: id(),
    comparisonId: ref("comparison_id").notNull().references(() => comparisons.id),
    category: changeCategory("category").notNull(),
    level: text("level").notNull(),
    baseRef: ref("base_ref"),
    headRef: ref("head_ref"),
    partId: ref("part_id").references(() => parts.id),
    name: text("name").notNull(),
    field: text("field"),
    before: jsonb("before"),
    after: jsonb("after"),
    evidence: jsonb("evidence"),
    analysisStatus: text("analysis_status").notNull().default("complete"),
  },
  (t) => [
    index("change_records_comparison_category").on(t.comparisonId, t.category),
    index("change_records_part").on(t.partId),
  ],
);

// Append-only. A new decision names the one it supersedes; the unique index on
// supersedes_id means two reviewers racing on the same decision cannot both win.
export const reviewDecisions = pgTable(
  "review_decisions",
  {
    id: id(),
    changeRecordId: ref("change_record_id").notNull().references(() => changeRecords.id),
    decision: reviewDecision("decision").notNull(),
    note: text("note").notNull().default(""),
    reviewer: text("reviewer").notNull(),
    supersedesId: ref("supersedes_id"),
    headRevisionId: ref("head_revision_id").notNull().references(() => revisions.id),
    createdAt: created(),
  },
  (t) => [
    foreignKey({ name: "review_decisions_supersedes", columns: [t.supersedesId], foreignColumns: [t.id] }),
    uniqueIndex("review_decisions_one_successor").on(t.supersedesId).where(sql`${t.supersedesId} is not null`),
    uniqueIndex("review_decisions_one_first").on(t.changeRecordId).where(sql`${t.supersedesId} is null`),
    index("review_decisions_change").on(t.changeRecordId),
  ],
);

export const analysisJobs = pgTable(
  "analysis_jobs",
  {
    id: id(),
    kind: text("kind").notNull(),
    state: jobState("state").notNull().default("queued"),
    revisionId: ref("revision_id").references(() => revisions.id),
    comparisonId: ref("comparison_id").references(() => comparisons.id),
    priority: integer("priority").notNull().default(0),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    result: jsonb("result"),
    error: jsonb("error"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    ownerToken: uuid("owner_token"),
    workerId: text("worker_id"),
    createdAt: created(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("analysis_jobs_queued").on(t.priority, t.runAfter).where(sql`${t.state} = 'queued'`),
    index("analysis_jobs_leases").on(t.leaseExpiresAt).where(sql`${t.state} = 'running'`),
    uniqueIndex("analysis_jobs_one_active")
      .on(t.revisionId, t.kind)
      .where(sql`${t.state} in ('queued', 'running') and ${t.revisionId} is not null`),
    check("analysis_jobs_running_owned", sql`${t.state} <> 'running' or (${t.ownerToken} is not null and ${t.leaseExpiresAt} is not null)`),
  ],
);

// Content-addressed analysis cache. The key hashes every input the result depends on.
export const analysisResults = pgTable("analysis_results", {
  id: id(),
  cacheKey: text("cache_key").notNull().unique(),
  analysisType: text("analysis_type").notNull(),
  algo: text("algo").notNull(),
  inputs: jsonb("inputs").notNull(),
  result: jsonb("result").notNull(),
  jobId: ref("job_id").references(() => analysisJobs.id),
  computeMs: doublePrecision("compute_ms"),
  createdAt: created(),
});

export const revisionAnalyses = pgTable(
  "revision_analyses",
  {
    id: id(),
    revisionId: ref("revision_id").notNull().references(() => revisions.id),
    jobId: ref("job_id").notNull().references(() => analysisJobs.id),
    mode: text("mode").notNull(),
    stats: jsonb("stats").notNull(),
    // [occurrence A, occurrence B, cache key] for every candidate pair, so the next
    // revision's incremental planner can keep pairs between unchanged occurrences.
    pairs: jsonb("pairs").notNull().default(sql`'[]'::jsonb`),
    createdAt: created(),
  },
  (t) => [
    unique("revision_analyses_job").on(t.jobId),
    check("revision_analyses_mode", sql`${t.mode} in ('baseline', 'incremental')`),
  ],
);

export const interferenceFindings = pgTable(
  "interference_findings",
  {
    id: id(),
    analysisId: ref("analysis_id").notNull().references(() => revisionAnalyses.id),
    revisionId: ref("revision_id").notNull().references(() => revisions.id),
    aPath: text("a_path").notNull(),
    bPath: text("b_path").notNull(),
    aVersionId: ref("a_version_id").notNull().references(() => partVersions.id),
    bVersionId: ref("b_version_id").notNull().references(() => partVersions.id),
    state: text("state").notNull(),
    commonVolume: doublePrecision("common_volume"),
    minDistance: doublePrecision("min_distance"),
    resultId: ref("result_id").references(() => analysisResults.id),
  },
  (t) => [
    unique("interference_findings_pair").on(t.analysisId, t.aPath, t.bPath),
    index("interference_findings_revision_state").on(t.revisionId, t.state),
    check("interference_state", sql`${t.state} in ('clear', 'contact', 'interference', 'inconclusive')`),
  ],
);

// Algorithm versions the running geometry workers implement. The planner builds
// cache keys from these, and a worker refuses tasks keyed for another version.
export const algorithmVersions = pgTable("algorithm_versions", {
  name: text("name").primaryKey(),
  version: text("version").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    topic: text("topic").notNull(),
    key: text("key").notNull(),
    eventType: text("event_type").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: created(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("outbox_unpublished").on(t.createdAt).where(sql`${t.publishedAt} is null`)],
);

// Per-revision activity feed, written by the activity consumer. The event id is the
// key, so a redelivered event cannot add a second row.
export const revisionActivity = pgTable(
  "revision_activity",
  {
    eventId: uuid("event_id").primaryKey(),
    revisionId: ref("revision_id").notNull().references(() => revisions.id),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("revision_activity_revision").on(t.revisionId, t.occurredAt)],
);

export const processedEvents = pgTable(
  "processed_events",
  {
    consumer: text("consumer").notNull(),
    eventId: uuid("event_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "processed_events_pk", columns: [t.consumer, t.eventId] })],
);
