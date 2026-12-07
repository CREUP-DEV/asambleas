import { defineEventHandler, getRouterParam } from "h3";
import type { HeadcountHistoryDto } from "~~/shared/types/api";
import { loadHeadcountHistory } from "../../../../../utils/domain/headcounts";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";
import { validateCuid } from "../../../../../utils/validation";

/**
 * Every version of a headcount, with who corrected it and when
 * (document:manage or session:moderate, the readers of «Asistencia»).
 */
export default defineEventHandler(
  async (event): Promise<HeadcountHistoryDto> => {
    const { actor, assembly } = await resolveAssemblyRoute(event, {
      viewer: true,
    });
    const headcountId = validateCuid(
      getRouterParam(event, "headcount"),
      "Recuento",
    );
    return loadHeadcountHistory(actor, assembly, headcountId);
  },
);
