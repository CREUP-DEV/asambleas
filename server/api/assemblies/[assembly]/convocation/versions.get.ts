import { defineEventHandler } from "h3";
import { db } from "../../../../db";
import type { ConvocationVersionDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { requireCan } from "../../../../utils/domain/actor";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { loadConvocationVersions } from "../../../../utils/domain/convocation";

/**
 * The signed convocatorias the current one replaced (UXS-15), the last
 * replaced first, to those who may replace it (`assembly:manage`).
 */
export default defineEventHandler(
  async (event): Promise<ConvocationVersionDto[]> => {
    const { actor, assembly } = await resolveAssemblyRoute(event);
    requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
    return loadConvocationVersions(db, assembly.id);
  },
);
