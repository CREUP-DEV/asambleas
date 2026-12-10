import { describe, expect, it } from "vitest";
import type { AcceptanceDto } from "~~/shared/types/api";
import {
  transactionalAcceptConfirm,
  transactionalAcceptanceCompletes,
  transactionalAnswerAsksFirst,
  transactionalSourceCodes,
} from "./-acceptance";

const party = (
  id: string,
  decision: AcceptanceDto["decision"],
): AcceptanceDto => ({
  member: { id, acronym: id.toUpperCase(), name: id, kind: "asociado" },
  role: "author",
  decision,
  decidedAt: null,
  recordedBy: "party",
});

describe("answers to a transactional (UXM-9)", () => {
  it("knows the last acceptance a validated one waits for", () => {
    const transactional = {
      validatedAt: "2026-12-10T10:00:00.000Z",
      acceptances: [party("a", "accepted"), party("b", "pending")],
    };
    expect(transactionalAcceptanceCompletes(transactional, "b")).toBe(true);
    // Someone else still has to answer.
    expect(
      transactionalAcceptanceCompletes(
        {
          ...transactional,
          acceptances: [party("a", "pending"), party("b", "pending")],
        },
        "b",
      ),
    ).toBe(false);
    // Not validated yet: accepting does not replace anything.
    expect(
      transactionalAcceptanceCompletes(
        { ...transactional, validatedAt: null },
        "b",
      ),
    ).toBe(false);
  });

  it("asks first for a rejection and for an acceptance that completes it", () => {
    expect(transactionalAnswerAsksFirst("rejected", false)).toBe(true);
    expect(transactionalAnswerAsksFirst("rejected", true)).toBe(true);
    expect(transactionalAnswerAsksFirst("accepted", true)).toBe(true);
    // The transactional's text is right above: a plain acceptance acts.
    expect(transactionalAnswerAsksFirst("accepted", false)).toBe(false);
  });

  it("says what completing it replaces, with whose button", () => {
    expect(transactionalAcceptConfirm(true, true, "T2", "12 · UGR1")).toEqual({
      text: {
        key: "session.acceptance.confirmComplete.description",
        params: { code: "T2", codes: "12 · UGR1" },
      },
      confirm: { key: "amendment.acceptances.acceptReplace" },
    });
    expect(
      transactionalAcceptConfirm(false, true, "T2", "12 · UGR1").confirm,
    ).toEqual({ key: "session.acceptance.confirmComplete.confirm" });
    // Any other acceptance: it cannot be changed afterwards.
    expect(transactionalAcceptConfirm(true, false, "T2", "12 · UGR1")).toEqual({
      text: { key: "transactional.answer.acceptConfirm" },
      confirm: { key: "amendment.acceptances.accept" },
    });
  });

  it("lists the codes of what it groups as shown", () => {
    const labelOf = (id: string) => `${id} · X`;
    expect(transactionalSourceCodes(["12", "14"], labelOf)).toBe(
      "12 · X, 14 · X",
    );
    expect(
      transactionalSourceCodes(["a", "b", "c"], undefined, [
        { id: "a", code: "12" },
        { id: "c", code: null },
      ]),
    ).toBe("12");
  });
});
