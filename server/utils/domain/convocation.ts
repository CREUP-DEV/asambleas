import { createError } from "h3";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { assemblies, events } from "../../db/schema";
import type { Actor } from "./actor";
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
 * only that the reader sees the assembly.
 */
export const CONVOCATION_URL_PREFIX = "/api/uploads/convocations/";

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
 * `fileName` and `replaced`), and deleting the assembly removes it with the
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
      const [before] = await tx
        .select({
          fileUrl: assemblies.convocationFileUrl,
          fileName: assemblies.convocationFileName,
          uploadedAt: assemblies.convocationUploadedAt,
        })
        .from(assemblies)
        .where(eq(assemblies.id, assembly.id))
        .for("update");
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
  const previous = sql<string | null>`${events.payload}->>'previousFileUrl'`;
  const rows = await executor
    .select({ fileUrl: previous })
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
