import { describe, expect, it } from "vitest";
import type {
  AttendanceGuestDto,
  HeadcountMemberDto,
} from "~~/shared/types/api";
import {
  attendanceCells,
  attendanceFileName,
  attendanceRows,
  attendanceTsv,
  attendanceTsvCell,
  attendanceWorkbook,
} from "./-export";

const attendees: HeadcountMemberDto[] = [
  {
    id: "a1",
    kind: "asociado",
    acronym: "CEX",
    name: "Consejo de Estudiantes",
    university: "Universidad de Ejemplo",
  },
  {
    id: "s1",
    kind: "sectorial",
    acronym: "SEC",
    name: "Asociación Sectorial",
    university: null,
  },
];

const guests: AttendanceGuestDto[] = [
  {
    userId: "u1",
    name: "Consejo de Estudiantes Universidad de Prueba",
    role: "invitado",
    acronym: "CEPR",
    university: "Universidad de Prueba",
  },
  {
    userId: null,
    name: "Cuenta Borrada",
    role: "cai",
    acronym: null,
    university: null,
  },
];

const labels = {
  kind: (kind: HeadcountMemberDto["kind"]) =>
    kind === "asociado" ? "Asociado" : "Sectorial",
  guest: (role: AttendanceGuestDto["role"]) =>
    role === "invitado" ? "Invitado" : role.toUpperCase(),
};

const cells = () =>
  attendanceCells(attendanceRows({ attendees, guests }, labels));

const headers = ["Tipo", "Siglas", "Denominación", "Universidad"];

describe("attendanceRows", () => {
  it("gives kind, acronym, denomination and university, empty when none", () => {
    expect(cells().slice(0, 2)).toEqual([
      ["Asociado", "CEX", "Consejo de Estudiantes", "Universidad de Ejemplo"],
      ["Sectorial", "SEC", "Asociación Sectorial", ""],
    ]);
  });

  it("puts the guests after the members, their role as the kind", () => {
    expect(cells().slice(2)).toEqual([
      [
        "Invitado",
        "CEPR",
        "Consejo de Estudiantes Universidad de Prueba",
        "Universidad de Prueba",
      ],
      ["CAI", "", "Cuenta Borrada", ""],
    ]);
    const ids = attendanceRows({ attendees, guests }, labels).map(
      (row) => row.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("attendanceTsv", () => {
  it("writes the headers and a line per row, cells split by tabs", () => {
    expect(attendanceTsv(headers, cells().slice(0, 2))).toBe(
      [
        "Tipo\tSiglas\tDenominación\tUniversidad",
        "Asociado\tCEX\tConsejo de Estudiantes\tUniversidad de Ejemplo",
        "Sectorial\tSEC\tAsociación Sectorial\t",
      ].join("\n"),
    );
  });

  it("keeps a cell whole when it holds a tab or a line end", () => {
    expect(attendanceTsv(["A", "B"], [["one\ttwo", "three\r\nfour"]])).toBe(
      "A\tB\none two\tthree four",
    );
  });
});

describe("attendanceTsvCell", () => {
  it("pastes a cell that would start a formula as text", () => {
    expect(attendanceTsvCell('=HYPERLINK("https://example.test","x")')).toBe(
      `'=HYPERLINK("https://example.test","x")`,
    );
    expect(attendanceTsvCell("+34 600")).toBe("'+34 600");
    expect(attendanceTsvCell("-1")).toBe("'-1");
    expect(attendanceTsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });

  it("leaves any other cell as it is, a sign inside it too", () => {
    expect(attendanceTsvCell("Consejo de Estudiantes")).toBe(
      "Consejo de Estudiantes",
    );
    expect(attendanceTsvCell("CEU - Campus Sur")).toBe("CEU - Campus Sur");
    expect(attendanceTsvCell("")).toBe("");
  });

  it("flattens a tab or a line end first, and still marks a formula after a blank", () => {
    expect(attendanceTsvCell("\t=1+1")).toBe("' =1+1");
    expect(attendanceTsvCell(" =1+1")).toBe("' =1+1");
    expect(attendanceTsvCell(" +34")).toBe("' +34");
    expect(attendanceTsvCell("\n@SUM(A1)")).toBe("' @SUM(A1)");
    expect(attendanceTsvCell(" Ana")).toBe(" Ana");
  });

  it("is what the copied list holds", () => {
    expect(attendanceTsv(["A"], [["=1+1"]])).toBe("A\n'=1+1");
  });
});

describe("attendanceFileName", () => {
  it("names the file after the assembly, the day and the time, in Madrid", () => {
    expect(
      attendanceFileName(
        "asistencia",
        "80-ago",
        new Date("2026-12-04T23:30:00Z"),
      ),
    ).toBe("asistencia-80-ago-2026-12-05-0030.xlsx");
  });
});

describe("attendanceWorkbook", () => {
  it("puts the list in one sheet under its title and summary", () => {
    const at = new Date("2026-12-04T10:00:00Z");
    const book = attendanceWorkbook({
      title: "Asistencia de la 80.ª AGO",
      lines: [
        "2 asistentes en 3 recuentos",
        "Exportada el 4 de diciembre de 2026 a las 11:00",
      ],
      sheetName: "Asistencia",
      headers,
      rows: cells(),
      at,
    });
    expect(book.created).toBe(at);
    expect(book.sheets).toHaveLength(1);
    const [sheet] = book.sheets;
    expect(sheet!.lines).toEqual([
      "Asistencia de la 80.ª AGO",
      "2 asistentes en 3 recuentos",
      "Exportada el 4 de diciembre de 2026 a las 11:00",
    ]);
    expect(sheet!.columns.map((column) => column.header)).toEqual(headers);
    expect(sheet!.rows).toHaveLength(4);
  });
});
