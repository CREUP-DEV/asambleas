import { describe, expect, it } from "vitest";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import {
  eventActorOffice,
  isStaffEvent,
  officeOfRole,
  recordedOffice,
} from "./eventOffice";

describe("officeOfRole", () => {
  it("names the Secretaría, the Presidencia and the Mesa by role", () => {
    expect(officeOfRole(SYSTEM_ROLES.SECRETARIA)).toBe("secretaria");
    expect(officeOfRole(SYSTEM_ROLES.PRESIDENCIA)).toBe("presidencia");
    expect(officeOfRole(SYSTEM_ROLES.MODERADOR)).toBe("mesa");
  });

  it("reads an Admin as the Secretaría", () => {
    expect(officeOfRole(SYSTEM_ROLES.ADMIN)).toBe("secretaria");
  });

  it("names no office for any other role, nor for none", () => {
    for (const role of [
      SYSTEM_ROLES.CEA,
      SYSTEM_ROLES.ASOCIADO,
      SYSTEM_ROLES.OTRO,
      null,
      undefined,
    ]) {
      expect(officeOfRole(role)).toBeNull();
    }
  });
});

describe("isStaffEvent", () => {
  it("takes the steps only the staff records", () => {
    for (const type of [
      "amendment_published",
      "amendment_correction_requested",
      "amendment_validation_undone",
      "amendment_reclassified",
      "amendment_authors_changed",
      "amendment_admitted",
      "amendment_inadmissible",
      "amendment_late_cleared",
      "document_published",
      "document_correction_requested",
      "document_voted",
    ]) {
      expect(isStaffEvent(type, {})).toBe(true);
    }
  });

  it("never takes what a member does as author or presenter", () => {
    for (const type of [
      "amendment_created",
      "amendment_submitted",
      "amendment_updated",
      "amendment_deleted",
      "position_changed",
      "acceptance_recorded",
      "transactional_revision_proposed",
      "relation_created",
      "document_created",
      "document_submitted",
    ]) {
      expect(isStaffEvent(type, {})).toBe(false);
    }
  });

  it("tells the mixed types apart by the payload", () => {
    expect(isStaffEvent("amendment_validated", { publish: true })).toBe(true);
    // The Mesa composing a transactional: it presents it in the room.
    expect(isStaffEvent("amendment_validated", { method: "mesa" })).toBe(true);

    expect(isStaffEvent("amendment_withdrawn", { by: "moderator" })).toBe(true);
    for (const by of ["author", "author_rejection", "sources_closed"]) {
      expect(isStaffEvent("amendment_withdrawn", { by })).toBe(false);
    }

    expect(isStaffEvent("amendment_lapsed", { by: "moderator" })).toBe(true);
    expect(
      isStaffEvent("amendment_lapsed", { reason: "sources_inadmissible" }),
    ).toBe(true);
    expect(
      isStaffEvent("amendment_lapsed", { reason: "sources_transacted" }),
    ).toBe(false);

    expect(isStaffEvent("amendment_reopened", { previousStatus: "x" })).toBe(
      true,
    );
    expect(
      isStaffEvent("amendment_reopened", { reason: "position_changed" }),
    ).toBe(false);
    expect(
      isStaffEvent("amendment_reopened", { reason: "source_reopened" }),
    ).toBe(false);

    for (const type of ["amendment_approved", "amendment_rejected"]) {
      expect(isStaffEvent(type, { method: "vote" })).toBe(true);
      expect(isStaffEvent(type, { method: "proponent" })).toBe(false);
    }
  });

  it("takes the document steps of the Secretaría and the Mesa", () => {
    expect(isStaffEvent("document_status_changed", { to: "withdrawn" })).toBe(
      true,
    );
    const corrected = "document_form_corrected";
    expect(
      isStaffEvent(corrected, { madeAs: "presenter", validated: true }),
    ).toBe(true);
    expect(isStaffEvent(corrected, { madeAs: "secretaria" })).toBe(true);
    expect(isStaffEvent(corrected, { madeAs: "mesa" })).toBe(true);
    expect(isStaffEvent(corrected, { madeAs: "authorized" })).toBe(false);
    expect(isStaffEvent(corrected, { madeAs: "presenter" })).toBe(false);
    expect(isStaffEvent("passage_conciliated", { madeAs: "mesa" })).toBe(true);
    expect(isStaffEvent("passage_conciliated", { madeAs: "presenter" })).toBe(
      false,
    );
    expect(
      isStaffEvent("passage_conciliation_proposed", { madeAs: "secretaria" }),
    ).toBe(false);
  });
});

describe("recordedOffice", () => {
  const as = (role: string | null) => ({ user: { role: { name: role } } });

  it("keeps the acting account's office with a staff event", () => {
    expect(
      recordedOffice(as(SYSTEM_ROLES.SECRETARIA), "amendment_inadmissible", {}),
    ).toBe("secretaria");
    expect(
      recordedOffice(as(SYSTEM_ROLES.MODERADOR), "amendment_withdrawn", {
        by: "moderator",
      }),
    ).toBe("mesa");
  });

  it("keeps none for a member's act, another role or no actor", () => {
    expect(
      recordedOffice(as(SYSTEM_ROLES.SECRETARIA), "amendment_submitted", {}),
    ).toBeNull();
    expect(
      recordedOffice(as(SYSTEM_ROLES.SECRETARIA), "amendment_withdrawn", {
        by: "author",
      }),
    ).toBeNull();
    expect(
      recordedOffice(as(SYSTEM_ROLES.CEA), "amendment_inadmissible", {}),
    ).toBeNull();
    expect(recordedOffice(null, "amendment_inadmissible", {})).toBeNull();
    // A partial actor, as some callers and tests pass.
    expect(recordedOffice({}, "amendment_inadmissible", {})).toBeNull();
  });
});

describe("eventActorOffice", () => {
  it("reads the office recorded with the event first", () => {
    expect(
      eventActorOffice(
        "amendment_validated",
        { as: "presidencia" },
        SYSTEM_ROLES.SECRETARIA,
      ),
    ).toBe("presidencia");
  });

  it("falls back to the account's current role for an older event", () => {
    expect(
      eventActorOffice("amendment_inadmissible", {}, SYSTEM_ROLES.SECRETARIA),
    ).toBe("secretaria");
    expect(
      eventActorOffice("amendment_inadmissible", { as: "x" }, null),
    ).toBeNull();
  });

  it("names no office for a member's act, whatever its payload says", () => {
    expect(
      eventActorOffice(
        "amendment_submitted",
        { as: "secretaria" },
        SYSTEM_ROLES.SECRETARIA,
      ),
    ).toBeNull();
    expect(
      eventActorOffice(
        "position_changed",
        { by: "presenter" },
        SYSTEM_ROLES.SECRETARIA,
      ),
    ).toBeNull();
  });
});
