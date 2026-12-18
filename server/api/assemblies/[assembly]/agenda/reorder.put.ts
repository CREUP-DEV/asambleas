import { readBodyWith } from "../../../../utils/core/http";
import { defineEventHandler } from "h3";
import type { AgendaDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { agendaReorderBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../../utils/domain/actor";
import { reorderAgenda } from "../../../../utils/domain/agendaItems";
import { throwAssemblyMutationError } from "../../../../utils/domain/assemblies";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../../utils/domain/closedAssembly";

/**
 * Sets parent and order of the listed items (reorderAgenda); the rest keep
 * theirs. Returns the whole agenda, as GET does.
 */
export default defineEventHandler(async (event): Promise<AgendaDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const body = await readBodyWith(event, agendaReorderBodySchema);

  try {
    return await reorderAgenda(actor, assembly, body);
  } catch (error) {
    throwAssemblyMutationError("agenda.reorder", error, event);
  }
});
