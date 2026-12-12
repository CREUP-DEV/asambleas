import { createError, defineEventHandler, getQuery } from "h3";
import type {
  DocumentAmendmentsDto,
  PartialDocumentAmendmentsDto,
} from "~~/shared/types/api";
import { parseAmendmentIdsQuery } from "~~/shared/utils/partialAmendments";
import {
  listDocumentAmendments,
  listDocumentAmendmentsByIds,
  loadAmendmentDocumentContext,
} from "../../../../../../utils/domain/amendments";
import { requireViewer } from "../../../../../../utils/domain/roomView";
import { markJsonEtag } from "../../../../../../utils/core/jsonEtag";

/**
 * Amendments the actor can see, with their relations. With `?ids=a,b` (at
 * most PARTIAL_AMENDMENTS_MAX), only those and the ones whose DTO reads
 * them, plus the ids no longer there (PartialDocumentAmendmentsDto). With
 * a weak ETag: an unchanged answer is a 304 (markJsonEtag, REC-12).
 */
export default defineEventHandler(
  async (
    event,
  ): Promise<DocumentAmendmentsDto | PartialDocumentAmendmentsDto> => {
    // First: with `?view=room` the context loads as the room viewer.
    await requireViewer(event);
    const ctx = await loadAmendmentDocumentContext(event);
    const ids = parseAmendmentIdsQuery(getQuery(event).ids);
    if (ids === null) {
      throw createError({ statusCode: 400, message: "Parámetros no válidos" });
    }
    // An unchanged answer goes back as a 304 (REC-12).
    markJsonEtag(event);
    return ids
      ? listDocumentAmendmentsByIds(ctx, ids)
      : listDocumentAmendments(ctx);
  },
);
