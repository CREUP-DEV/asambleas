import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountLocaleStorageKey,
  canStoreAccountLocale,
  registerAccountLocaleSender,
  rememberAccountLocale,
} from "./accountLocale";
import { accountLocaleBodySchema } from "~~/shared/utils/schemas/accountLocale";

afterEach(() => registerAccountLocaleSender(null));

describe("rememberAccountLocale", () => {
  it("does nothing until the plugin registers the sender", () => {
    expect(() => rememberAccountLocale("en")).not.toThrow();
  });

  it("sends a switch of language as the account's choice", () => {
    const sender = vi.fn();
    registerAccountLocaleSender(sender);
    rememberAccountLocale("gl");
    expect(sender).toHaveBeenCalledWith("gl", { onlyIfUnset: false });
  });
});

describe("canStoreAccountLocale", () => {
  it("writes only for an account acting as itself", () => {
    expect(canStoreAccountLocale(null)).toBe(false);
    expect(canStoreAccountLocale({ id: "u1", impersonation: null })).toBe(true);
    expect(
      canStoreAccountLocale({
        id: "u1",
        impersonation: {
          id: "i1",
          by: { id: "a1", name: "Admin" },
          startedAt: "2026-12-02T10:00:00.000Z",
          expiresAt: "2026-12-02T11:00:00.000Z",
        },
      }),
    ).toBe(false);
  });

  it("keeps the first language sent per account", () => {
    expect(accountLocaleStorageKey("u1")).not.toBe(
      accountLocaleStorageKey("u2"),
    );
  });
});

describe("accountLocaleBodySchema", () => {
  it("takes only the platform's languages", () => {
    expect(accountLocaleBodySchema.safeParse({ locale: "val" }).success).toBe(
      true,
    );
    expect(
      accountLocaleBodySchema.safeParse({ locale: "en", onlyIfUnset: true })
        .success,
    ).toBe(true);
    expect(accountLocaleBodySchema.safeParse({ locale: "fr" }).success).toBe(
      false,
    );
    expect(
      accountLocaleBodySchema.safeParse({ locale: "es", extra: 1 }).success,
    ).toBe(false);
  });
});
