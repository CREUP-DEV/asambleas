import { describe, expect, it } from "vitest";
import {
  DRIVE_FOLDER_AMBIGUOUS_REASON,
  DRIVE_FOLDER_BOUND_REASON,
  DRIVE_FOLDER_NAME_INVALID_REASON,
  DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_FOLDER_PENDING_REASON,
  DRIVE_TYPE_FOLDER_MISSING_REASON,
  DRIVE_UNAVAILABLE_REASON,
  STALE_WRITE_REASON,
} from "~~/shared/constants/errorReasons";
import {
  driveFailureKey,
  driveHostFromLocation,
  driveHostOptions,
  driveLineMoment,
  driveLineOnOverview,
  driveLineState,
  drivePreviewGroups,
  driveRequestErrorKey,
  driveRequestErrorParams,
} from "./-drive";

const drive = {
  configured: true,
  bound: true,
  failures: 0,
  syncedAt: "2026-12-04T10:00:00.000Z",
  lastAttemptAt: "2026-12-04T11:00:00.000Z",
  copyWritten: true,
};

describe("driveLineState", () => {
  it("says nothing without the server's Drive account", () => {
    expect(driveLineState({ ...drive, configured: false }, "convened")).toBe(
      null,
    );
  });

  it("tells unbound, failing, draft, first copy and synced, in that order", () => {
    expect(driveLineState({ ...drive, bound: false }, "convened")).toBe(
      "unbound",
    );
    expect(driveLineState({ ...drive, failures: 2 }, "draft")).toBe("failing");
    expect(
      driveLineState({ ...drive, syncedAt: null, copyWritten: false }, "draft"),
    ).toBe("draft");
    expect(driveLineState({ ...drive, syncedAt: null }, "convened")).toBe(
      "first",
    );
    expect(driveLineState(drive, "closed")).toBe("synced");
  });

  it("says a draft copied before has its copy retired, on the overview too", () => {
    expect(driveLineState(drive, "draft")).toBe("draftRetired");
    // A sync that ran and failed before ever finishing: something may be there.
    expect(driveLineState({ ...drive, syncedAt: null }, "draft")).toBe(
      "draftRetired",
    );
    // Read from copyWritten only (the same folder bound again after «Dejar
    // de copiar» has no sync on this binding yet, and the copy wrote there):
    // a draft without it has nothing to retire, whatever lastAttemptAt says.
    expect(driveLineState({ ...drive, copyWritten: false }, "draft")).toBe(
      "draft",
    );
    expect(driveLineOnOverview(drive, "draft")).toBe(true);
    expect(driveLineMoment(drive, "draftRetired")).toBe(null);
  });

  it("leaves the overview alone when no copy is coming", () => {
    expect(driveLineOnOverview({ ...drive, bound: false }, "closed")).toBe(
      false,
    );
    expect(driveLineOnOverview({ ...drive, bound: false }, "convened")).toBe(
      true,
    );
    expect(driveLineOnOverview({ ...drive, configured: false }, "draft")).toBe(
      false,
    );
    expect(driveLineOnOverview(drive, "closed")).toBe(true);
  });

  it("counts a failure from the last attempt and a copy from when it finished", () => {
    expect(driveLineMoment(drive, "failing")).toBe(drive.lastAttemptAt);
    expect(driveLineMoment(drive, "synced")).toBe(drive.syncedAt);
    expect(driveLineMoment(drive, "first")).toBe(null);
  });
});

describe("driveFailureKey", () => {
  it("words each Drive code, and anything else as a general failure", () => {
    expect(driveFailureKey("forbidden")).toBe(
      "assembly.drive.failure.forbidden",
    );
    expect(driveFailureKey("error")).toBe("assembly.drive.failure.error");
    // A piece the platform could not render: its own sentence, never the
    // general one that says the copy retries by itself.
    expect(driveFailureKey("package")).toBe("assembly.drive.failure.package");
    expect(driveFailureKey("something_new")).toBe(
      "assembly.drive.failure.error",
    );
    expect(driveFailureKey(null)).toBe("assembly.drive.failure.error");
  });
});

