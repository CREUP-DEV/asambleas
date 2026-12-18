import { describe, expect, it } from "vitest";
import { ASSEMBLY_STATUSES } from "~~/shared/constants/domain";
import { ASSEMBLY_CLOSED_REASON } from "~~/shared/constants/errorReasons";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import type {
  ControlSheetAmendmentBody,
  ControlSheetItemBody,
} from "~~/shared/types/api";
import { testActor } from "../../testing/actor";
import {
  assertAssemblyWritable,
  sheetBodyOnlyObservations,
} from "./closedAssembly";

const mesa = testActor({
  role: SYSTEM_ROLES.MODERADOR,
  permissions: [
    PERMISSION_KEYS.SESSION_MODERATE,
    PERMISSION_KEYS.CONTROL_SHEET_EDIT,
  ],
});
const secretaria = testActor({
  role: SYSTEM_ROLES.SECRETARIA,
  permissions: Object.values(PERMISSION_KEYS),
});
const admin = testActor({ role: SYSTEM_ROLES.ADMIN });

function refusal(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

describe("a closed assembly is read-only (owner's decision of 2026-12-16)", () => {
  it("refuses everyone but the Admin with 409 assembly_closed", () => {
    for (const actor of [mesa, secretaria]) {
      expect(
        refusal(() => assertAssemblyWritable(actor, { status: "closed" })),
      ).toMatchObject({
        statusCode: 409,
        data: { reason: ASSEMBLY_CLOSED_REASON },
      });
    }
  });

  it("lets the Admin change it without reopening it", () => {
    expect(
      refusal(() => assertAssemblyWritable(admin, { status: "closed" })),
    ).toBeNull();
  });

  it("locks nothing before the close", () => {
    for (const status of ASSEMBLY_STATUSES.filter((s) => s !== "closed")) {
      expect(
        refusal(() => assertAssemblyWritable(mesa, { status })),
      ).toBeNull();
    }
  });

  it("keeps only the control sheet's observations writable", () => {
    const observations = { value: "Visto", updatedAt: null };
    const replaced: ControlSheetItemBody = { observations };
    const appended: ControlSheetAmendmentBody = { observationsAppend: "Más" };
    const treated: ControlSheetAmendmentBody = {
      treated: { value: true, updatedAt: null },
    };
    const withResult: ControlSheetItemBody = {
      observations,
      result: { value: null, updatedAt: null },
    };
    expect(sheetBodyOnlyObservations(replaced)).toBe(true);
    expect(sheetBodyOnlyObservations(appended)).toBe(true);
    expect(sheetBodyOnlyObservations(treated)).toBe(false);
    expect(sheetBodyOnlyObservations(withResult)).toBe(false);
  });
});
