import { createHash } from "node:crypto";
import type { H3Event } from "h3";
import { getRequestHeader } from "h3";
import { etagMatches, REVALIDATED_FILE_CACHE_CONTROL } from "./fileValidators";

/**
 * A weak ETag on the JSON of a hot GET (REC-12): the document and its
 * amendments, which every phone of the room reads again after a vote and
 * on each poll. The browser keeps the answer (`Cache-Control: private,
 * no-cache`), asks with `If-None-Match` every time, and an unchanged body
 * comes back as a 304 with none, which the browser turns into the 200 it
 * kept: the page sees no difference, the venue's Wi-Fi carries a few bytes
 * instead of hundreds of KB. The tag is the hash of the body as this reader
 * gets it, after every check and redaction of the handler, never a stamp of
 * events (the DTOs also change with the time and with who reads them); the
 * server still builds the whole answer, so it saves only the network.
 *
 * A handler opts in with markJsonEtag; server/plugins/json-etag.ts applies
 * it to the answer (applyJsonEtag), so the handler keeps returning its DTO.
 */

const CONTEXT_KEY = "jsonEtag";

/** This GET answers with a weak ETag on its JSON (applyJsonEtag). */
export function markJsonEtag(event: H3Event): void {
  event.context[CONTEXT_KEY] = true;
}

/** The weak ETag of a JSON body: weak, since Cloudflare compresses it. */
export function jsonEtagOf(json: string): string {
  return `W/"${createHash("sha1").update(json).digest("base64url")}"`;
}

function isPlainJson(body: unknown): body is object {
  if (body === null || typeof body !== "object") return false;
  if (Array.isArray(body)) return true;
  const proto = Object.getPrototypeOf(body);
  return proto === Object.prototype || proto === null;
}

/**
 * Nitro's `beforeResponse` for a marked GET answering 200 with a plain
 * object: serializes it once, sets the ETag and the cache header, and
 * either sends that JSON or, when `If-None-Match` names the tag, a 304 with
 * no body. Anything else (an error, a stream, a file, a header the handler
 * set itself) is left as it is.
 */
export function applyJsonEtag(
  event: H3Event,
  response: { body?: unknown },
): void {
  if (event.context[CONTEXT_KEY] !== true) return;
  if (event.method !== "GET") return;
  const res = event.node.res;
  if (res.headersSent || res.statusCode !== 200) return;
  if (!isPlainJson(response.body)) return;
  if (res.getHeader("etag") || res.getHeader("cache-control")) return;

  const json = JSON.stringify(response.body);
  const etag = jsonEtagOf(json);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", REVALIDATED_FILE_CACHE_CONTROL);
  if (etagMatches(getRequestHeader(event, "if-none-match"), etag)) {
    // h3 sends `null` as a bodiless answer with the status set here.
    res.statusCode = 304;
    response.body = null;
    return;
  }
  res.setHeader("Content-Type", "application/json");
  response.body = json;
}
