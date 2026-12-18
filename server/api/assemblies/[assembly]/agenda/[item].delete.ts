import { readQueryWith } from "../../../../utils/core/http";
import { defineEventHandler, getRouterParam } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { agendaItemDeleteQuerySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../../utils/domain/actor";
import {
  deleteAgendaItem,
  removeDeletedAgendaFiles,
} from "../../../../utils/domain/agendaItems";
import { throwAssemblyMutationError } from "../../../../utils/domain/assemblies";
import type { DeletedDocumentFiles } from "../../../../utils/domain/documents";
import { resolveAgendaItem } from "../../../../utils/domain/resolvers";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../../utils/domain/closedAssembly";

/**
 * Deletes an item with its sub-items and every document under them
 * (assembly:manage; deleteAgendaItem says what keeps it). A root item of a
 * final agenda needs `?confirmFinal=true` (409 `agenda_final` without it).
 * The documents' PDFs and images go once the delete commits.
 */
export default defineEventHandler(async (event): Promise<{ success: true }> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const resolved = await resolveAgendaItem(
    assembly.id,
    getRouterParam(event, "item"),
  );
  const { confirmFinal } = readQueryWith(event, agendaItemDeleteQuerySchema);

  let files: DeletedDocumentFiles[] = [];
  try {
    files = await deleteAgendaItem(actor, assembly, resolved, confirmFinal);
  } catch (error) {
    throwAssemblyMutationError("agenda.delete", error, event);
  }

  // Best effort, once nothing points at them.
  await removeDeletedAgendaFiles(files);
  return { success: true };
});
