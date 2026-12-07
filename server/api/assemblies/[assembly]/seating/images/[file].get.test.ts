import type { H3Event } from "h3";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/assemblies/[assembly]/seating/images/[file] with the route, the
// guard and the file's row stubbed: how long a browser may keep each kind.
// A logo is named by its version and kept for good; a photo is fresh for a
// day, since the retention deletes it 30 days after the assembly closed.

const PERSON = "per1b2c3d4e5f6g7h8i9j0k1";
const GROUP = "grp1b2c3d4e5f6g7h8i9j0k1";

const state = vi.hoisted(() => ({ name: undefined as string | undefined }));
const setResponseHeaders = vi.hoisted(() => vi.fn());
const sendReadStream = vi.hoisted(() => vi.fn(() => "streamed"));
const resolveSeatingImage = vi.hoisted(() =>
  vi.fn(async () => "/uploads/seating/plan/file.webp"),
);

vi.mock("h3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("h3")>()),
  getRouterParam: () => state.name,
  setResponseHeaders,
}));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  createReadStream: vi.fn(() => "stream"),
}));
vi.mock("../../../../../utils/core/http", () => ({ sendReadStream }));
vi.mock("../../../../../utils/domain/assemblyRoute", () => ({
  resolveAssemblyRoute: vi.fn(async () => ({
    actor: { user: { id: "someone" } },
    assembly: { id: "asm1b2c3d4e5f6g7h8i9j0k1" },
  })),
}));
vi.mock("../../../../../utils/domain/seating", () => ({
  requireSeatingReader: vi.fn(),
  resolveSeatingImage,
}));

const { default: handler } = await import("./[file].get");
const event = {} as H3Event;

beforeEach(() => {
  setResponseHeaders.mockClear();
  sendReadStream.mockClear();
});

describe("GET /api/assemblies/[assembly]/seating/images/[file]", () => {
  it("lets a browser keep a photo only a day", async () => {
    state.name = `photo-${PERSON}-9f2c.webp`;
    await expect(handler(event)).resolves.toBe("streamed");
    expect(setResponseHeaders).toHaveBeenCalledWith(event, {
      "Content-Type": "image/webp",
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    });
  });

  it("lets a browser keep a logo for good", async () => {
    state.name = `logo-${GROUP}-9f2c.webp`;
    await expect(handler(event)).resolves.toBe("streamed");
    expect(setResponseHeaders).toHaveBeenCalledWith(
      event,
      expect.objectContaining({
        "Cache-Control": "private, max-age=31536000, immutable",
      }),
    );
  });
});
