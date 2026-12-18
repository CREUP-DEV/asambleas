import { createError } from "h3";
import { and, desc, eq, sql } from "drizzle-orm";
import type { ConvocationVersionDto } from "~~/shared/types/api";
import { db } from "../../db";
import { assemblies, events } from "../../db/schema";
import { notFound } from "../core/http";
import type { Actor } from "./actor";
import { lockAssembly } from "./agendaWrites";
import type { AssemblyRow } from "./assemblies";
import {
  PDF_URL_PREFIX,
  removeStoredPdf,
  STORED_PDF_NAME,
  storePdf,
  type UploadedFile,
} from "./documents";
import { recordEvent, type Executor } from "./events";
import {
  buildOptimisticLockCondition,
  staleWriteError,
} from "../optimisticLock";

/**
 * The signed convocatoria of an assembly, uploaded as a PDF by Secretaría.
 * Stored beside the documents' PDFs (same directory, random names) but
 * served by its own route, /api/uploads/convocations/[filename], which asks
 * only that the reader sees the assembly; the ones it replaced (UXS-15), only
 * that the reader manages assemblies and sees that one.
 */
export const CONVOCATION_URL_PREFIX = "/api/uploads/convocations/";

/** `payload->>'previousFileUrl'` of a `convocation_uploaded` event. */
const PREVIOUS_FILE_URL = sql<
  string | null
>`${events.payload}->>'previousFileUrl'`;

/** `payload->>'fileUrl'` of a `convocation_version_deleted` event. */
const DELETED_FILE_URL = sql<string | null>`${events.payload}->>'fileUrl'`;

const VERSION_NOT_FOUND_MESSAGE = "Versión de la convocatoria no encontrada";

const STALE_ASSEMBLY_MESSAGE =
  "La asamblea ha cambiado mientras la editabas. Recarga e inténtalo de nuevo";

/** The stored name of a convocation URL, or null if it is not one. */
export function convocationStoredName(
  fileUrl: string | null | undefined,
): string | null {
  if (!fileUrl?.startsWith(CONVOCATION_URL_PREFIX)) return null;
  const name = fileUrl.slice(CONVOCATION_URL_PREFIX.length);
  return STORED_PDF_NAME.test(name) ? name : null;
}

/** Best-effort removal of a convocation PDF nobody points to any more. */
export async function removeConvocationPdf(
  fileUrl: string | null | undefined,
): Promise<void> {
  const name = convocationStoredName(fileUrl);
  if (name) await removeStoredPdf(`${PDF_URL_PREFIX}${name}`);
}

function readUpdatedAt(value: string | undefined): string | undefined {
  const updatedAt = value?.trim() || undefined;
  if (updatedAt && Number.isNaN(new Date(updatedAt).getTime())) {
    throw createError({ statusCode: 400, message: "Datos no válidos" });
  }
  return updatedAt;
}

/**
 * Stores the signed convocatoria (validated as a PDF by `storePdf`) and
 * points the assembly to it, replacing the one before. The file before is
 * kept on disk, never deleted (UXS-15): the PDF published at the convocation
 * is what was sent, and an erratum must not lose it. `convocation_uploaded`
 * records where it is (`previousFileUrl`, `previousFileName`,
 * `previousUploadedAt`: never shown in the activity, which lists only
 * `fileName` and `replaced`; managers list them with
 * loadConvocationVersions), and deleting the assembly removes it with the
 * current one (previousConvocationFiles).
 */
