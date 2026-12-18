import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import { resolveDocumentRoute } from "../../../../../utils/domain/documents";
import { decideLateDocument } from "../../../../../utils/domain/lateDocumentAdmission";
import { controlsProjection } from "../../../../../utils/domain/projectionRequests";
import { assertAssemblyWritable } from "../../../../../utils/domain/closedAssembly";
import type { LateDocumentDecisionDto } from "~~/shared/types/api";
import { lateDocumentDecisionSchema } from "~~/shared/utils/schemas/document";

/**
 * The assembly treats a late document or not (decideLateDocument, owner's
 * decision of 2026-12-16); a vote goes on screen only from the console that
 * controls the projection.
 */
export default defineEventHandler(
  async (event): Promise<LateDocumentDecisionDto> => {
    const ctx = await resolveDocumentRoute(event);
    assertAssemblyWritable(ctx.actor, ctx.assembly);
    const body = await readBodyWith(event, lateDocumentDecisionSchema);
    return decideLateDocument(ctx, body, {
      controlsProjection: controlsProjection(event, ctx.assembly.id, ctx.actor),
    });
  },
);
