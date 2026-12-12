import { describe, expect, it } from "vitest";
import type { PositionDto } from "~~/shared/types/api";
import { ownAnswerKey } from "./-answer";

const answered = (position: PositionDto["position"]) =>
  ({ position, comment: null }) as PositionDto;

describe("ownAnswerKey (UXM-5)", () => {
  it("promises the vote only to an admitted amendment", () => {
    expect(
      ownAnswerKey(
        {
          status: "submitted",
          admission: "admitted",
          position: answered("reject"),
        },
        true,
      ),
    ).toBe("amendment.card.answer.rejectAdmitted");
    // A late one the assembly has still to admit.
    expect(
      ownAnswerKey(
        {
          status: "submitted",
          admission: "pending",
          position: answered("reject"),
        },
        true,
      ),
    ).toBe("amendment.card.answer.reject");
  });

  it("says a transactional is proposed", () => {
    expect(
      ownAnswerKey(
        {
          status: "submitted",
          admission: "pending",
          position: answered("transact"),
        },
        true,
      ),
    ).toBe("amendment.card.answer.transact");
  });

  it("says nothing of an acceptance, a hidden answer, a decided amendment or someone else's", () => {
    const base = {
      status: "submitted" as const,
      admission: "admitted" as const,
    };
    expect(
      ownAnswerKey({ ...base, position: answered("accept") }, true),
    ).toBeNull();
    expect(ownAnswerKey({ ...base, position: null }, true)).toBeNull();
    expect(
      ownAnswerKey(
        { ...base, status: "approved", position: answered("reject") },
        true,
      ),
    ).toBeNull();
    expect(
      ownAnswerKey({ ...base, position: answered("reject") }, false),
    ).toBeNull();
  });
});
