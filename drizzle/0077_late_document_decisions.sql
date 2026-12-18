-- The assembly's decision on treating a late document (owner's decision of
-- 2026-12-16): a decisions row of kind admit_late_document («Tratarlo») or
-- inadmission_document («No tratarlo»), whose subject_ids name the document.
-- Adding enum values takes no table rewrite nor long lock; the previous
-- release passes these rows through as any decision of a kind it does not
-- name (they only ever name a public document).
ALTER TYPE "public"."decision_kind" ADD VALUE 'admit_late_document';--> statement-breakpoint
ALTER TYPE "public"."decision_kind" ADD VALUE 'inadmission_document';