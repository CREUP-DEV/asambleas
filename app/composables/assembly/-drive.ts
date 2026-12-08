/**
 * The words of the copy in Google Drive (AssemblyDriveDto): the one line
 * the overview and the settings' panel show, the failure codes and the
 * refusals of a bind, the preview grouped by what would happen, and the
 * host university the new assembly's folder is named after. Pure,
 * for the tests; the "-" prefix keeps Nuxt from registering it.
 */
import type { AssemblyStatus } from "~~/shared/constants/domain";
import {
  DRIVE_ERROR_CODES,
  DRIVE_FAILING_NOTICE_MS,
  type DriveFailureCode,
} from "~~/shared/constants/drive";
import {
  DRIVE_FOLDER_AMBIGUOUS_REASON,
  DRIVE_FOLDER_BOUND_REASON,
  DRIVE_FOLDER_NAME_INVALID_REASON,
  DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_FOLDER_OUTSIDE_REASON,
  DRIVE_FOLDER_PENDING_REASON,
  DRIVE_TYPE_FOLDER_MISSING_REASON,
  DRIVE_UNAVAILABLE_REASON,
  DRIVE_UNCONFIGURED_REASON,
} from "~~/shared/constants/errorReasons";
import type {
  AssemblyDriveDto,
  AssemblyDrivePreviewDto,
  MemberDto,
} from "~~/shared/types/api";

/**
 * Where the copy stands, in the order it is told:
 * - `unbound`: no folder yet;
 * - `failing`: the last syncs failed with what waiting does not mend
 *   (LASTING_FAILURES), or have failed for DRIVE_FAILING_NOTICE_MS
 *   (`failingSince`), when «Avisos» tells it too. A passing failure (a
 *   429, a 5xx, retried within minutes) is not told: the line goes on
 *   with the state below, and only the panel words its cause;
 * - `draft`: bound, but a draft publishes nothing, so nothing is copied;
 * - `draftRetired`: back in draft once the copy may have written into its
 *   folder (`copyWritten`, the server's): what was copied goes to
 *   «Retirados» until it is convened again;
 * - `first`: bound, its first copy still to finish;
 * - `synced`: the last sync finished (`syncedAt`), whatever changed since.
 * Null without the server's Drive account: nothing is said.
 */
export type DriveLineState =
  | "unbound"
  | "failing"
  | "draft"
  | "draftRetired"
  | "first"
  | "synced";

export function driveLineState(
  drive: Pick<
    AssemblyDriveDto,
    | "configured"
    | "bound"
    | "failures"
    | "lastError"
    | "failingSince"
    | "syncedAt"
    | "copyWritten"
  >,
  status: AssemblyStatus,
  now: number,
): DriveLineState | null {
  if (!drive.configured) return null;
  if (!drive.bound) return "unbound";
  if (driveFailureLasts(drive, now)) return "failing";
  if (status === "draft") return drive.copyWritten ? "draftRetired" : "draft";
  if (!drive.syncedAt) return "first";
  return "synced";
}

/**
 * Whether the failures in a row are worth telling: a code that waiting does
 * not mend at once, any other once they have lasted as long as «Avisos»
 * waits (`loadDriveNotices`). Without `failingSince` (never, since 0067)
 * only a lasting code is told, as «Avisos» tells nothing then either.
 */
export function driveFailureLasts(
  drive: Pick<AssemblyDriveDto, "failures" | "lastError" | "failingSince">,
  now: number,
): boolean {
  if (drive.failures <= 0) return false;
  if (drive.lastError && LASTING_FAILURES.has(drive.lastError)) return true;
  if (!drive.failingSince) return false;
  return now - Date.parse(drive.failingSince) >= DRIVE_FAILING_NOTICE_MS;
}

/**
 * Whether the overview tells it: not without the server's Drive account,
 * nor a closed assembly that was never bound (no copy is coming).
 */
