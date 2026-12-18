import { defineEventHandler } from "h3";
import type { HeadcountsDto } from "~~/shared/types/api";
import { HEADCOUNTS_FOR_LIVE } from "~~/shared/constants/headcount";
import { headcountsQuerySchema } from "~~/shared/utils/schemas/headcount";
import { readQueryWith } from "../../../../utils/core/http";
import { loadHeadcounts } from "../../../../utils/domain/headcounts";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";

/**
 * The Mesa's headcounts, newest first, and what a new one is checked
 * against. Public to everyone who sees the assembly; the members a new
 * count lists only reach the Mesa, and not with `?for=live` (the live
 * view), which answers everyone as the room.
 */
export default defineEventHandler(async (event): Promise<HeadcountsDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event, {
    viewer: true,
  });
  const query = readQueryWith(event, headcountsQuerySchema);
  return loadHeadcounts(actor, assembly, {
    live: query.for === HEADCOUNTS_FOR_LIVE,
  });
});
