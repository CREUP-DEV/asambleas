import { eq } from "drizzle-orm";
import { fail } from "../core/http";
import { db } from "../../db";
import { documents } from "../../db/schema";
import { assertOptimisticLock } from "../optimisticLock";
import type { DocumentDto } from "~~/shared/types/api";
import {
  roomWithdrawalRefusal,
  type RoomWithdrawalRefusal,
} from "~~/shared/utils/roomWithdrawal";
import { canManageDocuments, canModerate } from "./actor";
import {
  assertStatusChange,
  loadDocumentDto,
  lockDocument,
  shareLockAssembly,
  type DocumentRouteContext,
} from "./documents";
import { recordEvent } from "./events";

/**
 * The Mesa records in the room that a document's presenter withdraws it
 * (POST .../documents/[document]/withdraw). Until now only whoever manages
 * documents withdrew one (PUT with `status: "withdrawn"`), and the Mesa,
 * which holds `session:moderate` but not `document:manage`, could not note
 * what was said in the room. It is the same status change, recorded the
 * same way (`document_status_changed`, `{ from, to: "withdrawn" }`, with
 * `by: "moderator"`; the office goes in `as`, SEG-6), so every reader of
 * that event (the agenda's «Retirado» mark that keeps its number, DOC-6;
 * the presenters' «Avisos»; the history) reads it unchanged. The authors of
 * its amendments are told too (loadWorkNews, `amended`).
 *
 * Narrower than the PUT, since the Mesa acts only in the room
 * (roomWithdrawalRefusal): the assembly in session, the document published
 * (what the room debates) and not voted. Nothing else changes: its
 * amendments keep their status, as with the PUT. The Mesa has no undo: the
 * Secretaría restores it by publishing it again (same reference), as with
 * any withdrawn text.
 */

/** What a refused withdrawal answers (409, no reason: a rule of the state). */
export const ROOM_WITHDRAWAL_MESSAGES: Record<RoomWithdrawalRefusal, string> = {
  not_in_session:
    "La Mesa solo registra la retirada de un documento durante la sesión",
  not_published: "Solo se puede retirar en la sala un documento publicado",
  voted:
    "El documento ya se ha votado: anula la votación final antes de cambiar su estado",
};

/** Same words as the rest of the document's writes. */
const STALE_DOCUMENT_MESSAGE = "El documento ha cambiado. Recarga la página";

export async function withdrawDocumentInRoom(
  ctx: DocumentRouteContext,
  body: { updatedAt?: string },
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  if (!canModerate(actor) && !canManageDocuments(actor)) {
    fail(403, "No tienes permiso para registrar la retirada del documento");
  }

  await db.transaction(async (tx) => {
    // The status read under the assembly's share lock holds until the end
    // (shareLockAssembly), so a session closing at that instant is seen.
    const locked = await shareLockAssembly(tx, assembly.id);
    const current = await lockDocument(tx, ctx.document.id);
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
    );
    const refusal = roomWithdrawalRefusal(
      {
        status: current.status,
        publishedAt: current.publishedAt,
        finalVoted: current.finalVoteId !== null,
      },
      locked?.status ?? null,
    );
    if (refusal) fail(409, ROOM_WITHDRAWAL_MESSAGES[refusal]);
    assertStatusChange(current, "withdrawn");

    await tx
      .update(documents)
      .set({ status: "withdrawn" })
      .where(eq(documents.id, current.id));
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_status_changed",
      payload: { from: current.status, to: "withdrawn", by: "moderator" },
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}
