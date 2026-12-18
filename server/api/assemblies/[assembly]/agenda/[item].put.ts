import { db } from "../../../../db";
import { readBodyWith } from "../../../../utils/core/http";
import { defineEventHandler, getRouterParam } from "h3";
import type { AgendaItemDto } from "~~/shared/types/api";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { agendaItemUpdateBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../../utils/domain/actor";
import { updateAgendaItem } from "../../../../utils/domain/agendaItems";
import {
  canReadItemTitle,
  throwAssemblyMutationError,
} from "../../../../utils/domain/assemblies";
import { resolveAgendaItem } from "../../../../utils/domain/resolvers";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../../utils/domain/closedAssembly";

/**
 * Edits an item (updateAgendaItem). An account that may not read the item's
 * title (canReadItemTitle: `assembly:manage` without `document:manage`, on
 * an item that carries the title of a draft) gets it without title or
 * description, so what it sends for both is ignored and the answer hides
 * them again.
 */
export default defineEventHandler(async (event): Promise<AgendaItemDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.ASSEMBLY_MANAGE);
  assertAssemblyWritable(actor, assembly);
  const item = await resolveAgendaItem(
    assembly.id,
    getRouterParam(event, "item"),
  );
  const parsed = await readBodyWith(event, agendaItemUpdateBodySchema);
  const readsTitle = await canReadItemTitle(db, actor, item);

  try {
    return await updateAgendaItem(actor, assembly, item, parsed, readsTitle);
  } catch (error) {
    throwAssemblyMutationError("agenda.update", error, event);
  }
});
