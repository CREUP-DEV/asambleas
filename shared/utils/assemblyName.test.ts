import { describe, expect, it } from "vitest";
import { LOCALE_CODES } from "../constants/locales";
import {
  assemblyOrdinal,
  formatAssemblyFullName,
  formatAssemblyLabel,
  formatAssemblyOrdinal,
} from "./assemblyName";

describe("assemblyOrdinal", () => {
  it("writes the English suffixes, 11th to 13th included", () => {
    const cases: [number, string][] = [
      [1, "1st"],
      [2, "2nd"],
      [3, "3rd"],
      [4, "4th"],
      [11, "11th"],
      [12, "12th"],
      [13, "13th"],
      [21, "21st"],
      [22, "22nd"],
      [23, "23rd"],
      [80, "80th"],
      [101, "101st"],
      [111, "111th"],
      [112, "112th"],
      [113, "113th"],
    ];
    for (const [value, expected] of cases) {
      expect(assemblyOrdinal(value, "en")).toBe(expected);
    }
  });

  it("abbreviates the feminine ordinal of every other language", () => {
    expect(assemblyOrdinal(80, "es")).toBe("80.ª");
    expect(assemblyOrdinal(80, "gl")).toBe("80.ª");
    expect(assemblyOrdinal(1, "ca")).toBe("1a");
    expect(assemblyOrdinal(2, "ca")).toBe("2a");
    expect(assemblyOrdinal(3, "val")).toBe("3a");
    expect(assemblyOrdinal(4, "val")).toBe("4a");
    expect(assemblyOrdinal(80, "eu")).toBe("80.");
  });

  it("has a form for every language", () => {
    for (const locale of LOCALE_CODES) {
      expect(assemblyOrdinal(33, locale)).toMatch(/^33\D/);
    }
  });
});

describe("formatAssemblyOrdinal", () => {
  it("keeps the acronym in every language", () => {
    const ago = { number: 80, type: "AGO" };
    expect(formatAssemblyOrdinal(ago, "es")).toBe("80.ª AGO");
    expect(formatAssemblyOrdinal(ago, "en")).toBe("80th AGO");
    expect(formatAssemblyOrdinal(ago, "ca")).toBe("80a AGO");
    expect(formatAssemblyOrdinal(ago, "val")).toBe("80a AGO");
    expect(formatAssemblyOrdinal(ago, "gl")).toBe("80.ª AGO");
    expect(formatAssemblyOrdinal(ago, "eu")).toBe("80. AGO");
    expect(formatAssemblyOrdinal({ number: 33, type: "AGET" }, "en")).toBe(
      "33rd AGET",
    );
  });
});

describe("formatAssemblyLabel", () => {
  it("stays Spanish, the official form", () => {
    expect(formatAssemblyLabel({ number: 80, type: "AGO" })).toBe("80.ª AGO");
    expect(formatAssemblyLabel({ number: 31, type: "AGE" })).toBe("31.ª AGE");
  });
});

describe("formatAssemblyFullName", () => {
  it("puts the ordinal of the language before the translated type", () => {
    expect(
      formatAssemblyFullName(
        { number: 80 },
        "es",
        "Asamblea General Ordinaria",
      ),
    ).toBe("80.ª Asamblea General Ordinaria");
    expect(
      formatAssemblyFullName(
        { number: 33 },
        "en",
        "Telematic Extraordinary General Assembly",
      ),
    ).toBe("33rd Telematic Extraordinary General Assembly");
    expect(
      formatAssemblyFullName(
        { number: 80 },
        "ca",
        "Assemblea General Ordinària",
      ),
    ).toBe("80a Assemblea General Ordinària");
  });

  it("writes what the convocatoria and the package wrote by hand", () => {
    for (const locale of LOCALE_CODES) {
      expect(formatAssemblyFullName({ number: 80 }, locale, "X")).toBe(
        `${assemblyOrdinal(80, locale)} X`,
      );
    }
  });
});
