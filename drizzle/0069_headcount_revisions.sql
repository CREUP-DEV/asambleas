CREATE TABLE "headcount_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"assembly_id" text NOT NULL,
	"headcount_id" text NOT NULL,
	"in_room" integer NOT NULL,
	"delegated" integer NOT NULL,
	"present" integer NOT NULL,
	"note" text,
	"entries" jsonb NOT NULL,
	"guests" jsonb NOT NULL,
	"corrected_by_user_id" text,
	"impersonation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "headcounts" ADD COLUMN "corrected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "headcounts" ADD COLUMN "corrected_untracked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "headcount_revisions" ADD CONSTRAINT "headcount_revisions_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "headcount_revisions" ADD CONSTRAINT "headcount_revisions_headcount_id_headcounts_id_fk" FOREIGN KEY ("headcount_id") REFERENCES "public"."headcounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "headcount_revisions" ADD CONSTRAINT "headcount_revisions_corrected_by_user_id_users_id_fk" FOREIGN KEY ("corrected_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "headcount_revisions" ADD CONSTRAINT "headcount_revisions_impersonation_id_impersonations_id_fk" FOREIGN KEY ("impersonation_id") REFERENCES "public"."impersonations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_headcount_revisions_headcount" ON "headcount_revisions" USING btree ("headcount_id","created_at");--> statement-breakpoint
-- Counts corrected before their versions were kept: the last correction, from the history, and what they were before it cannot be read.
UPDATE "headcounts" h SET "corrected_at" = e.at, "corrected_untracked" = true FROM (SELECT "entity_id", max("created_at") AS at FROM "events" WHERE "entity_type" = 'headcount' AND "type" = 'headcount_corrected' GROUP BY "entity_id") e WHERE e."entity_id" = h."id" AND h."corrected_at" IS NULL AND NOT EXISTS (SELECT 1 FROM "headcount_revisions" r WHERE r."headcount_id" = h."id");