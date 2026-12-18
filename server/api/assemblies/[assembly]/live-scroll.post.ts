import { readBodyWith } from "../../../utils/core/http";
import { defineEventHandler, setResponseStatus } from "h3";
import { eq } from "drizzle-orm";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { liveScrollBodySchema } from "~~/shared/utils/schemas/assembly";
import { db } from "../../../db";
import { liveState } from "../../../db/schema";
import { requireCan } from "../../../utils/domain/actor";
import { controlsProjection } from "../../../utils/domain/projectionRequests";
import {
  publishLiveScroll,
  takeLiveScrollTicket,
} from "../../../utils/live/scroll";
import { resolveAssemblyRoute } from "../../../utils/domain/assemblyRoute";

/**
 * The Mesa scrolls the document in debate: the projection follows
 * (server/utils/live/scroll.ts). Only for the document on screen and while
 * the session is open, and from the console that controls the projection;
 * anything else is ignored with a 204, since a late
 * position after the debate moved on is no mistake. Records nothing: it is
 * where a page is scrolled, not a change of the assembly. Positions publish
 * in the order they arrive (the ticket is taken before anything is
 * awaited), so a delayed one never lands after a newer one; one ignored
 * above never takes the place of a later one.
 */
export default defineEventHandler(async (event) => {
  const ticket = takeLiveScrollTicket();
  const { actor, assembly } = await resolveAssemblyRoute(event);
  requireCan(actor, PERMISSION_KEYS.SESSION_MODERATE);
  const body = await readBodyWith(event, liveScrollBodySchema);
  setResponseStatus(event, 204);
  if (assembly.status !== "in_session") return null;
  if (!controlsProjection(event, assembly.id, actor)) return null;
  const [state] = await db
    .select({ documentId: liveState.documentId })
    .from(liveState)
    .where(eq(liveState.assemblyId, assembly.id));
  if (state?.documentId !== body.documentId) return null;
  publishLiveScroll(
    assembly.id,
    {
      documentId: body.documentId,
      anchor: body.anchor,
      at: new Date().toISOString(),
    },
    ticket,
  );
  return null;
});
