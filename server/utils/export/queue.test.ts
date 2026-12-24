import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The export instance with pg-boss stubbed: what it listens to and when.
const calls: string[] = [];
const listeners = new Map<string, (error: unknown) => void>();
const logError = vi.fn();
const logInfo = vi.fn();
const logWarn = vi.fn();
/** What the workers are doing (getWipData). */
let wip: object[] = [];
const constructed: Record<string, unknown>[] = [];
const queueCalls: [string, string, Record<string, unknown>][] = [];
const stops: unknown[] = [];
const failNext = {
  updateQueue: null as Error | null,
  deleteQueue: null as Error | null,
};

vi.mock("../core/logger", () => ({ logError, logInfo, logWarn }));
vi.mock("pg-boss", () => ({
  PgBoss: class {
    constructor(options: Record<string, unknown>) {
      constructed.push(options);
    }
    on(event: string, listener: (error: unknown) => void) {
      calls.push(`on:${event}`);
      listeners.set(event, listener);
      return this;
    }
    async start() {
      calls.push("start");
    }
    async createQueue(name: string, options: Record<string, unknown>) {
      queueCalls.push(["create", name, options]);
    }
    async updateQueue(name: string, options: Record<string, unknown>) {
      const error = failNext.updateQueue;
      failNext.updateQueue = null;
      if (error) throw error;
      queueCalls.push(["update", name, options]);
    }
    async deleteQueue(name: string) {
      const error = failNext.deleteQueue;
      failNext.deleteQueue = null;
      if (error) throw error;
      queueCalls.push(["delete", name, {}]);
    }
    async stop(options: unknown) {
      stops.push(options);
    }
    getWipData() {
      return wip;
    }
  },
}));

const {
  APP_JOBS_ALERT_MS,
  APP_JOBS_ALERT_REPEAT_MS,
  DOCUMENT_PAGES_QUEUE_NAME,
  EXPORT_QUEUE_NAMES,
  EXPORT_WORKER_STALL_MS,
  JOB_HEARTBEAT_SECONDS,
  NOTIFIED_WORK_OPTIONS,
  PACKAGE_QUEUE_NAME,
  RETIRED_QUEUE_NAMES,
  appJobsHealth,
  appJobsStopTimeoutMs,
  getAppJobs,
  getAppJobsInstanceForTests,
  onAppJobsStart,
  resetExportQueueForTests,
  stalledWorkerQueues,
  stopAppJobs,
} = await import("./queue");

