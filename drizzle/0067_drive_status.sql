ALTER TABLE "drive_assemblies" ADD COLUMN "root_folder_name" text;--> statement-breakpoint
ALTER TABLE "drive_assemblies" ADD COLUMN "failing_since" timestamp with time zone;--> statement-breakpoint
-- A copy already failing counts from its last attempt: the first is not known.
UPDATE "drive_assemblies" SET "failing_since" = "last_attempt_at" WHERE "failures" > 0;