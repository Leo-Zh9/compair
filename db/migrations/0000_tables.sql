CREATE TYPE "public"."change_category" AS ENUM('added', 'removed', 'geometry_modified', 'geometry_inconclusive', 'position_modified', 'quantity_changed', 'metadata_changed', 'hierarchy_changed', 'unresolved_identity');--> statement-breakpoint
CREATE TYPE "public"."job_state" AS ENUM('queued', 'running', 'succeeded', 'failed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."review_decision" AS ENUM('pending', 'accepted', 'requires_investigation', 'rejected');--> statement-breakpoint
CREATE TABLE "analysis_jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"state" "job_state" DEFAULT 'queued' NOT NULL,
	"revision_id" bigint,
	"comparison_id" bigint,
	"priority" integer DEFAULT 0 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb,
	"error" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"owner_token" uuid,
	"worker_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "analysis_jobs_running_owned" CHECK ("analysis_jobs"."state" <> 'running' or ("analysis_jobs"."owner_token" is not null and "analysis_jobs"."lease_expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "analysis_results" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"cache_key" text NOT NULL,
	"analysis_type" text NOT NULL,
	"algo" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"job_id" bigint,
	"compute_ms" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_results_cache_key_unique" UNIQUE("cache_key")
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"original_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifacts_kind_sha" UNIQUE("kind","sha256"),
	CONSTRAINT "artifacts_kind" CHECK ("artifacts"."kind" in ('step', 'brep', 'glb', 'extraction')),
	CONSTRAINT "artifacts_sha" CHECK ("artifacts"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "assemblies" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"project_id" bigint NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assemblies_project_name" UNIQUE("project_id","name")
);
--> statement-breakpoint
CREATE TABLE "change_records" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"comparison_id" bigint NOT NULL,
	"category" "change_category" NOT NULL,
	"level" text NOT NULL,
	"base_ref" bigint,
	"head_ref" bigint,
	"part_id" bigint,
	"name" text NOT NULL,
	"field" text,
	"before" jsonb,
	"after" jsonb,
	"evidence" jsonb,
	"analysis_status" text DEFAULT 'complete' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comparisons" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"base_revision_id" bigint NOT NULL,
	"head_revision_id" bigint NOT NULL,
	"matcher" text NOT NULL,
	"algo" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"summary" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comparisons_unique" UNIQUE("base_revision_id","head_revision_id","matcher","algo"),
	CONSTRAINT "comparisons_distinct" CHECK ("comparisons"."base_revision_id" <> "comparisons"."head_revision_id")
);
--> statement-breakpoint
CREATE TABLE "component_instances" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"revision_id" bigint NOT NULL,
	"parent_version_id" bigint NOT NULL,
	"child_version_id" bigint NOT NULL,
	"inst_key" text NOT NULL,
	"name" text NOT NULL,
	"transform" double precision[] NOT NULL,
	CONSTRAINT "component_instances_revision_key" UNIQUE("revision_id","inst_key"),
	CONSTRAINT "component_instances_transform_len" CHECK (array_length("component_instances"."transform", 1) = 16),
	CONSTRAINT "component_instances_no_self" CHECK ("component_instances"."parent_version_id" <> "component_instances"."child_version_id")
);
--> statement-breakpoint
CREATE TABLE "geometries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"brep_sha256" text NOT NULL,
	"brep_artifact_id" bigint NOT NULL,
	"mesh_artifact_id" bigint,
	"volume" double precision NOT NULL,
	"area" double precision NOT NULL,
	"faces" integer NOT NULL,
	"edges" integer NOT NULL,
	"solids" integer NOT NULL,
	"dims" double precision[] NOT NULL,
	"bbox" double precision[] NOT NULL,
	"props" jsonb NOT NULL,
	"algo" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geometries_brep_sha256_unique" UNIQUE("brep_sha256"),
	CONSTRAINT "geometries_bbox_len" CHECK (array_length("geometries"."bbox", 1) = 6)
);
--> statement-breakpoint
CREATE TABLE "interference_findings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"analysis_id" bigint NOT NULL,
	"revision_id" bigint NOT NULL,
	"a_path" text NOT NULL,
	"b_path" text NOT NULL,
	"a_version_id" bigint NOT NULL,
	"b_version_id" bigint NOT NULL,
	"state" text NOT NULL,
	"common_volume" double precision,
	"min_distance" double precision,
	"result_id" bigint NOT NULL,
	CONSTRAINT "interference_findings_pair" UNIQUE("analysis_id","a_path","b_path"),
	CONSTRAINT "interference_state" CHECK ("interference_findings"."state" in ('clear', 'contact', 'interference', 'inconclusive'))
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"comparison_id" bigint NOT NULL,
	"level" text NOT NULL,
	"base_ref" bigint,
	"head_ref" bigint,
	"stage" integer NOT NULL,
	"method" text NOT NULL,
	"score" double precision NOT NULL,
	"status" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"candidates" jsonb,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "matches_level" CHECK ("matches"."level" in ('definition', 'instance')),
	CONSTRAINT "matches_status" CHECK ("matches"."status" in ('matched', 'reparented', 'ambiguous', 'unresolved', 'added', 'removed', 'confirmed', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"key" text NOT NULL,
	"event_type" text NOT NULL,
	"schema_version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "part_versions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"revision_id" bigint NOT NULL,
	"part_id" bigint,
	"def_key" text NOT NULL,
	"name" text NOT NULL,
	"source_id" text,
	"kind" text NOT NULL,
	"geometry_id" bigint,
	"color" real[],
	"content_hash" text NOT NULL,
	CONSTRAINT "part_versions_revision_key" UNIQUE("revision_id","def_key"),
	CONSTRAINT "part_versions_revision_id" UNIQUE("revision_id","id"),
	CONSTRAINT "part_versions_revision_part" UNIQUE("revision_id","part_id"),
	CONSTRAINT "part_versions_kind" CHECK ("part_versions"."kind" in ('part', 'assembly')),
	CONSTRAINT "part_versions_geometry_iff_part" CHECK (("part_versions"."kind" = 'part') = ("part_versions"."geometry_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "parts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"assembly_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"first_revision_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "parts_kind" CHECK ("parts"."kind" in ('part', 'assembly'))
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "review_decisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"change_record_id" bigint NOT NULL,
	"decision" "review_decision" NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"reviewer" text NOT NULL,
	"supersedes_id" bigint,
	"head_revision_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revision_analyses" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"revision_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"stats" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revision_analyses_job" UNIQUE("job_id"),
	CONSTRAINT "revision_analyses_mode" CHECK ("revision_analyses"."mode" in ('baseline', 'incremental'))
);
--> statement-breakpoint
CREATE TABLE "revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"assembly_id" bigint NOT NULL,
	"seq" integer NOT NULL,
	"label" text NOT NULL,
	"source_artifact_id" bigint NOT NULL,
	"extraction_artifact_id" bigint,
	"status" text DEFAULT 'importing' NOT NULL,
	"import_error" jsonb,
	"declared_units" text[],
	"root_version_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revisions_assembly_seq" UNIQUE("assembly_id","seq"),
	CONSTRAINT "revisions_status" CHECK ("revisions"."status" in ('importing', 'ready', 'failed')),
	CONSTRAINT "revisions_seq_positive" CHECK ("revisions"."seq" > 0)
);
--> statement-breakpoint
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_comparison_id_comparisons_id_fk" FOREIGN KEY ("comparison_id") REFERENCES "public"."comparisons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_results" ADD CONSTRAINT "analysis_results_job_id_analysis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."analysis_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assemblies" ADD CONSTRAINT "assemblies_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_records" ADD CONSTRAINT "change_records_comparison_id_comparisons_id_fk" FOREIGN KEY ("comparison_id") REFERENCES "public"."comparisons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_records" ADD CONSTRAINT "change_records_part_id_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."parts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comparisons" ADD CONSTRAINT "comparisons_base_revision_id_revisions_id_fk" FOREIGN KEY ("base_revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comparisons" ADD CONSTRAINT "comparisons_head_revision_id_revisions_id_fk" FOREIGN KEY ("head_revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_instances" ADD CONSTRAINT "component_instances_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_instances" ADD CONSTRAINT "component_instances_parent_same_revision" FOREIGN KEY ("revision_id","parent_version_id") REFERENCES "public"."part_versions"("revision_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "component_instances" ADD CONSTRAINT "component_instances_child_same_revision" FOREIGN KEY ("revision_id","child_version_id") REFERENCES "public"."part_versions"("revision_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometries" ADD CONSTRAINT "geometries_brep_artifact_id_artifacts_id_fk" FOREIGN KEY ("brep_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geometries" ADD CONSTRAINT "geometries_mesh_artifact_id_artifacts_id_fk" FOREIGN KEY ("mesh_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interference_findings" ADD CONSTRAINT "interference_findings_analysis_id_revision_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."revision_analyses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interference_findings" ADD CONSTRAINT "interference_findings_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interference_findings" ADD CONSTRAINT "interference_findings_a_version_id_part_versions_id_fk" FOREIGN KEY ("a_version_id") REFERENCES "public"."part_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interference_findings" ADD CONSTRAINT "interference_findings_b_version_id_part_versions_id_fk" FOREIGN KEY ("b_version_id") REFERENCES "public"."part_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interference_findings" ADD CONSTRAINT "interference_findings_result_id_analysis_results_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."analysis_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_comparison_id_comparisons_id_fk" FOREIGN KEY ("comparison_id") REFERENCES "public"."comparisons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "part_versions" ADD CONSTRAINT "part_versions_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "part_versions" ADD CONSTRAINT "part_versions_part_id_parts_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."parts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "part_versions" ADD CONSTRAINT "part_versions_geometry_id_geometries_id_fk" FOREIGN KEY ("geometry_id") REFERENCES "public"."geometries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_first_revision_id_revisions_id_fk" FOREIGN KEY ("first_revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_change_record_id_change_records_id_fk" FOREIGN KEY ("change_record_id") REFERENCES "public"."change_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_head_revision_id_revisions_id_fk" FOREIGN KEY ("head_revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_supersedes" FOREIGN KEY ("supersedes_id") REFERENCES "public"."review_decisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_analyses" ADD CONSTRAINT "revision_analyses_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_analyses" ADD CONSTRAINT "revision_analyses_job_id_analysis_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."analysis_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_source_artifact_id_artifacts_id_fk" FOREIGN KEY ("source_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revisions" ADD CONSTRAINT "revisions_extraction_artifact_id_artifacts_id_fk" FOREIGN KEY ("extraction_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analysis_jobs_queued" ON "analysis_jobs" USING btree ("priority","run_after") WHERE "analysis_jobs"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "analysis_jobs_leases" ON "analysis_jobs" USING btree ("lease_expires_at") WHERE "analysis_jobs"."state" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_jobs_one_active" ON "analysis_jobs" USING btree ("revision_id","kind") WHERE "analysis_jobs"."state" in ('queued', 'running') and "analysis_jobs"."revision_id" is not null;--> statement-breakpoint
CREATE INDEX "change_records_comparison_category" ON "change_records" USING btree ("comparison_id","category");--> statement-breakpoint
CREATE INDEX "change_records_part" ON "change_records" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "component_instances_child" ON "component_instances" USING btree ("child_version_id");--> statement-breakpoint
CREATE INDEX "component_instances_parent" ON "component_instances" USING btree ("parent_version_id");--> statement-breakpoint
CREATE INDEX "interference_findings_revision_state" ON "interference_findings" USING btree ("revision_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_one_base" ON "matches" USING btree ("comparison_id","level","base_ref") WHERE "matches"."status" in ('matched', 'reparented', 'confirmed') and "matches"."base_ref" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "matches_one_head" ON "matches" USING btree ("comparison_id","level","head_ref") WHERE "matches"."status" in ('matched', 'reparented', 'confirmed') and "matches"."head_ref" is not null;--> statement-breakpoint
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("created_at") WHERE "outbox"."published_at" is null;--> statement-breakpoint
CREATE INDEX "part_versions_part" ON "part_versions" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "part_versions_geometry" ON "part_versions" USING btree ("geometry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_decisions_one_successor" ON "review_decisions" USING btree ("supersedes_id") WHERE "review_decisions"."supersedes_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "review_decisions_one_first" ON "review_decisions" USING btree ("change_record_id") WHERE "review_decisions"."supersedes_id" is null;--> statement-breakpoint
CREATE INDEX "review_decisions_change" ON "review_decisions" USING btree ("change_record_id");