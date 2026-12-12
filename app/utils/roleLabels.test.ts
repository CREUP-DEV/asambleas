import { describe, expect, it } from "vitest";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { roleLabelKey } from "./roleLabels";

describe("roleLabelKey", () => {
  it("names every system role with a key of its own", () => {
    const keys = Object.values(SYSTEM_ROLES).map((role) => roleLabelKey(role));
    expect(keys.every((key) => key?.startsWith("shell.roles."))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(roleLabelKey(SYSTEM_ROLES.SECRETARIA)).toBe(
      "shell.roles.secretaria",
    );
  });

  it("leaves a custom role, or none, to be shown as stored", () => {
    expect(roleLabelKey("Comisión de festejos")).toBeNull();
    expect(roleLabelKey(null)).toBeNull();
    expect(roleLabelKey(undefined)).toBeNull();
    expect(roleLabelKey("")).toBeNull();
  });
});
