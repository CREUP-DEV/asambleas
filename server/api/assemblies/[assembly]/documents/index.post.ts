import { db } from "../../../../db";
import { readBodyWith } from "../../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import { resolveAgendaItem } from "../../../../utils/domain/resolvers";
import { createDocuments } from "../../../../utils/domain/documentCreate";
import { loadDocumentDto } from "../../../../utils/domain/documents";
import type { DocumentDto } from "~~/shared/types/api";
import { documentCreateSchema } from "~~/shared/utils/schemas/document";
import { resolveAssemblyRoute } from "../../../../utils/domain/assemblyRoute";
import { assertAssemblyWritable } from "../../../../utils/domain/closedAssembly";

/**
 * Creates one document under an agenda item (createDocuments has the
 * rules). Under an item that accepts submissions the document gets its own
 * automatic sub-item, so the `agendaItemId` of the answer is that
 * sub-item's, not the one sent.
 */
export default defineEventHandler(async (event): Promise<DocumentDto> => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  assertAssemblyWritable(actor, assembly);
  const { agendaItemId, ...input } = await readBodyWith(
    event,
    documentCreateSchema,
  );
  const item = await resolveAgendaItem(assembly.id, agendaItemId);

  const [created] = await createDocuments(
    { actor, assembly, agendaItemId: item.id },
    [input],
  );

  setResponseStatus(event, 201);
  return loadDocumentDto(db, assembly, created!.id, actor);
});
