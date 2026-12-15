CREATE TABLE "algorithm_versions" (
	"name" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "revision_analyses" ADD COLUMN "pairs" jsonb DEFAULT '[]'::jsonb NOT NULL;