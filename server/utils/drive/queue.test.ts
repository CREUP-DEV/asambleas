import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgBoss } from "pg-boss";

// The Drive job with its sync and the database stubbed: what it records,
// and what it queues again.
const runDriveSync = vi.fn();
const recordDriveFailure = vi.fn();
const execute = vi.fn(async () => ({ rows: [{ bound: true }] }));
const getExportQueue = vi.fn();

vi.mock("../../db", () => ({ db: { execute } }));
vi.mock("../export/queue", () => ({ getExportQueue }));
vi.mock("../core/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock("./config", () => ({ readDriveConfig: () => ({}) }));
vi.mock("./service", () => ({
  DRIVE_IGNORED_ENTITIES: [],
  DRIVE_ITEM_FRESH_MINUTES: 15,
  recordDriveFailure,
  runDriveSync,
}));

const { DriveError } = await import("./client");
const { PREBUILD_DELAY_MS } = await import("../export/package/prebuild");
const {
  DRIVE_SYNC_QUEUE,
  DRIVE_SYNC_QUIET_MS,
  PACKAGE_WAITS_MAX,
  onDriveLiveMessage,
  processDriveSyncJob,
  stopDriveKicks,
} = await import("./queue");

function fakeBoss() {
  const send = vi.fn(async () => "job");
  return { boss: { send } as unknown as PgBoss, send };
}

beforeEach(() => {
  runDriveSync.mockReset();
  recordDriveFailure.mockReset();
});

/** A sync that copied what was there while the package renders the rest. */
function waiting(rootFolderId: string, fingerprint = "plan-1") {
  return {
    status: "waiting",
    rootFolderId,
    fingerprint,
    result: { operations: [], summary: {}, deferred: [] },
  };
}

describe("processDriveSyncJob", () => {
  it("comes back for the package with the binding and the plan it waits for", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue(waiting("A"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 3,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 4, rootFolderId: "A", fingerprint: "plan-1" },
      expect.objectContaining({ singletonKey: "x" }),
    );
    expect(recordDriveFailure).not.toHaveBeenCalled();
  });

  it("counts the waits anew once the assembly is bound to another folder", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue(waiting("B"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: PACKAGE_WAITS_MAX,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(recordDriveFailure).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 1, rootFolderId: "B", fingerprint: "plan-1" },
      expect.anything(),
    );
  });

  it("does not count a wait on another plan: the changes are still coming", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue(waiting("A", "plan-2"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: PACKAGE_WAITS_MAX,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(recordDriveFailure).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      {
        assemblyId: "x",
        waits: PACKAGE_WAITS_MAX,
        rootFolderId: "A",
        fingerprint: "plan-2",
      },
      expect.anything(),
    );
  });

  it("records a package never ready on one plan as the package's failure, on the binding it waited for", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue(waiting("A"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: PACKAGE_WAITS_MAX,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(recordDriveFailure).toHaveBeenCalledWith("x", "A", "package");
    expect(send).not.toHaveBeenCalled();
  });

  it("does not come back by itself once a sync is done, pieces missing or not", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue({
      status: "done",
      result: {
        operations: [{ kind: "missing", slot: "agenda", name: "ODD.pdf" }],
        summary: {},
        deferred: [],
      },
    });
    await processDriveSyncJob(boss, { assemblyId: "x", waits: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(recordDriveFailure).not.toHaveBeenCalled();
  });

  it("leaves a failed sync's record to the sync, and lets pg-boss retry an outage only", async () => {
    const { boss } = fakeBoss();
    runDriveSync.mockRejectedValueOnce(new DriveError("unavailable", 503));
    await expect(
      processDriveSyncJob(boss, { assemblyId: "x", waits: 0 }),
    ).rejects.toThrow(DriveError);
    runDriveSync.mockRejectedValueOnce(new DriveError("forbidden", 403));
    await expect(
      processDriveSyncJob(boss, { assemblyId: "x", waits: 0 }),
    ).resolves.toBeUndefined();
    expect(recordDriveFailure).not.toHaveBeenCalled();
  });
});

describe("onDriveLiveMessage", () => {
  afterEach(() => {
    stopDriveKicks();
    vi.useRealTimers();
  });

  const change = {
    type: "document_updated",
    assemblyId: "x",
    entityType: "document",
  } as unknown as Parameters<typeof onDriveLiveMessage>[0];

  it("waits longer than the package's build ahead", () => {
    expect(DRIVE_SYNC_QUIET_MS).toBeGreaterThan(PREBUILD_DELAY_MS);
  });

  it("queues one sync once the changes have been quiet, each change starting the wait again", async () => {
    vi.useFakeTimers();
    const { boss, send } = fakeBoss();
    getExportQueue.mockResolvedValue(boss);
    onDriveLiveMessage(change);
    await vi.advanceTimersByTimeAsync(DRIVE_SYNC_QUIET_MS - 1000);
    onDriveLiveMessage(change);
    await vi.advanceTimersByTimeAsync(DRIVE_SYNC_QUIET_MS - 1000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 0 },
      { singletonKey: "x", startAfter: 0 },
    );
  });
});
