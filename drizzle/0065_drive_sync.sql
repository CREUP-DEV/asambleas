CREATE TABLE "drive_assemblies" (
	"assembly_id" text PRIMARY KEY NOT NULL,
	"root_folder_id" text NOT NULL,
	"convocation_folder_id" text NOT NULL,
	"documentation_folder_id" text NOT NULL,
	"bound_by_user_id" text,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone,
	"synced_through" timestamp with time zone,
	"last_summary" jsonb,
	"last_attempt_at" timestamp with time zone,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drive_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"assembly_id" text NOT NULL,
	"slot" text NOT NULL,
	"folder_id" text NOT NULL,
	"name" text NOT NULL,
	"parent_folder_id" text NOT NULL,
	"adopted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_folders_slot_unique" UNIQUE("assembly_id","slot")
);
--> statement-breakpoint
ALTER TABLE "drive_assemblies" ADD CONSTRAINT "drive_assemblies_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_assemblies" ADD CONSTRAINT "drive_assemblies_bound_by_user_id_users_id_fk" FOREIGN KEY ("bound_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_folders" ADD CONSTRAINT "drive_folders_assembly_id_assemblies_id_fk" FOREIGN KEY ("assembly_id") REFERENCES "public"."assemblies"("id") ON DELETE cascade ON UPDATE no action;