import { and, asc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import type { Tx } from "../../db/types";
import { amendments, events, members } from "../../db/schema";
import {
  amendmentCodePrefix,
  amendmentCodeSeq,
  formatAmendmentCode,
} from "../../../shared/utils/amendmentCode";
import { nextTransactionalCode, readMeta } from "./amendmentRules";

/**
 * Reference numbers and codes of amendments (part of amendments.ts,
 * MAN-11), given under the document's numbering lock.
 */

// Submission and withdrawal ----------------------------------------------------

/**
 * The events of a document's amendments, also of those deleted since (their
 * `amendment_deleted` carries the document): events store no document.
 */
function amendmentEventOfDocument(documentId: string) {
  return or(
    inArray(
      events.entityId,
      sql`(select ${amendments.id} from ${amendments} where ${amendments.documentId} = ${documentId})`,
    ),
    sql`${events.payload}->>'documentId' = ${documentId}`,
  )!;
}

/**
 * The next number of an amendment in the document: one past the highest
 * ever given, also to an amendment deleted since (a draft sent back for
 * correction may be deleted; its presentation recorded its number).
 */
async function nextNumber(tx: Tx, documentId: string): Promise<number> {
  const [row] = await tx
    .select({ value: sql<number>`coalesce(max(${amendments.number}), 0)` })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        ne(amendments.kind, "transactional"),
      ),
    );
  const [given] = await tx
    .select({
      value: sql<number>`coalesce(max(case when ${events.payload}->>'number' ~ '^[0-9]+$' then (${events.payload}->>'number')::integer end), 0)`,
    })
    .from(events)
    .where(
      and(
        eq(events.entityType, "amendment"),
        amendmentEventOfDocument(documentId),
        eq(events.type, "amendment_submitted"),
      ),
    );
  return Math.max(Number(row?.value ?? 0), Number(given?.value ?? 0)) + 1;
}

/** A code an amendment of the document holds or held, and when. */
interface TakenCode {
  amendmentId: string;
  code: string;
  /** When it was recorded; null for the code the row holds now. */
  at: Date | null;
}

/**
 * Every code the amendments of a document hold or ever held: the ones on
 * their rows, the ones their presentation recorded, the ones a correction of
 * the main author gave up (`previousCode`) and those of deleted drafts. A
 * code once given is never handed to another amendment.
 */
async function takenAmendmentCodes(
  tx: Tx,
  documentId: string,
): Promise<TakenCode[]> {
  const rows = await tx
    .select({ id: amendments.id, code: amendments.code })
    .from(amendments)
    .where(
      and(eq(amendments.documentId, documentId), isNotNull(amendments.code)),
    );
  const recorded = await tx
    .select({
      amendmentId: events.entityId,
      payload: events.payload,
      createdAt: events.createdAt,
    })
    .from(events)
    .where(
      and(
        eq(events.entityType, "amendment"),
        amendmentEventOfDocument(documentId),
        inArray(events.type, [
          "amendment_submitted",
          "amendment_authors_changed",
          "amendment_deleted",
        ]),
      ),
    );
  const taken: TakenCode[] = rows.map((row) => ({
    amendmentId: row.id,
    code: row.code!,
    at: null,
  }));
  for (const event of recorded) {
    const payload = (event.payload ?? {}) as {
      code?: unknown;
      previousCode?: unknown;
    };
    for (const code of [payload.code, payload.previousCode]) {
      if (typeof code === "string" && code) {
        taken.push({
          amendmentId: event.amendmentId,
          code,
          at: event.createdAt,
        });
      }
    }
  }
  return taken;
}

/**
 * Serializes the numbering of a document's amendments: publishing takes no
 * lock of the document (it is allowed after the final vote too).
 */
