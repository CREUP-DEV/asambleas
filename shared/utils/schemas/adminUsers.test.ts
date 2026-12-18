import { describe, expect, it } from "vitest";
import {
  ADMIN_USERS_MAX_LIMIT,
  ADMIN_USERS_PAGE_DEFAULT_LIMIT,
} from "../../constants/domain";
import {
  adminUsersQuerySchema,
  decodeAdminUsersCursor,
  encodeAdminUsersCursor,
} from "./adminUsers";

const ID = "a".repeat(32);

describe("admin users cursor", () => {
  it("round-trips any name, accents and symbols included", () => {
    for (const name of [
      "Ana",
      "Consejo de Estudiantes · UGR",
      "Çà 名前 🎓",
      "",
    ]) {
      const cursor = encodeAdminUsersCursor({ name, id: ID });
      expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeAdminUsersCursor(cursor)).toEqual({ name, id: ID });
    }
  });

  it("refuses what this API never issued", () => {
    expect(decodeAdminUsersCursor("not a cursor")).toBeNull();
    expect(decodeAdminUsersCursor(btoa("[1,2]"))).toBeNull();
    expect(
      decodeAdminUsersCursor(encodeAdminUsersCursor({ name: "Ana", id: "x" })),
    ).toBeNull();
    expect(decodeAdminUsersCursor("a".repeat(5000))).toBeNull();
  });
});

describe("adminUsersQuerySchema", () => {
  it("lists every account from the start by default", () => {
    expect(adminUsersQuerySchema.parse({})).toEqual({
      limit: ADMIN_USERS_PAGE_DEFAULT_LIMIT,
      access: "all",
    });
  });

  it("reads the cursor, the limit and the access filter", () => {
    const cursor = encodeAdminUsersCursor({ name: "Ana", id: ID });
    expect(
      adminUsersQuerySchema.parse({ cursor, limit: "20", access: "revoked" }),
    ).toEqual({
      cursor: { name: "Ana", id: ID },
      limit: 20,
      access: "revoked",
    });
    expect(adminUsersQuerySchema.parse({ access: "extra" }).access).toBe(
      "extra",
    );
  });

  it("refuses a bad cursor, limit or access filter", () => {
    for (const query of [
      { cursor: "nope!" },
      { limit: "0" },
      { limit: String(ADMIN_USERS_MAX_LIMIT + 1) },
      { access: "foo" },
      // The review after an AGO is gone (SEG-9, owner's decision of 2026-12-16).
      { access: "review" },
      { access: ["revoked", "all"] },
    ]) {
      expect(adminUsersQuerySchema.safeParse(query).success).toBe(false);
    }
  });

  it("trims the search and the role, blank being none", () => {
    expect(adminUsersQuerySchema.parse({ q: "   " }).q).toBeUndefined();
    expect(adminUsersQuerySchema.parse({ q: " CEUM " }).q).toBe("CEUM");
    expect(adminUsersQuerySchema.parse({ role: " r1 " }).role).toBe("r1");
    expect(adminUsersQuerySchema.parse({ role: "  " }).role).toBeUndefined();
    expect(
      adminUsersQuerySchema.safeParse({ role: "x".repeat(65) }).success,
    ).toBe(false);
  });
});