export async function attachConvocationFile(
  actor: Actor,
  assembly: AssemblyRow,
  file: UploadedFile,
): Promise<void> {
  const updatedAt = readUpdatedAt(file.fields.updatedAt);
  const stored = await storePdf(file);
  const fileUrl = `${CONVOCATION_URL_PREFIX}${stored.fileUrl.slice(PDF_URL_PREFIX.length)}`;
  try {
    await db.transaction(async (tx) => {
      // The one it replaces, as committed: kept, and named in the event.
      // NO KEY UPDATE, as lockAssembly (ARQ-30): it still serializes two
      // uploads, a version's deletion and the assembly's (FOR UPDATE), and
      // no longer holds up the foreign key checks (KEY SHARE) of the room's
      // writes, which nothing here needs to wait for.
      const [before] = await tx
        .select({
          fileUrl: assemblies.convocationFileUrl,
          fileName: assemblies.convocationFileName,
          uploadedAt: assemblies.convocationUploadedAt,
        })
        .from(assemblies)
        .where(eq(assemblies.id, assembly.id))
        .for("no key update");
      const [row] = await tx
        .update(assemblies)
        .set({
          convocationFileUrl: fileUrl,
          convocationFileName: stored.fileName,
          convocationUploadedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(assemblies.id, assembly.id),
            buildOptimisticLockCondition(assemblies.updatedAt, updatedAt),
          ),
        )
        .returning({ id: assemblies.id });
      if (!row) {
        throw staleWriteError(STALE_ASSEMBLY_MESSAGE);
      }
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "assembly",
        entityId: assembly.id,
        type: "convocation_uploaded",
        payload: {
          fileName: stored.fileName,
          replaced: Boolean(before?.fileUrl),
          ...(before?.fileUrl
            ? {
                previousFileUrl: before.fileUrl,
                previousFileName: before.fileName,
                previousUploadedAt: before.uploadedAt?.toISOString() ?? null,
              }
            : {}),
        },
        actor,
      });
    });
  } catch (error) {
    await removeStoredPdf(stored.fileUrl);
    throw error;
  }
}

/**
 * The convocatorias an assembly had before its current one, kept on disk
 * when they were replaced (`previousFileUrl` of `convocation_uploaded`):
 * read before the assembly is deleted, since its events cascade with it, so
 * their files go too.
 */
export async function previousConvocationFiles(
  executor: Executor,
  assemblyId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ fileUrl: PREVIOUS_FILE_URL })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, assemblyId),
        eq(events.type, "convocation_uploaded"),
      ),
    );
  return rows
    .map((row) => row.fileUrl)
    .filter((url): url is string => convocationStoredName(url) !== null);
}

/**
 * The convocatoria a `convocation_uploaded` event says it replaced, or null
 * when it replaced none (or names no stored convocation file). Pure: the
 * payload is read as stored, `replacedAt` is when the event happened.
 */
export function replacedConvocation(
  payload: Record<string, unknown> | null | undefined,
  replacedAt: Date,
): ConvocationVersionDto | null {
  const url = payload?.previousFileUrl;
  if (typeof url !== "string") return null;
  const storedName = convocationStoredName(url);
  if (!storedName) return null;
  const name = payload?.previousFileName;
  const uploadedAt = payload?.previousUploadedAt;
  return {
    url,
    name: typeof name === "string" && name.trim() ? name : storedName,
    uploadedAt:
      typeof uploadedAt === "string" &&
      !Number.isNaN(new Date(uploadedAt).getTime())
        ? uploadedAt
        : null,
    replacedAt: replacedAt.toISOString(),
  };
}

/**
 * The URLs of the replaced convocatorias of an assembly that were deleted
 * since (`convocation_version_deleted`, deleteConvocationVersion): their
 * files are gone, and no list nor file route names them again.
 */
async function deletedConvocationUrls(
  executor: Executor,
  assemblyId: string,
  fileUrl?: string,
): Promise<Set<string>> {
  const rows = await executor
    .select({ fileUrl: DELETED_FILE_URL })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, assemblyId),
        eq(events.type, "convocation_version_deleted"),
        fileUrl ? eq(DELETED_FILE_URL, fileUrl) : undefined,
      ),
    );
  return new Set(
    rows.map((row) => row.fileUrl).filter((url): url is string => !!url),
  );
}

/**
 * The signed convocatorias an assembly had before its current one (UXS-15),
 * the last replaced first, as their `convocation_uploaded` events name
 * them, less those deleted since. Only for those who manage assemblies (the
 * route checks it): the convocatoria everyone reads is the current one.
 */
export async function loadConvocationVersions(
  executor: Executor,
  assemblyId: string,
): Promise<ConvocationVersionDto[]> {
  const rows = await executor
    .select({ payload: events.payload, createdAt: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, assemblyId),
        eq(events.type, "convocation_uploaded"),
        sql`${PREVIOUS_FILE_URL} is not null`,
      ),
    )
    .orderBy(desc(events.createdAt), desc(events.id));
  const seen = await deletedConvocationUrls(executor, assemblyId);
  const versions: ConvocationVersionDto[] = [];
  for (const row of rows) {
    const version = replacedConvocation(row.payload, row.createdAt);
    if (!version || seen.has(version.url)) continue;
    seen.add(version.url);
    versions.push(version);
  }
  return versions;
}

