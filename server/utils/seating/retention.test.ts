import { beforeEach, describe, expect, it, vi } from "vitest";

// The retention of the room's photos with the database stubbed: when a
// plan is due, what it writes and records, and what it sweeps; not its SQL.

const state = vi.hoisted(() => ({
  /** What each select resolves to, in call order; [] once exhausted. */
  selects: [] as unknown[][],
  /** What each selectDistinct resolves to, in call order; [] once exhausted. */
  distincts: [] as unknown[][],
  /** What each update resolves to (an Error: it throws), in call order. */
  updates: [] as (unknown[] | Error)[],
  /** The updates and the sweeps, in the order they ran. */
  order: [] as string[],
  /** The values of every update's set(), in order. */
  sets: [] as Record<string, unknown>[],
  /** The assembly's status shareLockAssembly reads, per call. */
  statuses: [] as (string | null)[],
  transactions: 0,
}));

/** A query builder: every method returns it, and awaiting it gives `result`. */
function chain(result: () => unknown): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (
            resolve: (value: unknown) => unknown,
            reject: (error: unknown) => unknown,
          ) => Promise.resolve(result()).then(resolve, reject);
        }
        if (prop === "set") {
          return (values: Record<string, unknown>) => {
            state.sets.push(values);
            return proxy;
          };
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

vi.mock("../../db", () => {
  const db: Record<string, unknown> = {
    select: () => chain(() => state.selects.shift() ?? []),
    selectDistinct: () => chain(() => state.distincts.shift() ?? []),
    update: () =>
      chain(() => {
        state.order.push("update");
        const next = state.updates.shift() ?? [];
        if (next instanceof Error) throw next;
        return next;
      }),
  };
  db.transaction = async (run: (tx: unknown) => Promise<unknown>) => {
    state.transactions += 1;
    return run(db);
  };
  return { db };
});
vi.mock("../domain/documents", () => ({
  shareLockAssembly: vi.fn(async () => {
    const status = state.statuses.shift() ?? null;
    return status ? { status, settings: {} } : null;
  }),
}));
vi.mock("../domain/events", () => ({ recordEvent: vi.fn(async () => {}) }));
vi.mock("../optimisticLock", () => ({ keepUpdatedAt: () => "KEEP" }));
vi.mock("../core/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}));
vi.mock("./images", () => ({ sweepSeatingPhotoFiles: vi.fn(async () => 0) }));

const { recordEvent } = await import("../domain/events");
const { logError, logInfo } = await import("../core/logger");
const { sweepSeatingPhotoFiles } = await import("./images");
const { ASSEMBLY_TIME_ZONE } = await import("~~/shared/utils/calendar");
const {
  SEATING_PHOTO_RETENTION_DAYS,
  SEATING_PHOTO_RETENTION_QUEUE,
  removeDueSeatingPhotos,
  seatingPhotosDue,
  setupSeatingPhotoRetentionSchedule,
} = await import("./retention");

const DAY = 86_400_000;
const NOW = new Date("2026-12-31T03:30:00Z");
const ago = (days: number, hours = 0) =>
  new Date(NOW.getTime() - days * DAY - hours * 3_600_000);

const PLAN = "pln1b2c3d4e5f6g7h8i9j0k1";
const ASSEMBLY = "asm1b2c3d4e5f6g7h8i9j0k1";
const RETIRED = "old1b2c3d4e5f6g7h8i9j0k1";
const OTHER = "oth1b2c3d4e5f6g7h8i9j0k1";

beforeEach(() => {
  state.selects = [];
  state.distincts = [];
  state.updates = [];
  state.order = [];
  state.sets = [];
  state.statuses = [];
  state.transactions = 0;
  vi.mocked(recordEvent).mockClear();
  vi.mocked(logError).mockClear();
  vi.mocked(logInfo).mockClear();
  vi.mocked(sweepSeatingPhotoFiles).mockReset();
  vi.mocked(sweepSeatingPhotoFiles).mockImplementation(async (planId) => {
    state.order.push(`sweep:${planId}`);
    return 0;
  });
});

describe("seatingPhotosDue", () => {
  it("is due 30 days after the close, not an hour before", () => {
    expect(SEATING_PHOTO_RETENTION_DAYS).toBe(30);
    expect(seatingPhotosDue(ago(29, 23), ago(40), NOW)).toBe(false);
    expect(seatingPhotosDue(ago(30), ago(40), NOW)).toBe(true);
    expect(seatingPhotosDue(ago(31), ago(40), NOW)).toBe(true);
  });

  it("counts from the end date when no close was recorded", () => {
    expect(seatingPhotosDue(null, ago(30), NOW)).toBe(true);
    expect(seatingPhotosDue(null, ago(29), NOW)).toBe(false);
  });

  it("counts from the latest close: closing again starts the days again", () => {
    // Ended 60 days ago, closed again 10 days ago.
    expect(seatingPhotosDue(ago(10), ago(60), NOW)).toBe(false);
  });
});

describe("removeDueSeatingPhotos", () => {
  it("stamps a due plan, clears its photos and records only a count", async () => {
    state.selects = [
      // Closed plans not yet stamped.
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(45) }],
      // Its latest close.
      [{ at: ago(31) }],
      // Under the locks: the plan, then the latest close again.
      [{ photosRemovedAt: null, endDate: ago(45) }],
      [{ at: ago(31) }],
      // Every stamped plan, to sweep.
      [{ id: PLAN }, { id: RETIRED }],
    ];
    state.statuses = ["closed"];
    // The plan's stamp, then the people whose file went.
    state.updates = [[], [{ id: "per1" }, { id: "per2" }]];
    vi.mocked(sweepSeatingPhotoFiles)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0);

    const result = await removeDueSeatingPhotos(NOW);

    expect(result).toEqual({ plans: 1, photos: 2, recleared: 0, files: 2 });
    expect(state.sets).toEqual([
      { photosRemovedAt: NOW },
      // The lock tokens stay: a file going is no edit.
      { photoFile: null, updatedAt: "KEEP" },
    ]);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    const [, recorded] = vi.mocked(recordEvent).mock.calls[0]!;
    expect(recorded).toEqual({
      assemblyId: ASSEMBLY,
      entityType: "seating",
      entityId: PLAN,
      type: "seating_photos_removed",
      payload: { photos: 2 },
      actor: null,
    });
    expect(vi.mocked(sweepSeatingPhotoFiles).mock.calls).toEqual([
      [PLAN],
      [RETIRED],
    ]);
  });

  it("leaves a plan whose assembly closed less than 30 days ago", async () => {
    state.selects = [
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(45) }],
      [{ at: ago(10) }],
      [],
    ];
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 0,
    });
    expect(state.transactions).toBe(0);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("skips a plan whose assembly was reopened before the lock", async () => {
    state.selects = [
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(45) }],
      [{ at: ago(31) }],
      [],
    ];
    state.statuses = ["in_session"];
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 0,
    });
    expect(state.sets).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("skips a plan another run stamped meanwhile", async () => {
    state.selects = [
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(45) }],
      [{ at: ago(31) }],
      [{ photosRemovedAt: ago(0, 1), endDate: ago(45) }],
      [{ id: PLAN }],
    ];
    state.statuses = ["closed"];
    vi.mocked(sweepSeatingPhotoFiles).mockResolvedValueOnce(1);
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 1,
    });
    expect(state.sets).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("only sweeps again the plans already stamped", async () => {
    state.selects = [[], [{ id: RETIRED }]];
    vi.mocked(sweepSeatingPhotoFiles).mockResolvedValueOnce(1);
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 1,
    });
    expect(state.transactions).toBe(0);
    expect(sweepSeatingPhotoFiles).toHaveBeenCalledWith(RETIRED);
  });

  it("counts from the end date when no close was recorded", async () => {
    state.selects = [
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(30) }],
      [],
      [{ photosRemovedAt: null, endDate: ago(30) }],
      [],
      [{ id: PLAN }],
    ];
    state.statuses = ["closed"];
    state.updates = [[], [{ id: "per1" }]];
    expect(await removeDueSeatingPhotos(NOW)).toMatchObject({
      plans: 1,
      photos: 1,
    });
    const [, recorded] = vi.mocked(recordEvent).mock.calls[0]!;
    expect(recorded.payload).toEqual({ photos: 1 });
  });

  it("stamps a plan that cached no photo but records no removal", async () => {
    state.selects = [
      [{ planId: PLAN, assemblyId: ASSEMBLY, endDate: ago(45) }],
      [{ at: ago(31) }],
      [{ photosRemovedAt: null, endDate: ago(45) }],
      [{ at: ago(31) }],
      [{ id: PLAN }],
    ];
    state.statuses = ["closed"];
    // The stamp, then no row with a file.
    state.updates = [[], []];
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 1,
      photos: 0,
      recleared: 0,
      files: 0,
    });
    expect(state.sets[0]).toEqual({ photosRemovedAt: NOW });
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("clears, before its sweep, the photos a previous release fetched again for a stamped plan", async () => {
    // After rollback.sh --force, the previous release synced a purged room
    // and named the photos again; this release is back.
    state.selects = [
      // No closed plan left to stamp.
      [],
      // Under the lock: the plan, stamped.
      [{ photosRemovedAt: ago(40) }],
      // Every stamped plan, to sweep.
      [{ id: RETIRED }],
    ];
    // The stamped plans where some row names a photo.
    state.distincts = [[{ planId: RETIRED, assemblyId: ASSEMBLY }]];
    state.updates = [[{ id: "per1" }, { id: "per2" }, { id: "per3" }]];
    vi.mocked(sweepSeatingPhotoFiles).mockImplementationOnce(async (planId) => {
      state.order.push(`sweep:${planId}`);
      return 3;
    });

    const result = await removeDueSeatingPhotos(NOW);

    expect(result).toEqual({ plans: 0, photos: 0, recleared: 3, files: 3 });
    expect(state.transactions).toBe(1);
    // The rows go first, keeping their lock tokens; then the files.
    expect(state.sets).toEqual([{ photoFile: null, updatedAt: "KEEP" }]);
    expect(state.order).toEqual(["update", `sweep:${RETIRED}`]);
    expect(recordEvent).toHaveBeenCalledTimes(1);
    const [, recorded] = vi.mocked(recordEvent).mock.calls[0]!;
    expect(recorded).toEqual({
      assemblyId: ASSEMBLY,
      entityType: "seating",
      entityId: RETIRED,
      type: "seating_photos_removed",
      payload: { photos: 3 },
      actor: null,
    });
    // Counts only in the log.
    expect(logInfo).toHaveBeenCalledWith("seating.retention", {
      plans: 0,
      photos: 0,
      recleared: 3,
      files: 3,
    });
  });

  it("locks the assembly before the plan when clearing again, whatever its status", async () => {
    const { shareLockAssembly } = await import("../domain/documents");
    vi.mocked(shareLockAssembly).mockClear();
    state.selects = [[], [{ photosRemovedAt: ago(40) }], [{ id: RETIRED }]];
    state.distincts = [[{ planId: RETIRED, assemblyId: ASSEMBLY }]];
    // Reopened and back in draft: the stamp holds all the same.
    state.statuses = ["draft"];
    state.updates = [[{ id: "per1" }]];

    const result = await removeDueSeatingPhotos(NOW);

    expect(result.recleared).toBe(1);
    expect(vi.mocked(shareLockAssembly).mock.calls).toEqual([
      [expect.anything(), ASSEMBLY],
    ]);
  });

  it("clears nothing when the locked plan is not stamped", async () => {
    state.selects = [
      [],
      // Under the lock, the plan has no stamp (the selection was wrong, or
      // it changed meanwhile): its rows keep their files.
      [{ photosRemovedAt: null }],
      [],
    ];
    state.distincts = [[{ planId: PLAN, assemblyId: ASSEMBLY }]];
    state.updates = [[{ id: "per1" }]];

    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 0,
    });
    expect(state.order).toEqual([]);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("records no removal when the rows were cleared meanwhile", async () => {
    state.selects = [[], [{ photosRemovedAt: ago(40) }], [{ id: RETIRED }]];
    state.distincts = [[{ planId: RETIRED, assemblyId: ASSEMBLY }]];
    // Under the lock, no row names a photo any more.
    state.updates = [[]];
    expect(await removeDueSeatingPhotos(NOW)).toEqual({
      plans: 0,
      photos: 0,
      recleared: 0,
      files: 0,
    });
    expect(recordEvent).not.toHaveBeenCalled();
    expect(sweepSeatingPhotoFiles).toHaveBeenCalledWith(RETIRED);
  });

  it("leaves the files of a plan whose clearing failed, sweeps the rest and throws", async () => {
    const boom = new Error("boom");
    state.selects = [
      [],
      // Each locked plan, stamped.
      [{ photosRemovedAt: ago(40) }],
      [{ photosRemovedAt: ago(40) }],
      [{ id: RETIRED }, { id: OTHER }],
    ];
    state.distincts = [
      [
        { planId: RETIRED, assemblyId: ASSEMBLY },
        { planId: OTHER, assemblyId: ASSEMBLY },
      ],
    ];
    state.updates = [boom, [{ id: "per1" }]];

    await expect(removeDueSeatingPhotos(NOW)).rejects.toBe(boom);

    // RETIRED's rows still name their files: they stay on disk.
    expect(vi.mocked(sweepSeatingPhotoFiles).mock.calls).toEqual([[OTHER]]);
    expect(logError).toHaveBeenCalledWith("seating.retention", boom, {
      action: "reclear",
    });
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordEvent).mock.calls[0]![1]).toMatchObject({
      entityId: OTHER,
      payload: { photos: 1 },
    });
  });
});

describe("setupSeatingPhotoRetentionSchedule", () => {
  it("creates the queue, schedules it daily at 04:30 Madrid and works it", async () => {
    const order: string[] = [];
    const boss = {
      createQueue: vi.fn(async () => {
        order.push("createQueue");
      }),
      schedule: vi.fn(async () => {
        order.push("schedule");
      }),
      work: vi.fn(async () => {
        order.push("work");
        return "worker";
      }),
    };
    await setupSeatingPhotoRetentionSchedule(boss as never);
    expect(order).toEqual(["createQueue", "schedule", "work"]);
    expect(boss.createQueue).toHaveBeenCalledWith(
      SEATING_PHOTO_RETENTION_QUEUE,
      expect.objectContaining({ retryLimit: 2 }),
    );
    expect(boss.schedule).toHaveBeenCalledWith(
      "seating-photo-retention",
      "30 4 * * *",
      null,
      { tz: ASSEMBLY_TIME_ZONE, missed: "once" },
    );
    expect(boss.work).toHaveBeenCalledWith(
      SEATING_PHOTO_RETENTION_QUEUE,
      { batchSize: 1, pollingIntervalSeconds: 60 },
      expect.any(Function),
    );
  });
});
