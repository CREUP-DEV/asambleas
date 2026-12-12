import { describe, expect, it } from "vitest";
import {
  convocationSignatureLine,
  DATE_ONLY_SIGNATURE_FROM,
} from "./convocationSignature";

describe("convocationSignatureLine", () => {
  it("keeps the venue on a convocatoria dated before the change", () => {
    // The 80.ª AGO, convened in October 2026, reads as it was issued.
    expect(
      convocationSignatureLine(
        "2026-10-19T08:00:00Z",
        "Universidad de León (León)",
        "19 de octubre de 2026",
      ),
    ).toEqual({
      key: "convocation.signedAt",
      params: {
        location: "Universidad de León (León)",
        date: "19 de octubre de 2026",
      },
    });
  });

  it("carries the date alone from the change on, never the venue", () => {
    expect(
      convocationSignatureLine(
        "2027-02-01T09:00:00Z",
        "Telemática",
        "1 de febrero de 2027",
      ),
    ).toEqual({
      key: "convocation.signedOn",
      params: { date: "1 de febrero de 2027" },
    });
  });

  it("starts at Madrid midnight of 13 December 2026", () => {
    const from = new Date(DATE_ONLY_SIGNATURE_FROM);
    const before = new Date(from.getTime() - 1);
    expect(convocationSignatureLine(before, "X", "d").key).toBe(
      "convocation.signedAt",
    );
    expect(convocationSignatureLine(from, "X", "d").key).toBe(
      "convocation.signedOn",
    );
    expect(from.toISOString()).toBe("2026-12-12T23:00:00.000Z");
  });
});
