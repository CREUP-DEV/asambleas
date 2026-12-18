import { describe, expect, it } from "vitest";
import {
  documentStatusChanges,
  presentationDeadlineExempt,
} from "./documentStateRules";

const row = (over: Partial<Parameters<typeof documentStatusChanges>[0]>) => ({
  status: "submitted" as const,
  finalVoteId: null,
  publishedAt: null,
  baseVersionId: null,
  submittedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

describe("documentStatusChanges", () => {
  it("withdraws a presented document and postpones a published one", () => {
    expect(documentStatusChanges(row({}))).toEqual({
      withdraw: true,
      postpone: false,
      restore: false,
    });
    expect(
      documentStatusChanges(
        row({
          status: "published",
          publishedAt: "2026-12-02T10:00:00.000Z",
          baseVersionId: "v1",
        }),
      ),
    ).toEqual({ withdraw: true, postpone: true, restore: false });
    expect(documentStatusChanges(row({ status: "draft" })).withdraw).toBe(
      false,
    );
  });

  it("restores only a withdrawn submission never published", () => {
    expect(documentStatusChanges(row({ status: "withdrawn" })).restore).toBe(
      true,
    );
    expect(
      documentStatusChanges(row({ status: "withdrawn", submittedAt: null }))
        .restore,
    ).toBe(false);
    expect(
      documentStatusChanges(
        row({ status: "withdrawn", publishedAt: "2026-12-02T10:00:00.000Z" }),
      ).restore,
    ).toBe(false);
  });

  it("allows nothing after a final vote", () => {
    expect(
      documentStatusChanges(
        row({
          status: "published",
          publishedAt: "2026-12-02T10:00:00.000Z",
          finalVoteId: "vote",
        }),
      ),
    ).toEqual({ withdraw: false, postpone: false, restore: false });
  });
});

describe("presentationDeadlineExempt", () => {
  const plain = { dueAt: null, correctionRequestedAt: null };
  const container = { acceptsSubmissions: true, auto: false };

  it("exempts what the Secretaría expects and a correction asked for", () => {
    expect(
      presentationDeadlineExempt({ ...plain, dueAt: "2026-12-10" }, container),
    ).toBe(true);
    expect(
      presentationDeadlineExempt(
        { ...plain, correctionRequestedAt: "2026-12-10" },
        container,
      ),
    ).toBe(true);
    expect(
      presentationDeadlineExempt(plain, {
        acceptsSubmissions: false,
        auto: false,
      }),
    ).toBe(true);
  });

  it("never through an automatic sub-item, nor without the item", () => {
    expect(presentationDeadlineExempt(plain, container)).toBe(false);
    expect(
      presentationDeadlineExempt(plain, {
        acceptsSubmissions: false,
        auto: true,
      }),
    ).toBe(false);
    expect(presentationDeadlineExempt(plain, undefined)).toBe(false);
  });
});
