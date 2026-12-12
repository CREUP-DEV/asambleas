/**
 * The one capped read of a fetched response (ARQ-40), for any outside call
 * whose body could be larger than it should: the Intranet's attendees,
 * photos, logos, registered accounts and signatures, and the account photos
 * from Google. It knows nothing of any feature; each caller sets its own
 * limit and decides what "too large" means to it.
 */

const TOO_LARGE = Symbol("too large");

/** What readCapped gives: the body, or the mark of one past the limit. */
export type CappedBody = Buffer | typeof TOO_LARGE;

/**
 * The body of a response, read as a stream and given up past `maxBytes`
 * (a declared Content-Length above it is refused before reading).
 */
export async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<CappedBody> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return TOO_LARGE;
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return TOO_LARGE;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function isTooLarge(value: unknown): value is typeof TOO_LARGE {
  return value === TOO_LARGE;
}
