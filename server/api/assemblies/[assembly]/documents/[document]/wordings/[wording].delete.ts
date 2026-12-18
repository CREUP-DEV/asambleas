import { defineEventHandler, getRouterParam } from "h3";
import { loadAmendmentDocumentContext } from "../../../../../../utils/domain/amendments";
import { removePassageWording } from "../../../../../../utils/domain/wordings";
import { assertAssemblyWritable } from "../../../../../../utils/domain/closedAssembly";

/** Removes the Mesa's wording of a passage: the automatic proposal applies again. */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const ctx = await loadAmendmentDocumentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  return removePassageWording(ctx, getRouterParam(event, "wording"));
});
