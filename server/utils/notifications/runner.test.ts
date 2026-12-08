import { describe, expect, it, vi } from "vitest";

// The email runner with the sender, the mailer and the live hub stubbed:
// the daily summaries run on the app's one pg-boss instance, given to them.

vi.mock("./sender", () => ({
  processOutbox: vi.fn(async () => 0),
  releaseStaleClaims: vi.fn(async () => undefined),
  sendDigests: vi.fn(async () => 0),
  sendImmediate: vi.fn(async () => 0),
}));
vi.mock("./mailer", () => ({
  closeMailer: vi.fn(),
  readSmtpConfig: vi.fn(() => null),
}));
vi.mock("../live/hub", () => ({ subscribeToAll: vi.fn(() => () => {}) }));
vi.mock("../core/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));

const {
  NOTIFICATION_DIGEST_QUEUE,
  startDigestSchedule,
  startNotifications,
  stopNotifications,
} = await import("./runner");
const { logError } = await import("../core/logger");

function fakeBoss() {
  return {
    createQueue: vi.fn(async () => undefined),
    schedule: vi.fn(async () => undefined),
    work: vi.fn(async () => "worker"),
    offWork: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
  };
}

describe("startDigestSchedule", () => {
  it("schedules the summaries on the instance it is given, and only takes its worker away on stop", async () => {
    const boss = fakeBoss();
    await startNotifications();
    await startDigestSchedule(boss as never);
    expect(boss.createQueue).toHaveBeenCalledWith(
      NOTIFICATION_DIGEST_QUEUE,
      expect.objectContaining({ retryLimit: 2 }),
    );
    expect(boss.schedule).toHaveBeenCalledWith(
      NOTIFICATION_DIGEST_QUEUE,
      expect.any(String),
      null,
      expect.objectContaining({ missed: "once" }),
    );
    // A daily job, polled every minute: not a notified queue.
    expect(boss.work).toHaveBeenCalledWith(
      NOTIFICATION_DIGEST_QUEUE,
      { batchSize: 1, pollingIntervalSeconds: 60 },
      expect.any(Function),
    );
    await stopNotifications();
    expect(boss.offWork).toHaveBeenCalledWith(NOTIFICATION_DIGEST_QUEUE);
    // The instance is the app's: export-worker.ts stops it.
    expect(boss.stop).not.toHaveBeenCalled();
  });

  it("logs a setup that fails instead of throwing", async () => {
    const boss = fakeBoss();
    const error = new Error("down");
    boss.createQueue.mockRejectedValueOnce(error);
    await expect(startDigestSchedule(boss as never)).resolves.toBe(undefined);
    expect(logError).toHaveBeenCalledWith("email.digest", error);
    expect(boss.work).not.toHaveBeenCalled();
  });
});
