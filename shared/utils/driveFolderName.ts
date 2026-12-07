import type { AssemblyType } from "../constants/assemblyTypes";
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
