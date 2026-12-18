import { defineEventHandler, getRouterParam } from "h3";
import type { AmendmentDto } from "~~/shared/types/api";
import {
  cancelTransactionalRevision,
  loadAmendmentContext,
} from "../../../../../../../../../utils/domain/amendments";
import { validateCuid } from "../../../../../../../../../utils/validation";
import { assertAssemblyWritable } from "../../../../../../../../../utils/domain/closedAssembly";

/** Withdraws an inclusion still open: the transactional stays as it is. */
export default defineEventHandler(async (event): Promise<AmendmentDto> => {
  const ctx = await loadAmendmentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const revisionId = validateCuid(getRouterParam(event, "revision"));
  return cancelTransactionalRevision(ctx, revisionId);
});
