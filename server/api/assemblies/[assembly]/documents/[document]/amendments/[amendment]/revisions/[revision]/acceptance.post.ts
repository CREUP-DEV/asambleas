import { readBodyWith } from "../../../../../../../../../utils/core/http";
import { defineEventHandler, getRouterParam } from "h3";
import type { AmendmentDto } from "~~/shared/types/api";
import { acceptanceBodySchema } from "~~/shared/utils/schemas/amendment";
import {
  answerTransactionalRevision,
  loadAmendmentContext,
} from "../../../../../../../../../utils/domain/amendments";
import { validateCuid } from "../../../../../../../../../utils/validation";
import { assertAssemblyWritable } from "../../../../../../../../../utils/domain/closedAssembly";

/** A party answers an inclusion, or the Mesa records its answer. */
export default defineEventHandler(async (event): Promise<AmendmentDto> => {
  const ctx = await loadAmendmentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const revisionId = validateCuid(getRouterParam(event, "revision"));
  const body = await readBodyWith(event, acceptanceBodySchema, { empty: {} });
  return answerTransactionalRevision(ctx, revisionId, body);
});