/**
 * Deletes one signed convocatoria a later upload replaced (UXS-15, owner's
 * decision of 2026-12-16), named by its stored file name: records
 * `convocation_version_deleted` (`fileName`, shown; `fileUrl`, which takes
 * it out of the list and the file route; its dates) and removes the file
 * once that commits. The current one is not a version: it is taken away
 * with removeConvocationFile. 404 for a name no listed version carries.
 */
export async function deleteConvocationVersion(
  actor: Actor,
  assembly: AssemblyRow,
  storedName: string,
): Promise<void> {
  const fileUrl = `${CONVOCATION_URL_PREFIX}${storedName}`;
  await db.transaction(async (tx) => {
    // As an upload takes it (NO KEY UPDATE): one that replaces the current
    // one meanwhile, or a second deletion of this one, waits and then reads
    // what this one committed.
    const current = await lockAssembly(tx, assembly.id);
    if (current.convocationFileUrl === fileUrl) {
      notFound(VERSION_NOT_FOUND_MESSAGE);
    }
    const version = (await loadConvocationVersions(tx, assembly.id)).find(
      (entry) => entry.url === fileUrl,
    );
    if (!version) notFound(VERSION_NOT_FOUND_MESSAGE);
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "assembly",
      entityId: assembly.id,
      type: "convocation_version_deleted",
      payload: {
        fileName: version.name,
        fileUrl,
        uploadedAt: version.uploadedAt,
        replacedAt: version.replacedAt,
      },
      actor,
    });
  });
  await removeConvocationPdf(fileUrl);
}

/**
 * The replaced convocatoria stored as `storedName` (UXS-15): its file name
 * and the status of its assembly, or null when no `convocation_uploaded`
 * event names it or it was deleted since. The file route asks it only for a
 * manager.
 */
export async function findReplacedConvocation(storedName: string): Promise<{
  assemblyId: string;
  status: AssemblyRow["status"];
  fileName: string | null;
} | null> {
  const [row] = await db
    .select({
      assemblyId: events.assemblyId,
      status: assemblies.status,
      fileName: sql<string | null>`${events.payload}->>'previousFileName'`,
    })
    .from(events)
    .innerJoin(assemblies, eq(assemblies.id, events.assemblyId))
    .where(
      and(
        eq(events.type, "convocation_uploaded"),
        eq(PREVIOUS_FILE_URL, `${CONVOCATION_URL_PREFIX}${storedName}`),
      ),
    )
    .limit(1);
  if (!row) return null;
  const deleted = await deletedConvocationUrls(
    db,
    row.assemblyId,
    `${CONVOCATION_URL_PREFIX}${storedName}`,
  );
  return deleted.size > 0 ? null : row;
}

/**
 * Takes the signed convocatoria away (the generated one leads again) and
 * removes its file once that commits. Records `convocation_removed`.
 */
export async function removeConvocationFile(
  actor: Actor,
  assembly: AssemblyRow,
  updatedAtValue: string | undefined,
): Promise<void> {
  const updatedAt = readUpdatedAt(updatedAtValue);
  if (!assembly.convocationFileUrl) {
    throw createError({
      statusCode: 409,
      message: "La asamblea no tiene convocatoria en PDF",
    });
  }
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(assemblies)
      .set({
        convocationFileUrl: null,
        convocationFileName: null,
        convocationUploadedAt: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(assemblies.id, assembly.id),
          buildOptimisticLockCondition(assemblies.updatedAt, updatedAt),
        ),
      )
      .returning({ id: assemblies.id });
    if (!row) {
      throw staleWriteError(STALE_ASSEMBLY_MESSAGE);
    }
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "assembly",
      entityId: assembly.id,
      type: "convocation_removed",
      payload: { fileName: assembly.convocationFileName },
      actor,
    });
  });
  await removeConvocationPdf(assembly.convocationFileUrl);
}
