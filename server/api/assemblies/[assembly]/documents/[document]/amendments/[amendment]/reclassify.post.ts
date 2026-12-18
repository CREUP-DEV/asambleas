import { readBodyWith } from "../../../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { AmendmentDto } from "~~/shared/types/api";
import { reclassifyBodySchema } from "~~/shared/utils/schemas/amendment";
import {
  loadAmendmentContext,
  reclassifyAmendment,
} from "../../../../../../../utils/domain/amendments";
import { assertAssemblyWritable } from "../../../../../../../utils/domain/closedAssembly";

/**
 * The Secretaría moves a presented, undecided amendment between "de forma"
 * and the content kind. Requires the `updatedAt` the client last saw.
 */
export default defineEventHandler(async (event): Promise<AmendmentDto> => {
  const ctx = await loadAmendmentContext(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const body = await readBodyWith(event, reclassifyBodySchema, { empty: {} });
  return reclassifyAmendment(ctx, body);
});
