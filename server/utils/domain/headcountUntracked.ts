import { sql } from "drizzle-orm";
import { events } from "../../db/schema";

/**
 * A `headcount_corrected` event that a release keeping no versions recorded:
 * its payload has no `revisionId` key. This release always writes the key,
 * null when the correction changed nothing, and `payload -> 'revisionId'`
 * gives the jsonb `null` for a key present with a null value, which is not
 * SQL NULL; `payload` is never null (`notNull`, default `{}`). Only for a
 * query that reads `events` unaliased (loadHeadcountHistory).
 */
export const correctionWithoutVersions = sql`(${events.payload} -> 'revisionId') is null`;