export async function lockNumbering(tx: Tx, documentId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`amendment_numbering:${documentId}`}))`,
  );
}

/**
 * The next number of a code sequence of the document ("UGR4", "CEA2"): one
 * per prefix (amendmentCodePrefix), whoever holds it now. The offices of the
 * CEA share "CEA"; a member whose prefix changed starts its own at 1, and
 * its earlier codes keep theirs taken. Every code ever given in the document
 * counts (takenAmendmentCodes), so a number never goes to two amendments.
 * Only the amendment that held a code of this sequence before
 * (`returningAmendmentId`) gets its latest one back, when a correction
 * returns it to that sequence.
 */
export async function nextMemberSeq(
  tx: Tx,
  documentId: string,
  sequence: { prefix: string; returningAmendmentId?: string },
): Promise<number> {
  const taken = await takenAmendmentCodes(tx, documentId);
  const own = taken
    .filter(
      (entry) =>
        entry.amendmentId === sequence.returningAmendmentId &&
        entry.at !== null &&
        amendmentCodeSeq(entry.code, sequence.prefix) !== null,
    )
    .sort((a, b) => b.at!.getTime() - a.at!.getTime())[0];
  if (own) return amendmentCodeSeq(own.code, sequence.prefix)!;
  const codes = new Set(taken.map((entry) => entry.code));
  let max = 0;
  for (const code of codes) {
    max = Math.max(max, amendmentCodeSeq(code, sequence.prefix) ?? 0);
  }
  // An acronym that ends where another begins ("UC" and "UC3") could meet
  // one of the other's codes: skip it.
  let seq = max + 1;
  while (codes.has(formatAmendmentCode(sequence.prefix, seq))) seq += 1;
  return seq;
}

/**
 * The prefix of the codes a member presents (amendmentCodePrefix), or null
 * for a member that is not there.
 */
export async function codePrefixOf(
  tx: Tx,
  memberId: string | null,
): Promise<string | null> {
  if (!memberId) return null;
  const [member] = await tx
    .select({
      acronym: members.acronym,
      kind: members.kind,
      universityAcronym: members.universityAcronym,
    })
    .from(members)
    .where(eq(members.id, memberId));
  return member ? amendmentCodePrefix(member) : null;
}

/**
 * Numbers amendments when they are presented: its number in the document
 * and its code ("UGR3", "CEA2", or "T1" for a transactional), in the order
 * they were presented. A number once given stays taken, whatever happens to
 * the amendment. What one already has stays (presented again after a
 * correction); publishing calls it too, for amendments presented before this
 * rule, when they were numbered on publication. Returns the code of each.
 */
export async function numberAmendments(
  tx: Tx,
  documentId: string,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  const codes = new Map<string, string | null>();
  if (ids.length === 0) return codes;
  await lockNumbering(tx, documentId);
  const rows = await tx
    .select({
      id: amendments.id,
      kind: amendments.kind,
      number: amendments.number,
      memberSeq: amendments.memberSeq,
      code: amendments.code,
      meta: amendments.meta,
    })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, documentId),
        inArray(amendments.id, [...ids]),
      ),
    )
    .orderBy(
      asc(amendments.submittedAt),
      asc(amendments.createdAt),
      asc(amendments.id),
    );
  for (const row of rows) {
    if (row.kind === "transactional") {
      let code = row.code;
      if (code === null) {
        const taken = await takenAmendmentCodes(tx, documentId);
        code = nextTransactionalCode(taken.map((entry) => entry.code));
        await tx
          .update(amendments)
          .set({ code })
          .where(eq(amendments.id, row.id));
      }
      codes.set(row.id, code);
      continue;
    }
    const prefix = await codePrefixOf(
      tx,
      readMeta(row).presentingMemberId ?? null,
    );
    const number = row.number ?? (await nextNumber(tx, documentId));
    let memberSeq = row.memberSeq;
    let code = row.code;
    if (prefix && (code === null || memberSeq === null)) {
      memberSeq = await nextMemberSeq(tx, documentId, {
        prefix,
        returningAmendmentId: row.id,
      });
      code = formatAmendmentCode(prefix, memberSeq);
    }
    if (
      number !== row.number ||
      memberSeq !== row.memberSeq ||
      code !== row.code
    ) {
      await tx
        .update(amendments)
        .set({ number, memberSeq, code })
        .where(eq(amendments.id, row.id));
    }
    codes.set(row.id, code);
  }
  return codes;
}
