import { defineEventHandler, getRouterParam } from "h3";
import {
  deleteAmendmentRelation,
  loadAmendmentDocumentContext,
} from "../../../../../../../utils/domain/amendments";
import { assertAssemblyWritable } from "../../../../../../../utils/domain/closedAssembly";

/** Removes a relation between two amendments of the document. */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const ctx = await loadAmendmentDocumentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  return deleteAmendmentRelation(ctx, getRouterParam(event, "relation"));
});
