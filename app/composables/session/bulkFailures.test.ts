import { describe, expect, it } from "vitest";
import { bulkFailureKey } from "./bulkFailures";

const every = () => true;

describe("bulkFailureKey", () => {
  it("words a refusal by its reason", () => {
    expect(
      bulkFailureKey(
        { status: 409, reason: "amendment_decided", messageKey: null },
        every,
      ),
    ).toBe("common.errors.amendmentDecided");
    expect(
      bulkFailureKey(
        { status: 409, reason: "stale_write", messageKey: null },
        every,
      ),
    ).toBe("common.errors.conflict");
  });

  it("prefers the refusal's own key, as notifyError does", () => {
    expect(
      bulkFailureKey(
        {
          status: 409,
          reason: null,
          messageKey: "common.errors.sessionNotOpen",
        },
        every,
      ),
    ).toBe("common.errors.sessionNotOpen");
  });

  it("falls back to the status when no key fits the locale", () => {
    expect(
      bulkFailureKey({ status: 404, reason: null, messageKey: null }, every),
    ).toBe("common.errors.notFound");
    expect(
      bulkFailureKey(
        { status: 409, reason: null, messageKey: "missing.key" },
        (key) => key !== "missing.key",
      ),
    ).toBe("common.errors.conflictState");
    expect(
      bulkFailureKey({ status: 422, reason: null, messageKey: null }, every),
    ).toBe("common.errors.validation");
    expect(
      bulkFailureKey({ status: 418, reason: null, messageKey: null }, every),
    ).toBe("common.errors.unknown");
  });
});
