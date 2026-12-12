import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The export instance with pg-boss stubbed: what it listens to and when.
const calls: string[] = [];
const listeners = new Map<string, (error: unknown) => void>();
const logError = vi.fn();
const constructed: Record<string, unknown>[] = [];
const queueCalls: [string, string, Record<string, unknown>][] = [];
const stops: unknown[] = [];
const failNext = {
  updateQueue: null as Error | null,
  deleteQueue: null as Error | null,
};

vi.mock("../core/logger", () => ({ logError }));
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
      return [];
    }
  },
}));

const {
  DOCUMENT_PAGES_QUEUE_NAME,
  EXPORT_QUEUE_NAMES,
  EXPORT_WORKER_STALL_MS,
  NOTIFIED_WORK_OPTIONS,
  PACKAGE_QUEUE_NAME,
  RETIRED_QUEUE_NAMES,
  exportQueueHealth,
  exportWorkersStalled,
  getExportQueue,
  getExportQueueInstance,
  onExportQueueStart,
  resetExportQueueForTests,
} = await import("./queue");

describe("getExportQueue", () => {
  it("listens to errors before starting, and logs them", async () => {
    process.env.DATABASE_URL ??= "postgres://test";
    await getExportQueue();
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
        expect.objectContaining({ notify: true }),
      ]);
      // createQueue leaves an existing queue as it was.
      expect(queueCalls).toContainEqual(["update", name, { notify: true }]);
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
    const instance = await getExportQueue();
    expect(getExportQueueInstance()).toBe(instance);
    expect(logError).toHaveBeenCalledWith("export.queue", error, {
      action: "retire",
      queue: "assembly-export",
    });
  });

  it("calls a started instance without workers stalled", () => {
    expect(exportQueueHealth()).toBe("stalled");
  });
});

describe("onExportQueueStart", () => {
  it("registers the workers whoever starts the instance, before it is handed out", async () => {
    resetExportQueueForTests();
    const seen: unknown[] = [];
    onExportQueueStart("worker", async (instance) => {
      // Not handed out yet: no request can queue before the workers exist.
      seen.push(getExportQueueInstance(), instance);
    });
    // A request after the boot start gave up starts it with one attempt.
    const instance = await getExportQueue();
    expect(seen).toEqual([null, instance]);
    await getExportQueue();
    expect(seen).toHaveLength(2);
  });

  it("logs a starter that fails and still starts, and runs a late one at once", async () => {
    resetExportQueueForTests();
    const error = new Error("work failed");
    onExportQueueStart("broken", async () => {
      throw error;
    });
    const instance = await getExportQueue();
    expect(logError).toHaveBeenCalledWith("export.queue", error, {
      action: "start",
      starter: "broken",
    });

    const late = vi.fn(async () => {});
    onExportQueueStart("late", late);
    expect(late).toHaveBeenCalledWith(instance);
  });

  // A query that fails after start() (a connection dropped while the queues
  // are created) used to leave that instance running untracked: its pool,
  // LISTEN connection and timers, beside the one the next caller started.
  it("stops an instance whose queues could not be created, and starts again", async () => {
    resetExportQueueForTests();
    const starter = vi.fn(async () => {});
    onExportQueueStart("worker", starter);
    const before = constructed.length;
    const dropped = new Error("Connection terminated unexpectedly");
    failNext.updateQueue = dropped;
    stops.length = 0;

    await expect(getExportQueue()).rejects.toBe(dropped);
    expect(stops).toEqual([{ graceful: false }]);
    expect(getExportQueueInstance()).toBeNull();
    expect(starter).not.toHaveBeenCalled();

    const instance = await getExportQueue();
    expect(constructed).toHaveLength(before + 2);
    expect(getExportQueueInstance()).toBe(instance);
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

describe("exportWorkersStalled", () => {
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
    expect(exportWorkersStalled(fresh, now)).toBe(false);
  });

  it("notices a required queue without a worker", () => {
    expect(exportWorkersStalled([], now)).toBe(true);
    // Each one missing: the export, the package, the room's images, the
    // accounts' photos, the images' clean-up, the room's photo retention
    // and the retention of personal data.
    for (const missing of fresh) {
      expect(
        exportWorkersStalled(
          fresh.filter((entry) => entry !== missing),
          now,
        ),
      ).toBe(true);
    }
  });

  it("notices an idle worker that has not fetched for a while", () => {
    const stale = now - EXPORT_WORKER_STALL_MS - 1;
    expect(
      exportWorkersStalled([...fresh, worker("user-avatars", stale)], now),
    ).toBe(true);
    // Never fetched since it was created, long ago.
    expect(
      exportWorkersStalled([...fresh, worker("document-pages", null)], now),
    ).toBe(true);
  });

  it("does not judge a worker busy with a long job", () => {
    const stale = now - EXPORT_WORKER_STALL_MS - 1;
    expect(
      exportWorkersStalled(
        [
          ...fresh.filter((entry) => entry.name !== PACKAGE_QUEUE_NAME),
          worker(PACKAGE_QUEUE_NAME, stale, 1),
        ],
        now,
      ),
    ).toBe(false);
  });
});
