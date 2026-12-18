import { defineEventHandler } from "h3";
import {
  loadDocumentDto,
  resolveDocumentRoute,
} from "../../../../../utils/domain/documents";
import { db } from "../../../../../db";
import { requireViewer } from "../../../../../utils/domain/roomView";
import { markJsonEtag } from "../../../../../utils/core/jsonEtag";
import type { DocumentDto } from "~~/shared/types/api";

export default defineEventHandler(async (event): Promise<DocumentDto> => {
  // First: with `?view=room` the route resolves as the room viewer.
  await requireViewer(event);
  const { actor, assembly, document } = await resolveDocumentRoute(event);
  // An unchanged answer goes back as a 304 (REC-12).
  markJsonEtag(event);
  // The row resolveDocument just read is not read again.
  return loadDocumentDto(db, assembly, document.id, actor, document);
});
