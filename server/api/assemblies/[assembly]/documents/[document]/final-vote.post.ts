import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import {
  recordFinalVote,
  resolveDocumentRoute,
} from "../../../../../utils/domain/documents";
import { controlsProjection } from "../../../../../utils/domain/projectionRequests";
import type { FinalVoteResultDto } from "~~/shared/types/api";
import { finalVoteSchema } from "~~/shared/utils/schemas/document";

/**
 * The final vote on a document (recordFinalVote): the document as it ended
 * up, and whether the vote went on screen (`projected`).
 */
export default defineEventHandler(
  async (event): Promise<FinalVoteResultDto> => {
    const ctx = await resolveDocumentRoute(event);
    const body = await readBodyWith(event, finalVoteSchema);
    return recordFinalVote(ctx, body, {
      controlsProjection: controlsProjection(event, ctx.assembly.id, ctx.actor),
    });
  },
);
