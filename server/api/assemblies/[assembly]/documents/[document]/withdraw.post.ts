import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import { resolveDocumentRoute } from "../../../../../utils/domain/documents";
import { withdrawDocumentInRoom } from "../../../../../utils/domain/documentWithdraw";
import type { DocumentDto } from "~~/shared/types/api";
import { documentActionSchema } from "~~/shared/utils/schemas/document";

/**
 * The Mesa records in the room that the presenter withdraws a published
 * document (session:moderate or document:manage, assembly in session).
 * Body `{ updatedAt }` (the document's, required). Returns DocumentDto.
 */
export default defineEventHandler(async (event): Promise<DocumentDto> => {
  const ctx = await resolveDocumentRoute(event);
  const body = await readBodyWith(event, documentActionSchema);
  return withdrawDocumentInRoom(ctx, body);
});
