import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

// The query rules only: the database is never reached.
vi.mock("../../db", () => ({ db: {} }));

const {
  ADMIN_USER_COLUMNS,
  adminUsersAccessWhere,
  adminUsersAfterWhere,
  adminUsersRoleWhere,
  adminUsersSearchWhere,
  adminUsersWhere,
} = await import("./adminUsers");

const dialect = new PgDialect();

describe("adminUsersAccessWhere", () => {
  it("adds no condition for every account", () => {
    expect(adminUsersAccessWhere("all")).toBeUndefined();
  });

  it("keeps only the accounts that lost access", () => {
    const where = adminUsersAccessWhere("revoked");
    expect(where).toBeDefined();
    expect(dialect.sqlToQuery(where!).sql).toBe(
      '"users"."access_revoked_at" is not null',
    );
  });

  it("keeps the accounts with permissions on top of their role", () => {
    expect(dialect.sqlToQuery(adminUsersAccessWhere("extra")!).sql).toBe(
      '"users"."id" in (select up.user_id from user_permissions up)',
    );
  });
});

describe("adminUsersAfterWhere", () => {
  it("starts from the first account without a cursor", () => {
    expect(adminUsersAfterWhere(undefined)).toBeUndefined();
  });

  it("goes on after the cursor's name and id, the list's order", () => {
    const query = dialect.sqlToQuery(
      adminUsersAfterWhere({ name: "Ana", id: "u".repeat(32) })!,
    );
    expect(query.sql).toBe(
      '("users"."name", "users"."id") > ($1::text, $2::text)',
    );
    expect(query.params).toEqual(["Ana", "u".repeat(32)]);
  });

  it("joins the other filters", () => {
    const query = dialect.sqlToQuery(
      adminUsersWhere("extra", undefined, "r1", {
        name: "Ana",
        id: "u".repeat(32),
      })!,
    );
    expect(query.sql).toContain("user_permissions up");
    expect(query.sql).toContain('"users"."role_id" =');
    expect(query.sql).toContain('("users"."name", "users"."id") >');
  });
});

describe("ADMIN_USER_COLUMNS", () => {
  it("returns when and why an account lost access", () => {
    expect(ADMIN_USER_COLUMNS).toMatchObject({
      accessRevokedAt: true,
      accessRevokedReason: true,
    });
  });
});

describe("adminUsersSearchWhere", () => {
  it("adds no condition for an empty search", () => {
    expect(adminUsersSearchWhere(undefined)).toBeUndefined();
  });

  it("looks for the text in the account and in its member", () => {
    const query = dialect.sqlToQuery(adminUsersSearchWhere("CEUM")!);
    expect(query.sql).toContain('"users"."name" ilike');
    expect(query.sql).toContain('"users"."email" ilike');
    expect(query.sql).toContain('"users"."external_initials" ilike');
    expect(query.sql).toContain("m.acronym ilike");
    expect(query.params).toContain("%CEUM%");
  });

  it("matches % and _ literally", () => {
    const query = dialect.sqlToQuery(adminUsersSearchWhere("50%_a")!);
    expect(query.params).toContain(String.raw`%50\%\_a%`);
  });

  it("combines the search with the access filter", () => {
    const query = dialect.sqlToQuery(adminUsersWhere("revoked", "SE")!);
    expect(query.sql).toContain('"users"."access_revoked_at" is not null');
    expect(query.sql).toContain('"users"."name" ilike');
  });

  it("filters by role, alone or with the others", () => {
    expect(adminUsersRoleWhere(undefined)).toBeUndefined();
    const alone = dialect.sqlToQuery(adminUsersWhere("all", undefined, "r1")!);
    expect(alone.sql).toBe('"users"."role_id" = $1');
    expect(alone.params).toEqual(["r1"]);
    const all = dialect.sqlToQuery(adminUsersWhere("revoked", "SE", "r1")!);
    expect(all.sql).toContain('"users"."access_revoked_at" is not null');
    expect(all.sql).toContain('"users"."role_id" =');
  });
});
