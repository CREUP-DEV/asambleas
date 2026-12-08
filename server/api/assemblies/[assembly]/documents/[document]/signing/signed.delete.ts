import { defineEventHandler } from "h3";
import type { DocumentDto } from "~~/shared/types/api";
import { signedRemoveQuerySchema } from "~~/shared/utils/schemas/agreementsRecord";
import { readQueryWith } from "../../../../../../utils/core/http";
import { resolveDocumentRoute } from "../../../../../../utils/domain/documents";
import { removeSignedDocument } from "../../../../../../utils/domain/documentSigning";
import { throwMutationError } from "../../../../../../utils/errors";

/**
 * Takes a document's signed PDF away: the generated one stands again.
 * `?updatedAt=` is the signing the page read: 409 `stale_write` when it
 * was signed or prepared since. A page of the previous release sends none,
 * and for one release still removes unchecked.
 */
export default defineEventHandler(async (event): Promise<DocumentDto> => {
  const ctx = await resolveDocumentRoute(event);
  const { updatedAt } = readQueryWith(event, signedRemoveQuerySchema);
  try {
    return await removeSignedDocument(ctx, updatedAt);
  } catch (error) {
    throwMutationError("documentSigning.remove", error, event);
  }
});
