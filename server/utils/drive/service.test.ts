import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import type { DriveFileSpec } from "./plan";
import type { DriveSyncInput, DriveSyncResult } from "./sync";

// A sync of a bound assembly with the database, the package and the Drive
// pass stubbed: what it asks of the package, what it records on the
// binding, and what it tells the job.

const packageService = vi.hoisted(() => ({
  currentPackagePlan: vi.fn(),
  packagePrebuildScheduled: vi.fn(() => false),
  packageStatus: vi.fn(),
  requestPackage: vi.fn(),
}));
const sources = vi.hoisted(() => ({
  availablePackageEntries: vi.fn(),
  sourcePath: vi.fn(() => "/nowhere/never-rendered.pdf"),
}));
const syncDrive = vi.hoisted(() => vi.fn());
/** What each sync wrote to its binding's row (drive_assemblies). */
const written = vi.hoisted(() => [] as Record<string, unknown>[]);
/** Runs as the latest event's read (latestEventAt) answers. */
const eventsRead = vi.hoisted(() => ({ hook: () => {} }));

vi.mock("../../db", async () => {
  const schema = await import("../../db/schema");
  const binding = {
    assemblyId: "a1",
    rootFolderId: "root",
    convocationFolderId: "convocation",
    documentationFolderId: "documentation",
    root: "root",
  };
  const latestEvent = () => {
    eventsRead.hook();
    return [{ at: "2026-12-06 10:00:00.123456+00" }];
  };
  /** A query: every call returns it, and awaiting it answers its rows. */
  const query = (rows: () => unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const name of ["from", "where", "for", "innerJoin", "values"]) {
      chain[name] = (table?: unknown) => {
        if (name === "from") {
          return query(() =>
            table === schema.driveAssemblies
              ? [binding]
              : table === schema.events
                ? latestEvent()
                : [],
          );
        }
        return chain;
      };
    }
    chain.then = (resolve: (rows: unknown[]) => unknown) => resolve(rows());
    return chain;
  };
  const db = {
    select: () => query(() => []),
    insert: () => query(() => []),
    delete: () => query(() => []),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        written.push(values);
        return {
          where: () => ({
            returning: async () => [{ assemblyId: "a1" }],
          }),
        };
      },
    }),
    transaction: (run: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
      run(db),
  };
  return { db };
});
vi.mock("../export/package/service", () => packageService);
vi.mock("../export/package/sources", () => sources);
vi.mock("../domain/audit", () => ({ recordAudit: vi.fn() }));
vi.mock("../core/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock("./config", () => ({
  readDriveConfig: () => ({ sharedDriveId: "drive" }),
}));
vi.mock("./plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./plan")>()),
  planDrive: () => ({ folders: [], files: [] }),
}));
vi.mock("./sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sync")>()),
  assertBoundFolders: vi.fn(),
  syncDrive,
}));

const { emptyDriveSummary } = await import("./sync");
const {
  DRIVE_PACKAGE_RETRY_MS,
  askForPackagePieces,
  driveFailureAfterSync,
  runDriveSync,
  setDriveApiFactoryForTests,
} = await import("./service");

const PLAN = { plan: { entries: [], fingerprint: "plan-1" }, source: {} };

/** A piece the package should have rendered: its file is not on disk. */
const MISSING_PIECE = {
  slot: "document:doc1:base:pdf",
  folder: "item:item-1",
  name: "80AGO_RES_4.pdf",
  key: "doc1:v-2",
  mimeType: "application/pdf",
  entry: { piece: { kind: "document" } },
} as unknown as DriveFileSpec;

/** The Drive pass reads that piece, and says what came of it. */
async function passOverMissingPiece(
  input: DriveSyncInput,
): Promise<DriveSyncResult> {
  const body = await input.readPiece(MISSING_PIECE);
  return {
    operations: body
      ? [{ kind: "update", slot: MISSING_PIECE.slot, name: MISSING_PIECE.name }]
      : [
          {
            kind: "missing",
            slot: MISSING_PIECE.slot,
            name: MISSING_PIECE.name,
          },
        ],
    summary: { ...emptyDriveSummary(), files: 1, updated: body ? 1 : 0 },
    deferred: [],
  };
}

