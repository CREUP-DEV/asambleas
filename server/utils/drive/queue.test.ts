import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PgBoss } from "pg-boss";

// The Drive job with its sync and the database stubbed: what it records,
// and what it queues again.
const runDriveSync = vi.fn();
const recordDriveFailure = vi.fn();

vi.mock("../../db", () => ({ db: {} }));
vi.mock("../export/queue", () => ({ getExportQueue: vi.fn() }));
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
const { DRIVE_SYNC_QUEUE, processDriveSyncJob } = await import("./queue");

function fakeBoss() {
  const send = vi.fn(async () => "job");
  return { boss: { send } as unknown as PgBoss, send };
}

beforeEach(() => {
  runDriveSync.mockReset();
  recordDriveFailure.mockReset();
});

describe("processDriveSyncJob", () => {
  it("comes back for the package with the binding it waits for", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue({ status: "waiting", rootFolderId: "A" });
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 3,
      rootFolderId: "A",
    });
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 4, rootFolderId: "A" },
      expect.objectContaining({ singletonKey: "x" }),
    );
    expect(recordDriveFailure).not.toHaveBeenCalled();
  });

  it("counts the waits anew once the assembly is bound to another folder", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue({ status: "waiting", rootFolderId: "B" });
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 40,
      rootFolderId: "A",
    });
    expect(recordDriveFailure).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 1, rootFolderId: "B" },
      expect.anything(),
    );
  });

  it("gives up on a package never ready, on the binding it waited for", async () => {
    const { boss, send } = fakeBoss();
    runDriveSync.mockResolvedValue({ status: "waiting", rootFolderId: "A" });
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 40,
      rootFolderId: "A",
    });
    expect(recordDriveFailure).toHaveBeenCalledWith("x", "A", "unavailable");
    expect(send).not.toHaveBeenCalled();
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