describe("getAppJobs", () => {
  it("listens to errors before starting, and logs them", async () => {
    process.env.DATABASE_URL ??= "postgres://test";
    await getAppJobs();
    expect(calls.indexOf("on:error")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("on:error")).toBeLessThan(calls.indexOf("start"));

    const error = new Error("Connection terminated unexpectedly");
    expect(() => listeners.get("error")!(error)).not.toThrow();
    expect(logError).toHaveBeenCalledWith("export.queue", error);
  });

  // One instance for the whole app, which LISTENs: the queues someone
  // waits for start their jobs when they are queued, not at the next poll.
  it("listens for NOTIFY and notifies the export queues, those already there too", () => {
    expect(constructed).toHaveLength(1);
    expect(constructed[0]).toMatchObject({ useListenNotify: true, max: 3 });
    for (const name of [
      ...Object.values(EXPORT_QUEUE_NAMES),
      PACKAGE_QUEUE_NAME,
      DOCUMENT_PAGES_QUEUE_NAME,
    ]) {
      expect(queueCalls).toContainEqual([
        "create",
        name,
        expect.objectContaining({
          notify: true,
          heartbeatSeconds: JOB_HEARTBEAT_SECONDS,
        }),
      ]);
      // createQueue leaves an existing queue as it was.
      expect(queueCalls).toContainEqual([
        "update",
        name,
        { notify: true, heartbeatSeconds: JOB_HEARTBEAT_SECONDS },
      ]);
    }
  });

  // The assembly dossier's queue (I18N-12) is worked by no release: its
  // jobs would wait for good.
  it("deletes the retired queues, and never creates them", () => {
    expect(RETIRED_QUEUE_NAMES).toContain("assembly-export");
    for (const name of RETIRED_QUEUE_NAMES) {
      expect(queueCalls).toContainEqual(["delete", name, {}]);
      expect(queueCalls).not.toContainEqual([
        "create",
        name,
        expect.anything(),
      ]);
    }
  });

  it("starts even when a retired queue cannot be deleted", async () => {
    resetExportQueueForTests();
    const error = new Error("lock not available");
    failNext.deleteQueue = error;
    const instance = await getAppJobs();
    expect(getAppJobsInstanceForTests()).toBe(instance);
    expect(logError).toHaveBeenCalledWith("export.queue", error, {
      action: "retire",
      queue: "assembly-export",
    });
  });

  it("calls a started instance without workers stalled, and logs it only if it lasts", () => {
    const from = 1_000_000;
    expect(appJobsHealth(from).state).toBe("stalled");
    expect(logWarn).not.toHaveBeenCalled();
    const { stalledQueues } = appJobsHealth(from + APP_JOBS_ALERT_MS);
    expect(stalledQueues).toContain(PACKAGE_QUEUE_NAME);
    // The health check asks every 30 s: once, then once an hour.
    appJobsHealth(from + APP_JOBS_ALERT_MS + 30_000);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logWarn).toHaveBeenCalledWith(
      "app-jobs.degraded",
      expect.objectContaining({ state: "stalled", queues: stalledQueues }),
    );
    appJobsHealth(from + APP_JOBS_ALERT_MS + APP_JOBS_ALERT_REPEAT_MS);
    expect(logWarn).toHaveBeenCalledTimes(2);
  });

  // pg-boss waits 30 s by default: Nitro exited first and the jobs running
  // stayed active for up to an hour.
  it("stops within Nitro's time for the close hooks, whatever it is", async () => {
    expect(appJobsStopTimeoutMs(4000)).toBe(2500);
    expect(appJobsStopTimeoutMs(500)).toBe(1000);
    expect(appJobsStopTimeoutMs(30_000)).toBe(6000);

    vi.stubEnv("NITRO_SHUTDOWN_TIMEOUT", "4000");
    wip = [{ name: PACKAGE_QUEUE_NAME, count: 1 }];
    stops.length = 0;
    await stopAppJobs();
    wip = [];
    expect(stops).toEqual([{ timeout: 2500 }]);
    expect(logInfo).toHaveBeenCalledWith("export-worker.shutdown", {
      running: [PACKAGE_QUEUE_NAME],
      timeoutMs: 2500,
    });
  });
});

describe("onAppJobsStart", () => {
  it("registers the workers whoever starts the instance, before it is handed out", async () => {
    resetExportQueueForTests();
    const seen: unknown[] = [];
    onAppJobsStart("worker", async (instance) => {
      // Not handed out yet: no request can queue before the workers exist.
      seen.push(getAppJobsInstanceForTests(), instance);
    });
    // A request after the boot start gave up starts it with one attempt.
    const instance = await getAppJobs();
    expect(seen).toEqual([null, instance]);
    await getAppJobs();
    expect(seen).toHaveLength(2);
  });

  it("logs a starter that fails and still starts, and runs a late one at once", async () => {
    resetExportQueueForTests();
    const error = new Error("work failed");
    onAppJobsStart("broken", async () => {
      throw error;
    });
    const instance = await getAppJobs();
    expect(logError).toHaveBeenCalledWith("export.queue", error, {
      action: "start",
      starter: "broken",
    });

    const late = vi.fn(async () => {});
    onAppJobsStart("late", late);
    expect(late).toHaveBeenCalledWith(instance);
  });

  // A query that fails after start() (a connection dropped while the queues
  // are created) used to leave that instance running untracked: its pool,
  // LISTEN connection and timers, beside the one the next caller started.
  it("stops an instance whose queues could not be created, and starts again", async () => {
    resetExportQueueForTests();
    const starter = vi.fn(async () => {});
    onAppJobsStart("worker", starter);
    const before = constructed.length;
    const dropped = new Error("Connection terminated unexpectedly");
    failNext.updateQueue = dropped;
    stops.length = 0;

    await expect(getAppJobs()).rejects.toBe(dropped);
    expect(stops).toEqual([{ graceful: false }]);
    expect(getAppJobsInstanceForTests()).toBeNull();
    expect(starter).not.toHaveBeenCalled();

    const instance = await getAppJobs();
    expect(constructed).toHaveLength(before + 2);
    expect(getAppJobsInstanceForTests()).toBe(instance);
    expect(starter).toHaveBeenCalledTimes(1);
    expect(stops).toHaveLength(1);
  });
});

