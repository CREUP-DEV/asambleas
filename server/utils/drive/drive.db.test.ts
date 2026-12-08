import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DRIVE, FakeDrive } from "../../testing/drive";
import type { Actor } from "../domain/actor";
import { DRIVE_FOLDER_MIME, DriveError, type DriveUpload } from "./client";
import { PROPERTY_ASSEMBLY, RETIRED_FOLDER_NAME } from "./sync";

/**
 * Opt-in check of the copy in Drive against a real database: what says that
 * the copy wrote into a folder (drive_written_roots, migration 0071, and the
 * shared predicate DRIVE_COPY_WRITTEN), the retraction of a draft whose
 * folder was bound again after «Dejar de copiar», the deletion's check while
 * a first sync is still uploading, the hourly check, the lock order between
 * a sync's first write and a deletion, and 0071's backfill:
 *
 *   DRIVE_DB_TEST=1 DATABASE_URL=postgres://drive_scratch:drive_scratch@localhost:5433/drive_scratch \
 *     pnpm exec vitest run server/utils/drive/drive.db.test.ts
 *
 * Only on a scratch or test database: it refuses to run (beforeAll throws)
 * unless a segment of the database's name in DATABASE_URL is `scratch` or
 * `test` (`drive_scratch`), with every migration applied. It makes its
 * own user and AGO assemblies (numbered from 90000 up) and deletes them at
 * the end with everything they held, their audit rows included. Google is
 * never called: Drive is a FakeDrive in memory (setDriveApiFactoryForTests)
 * under a made-up configuration, and building the real client fails the
 * test. The package
 * is stubbed: a plan from a fixed source while the assembly is not a draft,
 * its pieces written to a temporary folder. Skipped otherwise, and nothing
 * touching the database is imported then.
 */

vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client")>()),
  // Building the real client fails the test: only the FakeDrive talks here.
  DriveRestClient: function DriveRestClient() {
    throw new Error("drive.db.test.ts must never build the real Drive client");
  },
}));

vi.mock("../export/package/service", async () => {
  const { eq } = await import("drizzle-orm");
  const { planPackage } = await import("../export/package/plan");
  const { createTranslator, loadExportLabels } =
    await import("../export/labels");
  const { source } = await import("../../testing/drive");
  return {
    // The package's plan of the assembly as it is now: none for a draft,
    // which publishes nothing, as the real one answers.
    currentPackagePlan: async (assemblyId: string) => {
      const { db } = await import("../../db");
      const { assemblies } = await import("../../db/schema");
      const [row] = await db
        .select({ status: assemblies.status })
        .from(assemblies)
        .where(eq(assemblies.id, assemblyId));
      if (!row || row.status === "draft") return null;
      const base = source();
      const planned = {
        ...base,
        assembly: { ...base.assembly, id: assemblyId },
      };
      // As the real plan does before it names the pieces.
      await loadExportLabels("es");
      return {
        source: planned,
        plan: planPackage(
          planned,
          { locale: "es", editable: true, justified: true },
          createTranslator("es"),
        ),
      };
    },
    packagePrebuildScheduled: () => false,
    packageStatus: async () => ({ status: "ready" }),
    requestPackage: async () => ({ status: "ready" }),
  };
});

vi.mock("../export/package/sources", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  const piecesDir = mkdtempSync(join(tmpdir(), "drive-db-test-"));
  return {
    piecesDir,
    availablePackageEntries: async (
      _assemblyId: string,
      entries: unknown[],
    ) => ({
      entries,
      bytes: 0,
    }),
    // Every piece is on disk: its key as its bytes.
    sourcePath: (assemblyId: string, entry: { key: string }) => {
      const path = join(
        piecesDir,
        createHash("sha256").update(`${assemblyId}:${entry.key}`).digest("hex"),
      );
      writeFileSync(path, entry.key);
      return path;
    },
  };
});

const enabled = Boolean(process.env.DRIVE_DB_TEST);

/** The made-up configuration readDriveConfig reads (never Google's). */
const FAKE_DRIVE_ENV = {
  NUXT_DRIVE_SYNC: "true",
  NUXT_DRIVE_CLIENT_ID: "drive-db-test-client",
  NUXT_DRIVE_CLIENT_SECRET: "drive-db-test-secret",
  NUXT_DRIVE_REFRESH_TOKEN: "drive-db-test-token",
  NUXT_DRIVE_SHARED_DRIVE_ID: DRIVE,
};

