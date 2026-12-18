import { describe, expect, it } from "vitest";
import { ASSEMBLY_STATUSES } from "../constants/domain";
import type { AmendmentCapabilities } from "../types/api";
import {
  assemblyWritable,
  LOCKED_AMENDMENT_CAPABILITIES,
  lockWrites,
} from "./closedAssembly";

describe("assemblyWritable (owner's decision of 2026-12-16)", () => {
  it("locks a closed assembly for everyone but the Admin", () => {
    expect(assemblyWritable({ isAdmin: false }, { status: "closed" })).toBe(
      false,
    );
    expect(assemblyWritable({ isAdmin: true }, { status: "closed" })).toBe(
      true,
    );
  });

  it("locks nothing before the close", () => {
    for (const status of ASSEMBLY_STATUSES.filter((s) => s !== "closed")) {
      expect(assemblyWritable({ isAdmin: false }, { status })).toBe(true);
    }
  });
});

describe("lockWrites", () => {
  const can = { edit: true, publish: true, moderate: true };

  it("leaves the flags alone while the assembly is writable", () => {
    expect(lockWrites(can, true, ["edit", "publish"])).toBe(can);
  });

  it("turns off only the locked flags, on a copy", () => {
    expect(lockWrites(can, false, ["edit", "publish"])).toEqual({
      edit: false,
      publish: false,
      moderate: true,
    });
    expect(can.edit).toBe(true);
  });
});

describe("LOCKED_AMENDMENT_CAPABILITIES", () => {
  const every: AmendmentCapabilities = {
    edit: true,
    submit: true,
    withdraw: true,
    accept: true,
    position: true,
    moderate: true,
    review: true,
    validate: true,
    publish: true,
    unvalidate: true,
    revise: true,
  };

  it("locks every action but `edit`, which also says «the viewer's draft»", () => {
    const locked = lockWrites(every, false, LOCKED_AMENDMENT_CAPABILITIES);
    expect(locked.edit).toBe(true);
    expect(
      Object.entries(locked)
        .filter(([key, value]) => key !== "edit" && value)
        .map(([key]) => key),
    ).toEqual([]);
  });
});
