import { describe, expect, it } from "vitest";
import {
  nextReference,
  referenceOnKindChange,
  referenceYear,
} from "./documentReference";

describe("nextReference", () => {
  it("numbers per prefix and year, three digits at least", () => {
    expect(nextReference("RES", "2026", [])).toBe("RES 001/2026");
    expect(
      nextReference("RES", "2026", [
        "RES 003/2026",
        "RES 001/2026",
        "POS 009/2026",
        "RES 007/2025",
        null,
      ]),
    ).toBe("RES 004/2026");
    expect(nextReference("POS", "2026", ["POS 999/2026"])).toBe(
      "POS 1000/2026",
    );
  });

  it("never gives again a number a retired reference carried", () => {
    // RES 004 was deleted, or moved to another kind: the next is 005.
    const live = ["RES 003/2026"];
    const retired = ["RES 004/2026"];
    expect(nextReference("RES", "2026", [...live, ...retired])).toBe(
      "RES 005/2026",
    );
  });

  it("reads a prefix literally", () => {
    expect(nextReference("M.I", "2026", ["MXI 004/2026"])).toBe("M.I 001/2026");
  });
});

describe("referenceYear", () => {
  it("reads the year at the end", () => {
    expect(referenceYear("RES 004/2026")).toBe("2026");
    expect(referenceYear("RES 004")).toBeNull();
  });
});

describe("referenceOnKindChange", () => {
  it("keeps a reference whose prefix the new kind shares", () => {
    expect(
      referenceOnKindChange({
        reference: "RES 004/2026",
        nextPrefix: "RES",
        assemblyClosed: false,
      }),
    ).toEqual({ action: "keep" });
  });

  it("gives a new number with the new prefix, in the old year", () => {
    expect(
      referenceOnKindChange({
        reference: "RES 004/2025",
        nextPrefix: "POS",
        assemblyClosed: false,
      }),
    ).toEqual({ action: "assign", year: "2025" });
  });

  it("clears it when the new kind has no reference", () => {
    expect(
      referenceOnKindChange({
        reference: "RES 004/2026",
        nextPrefix: null,
        assemblyClosed: false,
      }),
    ).toEqual({ action: "clear" });
  });

  it("never renumbers a closed assembly's document", () => {
    expect(
      referenceOnKindChange({
        reference: "RES 004/2026",
        nextPrefix: "POS",
        assemblyClosed: true,
      }),
    ).toEqual({ action: "keep" });
    expect(
      referenceOnKindChange({
        reference: "RES 004/2026",
        nextPrefix: null,
        assemblyClosed: true,
      }),
    ).toEqual({ action: "keep" });
  });

  it("never renumbers a document that had its final vote", () => {
    expect(
      referenceOnKindChange({
        reference: "RES 004/2026",
        nextPrefix: "POS",
        assemblyClosed: false,
        voted: true,
      }),
    ).toEqual({ action: "keep" });
  });

  it("leaves an unpublished document without one", () => {
    expect(
      referenceOnKindChange({
        reference: null,
        nextPrefix: "POS",
        assemblyClosed: false,
      }),
    ).toEqual({ action: "keep" });
  });

  it("numbers a published document that had no reference", () => {
    expect(
      referenceOnKindChange({
        reference: null,
        nextPrefix: "RES",
        assemblyClosed: false,
        published: true,
      }),
    ).toEqual({ action: "assign", year: null });
    expect(
      referenceOnKindChange({
        reference: null,
        nextPrefix: null,
        assemblyClosed: false,
        published: true,
      }),
    ).toEqual({ action: "keep" });
  });

  it("does not take a prefix for the start of another", () => {
    // "MI" is not "MIX": a reference «MIX 001/2026» moving to MI changes.
    expect(
      referenceOnKindChange({
        reference: "MIX 001/2026",
        nextPrefix: "MI",
        assemblyClosed: false,
      }),
    ).toEqual({ action: "assign", year: "2026" });
  });
});
