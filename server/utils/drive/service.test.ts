import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  DRIVE_FOLDER_BOUND_REASON,
  DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
} from "../../../shared/constants/errorReasons";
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
/** What an update of a row throws instead, as Postgres would. */
const writeError = vi.hoisted(() => ({ value: null as unknown }));
/** Runs as the latest event's read (latestEventAt) answers. */
const eventsRead = vi.hoisted(() => ({ hook: () => {} }));
/** The binding's row as each test sets it: synced before, or never. */
const binding = vi.hoisted(() => ({
  assemblyId: "a1",
  rootFolderId: "root",
  convocationFolderId: "convocation",
  documentationFolderId: "documentation",
  root: "root",
  rootFolderName: "20261119 80 AGO ULE",
  boundAt: new Date("2026-11-30T10:00:00Z"),
  lastAttemptAt: null as Date | null,
  syncedAt: null as Date | null,
}));
/**
 * The assembly's status, read when the package answers no plan, and its
 * number and type, read to name the holder of a bound folder.
 */
const assemblyRow = vi.hoisted(() => ({
  status: "convened",
  number: 79,
  type: "AGO",
}));
/** The folders a copy writes into (drive_folders), as a bind reads them. */
const knownFolders = vi.hoisted(() => [] as { folderId: string }[]);
/** What a raw statement (db.execute) answers. */
const execute = vi.hoisted(() => vi.fn());
/**
 * Whether the copy may have written into the bound folder, as the shared
 * predicate (DRIVE_COPY_WRITTEN) answers for a raw statement.
 */
const copyWritten = vi.hoisted(() => ({ value: false }));
/** The row locks taken, by table and strength, in order. */
const locks = vi.hoisted(() => [] as string[]);
/** What was inserted, by table. */
const inserted = vi.hoisted(() => [] as { table: unknown; values: unknown }[]);
/** The server's Drive configuration, or none. */
const config = vi.hoisted(() => ({
  value: { sharedDriveId: "drive" } as object | null,
}));

vi.mock("../../db", async () => {
  const schema = await import("../../db/schema");
  const latestEvent = () => {
    eventsRead.hook();
    return [{ at: "2026-12-06 10:00:00.123456+00" }];
  };
  const tableName = (table: unknown) =>
    table === schema.driveAssemblies
      ? "drive_assemblies"
      : table === schema.assemblies
        ? "assemblies"
        : "other";
  /** A query: every call returns it, and awaiting it answers its rows. */
  const query = (rows: () => unknown[], on?: unknown) => {
    const chain: Record<string, unknown> = {};
    for (const name of [
      "from",
      "where",
      "for",
      "innerJoin",
      "values",
      "limit",
      "onConflictDoNothing",
      "onConflictDoUpdate",
    ]) {
      chain[name] = (table?: unknown) => {
        if (name === "from") {
          return query(
            () =>
              table === schema.driveAssemblies
                ? [{ ...binding }]
                : table === schema.events
                  ? latestEvent()
                  : table === schema.assemblies
                    ? [{ ...assemblyRow }]
                    : table === schema.driveFolders
                      ? [...knownFolders]
                      : [],
            table,
          );
        }
        if (name === "for") locks.push(`${tableName(on)}:${String(table)}`);
        if (name === "values") inserted.push({ table: on, values: table });
        return chain;
      };
    }
    chain.then = (resolve: (rows: unknown[]) => unknown) => resolve(rows());
    return chain;
  };
  const db = {
    execute,
    select: () => query(() => []),
    insert: (table: unknown) => query(() => [], table),
    delete: () => query(() => []),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        if (writeError.value) throw writeError.value;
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
  readDriveConfig: () => config.value,
}));
const planDrive = vi.hoisted(() => vi.fn(() => ({ folders: [], files: [] })));
vi.mock("./plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./plan")>()),
  planDrive,
}));
vi.mock("./sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sync")>()),
  assertBoundFolders: vi.fn(),
  syncDrive,
}));

