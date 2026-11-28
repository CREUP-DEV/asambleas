import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { MeWorkSigningDto } from "~~/shared/types/api";
import { db } from "../../db";
import {
  agreementRecordSignings,
  assemblies,
  documents,
  documentVersions,
  members,
  votes,
} from "../../db/schema";
import { canManageDocuments, type Actor } from "./actor";
import { assemblyRef } from "./review";
import { signedTextVersionId } from "./signedText";
import { canSeeAssembly } from "./visibility";

/**
 * For whoever signs them (user's decision of 2026-11-28): the signed
 * documents whose text is in force and not signed for it yet, a pending
 * task on the home page until they are. An acta for an account that
 * manages documents (it signs for the Secretaría Ejecutiva, which must be
 * in the roster); any other for its main presenter's accounts: a voted one
 * once its final vote approved it with no passage pending conciliation, one
 * nothing votes (a report) once published, so it waits from then on. In
 * every assembly the actor sees, closed ones too: a text is often signed
 * after its assembly ends, and it stays to sign until it is. One whose
 * signature was taken away (voidSigning) waits again, as «Avisos» says.
 */
export async function loadWorkSigning(
  actor: Actor,
): Promise<MeWorkSigningDto[]> {
  const manager = canManageDocuments(actor);
  if (!manager && !actor.memberId) return [];
  const whose = [
    ...(manager ? [eq(documents.kind, "minutes")] : []),
    ...(actor.memberId
      ? [
          and(
            ne(documents.kind, "minutes"),
            eq(documents.proponentMemberId, actor.memberId),
          )!,
        ]
      : []),
  ];
  const rows = await db
    .select({
      id: documents.id,
      slug: documents.slug,
      title: documents.title,
      kind: documents.kind,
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
        eq(documents.signed, true),
        eq(documents.format, "structured"),
        isNull(documents.generated),
        eq(documents.status, "published"),
        or(...whose),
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
      })
      .from(documentVersions)
      .where(
        inArray(
          documentVersions.id,
          candidates.map((row) => row.inForce),
        ),
      ),
    // An acta needs whoever holds the Secretaría Ejecutiva to be signed.
    candidates.some((row) => row.kind === "minutes")
      ? db
          .select({ holderName: members.holderName })
          .from(members)
          .where(and(eq(members.kind, "executive"), eq(members.acronym, "SE")))
      : [],
  ]);
  const signingOf = new Map(signings.map((row) => [row.documentId, row]));
  const resultOf = new Map(finalVotes.map((row) => [row.id, row.result]));
  const pendingOf = new Map(
    versions.map((row) => [row.id, row.pending?.length ?? 0]),
  );
  const secretaryHeld = Boolean(secretary[0]?.holderName?.trim());

  const result: MeWorkSigningDto[] = [];
  for (const row of candidates) {
    if (row.voted && resultOf.get(row.finalVoteId!) !== "approved") continue;
    if ((pendingOf.get(row.inForce) ?? 0) > 0) continue;
    if (row.kind === "minutes" && !secretaryHeld) continue;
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
      // A voted text is signed from its «Consolidado».
      place: row.consolidatedVersionId ? "consolidated" : "document",
    });
  }
  return result;
}
