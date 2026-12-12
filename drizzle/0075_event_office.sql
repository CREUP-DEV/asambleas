-- SEG-6 (user's decision of 2026-12-12): every event only the staff records
-- keeps the office it was done as (payload `as`), as recordEvent writes it
-- since this release, so a later change of an account's role never changes
-- the history. An event recorded before takes the office of its account's
-- role now (an Admin reads as the Secretaría). Mirrors isStaffEvent and
-- officeOfRole in server/utils/domain/eventOffice.ts.
UPDATE "events" AS e
SET "payload" = coalesce(e."payload", '{}'::jsonb) || jsonb_build_object(
  'as',
  CASE r."name"
    WHEN 'Admin' THEN 'secretaria'
    WHEN 'Secretaría' THEN 'secretaria'
    WHEN 'Presidencia' THEN 'presidencia'
    WHEN 'Moderador' THEN 'mesa'
  END
)
FROM "users" AS u
JOIN "roles" AS r ON r."id" = u."role_id"
WHERE u."id" = e."actor_user_id"
  AND r."name" IN ('Admin', 'Secretaría', 'Presidencia', 'Moderador')
  AND NOT (coalesce(e."payload", '{}'::jsonb) ? 'as')
  AND (
    e."type" IN (
    'amendment_validated',
    'amendment_published',
    'amendment_correction_requested',
    'amendment_validation_undone',
    'amendment_reclassified',
    'amendment_authors_changed',
    'amendment_admitted',
    'amendment_inadmissible',
    'amendment_late_cleared',
    'amendment_vote_without_effect',
    'vote_recorded',
    'vote_voided',
    'vote_unanimity_changed',
    'decision_recorded',
    'document_published',
    'document_status_changed',
    'document_correction_requested',
    'document_form_correction_rejected',
    'document_voted',
    'document_positions_published',
    'document_positions_unpublished',
    'document_positions_debate_started'
    )
    OR (e."type" = 'amendment_withdrawn' AND e."payload"->>'by' = 'moderator')
    OR (e."type" = 'amendment_lapsed'
      AND coalesce(e."payload"->>'reason', '') <> 'sources_transacted')
    OR (e."type" = 'amendment_reopened'
      AND coalesce(e."payload"->>'reason', '') NOT IN ('position_changed', 'source_reopened'))
    OR (e."type" IN ('amendment_approved', 'amendment_rejected')
      AND coalesce(e."payload"->>'method', '') <> 'proponent')
    OR (e."type" = 'document_form_corrected'
      AND (e."payload"->'validated' = 'true'::jsonb
        OR e."payload"->>'madeAs' IN ('secretaria', 'mesa')))
    OR (e."type" = 'passage_conciliated'
      AND e."payload"->>'madeAs' IN ('secretaria', 'mesa'))
  );
