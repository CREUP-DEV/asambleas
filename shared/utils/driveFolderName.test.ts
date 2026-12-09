import { describe, expect, it } from "vitest";
import {
  cleanDriveFolderName,
  driveAssemblyFolderName,
  driveFolderDay,
  driveHostAcronym,
  driveHostOptions,
  isDriveAssemblyFolderName,
  isDriveTypeFolderName,
  parseDriveAssemblyFolderName,
} from "./driveFolderName";

describe("driveFolderDay", () => {
  it("is the day the session opens in Madrid, not in UTC", () => {
    // 23:30 UTC on the 18th is already the 19th in Madrid.
    expect(driveFolderDay(new Date("2026-11-18T23:30:00Z"))).toBe("20261119");
    expect(driveFolderDay(new Date("2026-11-18T08:00:00Z"))).toBe("20261118");
    // Summer time: 22:30 UTC on 30 June is 1 July in Madrid.
    expect(driveFolderDay(new Date("2026-06-30T22:30:00Z"))).toBe("20260701");
  });
});

describe("driveAssemblyFolderName", () => {
  const start = new Date("2026-11-19T08:00:00Z");

  it("names the folder as the drive does", () => {
    expect(
      driveAssemblyFolderName(
        { startDate: start, number: 80, type: "AGO" },
        "ULE",
      ),
    ).toBe("20261119 80 AGO ULE");
  });

  it("writes the number in two digits at least", () => {
    expect(
      driveAssemblyFolderName(
        { startDate: start, number: 5, type: "AGE" },
        "UAH",
      ),
    ).toBe("20261119 05 AGE UAH");
    expect(
      driveAssemblyFolderName({ startDate: start, number: 120, type: "AGO" }),
    ).toBe("20261119 120 AGO");
  });

  it("leaves the acronym out when there is none (an AGET online)", () => {
    expect(
      driveAssemblyFolderName(
        { startDate: start, number: 34, type: "AGET" },
        null,
      ),
    ).toBe("20261119 34 AGET");
    expect(
      driveAssemblyFolderName(
        { startDate: start, number: 34, type: "AGET" },
        "  ",
      ),
    ).toBe("20261119 34 AGET");
  });

  it("writes a slash of the acronym as the drive does («UPV_EHU»)", () => {
    expect(
      driveAssemblyFolderName(
        { startDate: start, number: 59, type: "AGO" },
        "UPV/EHU",
      ),
    ).toBe("20261119 59 AGO UPV_EHU");
  });
});

describe("isDriveAssemblyFolderName", () => {
  const ago80 = { number: 80, type: "AGO" };

  it("matches by number and type, whatever the day or what follows", () => {
    expect(isDriveAssemblyFolderName("20261119 80 AGO ULE", ago80)).toBe(true);
    expect(isDriveAssemblyFolderName("20261118 80 AGO", ago80)).toBe(true);
    expect(
      isDriveAssemblyFolderName("20130413 80 ago ULE - SIN ACTA", ago80),
    ).toBe(true);
    expect(isDriveAssemblyFolderName("  20261119   080 AGO ULE ", ago80)).toBe(
      true,
    );
  });

  it("refuses another assembly or a name without its day", () => {
    expect(isDriveAssemblyFolderName("20261119 81 AGO ULE", ago80)).toBe(false);
    expect(isDriveAssemblyFolderName("20261119 800 AGO", ago80)).toBe(false);
    expect(isDriveAssemblyFolderName("80 AGO ULE", ago80)).toBe(false);
    expect(isDriveAssemblyFolderName("2026111 80 AGO", ago80)).toBe(false);
    expect(isDriveAssemblyFolderName("20261119 80 AGE", ago80)).toBe(false);
  });

  it("never takes an AGE for an AGET, nor the other way", () => {
    expect(
      isDriveAssemblyFolderName("20261014 33 AGET", {
        number: 33,
        type: "AGE",
      }),
    ).toBe(false);
    expect(
      isDriveAssemblyFolderName("20220601 33 AGE UCM", {
        number: 33,
        type: "AGET",
      }),
    ).toBe(false);
    expect(
      isDriveAssemblyFolderName("20261014 33 AGET", {
        number: 33,
        type: "AGET",
      }),
    ).toBe(true);
  });
});

