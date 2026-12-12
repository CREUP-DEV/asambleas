import { describe, expect, it } from "vitest";
import { readMarksAfterWrite } from "./-afterWrite";

describe("readMarksAfterWrite (REC-18)", () => {
  it("replaces a read on its way, which may have left before the write", () => {
    expect(readMarksAfterWrite({ hydrating: false, status: "pending" })).toBe(
      "now",
    );
  });

  it("reads nothing again when no read is on its way", () => {
    for (const status of ["success", "error", "idle"]) {
      expect(readMarksAfterWrite({ hydrating: false, status })).toBe("none");
    }
  });

  it("waits for the app while it hydrates", () => {
    expect(readMarksAfterWrite({ hydrating: true, status: "success" })).toBe(
      "onReady",
    );
  });
});
