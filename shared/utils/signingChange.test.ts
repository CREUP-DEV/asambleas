import { describe, expect, it } from "vitest";
import { signingChange, type SigningFields } from "./signingChange";

const budget: SigningFields = {
  kind: "budget",
  proponentMemberId: "m-t",
  signed: true,
};
const acta: SigningFields = {
  kind: "minutes",
  proponentMemberId: "m-se",
  signed: true,
};

describe("signingChange", () => {
  it("drops the signing when «Se firma» is turned off", () => {
    expect(signingChange(budget, { ...budget, signed: false })).toBe(
      "signing_disabled",
    );
    // Whatever else changed with it.
    expect(
      signingChange(budget, {
        kind: "report",
        proponentMemberId: "m-x",
        signed: false,
      }),
    ).toBe("signing_disabled");
  });

  it("voids it when another main presenter signs", () => {
    expect(signingChange(budget, { ...budget, proponentMemberId: "m-x" })).toBe(
      "signer_changed",
    );
    expect(signingChange(budget, { ...budget, proponentMemberId: null })).toBe(
      "signer_changed",
    );
  });

  it("keeps an acta's signing when its main presenter changes", () => {
    // The Secretaría Ejecutiva certifies an acta, whoever presents it.
    expect(signingChange(acta, { ...acta, proponentMemberId: "m-x" })).toBe(
      null,
    );
  });

  it("voids it when the kind turns it into an acta or out of one", () => {
    expect(signingChange(budget, { ...budget, kind: "minutes" })).toBe(
      "signer_changed",
    );
    expect(signingChange(acta, { ...acta, kind: "report" })).toBe(
      "signer_changed",
    );
  });

  it("voids it when the kind changes with the same signer", () => {
    expect(signingChange(budget, { ...budget, kind: "report" })).toBe(
      "kind_changed",
    );
  });

  it("reads the values it ends with, not the fields sent", () => {
    // A presenter's kind change writes «Se firma» again to the kind's
    // default: the same value is no change of it.
    expect(
      signingChange(budget, { ...budget, kind: "report", signed: true }),
    ).toBe("kind_changed");
    // The same data: nothing changes (co-presenters and the title are not
    // among them).
    expect(signingChange(budget, { ...budget })).toBe(null);
  });

  it("loses nothing on a document that was not signed", () => {
    const unsigned = { ...budget, signed: false };
    expect(signingChange(unsigned, { ...budget })).toBe(null);
    expect(
      signingChange(unsigned, { ...budget, proponentMemberId: "m-x" }),
    ).toBe(null);
  });
});
