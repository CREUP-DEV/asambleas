import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// What happened, in order: starters registered, the boot start, close hooks
// registered, and what each close hook does when it fires.
const events: string[] = [];

vi.stubGlobal("defineNitroPlugin", (plugin: unknown) => plugin);
vi.mock("../utils/core/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock("../utils/errors", () => ({ errorSummary: vi.fn() }));
vi.mock("../utils/domain/dataRetention", () => ({
  setupDataRetentionSchedule: vi.fn(),
}));
vi.mock("../utils/domain/imageCleanup", () => ({
  setupImageCleanupSchedule: vi.fn(),
}));
const driveConfigured = vi.hoisted(() => ({ value: true }));
vi.mock("../utils/drive/config", () => ({
  readDriveConfig: () => (driveConfigured.value ? {} : null),
}));
vi.mock("../utils/drive/queue", () => ({
  onDriveLiveMessage: vi.fn(),
  startDriveSync: vi.fn(),
  stopDriveKicks: () => events.push("close: drive kicks"),
}));
vi.mock("../utils/auth/avatars", () => ({ startUserAvatars: vi.fn() }));
vi.mock("../utils/export/queue", () => ({
  APP_JOBS_BOOT_ATTEMPTS: 20,
  getAppJobs: vi.fn((options: { attempts?: number }) => {
    events.push(`boot start (${String(options.attempts)} attempts)`);
    return Promise.resolve({});
  }),
  getAppJobsInstance: () => ({
    stop: async () => events.push("close: boss.stop"),
  }),
  onAppJobsStart: (name: string) => events.push(`starter: ${name}`),
}));
vi.mock("../utils/export/worker", () => ({ registerExportJobs: vi.fn() }));
vi.mock("../utils/live/hub", () => ({
  subscribeToAll: (listener: { name?: string }) => {
    events.push(`subscribe: ${listener.name ?? "?"}`);
    return () => events.push(`unsubscribe: ${listener.name ?? "?"}`);
  },
}));
vi.mock("../utils/members/schedule", () => ({
  startIntranetSchedules: vi.fn(),
}));
vi.mock("../utils/notifications/runner", () => ({
  startDigestSchedule: vi.fn(),
  stopNotifications: async () => events.push("close: notifications"),
}));
vi.mock("../utils/seating/imageNames", () => ({
  forgetOnSeatingMessage: function forgetOnSeatingMessage() {},
}));
vi.mock("../utils/seating/images", () => ({
  startSeatingImages: vi.fn(),
  stopSeatingImages: () => events.push("close: seating images"),
}));
vi.mock("../utils/seating/retention", () => ({
  setupSeatingPhotoRetentionSchedule: vi.fn(),
}));

const { onDriveLiveMessage } = await import("../utils/drive/queue");
Object.defineProperty(onDriveLiveMessage, "name", {
  value: "onDriveLiveMessage",
});
const { default: plugin } = await import("./jobs");

function run(): Array<() => unknown> {
  const closes: Array<() => unknown> = [];
  const nitroApp = {
    hooks: {
      hook: (name: string, fn: () => unknown) => {
        expect(name).toBe("close");
        events.push(`close hook #${closes.length + 1}`);
        closes.push(fn);
      },
    },
  };
  (plugin as (app: unknown) => void)(nitroApp);
  return closes;
}

beforeEach(() => {
  events.length = 0;
  driveConfigured.value = true;
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// The order of the nine plugins jobs.ts replaced (ARQ-41), which Nitro ran by
// file name: data-retention, drive-sync, export-worker, image-cleanup,
// intranet-schedules, notifications (its digest and close), seating-images,
// seating-photo-retention, user-avatars.
describe("jobs plugin", () => {
  it("registers the starters and close hooks in the former plugins' order", async () => {
    const closes = run();
    expect(events).toEqual([
      "starter: data-retention",
      "starter: drive-sync",
      "subscribe: onDriveLiveMessage",
      "close hook #1",
      "starter: export-worker",
      "close hook #2",
      "boot start (20 attempts)",
      "starter: image-cleanup",
      "starter: intranet-schedules",
      "starter: notifications-digest",
      "close hook #3",
      "starter: seating-images",
      "subscribe: forgetOnSeatingMessage",
      "close hook #4",
      "starter: seating-photo-retention",
      "starter: user-avatars",
    ]);

    events.length = 0;
    for (const close of closes) await close();
    expect(events).toEqual([
      "unsubscribe: onDriveLiveMessage",
      "close: drive kicks",
      "close: boss.stop",
      "close: notifications",
      "unsubscribe: forgetOnSeatingMessage",
      "close: seating images",
    ]);
  });

  it("without the Drive configuration, neither listens nor closes for it", () => {
    driveConfigured.value = false;
    const closes = run();
    expect(events).not.toContain("subscribe: onDriveLiveMessage");
    expect(events.filter((event) => event.startsWith("starter:"))).toHaveLength(
      9,
    );
    expect(closes).toHaveLength(3);
  });
});
