CREATE TABLE "revision_activity" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"revision_id" bigint NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "revision_activity" ADD CONSTRAINT "revision_activity_revision_id_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "revision_activity_revision" ON "revision_activity" USING btree ("revision_id","occurred_at");