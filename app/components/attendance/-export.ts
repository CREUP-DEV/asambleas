import type {
  AttendanceDto,
  AttendanceGuestDto,
  HeadcountMemberDto,
} from "~~/shared/types/api";
import { assemblyDayKey } from "~~/shared/utils/dates";
import type { XlsxWorkbook } from "~~/shared/utils/xlsx";

/**
 * The attendance list as the Secretaría copies and exports it: one row per
 * member, its kind, acronym, denomination and university (empty when it has
 * none), then one per guest, in the order the page shows.
 */

/** The four columns, in order: what the headers and every row hold. */
export const ATTENDANCE_COLUMNS = [
  "kind",
  "acronym",
  "name",
  "university",
] as const;

export type AttendanceColumn = (typeof ATTENDANCE_COLUMNS)[number];

/** One line of the list, each column as text (the kind already worded). */
export interface AttendanceRow {
  /** A member's id, or the guest's account (its name once deleted). */
  id: string;
  kind: string;
  acronym: string;
  name: string;
  university: string;
}

/**
 * The lines of the list: the members (kind, acronym, denomination and
 * university), then the guests (their role as the kind, their name as the
 * denomination, and their account's initials and university when it has
 * them: a council invited before it joins).
 */
export function attendanceRows(
  dto: Pick<AttendanceDto, "attendees" | "guests">,
  labels: {
    kind: (kind: HeadcountMemberDto["kind"]) => string;
    guest: (role: AttendanceGuestDto["role"]) => string;
  },
): AttendanceRow[] {
  return [
    ...dto.attendees.map((member) => ({
      id: member.id,
      kind: labels.kind(member.kind),
      acronym: member.acronym,
      name: member.name,
      university: member.university ?? "",
    })),
    ...dto.guests.map((guest) => ({
      id: `guest:${guest.userId ?? guest.name}`,
      kind: labels.guest(guest.role),
      acronym: guest.acronym ?? "",
      name: guest.name,
      university: guest.university ?? "",
    })),
  ];
}

/** The cells of each line, in the order of ATTENDANCE_COLUMNS. */
export function attendanceCells(rows: readonly AttendanceRow[]): string[][] {
  return rows.map((row) => ATTENDANCE_COLUMNS.map((column) => row[column]));
}

/**
 * Tab-separated text, a line per row, headers first: what a spreadsheet
 * (Excel, Sheets, Calc) pastes as columns. A tab or a line end inside a
 * cell would split it, so it becomes a space.
 */
export function attendanceTsv(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  return [headers, ...rows]
    .map((row) => row.map((cell) => cell.replace(/[\t\r\n]+/g, " ")).join("\t"))
    .join("\n");
}

/** Characters a file name keeps: «asistencia-80-ago-2026-12-04.xlsx». */
export function attendanceFileName(
  prefix: string,
  slug: string,
  at: Date,
): string {
  const safe = slug
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${prefix}-${safe}-${assemblyDayKey(at)}.xlsx`;
}

/** The workbook: one sheet, its title and a line on what it lists above. */
export function attendanceWorkbook(input: {
  title: string;
  lines: string[];
  sheetName: string;
  headers: readonly string[];
  rows: string[][];
  at: Date;
}): XlsxWorkbook {
  const widths: Record<AttendanceColumn, number> = {
    kind: 14,
    acronym: 14,
    name: 48,
    university: 48,
  };
  return {
    title: input.title,
    created: input.at,
    sheets: [
      {
        name: input.sheetName,
        lines: [input.title, ...input.lines],
        columns: ATTENDANCE_COLUMNS.map((column, index) => ({
          header: input.headers[index] ?? "",
          width: widths[column],
          ...(column === "acronym" ? { style: "strong" as const } : {}),
        })),
        rows: input.rows,
      },
    ],
  };
}
