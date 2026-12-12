import { describe, expect, it, vi } from "vitest";
import { createLiveDocumentCache, LIVE_DOCUMENT_TTL_MS } from "./liveDocument";

vi.mock("../../db", () => ({ db: {} }));
vi.mock("./hub", () => ({ subscribeToAll: () => () => undefined }));

function setup(answers: (string | null)[]) {
  let clock = 0;
  const read = vi.fn(async () => answers.shift() ?? null);
  const cache = createLiveDocumentCache({ read, now: () => clock });
  return {
    cache,
    read,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("createLiveDocumentCache (SRV-9)", () => {
  it("reads once while it holds the answer", async () => {
    const { cache, read, advance } = setup(["d1"]);
    expect(await cache.get("as1")).toBe("d1");
    advance(LIVE_DOCUMENT_TTL_MS - 1);
    expect(await cache.get("as1")).toBe("d1");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads again once the second is over", async () => {
    const { cache, read, advance } = setup(["d1", "d2"]);
    await cache.get("as1");
    advance(LIVE_DOCUMENT_TTL_MS);
    expect(await cache.get("as1")).toBe("d2");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads again at once after a change of the assembly", async () => {
    const { cache, read } = setup(["d1", "d2"]);
    await cache.get("as1");
    cache.forget("as1");
    expect(await cache.get("as1")).toBe("d2");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shares one read between the batches that wait for it", async () => {
    const { cache, read } = setup(["d1"]);
    const [a, b] = await Promise.all([cache.get("as1"), cache.get("as1")]);
    expect([a, b]).toEqual(["d1", "d1"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("never keeps a read that left before a change", async () => {
    let release: (value: string | null) => void = () => undefined;
    const read = vi
      .fn<(id: string) => Promise<string | null>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValueOnce("d2");
    const cache = createLiveDocumentCache({ read, now: () => 0 });
    const early = cache.get("as1");
    cache.forget("as1");
    release("d1");
    expect(await early).toBe("d1");
    expect(await cache.get("as1")).toBe("d2");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps each assembly apart", async () => {
    const { cache, read } = setup(["d1", "d9"]);
    expect(await cache.get("as1")).toBe("d1");
    expect(await cache.get("as2")).toBe("d9");
    cache.forget("as2");
    expect(await cache.get("as1")).toBe("d1");
    expect(read).toHaveBeenCalledTimes(2);
  });
});
