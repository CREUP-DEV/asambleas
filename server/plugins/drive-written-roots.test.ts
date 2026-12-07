import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The plugin file calls Nitro's auto-imported `defineNitroPlugin` when it
// loads; outside Nitro it only has to hand the plugin function back.
vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
const logError = vi.fn();
const backfillDriveWrittenRoots = vi.fn(async () => 0);
vi.mock("../utils/core/logger", () => ({ logError }));
vi.mock("../utils/drive/service", () => ({
  backfillDriveWrittenRoots,
}));

const { default: plugin } = await import("./drive-written-roots");
const run = plugin as unknown as () => void;

afterEach(() => {
  vi.unstubAllEnvs();
  logError.mockReset();
  backfillDriveWrittenRoots.mockClear();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("drive-written-roots plugin", () => {
  it("does nothing without a database", () => {
    vi.stubEnv("DATABASE_URL", "");
    run();
    expect(backfillDriveWrittenRoots).not.toHaveBeenCalled();
  });

  it("runs the backfill once at boot and logs its failure", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test");
    const failure = new Error("down");
    backfillDriveWrittenRoots.mockRejectedValueOnce(failure);
    run();
    expect(backfillDriveWrittenRoots).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(logError).toHaveBeenCalledWith("drive.written_backfill", failure),
    );
  });
});