/** The SQL text of a value written, or the value itself. */
function text(value: unknown): unknown {
  if (!(value instanceof SQL)) return value;
  return value.queryChunks
    .map((chunk) =>
      typeof chunk === "object" && chunk && "value" in chunk
        ? (chunk.value as string[]).join("")
        : typeof chunk === "object" && chunk && "name" in chunk
          ? String((chunk as { name: string }).name)
          : String(chunk),
    )
    .join("");
}

let assembly = 0;
/** Each test its own assembly: the retries are remembered per assembly. */
function nextAssembly(): string {
  assembly += 1;
  return `a${assembly}`;
}

beforeEach(() => {
  written.length = 0;
  eventsRead.hook = () => {};
  for (const fn of [
    ...Object.values(packageService),
    ...Object.values(sources),
    syncDrive,
  ]) {
    fn.mockReset();
  }
  packageService.packagePrebuildScheduled.mockReturnValue(false);
  packageService.currentPackagePlan.mockResolvedValue(PLAN);
  sources.sourcePath.mockReturnValue("/nowhere/never-rendered.pdf");
  syncDrive.mockImplementation(passOverMissingPiece);
  setDriveApiFactoryForTests(() => ({}) as never);
});

afterEach(() => {
  setDriveApiFactoryForTests(null);
  vi.useRealTimers();
});

describe("driveFailureAfterSync", () => {
  it("clears on a whole copy, records the package's failure, and keeps one while pieces render", () => {
    expect(driveFailureAfterSync(true, "failed")).toBe("clear");
    expect(driveFailureAfterSync(false, "whole")).toBe("clear");
    expect(driveFailureAfterSync(false, "failed")).toBe("package");
    expect(driveFailureAfterSync(false, "building")).toBe("keepPackage");
    expect(driveFailureAfterSync(false, "scheduled")).toBe("keepPackage");
  });
});

