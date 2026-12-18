-- SRV-6 (owner's decision of 2026-12-16): the read marks compared each
-- amendment's md5(ops::text || '|' || justification), computed for every
-- public amendment on every request. Postgres now keeps it in a stored
-- generated column, written with the row; the expression is the same, so
-- every amendment_reads.revision already stored still matches. Adding a
-- stored generated column rewrites "amendments" under an ACCESS EXCLUSIVE
-- lock (a few seconds at most for the table's size): apply it outside a
-- session, as every deploy is.
ALTER TABLE "amendments" ADD COLUMN "content_hash" text GENERATED ALWAYS AS (md5(("ops")::text || '|' || "justification")) STORED NOT NULL;
