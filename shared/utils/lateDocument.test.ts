import { describe, expect, it } from "vitest";
import {
  awaitsLateDecision,
  isLateDocumentDecisionKind,
  lateDecisionApplies,
  lateDocumentDecisionKind,
  lateDocumentOutcome,
  latestLateDocumentDecision,
} from "./lateDocument";

describe("the decision on a late document (2026-12-16)", () => {
  it("tells its kinds from those on amendments", () => {
    expect(isLateDocumentDecisionKind("admit_late_document")).toBe(true);
    expect(isLateDocumentDecisionKind("inadmission_document")).toBe(true);
    expect(isLateDocumentDecisionKind("admit_late")).toBe(false);
    expect(isLateDocumentDecisionKind("inadmission")).toBe(false);
    expect(lateDocumentDecisionKind("treated")).toBe("admit_late_document");
    expect(lateDocumentDecisionKind("not_treated")).toBe(
      "inadmission_document",
    );
  });

  it("means what it proposed unless a vote on it did not pass", () => {
    expect(lateDocumentOutcome("admit_late_document", null)).toBe("treated");
    expect(lateDocumentOutcome("admit_late_document", "approved")).toBe(
      "treated",
    );
    expect(lateDocumentOutcome("admit_late_document", "rejected")).toBe(
      "not_treated",
    );
    expect(lateDocumentOutcome("inadmission_document", null)).toBe(
      "not_treated",
    );
    expect(lateDocumentOutcome("inadmission_document", "rejected")).toBe(
      "treated",
    );
  });

  it("keeps the latest one, by time then id", () => {
    const at = new Date("2026-12-16T10:00:00Z");
    expect(latestLateDocumentDecision([])).toBeNull();
    expect(
      latestLateDocumentDecision([
        {
          id: "b",
          kind: "inadmission_document",
          voteResult: null,
          decidedAt: new Date(at.getTime() + 1000),
        },
        {
          id: "a",
          kind: "admit_late_document",
          voteResult: null,
          decidedAt: at,
        },
      ]),
    ).toBe("not_treated");
    // Same instant: the larger id wins, whatever the order read.
    expect(
      latestLateDocumentDecision([
        {
          id: "z",
          kind: "admit_late_document",
          voteResult: null,
          decidedAt: at.toISOString(),
        },
        {
          id: "y",
          kind: "inadmission_document",
          voteResult: null,
          decidedAt: at.toISOString(),
        },
      ]),
    ).toBe("treated");
  });

  it("waits for one only on a late proposal not voted nor decided", () => {
    const base = {
      kind: "positioning" as const,
      voted: true,
      late: true,
      finalVoteResult: null,
    };
    expect(awaitsLateDecision(base)).toBe(true);
    expect(awaitsLateDecision({ ...base, lateDecision: "treated" })).toBe(
      false,
    );
    expect(awaitsLateDecision({ ...base, late: false })).toBe(false);
    expect(awaitsLateDecision({ ...base, finalVoteResult: "approved" })).toBe(
      false,
    );
    expect(awaitsLateDecision({ ...base, kind: "report" })).toBe(false);
    // Not voted by itself (a candidacy): no decision (2026-12-17).
    expect(
      awaitsLateDecision({ ...base, kind: "candidacy", voted: false }),
    ).toBe(false);
    expect(lateDecisionApplies({ kind: "positioning", voted: true })).toBe(
      true,
    );
    expect(lateDecisionApplies({ kind: "other", voted: false })).toBe(false);
    expect(lateDecisionApplies({ kind: "report", voted: true })).toBe(false);
  });
});
