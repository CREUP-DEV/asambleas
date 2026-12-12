import { FILE_CACHE } from "../../../../../utils/core/fileResponse";
import { sendReadStream } from "../../../../../utils/core/http";
import { defineEventHandler, getRouterParam, setResponseHeaders } from "h3";
import { createReadStream } from "node:fs";
import {
  requireSeatingReader,
  resolveSeatingImage,
} from "../../../../../utils/domain/seating";
import { resolveAssemblyRoute } from "../../../../../utils/domain/assemblyRoute";
import { parseSeatingImageFileName } from "../../../../../utils/seating/files";

/**
 * A cached logo or photo of the room (seating:view or seating:edit), never
 * as the room. Its name carries the Intranet's version, so a new version is
 * a new name: a logo may stay in the browser for good, a photo only a day,
 * since the retention deletes it 30 days after the assembly closed and a
 * browser must stop showing it soon after (seating/retention.ts).
 */
export default defineEventHandler(async (event) => {
  const { actor, assembly } = await resolveAssemblyRoute(event, {
    viewer: true,
  });
  requireSeatingReader(actor);
  const name = getRouterParam(event, "file");
  const path = await resolveSeatingImage(actor, assembly, name);
  const photo = parseSeatingImageFileName(name ?? "")?.kind === "photo";
  setResponseHeaders(event, {
    "Content-Type": "image/webp",
    "Cache-Control": photo ? FILE_CACHE.day : FILE_CACHE.immutable,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
  });
  return sendReadStream(event, createReadStream(path));
});
