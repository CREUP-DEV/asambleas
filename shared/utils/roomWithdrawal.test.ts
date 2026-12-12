import { describe, expect, it } from "vitest";
import { roomWithdrawalRefusal } from "./roomWithdrawal";

const published = {
  status: "published",
  publishedAt: "2026-11-18T10:00:00.000Z",
  finalVoted: false,
};

describe("roomWithdrawalRefusal", () => {
  it("lets the Mesa record it for a published document in session", () => {
    expect(roomWithdrawalRefusal(published, "in_session")).toBeNull();
  });

  it("refuses outside the session", () => {
    expect(roomWithdrawalRefusal(published, "convened")).toBe("not_in_session");
    expect(roomWithdrawalRefusal(published, "closed")).toBe("not_in_session");
    expect(roomWithdrawalRefusal(published, null)).toBe("not_in_session");
  });

  it("refuses what the room does not debate: unpublished or no longer public", () => {
    for (const status of ["draft", "submitted", "withdrawn", "postponed"]) {
      expect(
        roomWithdrawalRefusal({ ...published, status }, "in_session"),
      ).toBe("not_published");
    }
    expect(
      roomWithdrawalRefusal({ ...published, publishedAt: null }, "in_session"),
    ).toBe("not_published");
  });

  it("refuses a document already voted", () => {
    expect(
      roomWithdrawalRefusal({ ...published, finalVoted: true }, "in_session"),
    ).toBe("voted");
  });
});