describe("askForPackagePieces", () => {
  it("leaves the pieces to a build ahead that is scheduled", async () => {
    packageService.packagePrebuildScheduled.mockReturnValue(true);
    await expect(askForPackagePieces(nextAssembly())).resolves.toBe(
      "scheduled",
    );
    expect(packageService.packageStatus).not.toHaveBeenCalled();
    expect(packageService.requestPackage).not.toHaveBeenCalled();
  });

  it("asks for the package when nothing builds it, and not again while it builds", async () => {
    const id = nextAssembly();
    packageService.packageStatus.mockResolvedValue({ status: "idle" });
    packageService.requestPackage.mockResolvedValue({ status: "building" });
    await expect(askForPackagePieces(id)).resolves.toBe("building");
    expect(packageService.requestPackage).toHaveBeenCalledWith(id, "es", {
      editable: true,
      justified: true,
    });
    packageService.requestPackage.mockClear();
    packageService.packageStatus.mockResolvedValue({ status: "building" });
    await expect(askForPackagePieces(id)).resolves.toBe("building");
    expect(packageService.requestPackage).not.toHaveBeenCalled();
  });

  it("asks again for a failed package at most once in a while", async () => {
    vi.useFakeTimers();
    const id = nextAssembly();
    packageService.packageStatus.mockResolvedValue({ status: "failed" });
    packageService.requestPackage.mockResolvedValue({ status: "building" });
    await expect(askForPackagePieces(id)).resolves.toBe("building");
    expect(packageService.requestPackage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DRIVE_PACKAGE_RETRY_MS - 60_000);
    await expect(askForPackagePieces(id)).resolves.toBe("failed");
    expect(packageService.requestPackage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await expect(askForPackagePieces(id)).resolves.toBe("building");
    expect(packageService.requestPackage).toHaveBeenCalledTimes(2);
  });

  it("never reads an assembly hidden since it was planned as the package's failure", async () => {
    packageService.packageStatus.mockResolvedValue(null);
    await expect(askForPackagePieces(nextAssembly())).resolves.toBe("building");
    packageService.packageStatus.mockResolvedValue({ status: "idle" });
    packageService.requestPackage.mockResolvedValue(null);
    await expect(askForPackagePieces(nextAssembly())).resolves.toBe("building");
  });

  it("reads a package ready without a piece as failed: no build will render it", async () => {
    packageService.packageStatus.mockResolvedValue({ status: "ready" });
    packageService.requestPackage.mockResolvedValue({ status: "ready" });
    await expect(askForPackagePieces(nextAssembly())).resolves.toBe("failed");
  });
});

describe("runDriveSync with a piece the package failed to render", () => {
  it("copies what is there, never moves syncedThrough, and records the package's failure", async () => {
    vi.useFakeTimers();
    const id = nextAssembly();
    sources.availablePackageEntries.mockResolvedValue(null);
    // Failed, and asked for again a moment ago.
    packageService.packageStatus.mockResolvedValue({ status: "failed" });
    packageService.requestPackage.mockResolvedValue({ status: "failed" });
    await askForPackagePieces(id);
    packageService.requestPackage.mockClear();

    const outcome = await runDriveSync(id);
    expect(syncDrive).toHaveBeenCalledTimes(1);
    expect(packageService.requestPackage).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      status: "done",
      result: { operations: [{ kind: "missing" }] },
    });
    expect(written).toHaveLength(1);
    const row = written[0]!;
    expect(row).not.toHaveProperty("syncedThrough");
    expect(row.lastError).toBe("package");
    expect(text(row.failures)).toContain("+ 1");
    expect(text(row.failingSince)).toContain("coalesce");
  });

  it("comes back for pieces being built, with the plan it synced, keeping a package failure", async () => {
    sources.availablePackageEntries.mockResolvedValue(null);
    packageService.packageStatus.mockResolvedValue({ status: "building" });

    const outcome = await runDriveSync(nextAssembly());
    expect(outcome).toMatchObject({
      status: "waiting",
      rootFolderId: "root",
      fingerprint: "plan-1",
    });
    const row = written[0]!;
    expect(row).not.toHaveProperty("syncedThrough");
    for (const column of ["lastError", "failures", "failingSince"]) {
      expect(text(row[column])).toContain("case when");
    }
  });

  it("does not ask for the package while a build ahead is scheduled, nor come back by itself", async () => {
    sources.availablePackageEntries.mockResolvedValue(null);
    packageService.packagePrebuildScheduled.mockReturnValue(true);

    const outcome = await runDriveSync(nextAssembly());
    expect(packageService.requestPackage).not.toHaveBeenCalled();
    expect(outcome.status).toBe("done");
    expect(written[0]).not.toHaveProperty("syncedThrough");
  });

  it("moves syncedThrough and clears the failure once the copy is whole, from a state read after it", async () => {
    vi.useFakeTimers();
    // The latest event is read a while after the run starts: a state loaded
    // in between could miss an event it counts.
    let eventsReadAt = 0;
    eventsRead.hook = () => {
      vi.advanceTimersByTime(5000);
      eventsReadAt = Date.now();
    };
    sources.availablePackageEntries.mockResolvedValue({
      entries: [],
      bytes: 0,
    });
    syncDrive.mockResolvedValue({
      operations: [],
      summary: emptyDriveSummary(),
      deferred: [],
    });

    const outcome = await runDriveSync(nextAssembly());
    expect(outcome.status).toBe("done");
    expect(packageService.packageStatus).not.toHaveBeenCalled();
    const [, , , loadedSince] =
      packageService.currentPackagePlan.mock.calls[0]!;
    expect(eventsReadAt).toBeGreaterThan(0);
    expect(loadedSince).toBeGreaterThanOrEqual(eventsReadAt);
    const row = written[0]!;
    expect(text(row.syncedThrough)).toContain("::timestamptz");
    expect(row).toMatchObject({
      lastError: null,
      failures: 0,
      failingSince: null,
    });
  });
});
