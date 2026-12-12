import { describe, expect, it } from "vitest";
import { isTooLarge, readCapped } from "./cappedRead";

function streamed(chunks: number[], headers: Record<string, string> = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size));
      controller.close();
    },
  });
  return new Response(body, { headers });
}

describe("readCapped", () => {
  it("reads a body within the limit whole", async () => {
    const body = await readCapped(streamed([3, 4]), 10);
    expect(isTooLarge(body)).toBe(false);
    expect((body as Buffer).byteLength).toBe(7);
  });

  it("gives up once the stream passes the limit", async () => {
    expect(isTooLarge(await readCapped(streamed([6, 6]), 10))).toBe(true);
  });

  it("refuses a declared length above the limit before reading", async () => {
    const response = streamed([1], { "content-length": "11" });
    expect(isTooLarge(await readCapped(response, 10))).toBe(true);
  });

  it("gives an empty buffer for no body", async () => {
    const body = await readCapped(new Response(null), 10);
    expect(isTooLarge(body)).toBe(false);
    expect((body as Buffer).byteLength).toBe(0);
  });

  it("marks only its own result as too large", () => {
    expect(isTooLarge(Buffer.alloc(0))).toBe(false);
    expect(isTooLarge(undefined)).toBe(false);
  });
});
