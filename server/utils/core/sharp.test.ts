import { describe, expect, it } from "vitest";
import { loadSharp } from "./sharp";

describe("loadSharp", () => {
  it("loads sharp once, with libvips's cache off and one thread", async () => {
    const sharp = await loadSharp();
    expect(await loadSharp()).toBe(sharp);
    expect(sharp.concurrency()).toBe(1);
    const cache = sharp.cache();
    expect(cache.memory.max).toBe(0);
    expect(cache.items.max).toBe(0);
    const webp = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#c00" },
    })
      .webp()
      .toBuffer();
    expect(webp.subarray(8, 12).toString("latin1")).toBe("WEBP");
  });
});