/** The database's name in DATABASE_URL, or null when it has none. */
function databaseName(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

function isScratch(name: string | null): name is string {
  // A whole segment of the name (`drive_scratch`, `creup_test`), never
  // a word that only contains it (`creup_latest`).
  return name !== null && /(^|[_-])(scratch|test)([_-]|$)/i.test(name);
}

let drives = 0;
/** Ids no other scenario's drive uses: a folder serves one assembly only. */
function drivePrefix(): string {
  drives += 1;
  return `t${Date.now().toString(36)}d${drives}x`;
}

/** A drive with its type folder: each assembly gets its folders under it. */
function freshDrive(): { fake: FakeDrive; typeFolder: string } {
  const fake = new FakeDrive(drivePrefix());
  const typeFolder = fake.folder("01. AGO", DRIVE).id;
  return { fake, typeFolder };
}

/** The platform's files of the assembly that sit in no «Retirados». */
function placedOutsideRetired(fake: FakeDrive, assemblyId: string): string[] {
  const inRetired = (folderId: string | undefined): boolean => {
    let id = folderId;
    for (let depth = 0; id && depth < 32; depth += 1) {
      const folder = fake.files.get(id);
      if (!folder) return false;
      if (folder.name === RETIRED_FOLDER_NAME) return true;
      id = folder.parents[0];
    }
    return false;
  };
  return [...fake.files.values()]
    .filter(
      (file) =>
        file.appProperties[PROPERTY_ASSEMBLY] === assemblyId &&
        file.mimeType !== DRIVE_FOLDER_MIME &&
        !inRetired(file.parents[0]),
    )
    .map((file) => file.name)
    .sort();
}

/** The drive's files as they are, by id, to tell that nothing moved. */
function snapshot(fake: FakeDrive): Map<string, string> {
  return new Map(
    [...fake.files.values()].map((file) => [
      file.id,
      JSON.stringify([file.name, file.parents, file.trashed]),
    ]),
  );
}

describe.skipIf(!enabled)("the copy in Drive on a real database", () => {
  const made: string[] = [];
  let userId = "";
  let actor: Actor;
  let nextNumber = 90000;
  /** The drive the copy talks to now. */
  let current: FakeDrive | null = null;

  beforeAll(async () => {
    const name = databaseName();
    if (!isScratch(name)) {
      throw new Error(
        `drive.db.test.ts runs only on a scratch or test database (DATABASE_URL names ${name ?? "none"})`,
      );
    }
    for (const [key, value] of Object.entries(FAKE_DRIVE_ENV)) {
      vi.stubEnv(key, value);
    }
    const { db } = await import("../../db");
    const { users } = await import("../../db/schema");
    const { sql } = await import("drizzle-orm");
    const { setDriveApiFactoryForTests } = await import("./service");
    setDriveApiFactoryForTests(() => {
      if (!current) throw new Error("no FakeDrive set for this scenario");
      return current;
    });
    userId = `drive-db-test-${Date.now().toString(36)}`;
    await db.insert(users).values({
      id: userId,
      name: "Prueba de la copia en Drive",
      email: `${userId}@example.test`,
    });
    actor = {
      user: { id: userId, name: "Prueba de la copia en Drive", role: null },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [],
      can: () => true,
    } as unknown as Actor;
    const [row] = (
      await db.execute<{ max: number | null }>(
        sql`select max(number) as max from assemblies where type = 'AGO' and number >= 90000`,
      )
    ).rows;
    if (row?.max) nextNumber = Number(row.max) + 1;
  });

  afterAll(async () => {
    if (!enabled) return;
    const name = databaseName();
    if (!isScratch(name)) return;
    const { db } = await import("../../db");
    const { assemblies, auditLog, users } = await import("../../db/schema");
    const { inArray, eq } = await import("drizzle-orm");
    const { setDriveApiFactoryForTests } = await import("./service");
    // Never back to the real client.
    setDriveApiFactoryForTests(() => {
      throw new Error("the scenarios are over");
    });
    if (made.length > 0) {
      await db.delete(auditLog).where(inArray(auditLog.assemblyId, made));
      await db.delete(assemblies).where(inArray(assemblies.id, made));
    }
    if (userId) await db.delete(users).where(eq(users.id, userId));
    const sources = (await import("../export/package/sources")) as unknown as {
      piecesDir: string;
    };
    const { rmSync } = await import("node:fs");
    rmSync(sources.piecesDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    await db.$client.end();
  });

  /** A new AGO of its own, convened (with its event) unless said otherwise. */
  async function makeAssembly(
    status: "draft" | "convened" = "convened",
  ): Promise<{ id: string; type: string; number: number }> {
    const { db } = await import("../../db");
    const { assemblies } = await import("../../db/schema");
    const number = nextNumber++;
    const [row] = await db
      .insert(assemblies)
      .values({
        number,
        type: "AGO",
        status: "draft",
        startDate: new Date("2026-11-18T09:00:00Z"),
        endDate: new Date("2026-11-22T14:00:00Z"),
        location: "Universidad de León",
      })
      .returning({ id: assemblies.id });
    made.push(row!.id);
    if (status === "convened") await moveTo(row!.id, "convened");
    return { id: row!.id, type: "AGO", number };
  }

  /** The assembly's status changed, with the event the platform records. */
  async function moveTo(
    assemblyId: string,
    to: "draft" | "convened",
  ): Promise<void> {
    const { db } = await import("../../db");
    const { assemblies, events } = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ status: assemblies.status })
        .from(assemblies)
        .where(eq(assemblies.id, assemblyId))
        .for("update");
      await tx
        .update(assemblies)
        .set({ status: to })
        .where(eq(assemblies.id, assemblyId));
      await tx.insert(events).values({
        assemblyId,
        entityType: "assembly",
        entityId: assemblyId,
        type: "assembly_status_changed",
        payload: { from: before?.status, to },
      });
    });
  }

  async function bind(
    assembly: { id: string; type: string; number: number },
    folderId: string,
  ) {
    const { bindAssemblyDrive, loadAssemblyDrive } = await import("./service");
    const { boundAt } = await loadAssemblyDrive(assembly.id);
    return bindAssemblyDrive(
      actor,
      assembly,
      { folder: folderId, boundAt },
      null as never,
    );
  }

  async function unbind(assemblyId: string) {
    const { loadAssemblyDrive, unbindAssemblyDrive } =
      await import("./service");
    const { boundAt } = await loadAssemblyDrive(assemblyId);
    return unbindAssemblyDrive(actor, assemblyId, { boundAt }, null as never);
  }

  it("retires the copy in a folder bound again after «Dejar de copiar», and blocks the deletion until then", async () => {
    const service = await import("./service");
    const { assembliesBehind } = await import("./queue");
    const assembly = await makeAssembly();
    const { fake, typeFolder } = freshDrive();
    current = fake;
    const folderX = fake.folder("Carpeta de prueba X", typeFolder);

    const bound = await bind(assembly, folderX.id);
    // A person's folder for the first item: the sync adopts it.
    const { db } = await import("../../db");
    const { driveAssemblies } = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    const [binding] = await db
      .select()
      .from(driveAssemblies)
      .where(eq(driveAssemblies.assemblyId, assembly.id));
    const theirs = fake.folder(
      "1. Aprobacion de resoluciones",
      binding!.documentationFolderId,
    );
    expect(bound.copyWritten).toBe(false);
    expect(await service.runDriveSync(assembly.id)).toMatchObject({
      status: "done",
    });
    const copied = placedOutsideRetired(fake, assembly.id);
    expect(copied.length).toBeGreaterThan(3);
    expect(
      [...fake.files.values()].some((file) => file.parents.includes(theirs.id)),
    ).toBe(true);

    // Back in draft, the copy stopped, the same folder bound again before
    // any retraction ran.
    await moveTo(assembly.id, "draft");
    await unbind(assembly.id);
    const again = await bind(assembly, folderX.id);
    expect(again.lastAttemptAt).toBeNull();
    expect(again.copyWritten).toBe(true);
    expect(await service.driveRetractionPending(assembly.id)).toBe(true);
    // (d) The hourly check comes for it.
    expect(await assembliesBehind()).toContain(assembly.id);

    // The retraction finds the files by their marks, drive_folders gone.
    expect(await service.runDriveSync(assembly.id)).toMatchObject({
      status: "done",
    });
    expect(placedOutsideRetired(fake, assembly.id)).toEqual([]);
    // The person's folder stays where it was, with a «Retirados» inside.
    expect(fake.files.get(theirs.id)!.parents).toEqual([
      binding!.documentationFolderId,
    ]);
    expect(
      [...fake.files.values()].some(
        (file) =>
          file.name === RETIRED_FOLDER_NAME && file.parents.includes(theirs.id),
      ),
    ).toBe(true);
    expect(await service.driveRetractionPending(assembly.id)).toBe(false);
    expect(await assembliesBehind()).not.toContain(assembly.id);
    // Draft and retired: the line says so.
    expect((await service.loadAssemblyDrive(assembly.id)).copyWritten).toBe(
      true,
    );
  });

  it("starts a fresh folder hidden, deletable, and leaves the folder written before as it is", async () => {
    const service = await import("./service");
    const { assembliesBehind } = await import("./queue");
    const assembly = await makeAssembly();
    const { fake, typeFolder } = freshDrive();
    current = fake;
    const folderX = fake.folder("Carpeta de prueba X", typeFolder);
    const folderY = fake.folder("Carpeta de prueba Y", typeFolder);

    await bind(assembly, folderX.id);
    await service.runDriveSync(assembly.id);
    await moveTo(assembly.id, "draft");
    await unbind(assembly.id);
    const before = snapshot(fake);
    const fresh = await bind(assembly, folderY.id);

    expect(fresh.copyWritten).toBe(false);
    expect(await service.driveRetractionPending(assembly.id)).toBe(false);
    expect(await assembliesBehind()).not.toContain(assembly.id);
    expect(await service.runDriveSync(assembly.id)).toEqual({
      status: "hidden",
    });
    // X is untouched, and only the bind's «01»/«02» were made under Y.
    const after = snapshot(fake);
    for (const [id, state] of before) expect(after.get(id)).toBe(state);
    const added = [...after.keys()].filter((id) => !before.has(id));
    expect(added.map((id) => fake.files.get(id)!.parents[0])).toEqual([
      folderY.id,
      folderY.id,
    ]);
    expect(placedOutsideRetired(fake, assembly.id).length).toBeGreaterThan(3);
  });

  it("refuses the deletion of a draft whose first sync is still uploading", async () => {
    const service = await import("./service");
    const assembly = await makeAssembly();
    const seen: {
      pending?: boolean;
      lastAttemptAt?: string | null;
      copyWritten?: boolean;
    } = {};
    /** Stops at its third upload, the assembly moved back to draft meanwhile. */
    class StoppingDrive extends FakeDrive {
      uploads = 0;
      override async uploadFile(input: DriveUpload) {
        this.uploads += 1;
        if (this.uploads === 3) {
          await moveTo(assembly.id, "draft");
          seen.pending = await service.driveRetractionPending(assembly.id);
          const drive = await service.loadAssemblyDrive(assembly.id);
          seen.lastAttemptAt = drive.lastAttemptAt;
          seen.copyWritten = drive.copyWritten;
          throw new DriveError("unavailable", 503);
        }
        return super.uploadFile(input);
      }
    }
    const fake = new StoppingDrive(drivePrefix());
    current = fake;
    const typeFolder = fake.folder("01. AGO", DRIVE).id;
    const folder = fake.folder("Carpeta de prueba Z", typeFolder);
    await bind(assembly, folder.id);

    await expect(service.runDriveSync(assembly.id)).rejects.toBeInstanceOf(
      DriveError,
    );
    // While it uploaded, nothing had set last_attempt_at, and yet:
    expect(seen).toEqual({
      pending: true,
      lastAttemptAt: null,
      copyWritten: true,
    });
    expect(placedOutsideRetired(fake, assembly.id)).toHaveLength(2);
    // The retraction then takes back what it uploaded.
    expect(await service.runDriveSync(assembly.id)).toMatchObject({
      status: "done",
    });
    expect(placedOutsideRetired(fake, assembly.id)).toEqual([]);
    expect(await service.driveRetractionPending(assembly.id)).toBe(false);
  });

  it("makes a sync's first write wait for a deletion holding the assembly's row, which it then finds gone", async () => {
    const service = await import("./service");
    const { DriveSyncAborted } = await import("./sync");
    const { db } = await import("../../db");
    const { assemblies } = await import("../../db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const assembly = await makeAssembly();
    const { fake, typeFolder } = freshDrive();
    current = fake;
    const folder = fake.folder("Carpeta de prueba W", typeFolder);
    await bind(assembly, folder.id);
    const madeByBind = fake.files.size;
    const callsByBind = fake.calls.length;

    let sync: Promise<unknown> | null = null;
    await db.transaction(async (tx) => {
      // As the deletion does (index.delete.ts): the row, then the check.
      await tx
        .select({ id: assemblies.id })
        .from(assemblies)
        .where(eq(assemblies.id, assembly.id))
        .for("update");
      expect(await service.driveRetractionPending(assembly.id, tx)).toBe(false);
      sync = service.runDriveSync(assembly.id).catch((error) => error);
      // The sync is held at its first write, on the assembly's row.
      const deadline = Date.now() + 20_000;
      for (;;) {
        const { rows } = await db.execute<{ waiting: number }>(sql`
          select count(*)::int as waiting from pg_stat_activity
          where datname = current_database()
            and wait_event_type = 'Lock'
            and query ilike '%for key share%'
        `);
        if ((rows[0]?.waiting ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error("the sync never waited");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(fake.files.size).toBe(madeByBind);
      await tx.delete(assemblies).where(eq(assemblies.id, assembly.id));
    });
    expect(await sync).toBeInstanceOf(DriveSyncAborted);
    // Nothing made, uploaded or moved after the bind's «01»/«02».
    expect(fake.files.size).toBe(madeByBind);
    expect(
      fake.calls
        .slice(callsByBind)
        .filter((call) => /^(upload|mkdir|meta|update):/.test(call)),
    ).toEqual([]);
  });

  it("backfills a written folder for every binding a sync ran for (0071, and again at every boot)", async () => {
    const { readFileSync } = await import("node:fs");
    const { db } = await import("../../db");
    const { driveAssemblies, driveWrittenRoots } =
      await import("../../db/schema");
    const { and, eq, sql } = await import("drizzle-orm");
    const migration = readFileSync(
      new URL("../../../drizzle/0071_drive_written_roots.sql", import.meta.url),
      "utf8",
    );
    const backfill = migration
      .split("--> statement-breakpoint")
      .map((statement) =>
        statement
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim(),
      )
      .find((statement) => statement.startsWith("INSERT INTO"));
    expect(backfill).toBeDefined();

    const synced = await makeAssembly();
    const never = await makeAssembly();
    await db.insert(driveAssemblies).values([
      {
        assemblyId: synced.id,
        rootFolderId: `backfill-root-${synced.id}`,
        convocationFolderId: `backfill-01-${synced.id}`,
        documentationFolderId: `backfill-02-${synced.id}`,
        lastAttemptAt: new Date("2026-12-01T10:00:00Z"),
      },
      {
        assemblyId: never.id,
        rootFolderId: `backfill-root-${never.id}`,
        convocationFolderId: `backfill-01-${never.id}`,
        documentationFolderId: `backfill-02-${never.id}`,
      },
    ]);
    const rowsOf = (assemblyId: string, rootFolderId: string) =>
      db
        .select({ assemblyId: driveWrittenRoots.assemblyId })
        .from(driveWrittenRoots)
        .where(
          and(
            eq(driveWrittenRoots.assemblyId, assemblyId),
            eq(driveWrittenRoots.rootFolderId, rootFolderId),
          ),
        );
    // Run twice: the second finds them there (on conflict do nothing).
    await db.execute(sql.raw(backfill!));
    await db.execute(sql.raw(backfill!));
    expect(await rowsOf(synced.id, `backfill-root-${synced.id}`)).toHaveLength(
      1,
    );
    expect(await rowsOf(never.id, `backfill-root-${never.id}`)).toHaveLength(0);

    // A binding the previous release synced after 0071 ran: it sets
    // last_attempt_at only. The boot's backfill records its folder, once.
    const { backfillDriveWrittenRoots } = await import("./service");
    const late = await makeAssembly();
    await db.insert(driveAssemblies).values({
      assemblyId: late.id,
      rootFolderId: `backfill-root-${late.id}`,
      convocationFolderId: `backfill-01-${late.id}`,
      documentationFolderId: `backfill-02-${late.id}`,
      lastAttemptAt: new Date("2026-12-07T10:00:00Z"),
    });
    expect(await rowsOf(late.id, `backfill-root-${late.id}`)).toHaveLength(0);
    expect(await backfillDriveWrittenRoots()).toBeGreaterThanOrEqual(1);
    expect(await rowsOf(late.id, `backfill-root-${late.id}`)).toHaveLength(1);
    expect(await backfillDriveWrittenRoots()).toBe(0);
    expect(await rowsOf(never.id, `backfill-root-${never.id}`)).toHaveLength(0);
  });
});
