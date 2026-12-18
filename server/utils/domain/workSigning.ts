import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { MeWorkSigningDto } from "~~/shared/types/api";
import { awaitsFinalText } from "~~/shared/utils/content/pendingPassages";
import { db } from "../../db";
import {
  agreementRecordSignings,
  assemblies,
  documents,
  documentVersions,
  members,
  votes,
} from "../../db/schema";
import type { Actor } from "./actor";
import { assemblyRef } from "./workRefs";
import { signedTextVersionId } from "./signedText";
import { signedByMember } from "./signerScope";
import { canSeeAssembly } from "./visibility";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";

/**
 * For whoever signs them (user's decision of 2026-11-28): the signed
 * documents whose text is in force and not signed for it yet, a pending
 * task on the home page until they are (signedByMember). An acta for the
 * Secretaría Ejecutiva's accounts (whose holder the roster must name; an
 * account that only manages documents may sign it but is not asked to);
 * any other for its main presenter's accounts: a voted one
 * once its final vote approved it with no passage pending conciliation, one
 * nothing votes (a report) once published, so it waits from then on. In
 * every assembly the actor sees, closed ones too: a text is often signed
 * after its assembly ends, and it stays to sign until it is. One whose
 * signature was taken away (voidSigning) waits again, as «Avisos» says.
 * The acta de acuerdos too, for the Secretaría Ejecutiva's accounts (user's
 * decision of 2026-12-06), once what preparing it asks holds (signableRecord
 * in agreementsSigning.ts): approved by its final vote and frozen (its
 * consolidated version replaces another); it is signed on its own page
 * («agreements») and never needs the roster's holder.
 */
export async function loadWorkSigning(
  actor: Actor,
): Promise<MeWorkSigningDto[]> {
  if (!actor.memberId) return [];
  const rows = await db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      kind: documents.kind,
      generated: documents.generated,
      voted: documents.voted,
      finalVoteId: documents.finalVoteId,
      consolidatedVersionId: documents.consolidatedVersionId,
      baseVersionId: documents.baseVersionId,
      assembly: assemblies,
    })
    .from(documents)
    .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
    .where(
      and(
        signedByMember(actor.memberId),
        or(
          and(eq(documents.signed, true), isNull(documents.generated)),
          eq(documents.generated, AGREEMENTS_RECORD),
        ),
        eq(documents.format, "structured"),
        eq(documents.status, "published"),
      ),
    )
    .orderBy(documents.createdAt, documents.id);
  const candidates = rows
    .filter((row) => canSeeAssembly(actor, row.assembly))
    .map((row) => ({ ...row, inForce: signedTextVersionId(row) }))
    .filter(
      (row): row is typeof row & { inForce: string } =>
        row.inForce !== null && (!row.voted || row.finalVoteId !== null),
    );
  if (candidates.length === 0) return [];

  const ids = candidates.map((row) => row.id);
  const voteIds = candidates
    .map((row) => row.finalVoteId)
    .filter((id): id is string => id !== null);
  const [signings, finalVotes, versions, secretary] = await Promise.all([
    db
      .select({
        documentId: agreementRecordSignings.documentId,
        signedFileUrl: agreementRecordSignings.signedFileUrl,
        signedAt: agreementRecordSignings.signedAt,
        signedVersionId: agreementRecordSignings.signedVersionId,
      })
      .from(agreementRecordSignings)
      .where(inArray(agreementRecordSignings.documentId, ids)),
    voteIds.length > 0
      ? db
          .select({ id: votes.id, result: votes.result })
          .from(votes)
          .where(inArray(votes.id, voteIds))
      : [],
    db
      .select({
        id: documentVersions.id,
        pending: documentVersions.pendingPassages,
        unapplied: documentVersions.unappliedAmendments,
        replaces: documentVersions.replacesVersionId,
      })
      .from(documentVersions)
      .where(
        inArray(
          documentVersions.id,
          candidates.map((row) => row.inForce),
        ),
      ),
    // An acta needs whoever holds the Secretaría Ejecutiva to be signed.
    candidates.some(
      (row) => row.kind === "minutes" && row.generated !== AGREEMENTS_RECORD,
    )
      ? db
          .select({ holderName: members.holderName })
          .from(members)
          .where(and(eq(members.kind, "executive"), eq(members.acronym, "SE")))
      : [],
  ]);
  const signingOf = new Map(signings.map((row) => [row.documentId, row]));
  const resultOf = new Map(finalVotes.map((row) => [row.id, row.result]));
  const versionOf = new Map(versions.map((row) => [row.id, row]));
  const secretaryHeld = Boolean(secretary[0]?.holderName?.trim());

  const result: MeWorkSigningDto[] = [];
  for (const row of candidates) {
    const record = row.generated === AGREEMENTS_RECORD;
    const version = versionOf.get(row.inForce);
    if (row.voted && resultOf.get(row.finalVoteId!) !== "approved") continue;
    if (
      awaitsFinalText({
        pendingPassages: version?.pending,
        unappliedAmendments: version?.unapplied,
      })
    ) {
      continue;
    }
    if (record) {
      // Frozen: its last agreement written, as signableRecord asks.
      if (!row.consolidatedVersionId || !version?.replaces) continue;
    } else if (row.kind === "minutes" && !secretaryHeld) continue;
    const signing = signingOf.get(row.id);
    if (
      signing?.signedFileUrl &&
      signing.signedAt &&
      signing.signedVersionId === row.inForce
    ) {
      continue;
    }
    result.push({
      assembly: assemblyRef(row.assembly),
      document: { id: row.id, slug: row.slug, title: row.title },
      // The acta de acuerdos on its own page; a voted text from its
      // «Consolidado».
      place: record
        ? "agreements"
        : row.consolidatedVersionId
          ? "consolidated"
          : "document",
    });
  }
  return result;
}