const { DriveSyncInterrupted, emptyDriveSummary } = await import("./sync");
const {
  DRIVE_PACKAGE_RETRY_MS,
  askForPackagePieces,
  bindAssemblyDrive,
  driveFailureAfterSync,
  driveRetractionPending,
  runDriveSync,
  setDriveApiFactoryForTests,
} = await import("./service");
const { db } = await import("../../db");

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
  writeError.value = null;
  eventsRead.hook = () => {};
  binding.assemblyId = "a1";
  binding.rootFolderId = "root";
  binding.lastAttemptAt = null;
  binding.syncedAt = null;
  assemblyRow.status = "convened";
  knownFolders.length = 0;
  config.value = { sharedDriveId: "drive" };
  copyWritten.value = false;
  locks.length = 0;
  inserted.length = 0;
  execute.mockReset();
  // The retraction's test (isRetraction) and the panel's copyWritten.
  execute.mockImplementation(async () => ({
    rows: [{ status: assemblyRow.status, written: copyWritten.value }],
  }));
  for (const fn of [
    ...Object.values(packageService),
    ...Object.values(sources),
    syncDrive,
  ]) {
    fn.mockReset();
  }
  planDrive.mockClear();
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

  it("stops before the next write at shutdown, without recording a failure", async () => {
    sources.availablePackageEntries.mockResolvedValue({ entries: [] });
    const stopping = new AbortController();
    syncDrive.mockImplementation(async (input: DriveSyncInput) => {
      await input.guard!();
      // Checked at every write, the binding only every few seconds.
      stopping.abort();
      await input.guard!();
    });
    await expect(
      runDriveSync(nextAssembly(), { signal: stopping.signal }),
    ).rejects.toThrow(DriveSyncInterrupted);
    expect(written).toEqual([]);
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

describe("runDriveSync of an assembly back in draft", () => {
  /** A retirement the empty plan brings about. */
  const RETIRED: DriveSyncResult = {
    operations: [{ kind: "retire", slot: "agenda", name: "80AGO_ODD.pdf" }],
    summary: { ...emptyDriveSummary(), retired: 1 },
    deferred: [],
  };

  beforeEach(() => {
    packageService.currentPackagePlan.mockResolvedValue(null);
    assemblyRow.status = "draft";
    binding.lastAttemptAt = new Date("2026-12-01T10:00:00Z");
    binding.syncedAt = new Date("2026-12-01T10:00:00Z");
    copyWritten.value = true;
    syncDrive.mockResolvedValue(RETIRED);
  });

  it("retires what a copy before put in Drive, with an empty plan, and clears the failures", async () => {
    const outcome = await runDriveSync(nextAssembly());
    expect(outcome).toEqual({ status: "done", result: RETIRED });
    expect(syncDrive).toHaveBeenCalledTimes(1);
    expect(syncDrive.mock.calls[0]![0]).toMatchObject({
      plan: { folders: [], files: [] },
      dryRun: false,
    });
    expect(planDrive).not.toHaveBeenCalled();
    expect(sources.availablePackageEntries).not.toHaveBeenCalled();
    expect(packageService.packageStatus).not.toHaveBeenCalled();
    expect(packageService.requestPackage).not.toHaveBeenCalled();
    expect(written).toHaveLength(1);
    const row = written[0]!;
    expect(row).toMatchObject({
      lastError: null,
      failures: 0,
      failingSince: null,
    });
    expect(row.syncedAt).toBeInstanceOf(Date);
    expect(text(row.syncedThrough)).toContain("::timestamptz");
  });

  it("leaves a copy never finished as never copied", async () => {
    binding.syncedAt = null;
    await runDriveSync(nextAssembly());
    expect(written).toHaveLength(1);
    expect(written[0]).not.toHaveProperty("syncedAt");
    expect(written[0]!.lastAttemptAt).toBeInstanceOf(Date);
  });

  it("retires the copy in a folder bound again after «Dejar de copiar», before any sync of this binding", async () => {
    binding.lastAttemptAt = null;
    binding.syncedAt = null;
    const outcome = await runDriveSync(nextAssembly());
    expect(outcome).toEqual({ status: "done", result: RETIRED });
    expect(syncDrive.mock.calls[0]![0]).toMatchObject({
      plan: { folders: [], files: [] },
    });
    // Decided by the status and the shared predicate, for this binding's
    // folder, never by lastAttemptAt alone.
    const query = new PgDialect().sqlToQuery(
      execute.mock.calls.find(([statement]) =>
        new PgDialect().sqlToQuery(statement).sql.includes("join assemblies a"),
      )![0],
    );
    const folded = query.sql.replace(/\s+/g, " ");
    expect(folded).toContain("select a.status, (d.last_attempt_at is not null");
    expect(folded).toContain("from drive_written_roots w");
    expect(folded).toContain("w.root_folder_id = d.root_folder_id");
    expect(folded).toContain("and d.root_folder_id = $2");
    expect(query.params).toEqual([expect.any(String), "root"]);
  });

  it("touches nothing for a draft the copy never wrote for: nothing of it is in Drive", async () => {
    binding.lastAttemptAt = null;
    binding.syncedAt = null;
    copyWritten.value = false;
    await expect(runDriveSync(nextAssembly())).resolves.toEqual({
      status: "hidden",
    });
    expect(syncDrive).not.toHaveBeenCalled();
    expect(written).toHaveLength(0);
  });

  it("never retires a copy only because the package answered no plan", async () => {
    assemblyRow.status = "convened";
    await expect(runDriveSync(nextAssembly())).resolves.toEqual({
      status: "hidden",
    });
    expect(syncDrive).not.toHaveBeenCalled();
    expect(written).toHaveLength(0);
  });

  it("shows the retirements in a dry run and writes nothing", async () => {
    const outcome = await runDriveSync(nextAssembly(), { dryRun: true });
    expect(outcome).toEqual({ status: "done", result: RETIRED });
    expect(syncDrive.mock.calls[0]![0]).toMatchObject({
      plan: { folders: [], files: [] },
      dryRun: true,
    });
    expect(written).toHaveLength(0);
  });
});

describe("driveRetractionPending", () => {
  /** The statement as Postgres gets it, its whitespace folded. */
  function rendered(): { sql: string; params: unknown[] } {
    const query = new PgDialect().sqlToQuery(execute.mock.calls.at(-1)![0]);
    return { sql: query.sql.replace(/\s+/g, " "), params: query.params };
  }

  it("reads only the binding's syncs and the assembly's latest move into draft", async () => {
    execute.mockResolvedValueOnce({ rows: [{ pending: true }] });
    await expect(driveRetractionPending(db, "a1")).resolves.toBe(true);
    const { sql, params } = rendered();
    expect(params).toEqual(["a1"]);
    expect(sql).toContain("where d.assembly_id = $1");
    // The copy may have written into this binding's folder: a sync ran or
    // failed for it, or one began writing there (kept across an unbind).
    expect(sql).toContain(
      "and (d.last_attempt_at is not null or exists ( select 1 from drive_written_roots w where w.assembly_id = d.assembly_id and w.root_folder_id = d.root_folder_id ))",
    );
    // Only the move into draft, never any later edit of the draft.
    expect(sql).toContain("e.type = 'assembly_status_changed'");
    expect(sql).toContain("e.payload->>'to' = 'draft'");
    expect(sql).not.toContain("entity_type");
    // No complete sync since that move, or none ever.
    expect(sql).toContain(
      "e.created_at > coalesce(d.synced_through, '-infinity'::timestamptz)",
    );
  });

  it("answers false when the statement does", async () => {
    execute.mockResolvedValueOnce({ rows: [{ pending: false }] });
    await expect(driveRetractionPending(db, "a1")).resolves.toBe(false);
    execute.mockResolvedValueOnce({ rows: [] });
    await expect(driveRetractionPending(db, "a1")).resolves.toBe(false);
  });

  it("is never pending without the server's Drive account", async () => {
    config.value = null;
    await expect(driveRetractionPending(db, "a1")).resolves.toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("reads through the executor it is given: the deletion's transaction", async () => {
    const tx = { execute: vi.fn(async () => ({ rows: [{ pending: true }] })) };
    await expect(driveRetractionPending(tx as never, "a1")).resolves.toBe(true);
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("the sync's record of a folder written to (markWritten)", () => {
  /** The store a sync of the bound assembly gets. */
  async function storeOfASync() {
    sources.availablePackageEntries.mockResolvedValue({
      entries: [],
      bytes: 0,
    });
    await runDriveSync(nextAssembly());
    return (syncDrive.mock.calls[0]![0] as DriveSyncInput).store;
  }

  it("locks the assembly's row before the binding's, then records the folder", async () => {
    const store = await storeOfASync();
    locks.length = 0;
    await store.markWritten();
    // The order a deletion takes them in (FOR UPDATE on the assembly, then
    // its binding with the cascade): never the other way round.
    expect(locks).toEqual(["assemblies:key share", "drive_assemblies:share"]);
    const { driveWrittenRoots } = await import("../../db/schema");
    expect(inserted.at(-1)).toEqual({
      table: driveWrittenRoots,
      values: { assemblyId: expect.any(String), rootFolderId: "root" },
    });
  });

  it("stops the sync, recording nothing, once the assembly is bound elsewhere", async () => {
    const store = await storeOfASync();
    inserted.length = 0;
    binding.root = "elsewhere";
    await expect(store.markWritten()).rejects.toThrow("binding changed");
    expect(inserted).toHaveLength(0);
    binding.root = "root";
  });

  it("saves a folder in the same order: the assembly's row, then the binding's", async () => {
    const store = await storeOfASync();
    locks.length = 0;
    inserted.length = 0;
    const folder = {
      slot: "item:item-1",
      folderId: "f1",
      name: "1. Punto",
      parentFolderId: "root",
      adopted: true,
    };
    await store.save(folder);
    // The folder's row checks its foreign key on the assembly (KEY SHARE):
    // the binding first would deadlock with a deletion's cascade.
    expect(locks).toEqual(["assemblies:key share", "drive_assemblies:share"]);
    const { driveFolders } = await import("../../db/schema");
    expect(inserted).toEqual([
      {
        table: driveFolders,
        values: { assemblyId: expect.any(String), ...folder },
      },
    ]);
  });
});

describe("bindAssemblyDrive", () => {
  const OLD = "folderOld0000";
  const NEW = "folderNew0000";
  /** A folder pasted at the drive's top. */
  const TOP = "folderTop0000";
  const folder = (id: string, name: string, parents: string[] = ["ago"]) => ({
    id,
    name,
    mimeType: "application/vnd.google-apps.folder",
    driveId: "drive",
    parents,
    trashed: false,
    appProperties: {},
  });
  /** What the bind asked of Drive besides reading the pasted folder. */
  let driveCalls: string[] = [];

  beforeEach(() => {
    binding.rootFolderId = OLD;
    binding.lastAttemptAt = new Date("2026-12-01T10:00:00Z");
    binding.syncedAt = new Date("2026-12-01T10:00:00Z");
    driveCalls = [];
    setDriveApiFactoryForTests(
      () =>
        ({
          getFile: async (id: string) =>
            id === TOP
              ? folder(id, "01. AGO", ["drive"])
              : folder(id, "20261119 80 AGO ULE"),
          listChildren: async (parent: string) => {
            driveCalls.push(`list:${parent}`);
            return [
              folder(`${parent}-1`, "01. Convocatorias", [parent]),
              folder(`${parent}-2`, "02. Documentación", [parent]),
            ];
          },
          createFolder: async (input: { name: string }) => {
            driveCalls.push(`mkdir:${input.name}`);
            return folder("made", input.name);
          },
        }) as never,
    );
  });

  const bind = (folderId: string) =>
    bindAssemblyDrive(
      { user: { id: "secretaria" } } as never,
      { id: "a1", type: "AGO", number: 80 },
      { folder: folderId, boundAt: binding.boundAt.toISOString() },
      {} as never,
    );

  it("refuses a folder at the drive's top before anything is read under it or made", async () => {
    await expect(bind(TOP)).rejects.toMatchObject({
      statusCode: 422,
      data: { reason: DRIVE_FOLDER_NOT_ASSEMBLY_REASON, kind: "top_level" },
    });
    expect(driveCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it("refuses a folder another assembly is bound to, before anything is made", async () => {
    binding.assemblyId = "a2";
    binding.rootFolderId = NEW;
    await expect(bind(NEW)).rejects.toMatchObject({
      statusCode: 409,
      data: {
        reason: DRIVE_FOLDER_BOUND_REASON,
        holder: { number: 79, type: "AGO" },
      },
    });
    expect(driveCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it("refuses a folder a copy writes into, an adopted «N. Título.» with no marks included", async () => {
    knownFolders.push({ folderId: NEW });
    await expect(bind(NEW)).rejects.toMatchObject({
      statusCode: 422,
      data: { reason: DRIVE_FOLDER_NOT_ASSEMBLY_REASON, kind: "inner_folder" },
    });
    expect(driveCalls).toEqual([]);
    expect(written).toEqual([]);
  });

  it("refuses a bound assembly's «02» whatever it is called now", async () => {
    binding.assemblyId = "a2";
    await expect(bind("documentation")).rejects.toMatchObject({
      statusCode: 422,
      data: { reason: DRIVE_FOLDER_NOT_ASSEMBLY_REASON, kind: "inner_folder" },
    });
    expect(driveCalls).toEqual([]);
  });

  it("answers drive_folder_bound when the unique index catches a bind made meanwhile", async () => {
    writeError.value = Object.assign(new Error("duplicate key"), {
      cause: {
        code: "23505",
        constraint: "drive_assemblies_root_folder_unique",
      },
    });
    await expect(bind(NEW)).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: DRIVE_FOLDER_BOUND_REASON },
    });
  });

  it("lets any other unique violation through as it is", async () => {
    const error = Object.assign(new Error("duplicate key"), {
      cause: { code: "23505", constraint: "drive_assemblies_pkey" },
    });
    writeError.value = error;
    await expect(bind(NEW)).rejects.toBe(error);
  });

  it("starts another folder never synced, its last attempt included: nothing of the copy is there", async () => {
    await bind(NEW);
    expect(written.at(-1)).toMatchObject({
      rootFolderId: NEW,
      convocationFolderId: `${NEW}-1`,
      documentationFolderId: `${NEW}-2`,
      syncedAt: null,
      syncedThrough: null,
      lastAttemptAt: null,
      failures: 0,
      failingSince: null,
    });
  });

  it("keeps the syncs of the same folder bound again", async () => {
    await bind(OLD);
    const row = written.at(-1)!;
    expect(row.rootFolderId).toBe(OLD);
    expect(row).not.toHaveProperty("lastAttemptAt");
    expect(row).not.toHaveProperty("syncedAt");
  });
});
