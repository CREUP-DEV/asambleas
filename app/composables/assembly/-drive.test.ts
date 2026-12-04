import { describe, expect, it } from "vitest";
import {
  DRIVE_FOLDER_NOT_FOUND_REASON,
  DRIVE_UNAVAILABLE_REASON,
  STALE_WRITE_REASON,
} from "~~/shared/constants/errorReasons";
import {
  driveFailureKey,
  driveLineMoment,
  driveLineOnOverview,
  driveLineState,
  drivePreviewGroups,
  driveRequestErrorKey,
} from "./-drive";

const drive = {
  configured: true,
  bound: true,
  failures: 0,
  syncedAt: "2026-12-04T10:00:00.000Z",
  lastAttemptAt: "2026-12-04T11:00:00.000Z",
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
    expect(driveLineState(drive, "draft")).toBe("draft");
    expect(driveLineState({ ...drive, syncedAt: null }, "convened")).toBe(
      "first",
    );
    expect(driveLineState(drive, "closed")).toBe("synced");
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
        data: { code: "rate_limited" },
      }),
    ).toBe("assembly.drive.failure.rate_limited");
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
