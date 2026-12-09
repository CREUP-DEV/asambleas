import type { AssemblyType } from "../constants/assemblyTypes";
import type { MemberDto } from "../types/api";
import { ASSEMBLY_TIME_ZONE } from "./calendar";

/**
 * The assembly's own folder in the shared drive «Asamblea General», as the
 * drive names them: «20261119 80 AGO ULE» inside «01. AGO». The first day in
 * Madrid, the number in two digits at least, the type, and the host
 * university's acronym (none for an AGET, which meets online). The
 * platform suggests the name; a person may change it before the folder is
 * made, as long as it still says which assembly it is.
 */

/** The type folders at the drive's top, as the drive names them. */
export const DRIVE_TYPE_FOLDER_NAMES: Record<AssemblyType, string> = {
  AGO: "01. AGO",
  AGE: "02. AGE",
  AGET: "03. AGET",
};

/** Longest folder name the form takes. */
export const DRIVE_ASSEMBLY_FOLDER_NAME_MAX_LENGTH = 120;

/** «20261119»: the day the session opens, in Madrid. */
export function driveFolderDay(startDate: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ASSEMBLY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(startDate);
  const part = (type: string) =>
    parts.find((piece) => piece.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}`;
}

/** An acronym as a name part: «UPV/EHU» is «UPV_EHU», spaces collapsed. */
function acronymPart(acronym: string | null | undefined): string {
  return (acronym ?? "").replace(/[/\\]/g, "_").replace(/\s+/g, " ").trim();
}

/** «20261119 80 AGO ULE», or «20261014 33 AGET» without an acronym. */
export function driveAssemblyFolderName(
  assembly: { startDate: Date; number: number; type: string },
  acronym?: string | null,
): string {
  const number = String(assembly.number).padStart(2, "0");
  const words = [driveFolderDay(assembly.startDate), number, assembly.type];
  const host = acronymPart(acronym);
  if (host) words.push(host);
  return words.join(" ");
}

/** A university the assembly's folder may be named after. */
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

/**
 * The acronym the folder's suggested name carries («ULE»), as the form
 * first guesses it: the university the location names
 * (driveHostFromLocation), null for an AGET, which meets online, for a
 * location that names none («Madrid») and for a university without one.
 * The ZIP of «Descargar documentación» names its root with it (user's
 * decision of 2026-12-09).
 */
export function driveHostAcronym(
  options: readonly DriveHostOption[],
  assembly: { type: string; location: string },
): string | null {
  if (assembly.type === "AGET") return null;
  const host = driveHostFromLocation(options, assembly.location);
  return options.find((option) => option.value === host)?.acronym ?? null;
}

/** Spaces collapsed and control characters out, as the folder gets made. */
export function cleanDriveFolderName(name: string): string {
  return (
    name
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * The assembly an assembly folder's name says: «YYYYMMDD NN TYPE» at its
 * start, whatever follows («ULE», «ULE - SIN ACTA»), the type upper-cased.
 * Null for any other name («01. AGO», «Pruebas plataforma»).
 */
export function parseDriveAssemblyFolderName(
  name: string,
): { day: string; number: number; type: string } | null {
  const match = /^(\d{8})\s+(-?\d+)\s+([A-Za-z]+)(?![A-Za-z])/.exec(
    cleanDriveFolderName(name),
  );
  if (!match) return null;
  return {
    day: match[1]!,
    number: Number(match[2]),
    type: match[3]!.toUpperCase(),
  };
}

/**
 * Whether a folder name is this assembly's (parseDriveAssemblyFolderName).
 * The day may differ from the platform's (set by hand, or the session
 * moved); the number and type, unique to the assembly, may not. «80 AGO»
 * is not «80 AGET».
 */
export function isDriveAssemblyFolderName(
  name: string,
  assembly: { number: number; type: string },
): boolean {
  const parsed = parseDriveAssemblyFolderName(name);
  return (
    parsed !== null &&
    parsed.number === assembly.number &&
    parsed.type === assembly.type.toUpperCase()
  );
}

/** «01. AGO», «1 AGO», «01 - ago»: the drive's folder for that type. */
export function isDriveTypeFolderName(name: string, type: string): boolean {
  const match = /^\d{1,2}\s*[.)-]?\s*([A-Za-z]+)$/.exec(
    cleanDriveFolderName(name),
  );
  return match !== null && match[1]!.toUpperCase() === type.toUpperCase();
}
