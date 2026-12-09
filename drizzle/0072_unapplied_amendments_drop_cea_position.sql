ALTER TABLE "control_sheet_amendments" DROP CONSTRAINT "control_sheet_amendments_cea_position_updated_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "unapplied_amendments" jsonb;--> statement-breakpoint
ALTER TABLE "control_sheet_amendments" DROP COLUMN "cea_position";--> statement-breakpoint
ALTER TABLE "control_sheet_amendments" DROP COLUMN "cea_position_updated_at";--> statement-breakpoint
ALTER TABLE "control_sheet_amendments" DROP COLUMN "cea_position_updated_by_user_id";--> statement-breakpoint
DROP TYPE "public"."cea_position";