describe("driveRequestErrorKey", () => {
  it("words the panel's reasons and Google's code on a 502", () => {
    expect(
      driveRequestErrorKey({ reason: DRIVE_FOLDER_NOT_FOUND_REASON, data: {} }),
    ).toBe("assembly.drive.request.folderNotFound");
    expect(
      driveRequestErrorKey({
        reason: DRIVE_UNAVAILABLE_REASON,
        data: { code: "unauthorized" },
      }),
    ).toBe("assembly.drive.failure.unauthorized");
  });

  it("asks to try again later, never says a request retries by itself", () => {
    for (const code of [
      "rate_limited",
      "unavailable",
      "not_found",
      "x",
      null,
    ]) {
      expect(
        driveRequestErrorKey({
          reason: DRIVE_UNAVAILABLE_REASON,
          data: { code },
        }),
      ).toBe("assembly.drive.request.retryLater");
    }
    expect(
      driveRequestErrorKey({ reason: DRIVE_FOLDER_PENDING_REASON, data: {} }),
    ).toBe("assembly.drive.request.folderPending");
  });

  it("words a pasted folder that is not the assembly's, or another's binding", () => {
    for (const kind of ["drive_root", "top_level", "other_assembly"]) {
      expect(
        driveRequestErrorKey({
          reason: DRIVE_FOLDER_NOT_ASSEMBLY_REASON,
          data: { kind },
        }),
      ).toBe("assembly.drive.request.folderNotAssembly");
    }
    expect(
      driveRequestErrorKey({ reason: DRIVE_FOLDER_BOUND_REASON, data: {} }),
    ).toBe("assembly.drive.request.folderBound");
  });

  it("names the assembly a bound folder belongs to when the server says it", () => {
    const named = {
      reason: DRIVE_FOLDER_BOUND_REASON,
      data: { holder: { number: 79, type: "AGO" } },
    };
    expect(driveRequestErrorKey(named)).toBe(
      "assembly.drive.request.folderBoundBy",
    );
    expect(driveRequestErrorParams(named)).toEqual({ number: 79, type: "AGO" });
    // A holder half there is no holder: the general sentence, no parameters.
    const half = {
      reason: DRIVE_FOLDER_BOUND_REASON,
      data: { holder: { number: 79 } },
    };
    expect(driveRequestErrorKey(half)).toBe(
      "assembly.drive.request.folderBound",
    );
    expect(driveRequestErrorParams(half)).toEqual({});
    expect(
      driveRequestErrorParams({ reason: STALE_WRITE_REASON, data: named.data }),
    ).toEqual({});
  });

  it("words the refusals of «Crear la carpeta»", () => {
    expect(
      driveRequestErrorKey({
        reason: DRIVE_TYPE_FOLDER_MISSING_REASON,
        data: {},
      }),
    ).toBe("assembly.drive.request.typeFolderMissing");
    expect(
      driveRequestErrorKey({
        reason: DRIVE_FOLDER_AMBIGUOUS_REASON,
        data: { names: ["a", "b"] },
      }),
    ).toBe("assembly.drive.request.folderAmbiguous");
    expect(
      driveRequestErrorKey({
        reason: DRIVE_FOLDER_NAME_INVALID_REASON,
        data: {},
      }),
    ).toBe("assembly.drive.request.folderNameInvalid");
  });

  it("leaves any other refusal to notifyError", () => {
    expect(driveRequestErrorKey({ reason: STALE_WRITE_REASON, data: {} })).toBe(
      null,
    );
    expect(driveRequestErrorKey({ reason: null, data: null })).toBe(null);
  });
});

describe("drivePreviewGroups", () => {
  it("groups by kind, folders first, keeping each kind's order", () => {
    expect(
      drivePreviewGroups([
        { kind: "upload", slot: "a", name: "A.pdf" },
        { kind: "folder_create", slot: "item:1", name: "1. Punto." },
        { kind: "upload", slot: "b", name: "B.pdf" },
        {
          kind: "folder_adopt",
          slot: "item:2",
          name: "2. Otro.",
          folderName: "2 Otro",
        },
      ]),
    ).toEqual([
      { kind: "folder_create", names: ["1. Punto."] },
      { kind: "folder_adopt", names: ["2 Otro"] },
      { kind: "upload", names: ["A.pdf", "B.pdf"] },
    ]);
  });
});

const council = (
  id: string,
  university: string | null,
  universityAcronym: string | null,
  extra: { kind?: "asociado" | "sectorial"; active?: boolean } = {},
) => ({
  id,
  kind: extra.kind ?? ("asociado" as const),
  active: extra.active ?? true,
  university,
  universityAcronym,
});

describe("driveHostOptions", () => {
  it("lists the active councils' universities by name, with their own acronym", () => {
    expect(
      driveHostOptions([
        council("leon", "Universidad de León", "ULE"),
        council("alcala", "Universidad de Alcalá", "UAH"),
        council("old", "Universidad Vieja", "UV", { active: false }),
        council("sector", "Universidad Sectorial", "US", { kind: "sectorial" }),
        council("none", null, null),
        council("blank", "Universidad Nueva", "  "),
      ]),
    ).toEqual([
      { value: "alcala", label: "Universidad de Alcalá", acronym: "UAH" },
      { value: "leon", label: "Universidad de León", acronym: "ULE" },
      { value: "blank", label: "Universidad Nueva", acronym: null },
    ]);
  });
});

describe("driveHostFromLocation", () => {
  const options = driveHostOptions([
    council("leon", "Universidad de León", "ULE"),
    council("upm", "Universidad Politécnica de Madrid", "UPM"),
    council("ucm", "Universidad Complutense de Madrid", "UCM"),
    council("uv", "Universitat de València", "UV"),
    council("upv", "Universitat Politècnica de València", "UPV"),
  ]);

  it("finds the university the location names, accents and case aside", () => {
    expect(driveHostFromLocation(options, "Universidad de León (León)")).toBe(
      "leon",
    );
    expect(driveHostFromLocation(options, "universidad de leon, León")).toBe(
      "leon",
    );
  });

  it("takes the longest name when one holds another", () => {
    expect(
      driveHostFromLocation(options, "Universitat Politècnica de València"),
    ).toBe("upv");
    expect(driveHostFromLocation(options, "Universitat de València")).toBe(
      "uv",
    );
  });

  it("guesses nothing from a city alone or an empty location", () => {
    expect(driveHostFromLocation(options, "Madrid")).toBe(null);
    expect(driveHostFromLocation(options, "León")).toBe(null);
    expect(driveHostFromLocation(options, "")).toBe(null);
  });
});
