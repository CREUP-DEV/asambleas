import { describe, expect, it } from "vitest";
import type { AcceptanceDto } from "~~/shared/types/api";
import {
  revisionAnswerAsksFirst,
  revisionAnswerCompletes,
  revisionAnswerConfirm,
  revisionAnswerLabel,
  revisionConfirmingOpen,
} from "./-revisionAnswer";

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

describe("answers to an inclusion (M-147/E-156)", () => {
  it("says whose answer it is", () => {
    expect(revisionAnswerLabel(true, "accepted", "CEUM")).toEqual({
      key: "amendment.acceptances.accept",
    });
    expect(revisionAnswerLabel(true, "rejected", "CEUM")).toEqual({
      key: "amendment.acceptances.reject",
    });
    // The Mesa records the answer a party gave in the room.
    expect(revisionAnswerLabel(false, "accepted", "CEUM")).toEqual({
      key: "amendment.acceptances.recordAcceptFor",
      params: { member: "CEUM" },
    });
    expect(revisionAnswerLabel(false, "rejected", "CEUM")).toEqual({
      key: "amendment.acceptances.recordRejectFor",
      params: { member: "CEUM" },
    });
  });

  it("asks before a rejection, which closes it for every party", () => {
    expect(revisionAnswerAsksFirst("rejected", false)).toBe(true);
    expect(revisionAnswerAsksFirst("rejected", true)).toBe(true);
    // An acceptance that does not complete it acts at once.
    expect(revisionAnswerAsksFirst("accepted", false)).toBe(false);
    expect(revisionAnswerConfirm(true, "rejected", "CEUM")).toEqual({
      text: { key: "transactional.revision.rejectConfirm" },
      confirm: { key: "amendment.acceptances.reject" },
    });
    expect(revisionAnswerConfirm(false, "rejected", "CEUM")).toEqual({
      text: {
        key: "transactional.revision.recordRejectConfirm",
        params: { member: "CEUM" },
      },
      confirm: { key: "session.acceptance.confirmReject.confirm" },
    });
  });

  it("asks before the acceptance that applies it at once (UXM-9)", () => {
    const acceptances = [party("ceum", "pending"), party("uam", "accepted")];
    // The last answer to one the Mesa or the Secretaría proposed applies it.
    expect(
      revisionAnswerCompletes({ staffProposed: true, acceptances }, "ceum"),
    ).toBe(true);
    // A member's proposal still waits for the Secretaría's validation.
    expect(
      revisionAnswerCompletes({ staffProposed: false, acceptances }, "ceum"),
    ).toBe(false);
    // Not the last one missing.
    expect(
      revisionAnswerCompletes(
        {
          staffProposed: true,
          acceptances: [...acceptances, party("ucm", "pending")],
        },
        "ceum",
      ),
    ).toBe(false);
    // The party's own acceptance asks as much as the one the Mesa records.
    expect(revisionAnswerAsksFirst("accepted", true)).toBe(true);
    expect(revisionAnswerConfirm(true, "accepted", "CEUM")).toEqual({
      text: { key: "transactional.revision.completeConfirm" },
      confirm: { key: "transactional.revision.acceptApply" },
    });
    expect(revisionAnswerConfirm(false, "accepted", "CEUM")).toEqual({
      text: {
        key: "transactional.revision.recordCompleteConfirm",
        params: { member: "CEUM" },
      },
      confirm: { key: "session.acceptance.confirmComplete.confirm" },
    });
  });

  it("drops a confirmation once its party answered elsewhere", () => {
    const asked = { memberId: "ceum", decision: "rejected" as const };
    const all = () => true;
    expect(
      revisionConfirmingOpen(
        asked,
        [party("ceum", "pending"), party("uam", "pending")],
        all,
      ),
    ).toEqual(asked);
    // CEUM accepted from its own device: same inclusion, nothing to confirm.
    expect(
      revisionConfirmingOpen(
        asked,
        [party("ceum", "accepted"), party("uam", "pending")],
        all,
      ),
    ).toBeNull();
    // The reader may no longer record that answer.
    expect(
      revisionConfirmingOpen(asked, [party("ceum", "pending")], () => false),
    ).toBeNull();
    // A party the inclusion no longer lists, or nothing asked.
    expect(revisionConfirmingOpen(asked, [party("uam", "pending")], all)).toBe(
      null,
    );
    expect(revisionConfirmingOpen(null, [party("ceum", "pending")], all)).toBe(
      null,
    );
  });
});