export function driveLineOnOverview(
  drive: Pick<AssemblyDriveDto, "configured" | "bound">,
  status: AssemblyStatus,
): boolean {
  if (!drive.configured) return false;
  return drive.bound || status !== "closed";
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

/**
 * The failure codes with a sentence of their own (DriveFailureCode but
 * `error`): Drive's, and `package` when the platform could not render a piece
 * the copy needs (asked for again only hourly, so never worded as a failure
 * that mends by itself).
 */
const KNOWN_FAILURES = new Set<string>([...DRIVE_ERROR_CODES, "package"]);

/** The sentence of a failure code (`lastError`, a 502's `data.code`). */
export function driveFailureKey(code: string | null | undefined): string {
  const known: DriveFailureCode =
    code && KNOWN_FAILURES.has(code) ? (code as DriveFailureCode) : "error";
  return `assembly.drive.failure.${known}`;
}

/** Failures that trying again later does not mend. */
const LASTING_FAILURES = new Set<string>([
  "unauthorized",
  "forbidden",
  "invalid",
  "outside_drive",
  "folder_missing",
]);

/**
 * The assembly bound to a folder a 409 `drive_folder_bound` names
 * (`data.holder`), or null when it does not (gone since, or an older
 * server).
 */
function folderHolder(data: unknown): { number: number; type: string } | null {
  const holder =
    data && typeof data === "object"
      ? (data as { holder?: unknown }).holder
      : null;
  if (!holder || typeof holder !== "object") return null;
  const { number, type } = holder as { number?: unknown; type?: unknown };
  return typeof number === "number" && typeof type === "string"
    ? { number, type }
    : null;
}

/** The parameters of driveRequestErrorKey's sentence: the holder of a bound folder. */
export function driveRequestErrorParams(payload: {
  reason: string | null;
  data: unknown;
}): Record<string, string | number> {
  if (payload.reason !== DRIVE_FOLDER_BOUND_REASON) return {};
  return folderHolder(payload.data) ?? {};
}

/**
 * The sentence of a refused bind, unbind, sync or preview whose reason the
 * catalog leaves to this panel; null for any other, which `notifyError`
 * words. Its parameters come from driveRequestErrorParams.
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
    case DRIVE_TYPE_FOLDER_MISSING_REASON:
      return "assembly.drive.request.typeFolderMissing";
    case DRIVE_FOLDER_AMBIGUOUS_REASON:
      return "assembly.drive.request.folderAmbiguous";
    case DRIVE_FOLDER_NAME_INVALID_REASON:
      return "assembly.drive.request.folderNameInvalid";
    case DRIVE_FOLDER_PENDING_REASON:
      return "assembly.drive.request.folderPending";
    // One sentence whatever `data.kind` says: the fix is the same link.
    case DRIVE_FOLDER_NOT_ASSEMBLY_REASON:
      return "assembly.drive.request.folderNotAssembly";
    case DRIVE_FOLDER_BOUND_REASON:
      return folderHolder(payload.data)
        ? "assembly.drive.request.folderBoundBy"
        : "assembly.drive.request.folderBound";
    case DRIVE_UNAVAILABLE_REASON: {
      const code =
        payload.data && typeof payload.data === "object"
          ? (payload.data as { code?: unknown }).code
          : null;
      // A request is not retried by itself, as a sync is: what only waiting
      // mends asks to try again; the account's or the folder's, as a sync.
      return typeof code === "string" && LASTING_FAILURES.has(code)
        ? driveFailureKey(code)
        : "assembly.drive.request.retryLater";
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

/** A university the new assembly's folder may be named after. */
export interface DriveHostOption {
  /** The council's member id. */
  value: string;
  /** The university, as the roster names it. */
  label: string;
  /** Its acronym (ULE, UVa), from the Intranet; null when it has none. */
  acronym: string | null;
}

const UNIVERSITY_ORDER = new Intl.Collator("es", { sensitivity: "base" });

/**
 * The universities of the active councils (asociados), by name: who may
 * host an assembly. The acronym is the university's, never the council's
 * (ULE, not CEULe).
 */
export function driveHostOptions(
  members: readonly Pick<
    MemberDto,
    "id" | "kind" | "active" | "university" | "universityAcronym"
  >[],
): DriveHostOption[] {
  return members
    .filter(
      (member) =>
        member.kind === "asociado" &&
        member.active &&
        (member.university?.trim() ?? "") !== "",
    )
    .map((member) => ({
      value: member.id,
      label: member.university!.trim(),
      acronym: member.universityAcronym?.trim() || null,
    }))
    .sort((a, b) => UNIVERSITY_ORDER.compare(a.label, b.label));
}

/** Lower case, no accents, spaces collapsed: «Universidad de León» ≈ «universidad de leon». */
function plain(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The university the location names in full («Universidad de León
 * (León)»), the longest when several do («… Politécnica de Madrid» over
 * «… de Madrid»): a first guess the form shows and a person may change.
 * Null when none is named.
 */
export function driveHostFromLocation(
  options: readonly DriveHostOption[],
  location: string,
): string | null {
  const where = plain(location);
  if (!where) return null;
  let best: DriveHostOption | null = null;
  for (const option of options) {
    const name = plain(option.label);
    if (!name || !where.includes(name)) continue;
    if (!best || name.length > plain(best.label).length) best = option;
  }
  return best?.value ?? null;
}
