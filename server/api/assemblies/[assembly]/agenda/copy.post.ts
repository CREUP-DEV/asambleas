import { readBodyWith } from "../../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import type { AgendaDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { agendaCopyBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../../utils/domain/actor";
import { copyAgenda } from "../../../../utils/domain/agendaCopy";
import { throwAssemblyMutationError } from "../../../../utils/domain/assemblies";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";

/**
 * Copies the agenda of another assembly into this one while it has no items
 * (UXS-16): the items written by hand, with their nesting and order, never
 * documents, amendments, votes or results (copyAgenda). 409
 * `agenda_not_empty` once it has items, `assembly_closed` once closed and
 * `agenda_final` on a final agenda without `confirmFinal`; 422
 * `agenda_copy_source_empty` when the source has nothing to copy. Returns
 * 201 with the whole agenda, as GET does.
 */
export default defineEventHandler(async (event): Promise<AgendaDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  const body = await readBodyWith(event, agendaCopyBodySchema);
  try {
    const agenda = await copyAgenda(actor, assembly, body);
    setResponseStatus(event, 201);
    return agenda;
  } catch (error) {
    throwAssemblyMutationError("agenda.copy", error, event);
  }
});
