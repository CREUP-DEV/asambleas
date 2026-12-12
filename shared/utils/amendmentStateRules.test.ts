import { describe, expect, it } from "vitest";
import {
  AMENDMENT_REOPENABLE_STATUSES,
  admissionEligible,
  canProposeTransactional,
} from "./amendmentStateRules";

describe("AMENDMENT_REOPENABLE_STATUSES", () => {
  it("reopens what a decision closed, never an inadmissible or transacted one", () => {
    expect([...AMENDMENT_REOPENABLE_STATUSES].sort()).toEqual([
      "approved",
      "lapsed",
      "rejected",
      "withdrawn",
    ]);
  });
});

describe("admissionEligible", () => {
  it("admits a pending or inadmissible amendment", () => {
    expect(
      admissionEligible(
        { status: "submitted", admission: "pending" },
        "admitted",
      ),
    ).toBe(true);
    expect(
      admissionEligible({ status: "submitted", admission: null }, "admitted"),
    ).toBe(true);
    expect(
      admissionEligible(
        { status: "inadmissible", admission: "inadmissible" },
        "admitted",
      ),
    ).toBe(true);
    // Already admitted, or decided otherwise: nothing to admit.
    expect(
      admissionEligible(
        { status: "submitted", admission: "admitted" },
        "admitted",
      ),
    ).toBe(false);
    expect(
      admissionEligible({ status: "approved", admission: null }, "admitted"),
    ).toBe(false);
  });

  it("declares inadmissible only what is still submitted", () => {
    expect(
      admissionEligible(
        { status: "submitted", admission: "admitted" },
        "inadmissible",
      ),
    ).toBe(true);
    expect(
      admissionEligible(
        { status: "inadmissible", admission: "inadmissible" },
        "inadmissible",
      ),
    ).toBe(false);
    expect(
      admissionEligible(
        { status: "withdrawn", admission: null },
        "inadmissible",
      ),
    ).toBe(false);
  });
});

describe("canProposeTransactional", () => {
  const member = {
    moderate: false,
    canCreate: true,
    actorMemberId: "m1",
    isParty: false,
    anyone: false,
  };

  it("lets the Mesa and the parties propose one", () => {
    expect(
      canProposeTransactional({
        ...member,
        moderate: true,
        actorMemberId: null,
      }),
    ).toBe(true);
    expect(canProposeTransactional({ ...member, isParty: true })).toBe(true);
    expect(canProposeTransactional(member)).toBe(false);
  });

  it("opens it to any member that amends when the assembly says so", () => {
    expect(canProposeTransactional({ ...member, anyone: true })).toBe(true);
    expect(
      canProposeTransactional({ ...member, anyone: true, canCreate: false }),
    ).toBe(false);
    expect(
      canProposeTransactional({
        ...member,
        anyone: true,
        actorMemberId: null,
      }),
    ).toBe(false);
  });
});