// A NOTIFY wakes a worker once: with pg-boss's 30 s backstop while NOTIFY is
// on, a backlog drained one job per worker every 30 s. Every worker of a
// notified queue keeps the base poll.
describe("NOTIFIED_WORK_OPTIONS", () => {
  it("keeps the base poll of 2 s", () => {
    expect(NOTIFIED_WORK_OPTIONS).toEqual({ notifyPollingIntervalSeconds: 2 });
  });

  it("is passed to the work() of every notified queue", () => {
    const root = join(__dirname, "../..");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => readFileSync(join(root, file), "utf8"));
    const source = files.join("\n");
    // The queues created notified; queue.ts's loop creates the exports'.
    const notified = new Set(
      [...source.matchAll(/createNotifiedQueue\(\s*\w+,\s*([\w.]+)/g)].map(
        (match) => match[1]!,
      ),
    );
    expect(notified.delete("name")).toBe(true);
    for (const key of Object.keys(EXPORT_QUEUE_NAMES)) {
      notified.add(`EXPORT_QUEUE_NAMES.${key}`);
    }
    const works = [
      ...source.matchAll(/\.work<\w+>\(\s*([\w.]+),\s*(\{[^}]*\})/g),
    ].filter((match) => notified.has(match[1]!));
    expect(new Set(works.map((match) => match[1]))).toEqual(notified);
    for (const [, name, options] of works) {
      expect(options, name).toContain("...NOTIFIED_WORK_OPTIONS");
    }
  });
});

describe("stalledWorkerQueues", () => {
  const now = 10 * EXPORT_WORKER_STALL_MS;
  const worker = (name: string, lastFetchedOn: number | null, count = 0) => ({
    name,
    count,
    createdOn: 0,
    lastFetchedOn,
  });
  const fresh = [
    worker(EXPORT_QUEUE_NAMES.DOCUMENT_EXPORT, now - 2000),
    worker(PACKAGE_QUEUE_NAME, now - 2000),
    worker("seating-images", now - 2000),
    worker("user-avatars", now - 2000),
    worker("document-images-cleanup", now - 2000),
    worker("seating-photo-retention", now - 2000),
    worker("data-retention", now - 2000),
  ];

  it("is fine while every worker fetches", () => {
    expect(stalledWorkerQueues(fresh, now)).toEqual([]);
  });

  it("notices a required queue without a worker", () => {
    expect(stalledWorkerQueues([], now)).toHaveLength(fresh.length);
    // Each one missing: the export, the package, the room's images, the
    // accounts' photos, the images' clean-up, the room's photo retention
    // and the retention of personal data.
    for (const missing of fresh) {
      expect(
        stalledWorkerQueues(
          fresh.filter((entry) => entry !== missing),
          now,
        ),
      ).toEqual([missing.name]);
    }
    // The Drive copy's workers count only where it is configured.
    for (const name of ["CLIENT_ID", "CLIENT_SECRET", "REFRESH_TOKEN"]) {
      vi.stubEnv(`NUXT_DRIVE_${name}`, "test");
    }
    vi.stubEnv("NUXT_DRIVE_SHARED_DRIVE_ID", "test");
    vi.stubEnv("NUXT_DRIVE_SYNC", "true");
    expect(stalledWorkerQueues(fresh, now)).toEqual([
      "drive-sync",
      "drive-sync-reconcile",
    ]);
  });

  it("notices an idle worker that has not fetched for a while", () => {
    const stale = now - EXPORT_WORKER_STALL_MS - 1;
    expect(
      stalledWorkerQueues([...fresh, worker("user-avatars", stale)], now),
    ).toEqual(["user-avatars"]);
    // Never fetched since it was created, long ago.
    expect(
      stalledWorkerQueues([...fresh, worker("document-pages", null)], now),
    ).toEqual(["document-pages"]);
  });

  it("does not judge a worker busy with a long job", () => {
    const stale = now - EXPORT_WORKER_STALL_MS - 1;
    expect(
      stalledWorkerQueues(
        [
          ...fresh.filter((entry) => entry.name !== PACKAGE_QUEUE_NAME),
          worker(PACKAGE_QUEUE_NAME, stale, 1),
        ],
        now,
      ),
    ).toEqual([]);
  });
});
