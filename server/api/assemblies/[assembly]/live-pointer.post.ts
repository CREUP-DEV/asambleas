import { readBodyWith } from "../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { livePointerBodySchema } from "~~/shared/utils/schemas/assembly";
import { requireCan } from "../../../utils/domain/actor";
import { readLiveDocumentId } from "../../../utils/live/liveDocument";
import { controlsProjection } from "../../../utils/domain/projectionRequests";
import { publishLivePointer } from "../../../utils/live/scroll";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/**
 * The Mesa points or draws on the document in debate: the projection shows
 * the pointer, the ripples of a click and the strokes (server/utils/live/
 * scroll.ts). Only for the document on screen (live_state, read through
 * a cache of a second: server/utils/live/liveDocument.ts), while the session is open
 * and from the console that controls the projection; anything else is
 * ignored with a 204. Records and keeps nothing.
 */
export default defineEventHandler(async (event) => {
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.SESSION_MODERATE);
  const body = await readBodyWith(event, livePointerBodySchema);
  setResponseStatus(event, 204);
  if (assembly.status !== "in_session") return null;
  if (!controlsProjection(event, assembly.id, actor)) return null;
  // The document on screen, cached for a second at most and forgotten on
  // any change of the assembly (readLiveDocumentId, SRV-9): no query per
  // batch while the Mesa points.
  if ((await readLiveDocumentId(assembly.id)) !== body.documentId) return null;
  publishLivePointer(assembly.id, {
    documentId: body.documentId,
    events: body.events,
    at: new Date().toISOString(),
  });
  return null;
});
