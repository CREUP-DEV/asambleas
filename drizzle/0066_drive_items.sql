CREATE TABLE "drive_items" (
	"assembly_id" text NOT NULL,
	"file_id" text NOT NULL,
	"slot" text NOT NULL,
	"touched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_items_assembly_id_file_id_pk" PRIMARY KEY("assembly_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "drive_items" ADD CONSTRAINT "drive_items_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE cascade ON UPDATE no action;