describe("parseDriveAssemblyFolderName", () => {
  it("reads the day, the number and the type, whatever follows", () => {
    expect(parseDriveAssemblyFolderName("20261119 80 AGO ULE")).toEqual({
      day: "20261119",
      number: 80,
      type: "AGO",
    });
    expect(parseDriveAssemblyFolderName("20261014 33 aget")).toEqual({
      day: "20261014",
      number: 33,
      type: "AGET",
    });
  });

  it("answers null for a name that is no assembly's", () => {
    expect(parseDriveAssemblyFolderName("Pruebas plataforma")).toBe(null);
    expect(parseDriveAssemblyFolderName("01. AGO")).toBe(null);
    expect(parseDriveAssemblyFolderName("80 AGO ULE")).toBe(null);
  });
});

describe("isDriveTypeFolderName", () => {
  it("knows the type folders at the drive's top", () => {
    expect(isDriveTypeFolderName("01. AGO", "AGO")).toBe(true);
    expect(isDriveTypeFolderName("1 AGO", "AGO")).toBe(true);
    expect(isDriveTypeFolderName("02 - age", "AGE")).toBe(true);
    expect(isDriveTypeFolderName("03. AGET", "AGET")).toBe(true);
  });

  it("refuses another type or another folder", () => {
    expect(isDriveTypeFolderName("03. AGET", "AGE")).toBe(false);
    expect(isDriveTypeFolderName("02. AGE", "AGET")).toBe(false);
    expect(
      isDriveTypeFolderName("04. Grupos de trabajo y sesiones abiertas", "AGO"),
    ).toBe(false);
    expect(isDriveTypeFolderName("AGO", "AGO")).toBe(false);
  });
});

describe("cleanDriveFolderName", () => {
  it("collapses spaces and drops control characters", () => {
    expect(cleanDriveFolderName("  20261119\t80  AGO\nULE ")).toBe(
      "20261119 80 AGO ULE",
    );
  });
});

describe("driveHostAcronym", () => {
  const council = (
    id: string,
    university: string,
    universityAcronym: string | null,
    active = true,
  ) => ({
    id,
    kind: "asociado" as const,
    active,
    university,
    universityAcronym,
  });
  const options = driveHostOptions([
    council("leon", "Universidad de León", "ULE"),
    council("upv", "Universitat Politècnica de València", "UPV"),
    council("uv", "Universitat de València", "UV"),
    council("nueva", "Universidad Nueva", null),
    council("vieja", "Universidad Vieja", "UVI", false),
  ]);

  it("is the acronym of the university the location names", () => {
    expect(
      driveHostAcronym(options, {
        type: "AGO",
        location: "Universidad de León (León)",
      }),
    ).toBe("ULE");
    expect(
      driveHostAcronym(options, {
        type: "AGE",
        location: "Universitat Politècnica de València",
      }),
    ).toBe("UPV");
  });

  it("is null for an AGET, a location naming no host or a host without one", () => {
    expect(
      driveHostAcronym(options, {
        type: "AGET",
        location: "Universidad de León",
      }),
    ).toBe(null);
    expect(driveHostAcronym(options, { type: "AGO", location: "Madrid" })).toBe(
      null,
    );
    expect(driveHostAcronym(options, { type: "AGO", location: "" })).toBe(null);
    expect(
      driveHostAcronym(options, { type: "AGO", location: "Universidad Nueva" }),
    ).toBe(null);
    // An inactive council hosts nothing.
    expect(
      driveHostAcronym(options, { type: "AGO", location: "Universidad Vieja" }),
    ).toBe(null);
  });

  it("names the folder as the form suggests it", () => {
    const assembly = {
      startDate: new Date("2026-11-19T09:00:00Z"),
      number: 80,
      type: "AGO",
      location: "Universidad de León",
    };
    expect(
      driveAssemblyFolderName(assembly, driveHostAcronym(options, assembly)),
    ).toBe("20261119 80 AGO ULE");
    const online = { ...assembly, number: 33, type: "AGET" };
    expect(
      driveAssemblyFolderName(online, driveHostAcronym(options, online)),
    ).toBe("20261119 33 AGET");
  });
});
