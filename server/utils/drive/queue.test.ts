import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PgBoss } from "pg-boss";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

// The Drive job with its sync and the database stubbed: what it records,
// and what it queues again.
const runDriveSync = vi.fn();
const recordDriveFailure = vi.fn();
const execute = vi.fn(async (_query: SQL): Promise<{ rows: object[] }> => ({
  rows: [{ bound: true }],
}));
const getAppJobs = vi.fn();
const createNotifiedQueue = vi.fn(async () => undefined);

const logError = vi.fn();
const config = vi.hoisted(() => ({ value: {} as object | null }));

vi.mock("../../db", () => ({ db: { execute } }));
vi.mock("../export/queue", () => ({
  JOB_HEARTBEAT_SECONDS: 60,
  NOTIFIED_WORK_OPTIONS: { notifyPollingIntervalSeconds: 2 },
  createNotifiedQueue,
  getAppJobs,
}));
vi.mock("../core/logger", () => ({
  logError,
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock("./config", () => ({ readDriveConfig: () => config.value }));
vi.mock("./service", async () => {
  const { sql } = await import("drizzle-orm");
  return {
    // A stand-in for the shared predicate (service.test.ts renders it).
    DRIVE_COPY_WRITTEN: sql`(copy written)`,
    DRIVE_IGNORED_ENTITIES: [],
    recordDriveFailure,
    runDriveSync,
  };
});

const { DriveError } = await import("./client");
const { PREBUILD_DELAY_MS } = await import("../export/package/prebuild");
const {
  DRIVE_SYNC_QUEUE,
  DRIVE_SYNC_QUIET_MS,
  PACKAGE_WAITS_MAX,
  assembliesBehind,
  enqueueDriveSync,
  onDriveLiveMessage,
  processDriveSyncJob,
  requestDriveSyncNow,
  startDriveSync,
  stopDriveKicks,
} = await import("./queue");

function fakeBoss() {
  const send = vi.fn<() => Promise<string | null>>(async () => "job");
  const update = vi.fn(async () => ({ jobs: ["job"], updated: 1 }));
  const upsert = vi.fn(async () => ({
    jobs: ["job"],
    updated: 1,
    inserted: 0,
  }));
  return {
    boss: { send, update, upsert } as unknown as PgBoss,
    send,
    update,
    upsert,
  };
}

/** A raw statement as Postgres gets it, its whitespace folded. */
function rendered(query: SQL): string {
  return new PgDialect().sqlToQuery(query).sql.replace(/\s+/g, " ");
}

beforeEach(() => {
  runDriveSync.mockReset();
  recordDriveFailure.mockReset();
  logError.mockReset();
  config.value = {};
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

  it("never queues itself for later over a deferred item: the hourly check comes back for it", async () => {
    const { boss, send, update, upsert } = fakeBoss();
    runDriveSync.mockResolvedValue({
      status: "done",
      result: { operations: [], summary: {}, deferred: ["item:1"] },
    });
    await processDriveSyncJob(boss, { assemblyId: "x", waits: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("carries its waits onto a job already queued, which keeps when it runs", async () => {
    const { boss, send, update } = fakeBoss();
    send.mockResolvedValue(null);
    runDriveSync.mockResolvedValue(waiting("A"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 3,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(update).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 4, rootFolderId: "A", fingerprint: "plan-1" },
      { singletonKey: "x" },
    );
  });

  it("updates nothing when its own job was queued", async () => {
    const { boss, update } = fakeBoss();
    runDriveSync.mockResolvedValue(waiting("A"));
    await processDriveSyncJob(boss, {
      assemblyId: "x",
      waits: 3,
      rootFolderId: "A",
      fingerprint: "plan-1",
    });
    expect(update).not.toHaveBeenCalled();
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

describe("enqueueDriveSync", () => {
  it("leaves a job already queued as it is without carry, logs a refusal and needs the configuration", async () => {
    const { boss, send, update } = fakeBoss();
    await enqueueDriveSync("x", { boss, delaySeconds: 30 });
    expect(send).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 0 },
      { singletonKey: "x", startAfter: 30 },
    );
    send.mockResolvedValueOnce(null);
    await enqueueDriveSync("x", { boss });
    expect(update).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error("down"));
    await expect(enqueueDriveSync("x", { boss })).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalledWith("drive.queue", expect.anything(), {
      action: "enqueue",
    });
    config.value = null;
    send.mockClear();
    await enqueueDriveSync("x", { boss });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("assembliesBehind", () => {
  it("never reads a draft the copy never wrote for as behind, nor a draft for having no syncedAt", async () => {
    execute.mockResolvedValueOnce({ rows: [{ assembly_id: "a1" }] });
    await expect(assembliesBehind()).resolves.toEqual(["a1"]);
    const query = rendered(execute.mock.calls.at(-1)![0]);
    expect(query).toContain("join assemblies a on a.id = d.assembly_id");
    // The predicate isRetraction and the deletion read too.
    expect(query).toContain(
      "where not (a.status = 'draft' and not (copy written))",
    );
    expect(query).toContain("(d.synced_at is null and a.status <> 'draft')");
    expect(query).toContain("or d.failures > 0");
    expect(query).toContain(
      "e.created_at > coalesce(d.synced_through, '-infinity'::timestamptz)",
    );
    expect(query).toContain("i.file_id like 'intent:%'");
  });
});

describe("requestDriveSyncNow", () => {
  it("brings a queued job forward, reset, or queues one to run now", async () => {
    const { boss, send, upsert } = fakeBoss();
    await expect(requestDriveSyncNow("x", { boss })).resolves.toBe(true);
    expect(upsert).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      { assemblyId: "x", waits: 0 },
      { singletonKey: "x", startAfter: 0 },
    );
    expect(send).not.toHaveBeenCalled();
    upsert.mockResolvedValueOnce({ jobs: ["new"], updated: 0, inserted: 1 });
    await expect(requestDriveSyncNow("x", { boss })).resolves.toBe(true);
  });

  it("answers false, and logs, when nothing could be queued", async () => {
    const { boss, upsert } = fakeBoss();
    upsert.mockRejectedValueOnce(new Error("down"));
    await expect(requestDriveSyncNow("x", { boss })).resolves.toBe(false);
    expect(logError).toHaveBeenCalledWith("drive.queue", expect.anything(), {
      action: "request",
    });
    upsert.mockResolvedValueOnce({ jobs: [], updated: 0, inserted: 0 });
    await expect(requestDriveSyncNow("x", { boss })).resolves.toBe(false);
    config.value = null;
    upsert.mockClear();
    await expect(requestDriveSyncNow("x", { boss })).resolves.toBe(false);
    expect(upsert).not.toHaveBeenCalled();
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
    getAppJobs.mockResolvedValue(boss);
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

// A sync asked for starts at once (NOTIFY); the hourly check stays polled.
describe("startDriveSync", () => {
  it("notifies the sync's queue, not the hourly check's", async () => {
    createNotifiedQueue.mockClear();
    const boss = {
      createQueue: vi.fn(async () => undefined),
      schedule: vi.fn(async () => undefined),
      unschedule: vi.fn(async () => undefined),
      work: vi.fn(async () => "worker"),
    };
    await startDriveSync(boss as never);
    expect(createNotifiedQueue).toHaveBeenCalledWith(
      boss,
      DRIVE_SYNC_QUEUE,
      expect.objectContaining({ policy: "stately" }),
    );
    expect(createNotifiedQueue).toHaveBeenCalledTimes(1);
    expect(boss.createQueue).toHaveBeenCalledWith(
      "drive-sync-reconcile",
      expect.not.objectContaining({ notify: true }),
    );
    // Syncs the hourly check queued together drain at the base poll.
    expect(boss.work).toHaveBeenCalledWith(
      DRIVE_SYNC_QUEUE,
      expect.objectContaining({ notifyPollingIntervalSeconds: 2 }),
      expect.any(Function),
    );
  });
});
