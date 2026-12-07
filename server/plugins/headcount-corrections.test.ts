import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The plugin file calls Nitro's auto-imported `defineNitroPlugin` when it
// loads; outside Nitro it only has to hand the plugin function back.
vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
const logError = vi.fn();
const backfillUntrackedCorrections = vi.fn(async () => 0);
vi.mock("../utils/core/logger", () => ({ logError }));
vi.mock("../utils/domain/headcountUntracked", () => ({
  backfillUntrackedCorrections,
}));

const { default: plugin } = await import("./headcount-corrections");
const run = plugin as unknown as () => void;

afterEach(() => {
  vi.unstubAllEnvs();
  logError.mockReset();
  backfillUntrackedCorrections.mockClear();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("headcount-corrections plugin", () => {
  it("does nothing without a database", () => {
    vi.stubEnv("DATABASE_URL", "");
    run();
    expect(backfillUntrackedCorrections).not.toHaveBeenCalled();
  });

  it("runs the backfill once at boot and logs its failure", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test");
    const failure = new Error("down");
    backfillUntrackedCorrections.mockRejectedValueOnce(failure);
    run();
    expect(backfillUntrackedCorrections).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(logError).toHaveBeenCalledWith(
        "headcounts.untracked_backfill",
        failure,
      ),
    );
  });
});
