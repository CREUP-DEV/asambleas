import { describe, expect, it } from "vitest";
import { handRoleOutlook, intranetTypeRole } from "./roleSyncRules";

describe("intranetTypeRole", () => {
  it("gives the type's role, or Otro", () => {
    expect(intranetTypeRole("Asociado")).toBe("Asociado");
    expect(intranetTypeRole("Invitado")).toBe("Otro");
    expect(intranetTypeRole("Otros")).toBe("Otro");
  });
});

describe("handRoleOutlook", () => {
  const outlook = (
    externalRole: string | null,
    currentRoleName: string | null,
    newRoleName: string,
  ) => handRoleOutlook({ externalRole, currentRoleName, newRoleName });

  it("keeps the relevo's fixes while the type stays", () => {
    // The new representative, still Invitado in the Intranet.
    expect(outlook("Invitado", "Otro", "Asociado")).toEqual({
      kind: "kept",
      role: "Otro",
    });
    // The former one, still Asociado there.
    expect(outlook("Asociado", "Asociado", "Otro")).toEqual({
      kind: "kept",
      role: "Asociado",
    });
  });

  it("says nothing when the role is the type's", () => {
    expect(outlook("Asociado", "Otro", "Asociado")).toBeNull();
    expect(outlook("Otros", "Asociado", "Otro")).toBeNull();
  });

  it("warns that a role given in place of one assigned here moves", () => {
    expect(outlook("Asociado", "Moderador", "Otro")).toEqual({
      kind: "moves",
      role: "Asociado",
    });
    expect(outlook("Invitado", "Invitado", "Asociado")).toEqual({
      kind: "moves",
      role: "Otro",
    });
  });

  it("warns that an Invitado is raised by a type with a role", () => {
    expect(outlook("Sectorial", "Otro", "Invitado")).toEqual({
      kind: "moves",
      role: "Sectorial",
    });
    expect(outlook("Otros", "Otro", "Invitado")).toBeNull();
  });

  it("says nothing of roles assigned here or without a stored type", () => {
    expect(outlook("Asociado", "Asociado", "Moderador")).toBeNull();
    expect(outlook(null, "Otro", "Asociado")).toBeNull();
  });
});
