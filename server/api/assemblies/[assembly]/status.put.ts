import { db } from "../../../db";
import { readBodyWith } from "../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { AssemblyDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyStatusBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../utils/domain/actor";
import {
  loadAssemblyDto,
  throwAssemblyMutationError,
} from "../../../utils/domain/assemblies";
import { changeAssemblyStatus } from "../../../utils/domain/assemblyStatus";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/**
 * Moves the assembly along ASSEMBLY_STATUS_TRANSITIONS
 * (changeAssemblyStatus).
 */
export default defineEventHandler(async (event): Promise<AssemblyDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const body = await readBodyWith(event, assemblyStatusBodySchema);

  try {
    await changeAssemblyStatus(actor, assembly, body);
    return await loadAssemblyDto(db, actor, assembly.id);
  } catch (error) {
    throwAssemblyMutationError("assemblies.status", error, event);
  }
});
