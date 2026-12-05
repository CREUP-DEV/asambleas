import { describe, expect, it } from "vitest";
import { sheetSpeakers } from "~~/shared/utils/controlSheet";
import { speakersCell } from "./-export";

describe("speakersCell", () => {
  it("lists each speaker once by acronym, in the order they first spoke", () => {
    const speakers = sheetSpeakers([
      { member: { id: "m2", acronym: "UGR" }, speaker: "Ana" },
      { member: { id: "m1", acronym: "ULE" }, speaker: null },
      { member: { id: "m2", acronym: "UGR" }, speaker: "Luis" },
    ]);
    expect(speakersCell(speakers)).toBe("UGR, ULE");
  });

  it("names a person noted without a member as the page labels them", () => {
    const speakers = sheetSpeakers([
      { member: null, speaker: "Invitada" },
      { member: { id: "m1", acronym: "ULE" }, speaker: null },
    ]);
    expect(speakersCell(speakers)).toBe("Invitada, ULE");
  });

  it("leaves the cell empty when nobody spoke", () => {
    expect(speakersCell([])).toBe("");
  });
});
