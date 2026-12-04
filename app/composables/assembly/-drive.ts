/**
 * The words of the copy in Google Drive (AssemblyDriveDto): the one line
 * the overview and the settings' panel show, the failure codes and the
 * refusals of a bind, and the preview grouped by what would happen. Pure,
 * for the tests; the "-" prefix keeps Nuxt from registering it.
 */
import type { AssemblyStatus } from "~~/shared/constants/domain";
import {
  DRIVE_ERROR_CODES,
  type DriveFailureCode,
} from "~~/shared/constants/drive";
import {
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_FOLDER_OUTSIDE_REASON,
  DRIVE_UNAVAILABLE_REASON,
  DRIVE_UNCONFIGURED_REASON,
} from "~~/shared/constants/errorReasons";
import type {
  AssemblyDriveDto,
  AssemblyDrivePreviewDto,
} from "~~/shared/types/api";

/**
 * Where the copy stands, in the order it is told:
 * - `unbound`: no folder yet;
 * - `failing`: the last syncs failed (failures in a row);
 * - `draft`: bound, but a draft publishes nothing, so nothing is copied;
 * - `first`: bound, its first copy still to finish;
 * - `synced`: the last sync finished (`syncedAt`), whatever changed since.
 * Null without the server's Drive account: nothing is said.
 */
export type DriveLineState =
  "unbound" | "failing" | "draft" | "first" | "synced";

export function driveLineState(
  drive: Pick<
    AssemblyDriveDto,
    "configured" | "bound" | "failures" | "syncedAt"
  >,
  status: AssemblyStatus,
): DriveLineState | null {
  if (!drive.configured) return null;
  if (!drive.bound) return "unbound";
  if (drive.failures > 0) return "failing";
  if (status === "draft") return "draft";
  if (!drive.syncedAt) return "first";
  return "synced";
}

/**
 * Whether the overview tells it: not without the server's Drive account,
 * nor a closed assembly that was never bound (no copy is coming).
 */
export function driveLineOnOverview(
  drive: Pick<
    AssemblyDriveDto,
    "configured" | "bound" | "failures" | "syncedAt"
  >,
  status: AssemblyStatus,
): boolean {
  const state = driveLineState(drive, status);
  return state !== null && !(state === "unbound" && status === "closed");
}

/** The moment the line counts from: the last failure, or the last copy. */
export function driveLineMoment(
  drive: Pick<AssemblyDriveDto, "lastAttemptAt" | "syncedAt">,
  state: DriveLineState,
): string | null {
  if (state === "failing") return drive.lastAttemptAt;
  if (state === "synced") return drive.syncedAt;
  return null;
}

const KNOWN_FAILURES = new Set<string>(DRIVE_ERROR_CODES);

/** The sentence of a failure code (`lastError`, a 502's `data.code`). */
export function driveFailureKey(code: string | null | undefined): string {
  const known: DriveFailureCode =
    code && KNOWN_FAILURES.has(code) ? (code as DriveFailureCode) : "error";
  return `assembly.drive.failure.${known}`;
}

/**
 * The sentence of a refused bind, unbind, sync or preview whose reason the
 * catalog leaves to this panel; null for any other, which `notifyError`
 * words.
 */
export function driveRequestErrorKey(payload: {
  reason: string | null;
  data: unknown;
}): string | null {
  switch (payload.reason) {
    case DRIVE_UNCONFIGURED_REASON:
      return "assembly.drive.request.unconfigured";
    case DRIVE_FOLDER_NOT_FOUND_REASON:
      return "assembly.drive.request.folderNotFound";
    case DRIVE_FOLDER_OUTSIDE_REASON:
      return "assembly.drive.request.folderOutside";
    case DRIVE_UNAVAILABLE_REASON: {
      const code =
        payload.data && typeof payload.data === "object"
          ? (payload.data as { code?: unknown }).code
          : null;
      return driveFailureKey(typeof code === "string" ? code : null);
    }
    default:
      return null;
  }
}

export type DrivePreviewKind =
  AssemblyDrivePreviewDto["operations"][number]["kind"];

/** The order the preview tells what would happen, folders first. */
export const DRIVE_PREVIEW_ORDER: readonly DrivePreviewKind[] = [
  "folder_create",
  "folder_adopt",
  "folder_rename",
  "folder_move",
  "folder_retire",
  "upload",
  "update",
  "rename",
  "move",
  "retire",
  "covered",
  "missing",
];

/** The preview's operations by kind, in that order, each kind's names in turn. */
export function drivePreviewGroups(
  operations: AssemblyDrivePreviewDto["operations"],
): { kind: DrivePreviewKind; names: string[] }[] {
  const byKind = new Map<DrivePreviewKind, string[]>();
  for (const operation of operations) {
    const names = byKind.get(operation.kind) ?? [];
    // An adopted folder is told by the name a person gave it.
    names.push(
      operation.kind === "folder_adopt" && operation.folderName
        ? operation.folderName
        : operation.name,
    );
    byKind.set(operation.kind, names);
  }
  return DRIVE_PREVIEW_ORDER.filter((kind) => byKind.has(kind)).map((kind) => ({
    kind,
    names: byKind.get(kind)!,
  }));
}
