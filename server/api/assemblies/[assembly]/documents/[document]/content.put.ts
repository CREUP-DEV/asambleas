import { readBodyWith } from "../../../../../utils/core/http";
import { defineEventHandler } from "h3";
import {
  resolveDocumentRoute,
  updateDocumentContent,
} from "../../../../../utils/domain/documents";
import { assertImagesBelong } from "../../../../../utils/domain/documentImages";
import type { DocumentDto } from "~~/shared/types/api";
import { documentContentSchema } from "~~/shared/utils/schemas/document";
import { assertAssemblyWritable } from "../../../../../utils/domain/closedAssembly";

export default defineEventHandler(async (event): Promise<DocumentDto> => {
  const ctx = await resolveDocumentRoute(event);
  assertAssemblyWritable(ctx.actor, ctx.assembly);
  const body = await readBodyWith(event, documentContentSchema);
  // Its images are ones stored for this document.
  await assertImagesBelong(ctx.document.id, body.blocks);
  return updateDocumentContent(ctx, body);
});
