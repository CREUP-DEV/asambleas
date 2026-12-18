import { readBodyWith } from "../../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import type { AgendaItemDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { agendaItemBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../../utils/domain/actor";
import { createAgendaItem } from "../../../../utils/domain/agendaItems";
import { throwAssemblyMutationError } from "../../../../utils/domain/assemblies";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../../utils/domain/closedAssembly";

/**
 * Adds an item at the end of its parent (or of the root items), as
 * createAgendaItem says: a root item on a final agenda needs `confirmFinal`
 * (409 `agenda_final` without it).
 */
export default defineEventHandler(async (event): Promise<AgendaItemDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const body = await readBodyWith(event, agendaItemBodySchema);

  try {
    const item = await createAgendaItem(actor, assembly, body);
    setResponseStatus(event, 201);
    return item;
  } catch (error) {
    throwAssemblyMutationError("agenda.create", error, event);
  }
});
