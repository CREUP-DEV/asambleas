CREATE TABLE "drive_written_roots" (
	"assembly_id" text NOT NULL,
	"root_folder_id" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_written_roots_assembly_id_root_folder_id_pk" PRIMARY KEY("assembly_id","root_folder_id")
);
--> statement-breakpoint
ALTER TABLE "drive_written_roots" ADD CONSTRAINT "drive_written_roots_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- A binding a sync ran (or failed) for may hold the copy's files: its folder was written to.
INSERT INTO "drive_written_roots" ("assembly_id", "root_folder_id") SELECT "assembly_id", "root_folder_id" FROM "drive_assemblies" WHERE "last_attempt_at" IS NOT NULL ON CONFLICT DO NOTHING;