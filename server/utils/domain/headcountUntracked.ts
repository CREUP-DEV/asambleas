import { sql } from "drizzle-orm";
import { db } from "../../db";
import { events, headcountRevisions, headcounts } from "../../db/schema";
import { logInfo } from "../core/logger";

/**
 * A `headcount_corrected` event that a release keeping no versions recorded:
 * its payload has no `revisionId` key. This release always writes the key,
 * null when the correction changed nothing, and `payload -> 'revisionId'`
 * gives the jsonb `null` for a key present with a null value, which is not
 * SQL NULL; `payload` is never null (`notNull`, default `{}`). Only for a
 * query that reads `events` unaliased (loadHeadcountHistory,
 * backfillUntrackedCorrections).
 */
export const correctionWithoutVersions = sql`(${events.payload} -> 'revisionId') is null`;

/**
 * Once per boot (server/plugins/headcount-corrections.ts), what migration
 * 0069 did for the counts corrected before it, for those the previous
 * release corrected since: while a deploy applies the migrations with the
 * old container still serving, or after `scripts/rollback.sh --force`.
 * That release writes neither `corrected_at` nor `corrected_untracked`, so
 * without this the Mesa's panel would show no «Corregido · Ver cambios»
 * for the count and its history could not be opened. A count with no kept
 * version and such an event gets `corrected_at` from its latest one and
 * `corrected_untracked`; one 0069 or an earlier boot already marked moves
 * to a newer one, as `corrected_at` means for an untracked count (its last
 * recorded correction, changed or not). A count with a kept version stays
 * as it is: its `corrected_at` is when the latest kept version began, as
 * its history reads it, and that release's correction after it still
 * reads as part of the version in force (the open gap in
 * loadHeadcountHistory). `updated_at`, the corrections' optimistic lock, is
 * left alone, as 0069 left it, so no correction form open then is refused.
 * Running it again changes nothing. Returns how many counts it marked.
 */
export async function backfillUntrackedCorrections(): Promise<number> {
  const result = await db.execute(sql`
    update ${headcounts} as h
    set corrected_at = e.at, corrected_untracked = true
    from (
      select entity_id, max(created_at) as at
      from ${events}
      where entity_type = 'headcount'
        and type = 'headcount_corrected'
        and ${correctionWithoutVersions}
      group by entity_id
    ) as e
    where e.entity_id = h.id
      and (h.corrected_at is null or h.corrected_at < e.at)
      and not exists (
        select 1 from ${headcountRevisions} as r where r.headcount_id = h.id
      )
  `);
  const marked = result.rowCount ?? 0;
  if (marked > 0) logInfo("headcounts.untracked_backfill", { counts: marked });
  return marked;
}
