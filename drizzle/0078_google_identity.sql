CREATE TABLE "identity_conflicts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"google_sub" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sessions_valid_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "identity_conflicts" ADD CONSTRAINT "identity_conflicts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "identity_conflicts_user_sub_unique" ON "identity_conflicts" USING btree ("user_id","google_sub");--> statement-breakpoint
CREATE INDEX "idx_identity_conflicts_google_sub" ON "identity_conflicts" USING btree ("google_sub");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_google_user_unique" ON "accounts" USING btree ("user_id") WHERE "accounts"."provider_id" = 'google';