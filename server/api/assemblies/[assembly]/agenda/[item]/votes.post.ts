import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler, getRouterParam } from "h3";
import type { ItemVoteResultDto } from "~~/shared/types/api";
import { itemVoteBodySchema } from "~~/shared/utils/schemas/vote";
import {
  recordItemVote,
  requireItemVoteRecorder,
  resolveVotableItem,
} from "../../../../../utils/domain/itemVotes";
import { controlsProjection } from "../../../../../utils/domain/projectionRequests";
import { throwMutationError } from "../../../../../utils/errors";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";

/**
 * Records a vote on the agenda item itself (session:moderate or
 * control_sheet:edit). recordItemVote says what is refused and when it goes
 * on screen.
 */
export default defineEventHandler(async (event): Promise<ItemVoteResultDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  // Before the item: whoever may not vote learns nothing of it.
  requireItemVoteRecorder(actor);
  const item = await resolveVotableItem(
    actor,
    assembly,
    getRouterParam(event, "item"),
  );
  const body = await readBodyWith(event, itemVoteBodySchema);
  try {
    return await recordItemVote(actor, assembly, item, body, {
      controlsProjection: controlsProjection(event, assembly.id, actor),
    });
  } catch (error) {
    throwMutationError("itemVotes.record", error, event);
  }
});
