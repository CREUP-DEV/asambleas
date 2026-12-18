import { describe, expect, it } from "vitest";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  accountName,
  addsToRole,
  displayName,
  isAdminRoleName,
  isLeadershipRoleName,
  isRevoked,
  toAccessFilter,
  type UserRow,
} from "./-users";

const user = (over: Partial<UserRow>): UserRow =>
  ({
    id: "u",
    name: "",
    email: "cee@example.org",
    university: null,
    ...over,
  }) as UserRow;

describe("toAccessFilter", () => {
  it("keeps a known filter and reads anything else as every account", () => {
    expect(toAccessFilter("revoked")).toBe("revoked");
    expect(toAccessFilter("extra")).toBe("extra");
    // The review after an AGO is gone (SEG-9): an old link lists every account.
    expect(toAccessFilter("review")).toBe("all");
    expect(toAccessFilter("nope")).toBe("all");
    expect(toAccessFilter(undefined)).toBe("all");
  });
});

describe("accountName and displayName", () => {
  it("adds the university when the name leaves it out", () => {
    expect(
      accountName(user({ name: "Consejo de Estudiantes", university: "UGR" })),
    ).toBe("Consejo de Estudiantes · UGR");
    expect(
      accountName(
        user({ name: "Consejo de Estudiantes UGR", university: "ugr" }),
      ),
    ).toBe("Consejo de Estudiantes UGR");
    expect(accountName(user({ name: " ", university: "UGR" }))).toBe("UGR");
  });

  it("falls back to the email", () => {
    expect(displayName(user({ name: "" }))).toBe("cee@example.org");
    expect(displayName(user({ name: "Ana" }))).toBe("Ana");
  });
});

describe("roles and access", () => {
  it("names the roles only an Admin gives", () => {
    expect(isAdminRoleName(SYSTEM_ROLES.ADMIN)).toBe(true);
    expect(isLeadershipRoleName(SYSTEM_ROLES.SECRETARIA)).toBe(true);
    expect(isLeadershipRoleName(SYSTEM_ROLES.PRESIDENCIA)).toBe(true);
    expect(isLeadershipRoleName(SYSTEM_ROLES.ADMIN)).toBe(false);
    expect(isAdminRoleName(null)).toBe(false);
  });

  it("reads a revoked account by its date", () => {
    expect(isRevoked(user({ accessRevokedAt: "2026-11-06T10:00:00Z" }))).toBe(
      true,
    );
    expect(isRevoked(user({ accessRevokedAt: null }))).toBe(false);
    expect(isRevoked(user({}))).toBe(false);
  });

  it("counts every grant until the role's permissions load", () => {
    const key = PERMISSION_KEYS.DOCUMENT_CREATE;
    expect(addsToRole(key, null)).toBe(true);
    expect(addsToRole(key, [key])).toBe(false);
    expect(addsToRole(key, [])).toBe(true);
  });
});
