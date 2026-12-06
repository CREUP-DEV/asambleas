import { describe, expect, it, vi } from "vitest";

// The copy in Drive leaves a sync queued after a build ahead is scheduled
// to the change that scheduled it (askForPackagePieces answers `scheduled`):
// so every change that schedules one must also queue that sync.

vi.mock("../../db", () => ({ db: {} }));
vi.mock("../export/queue", () => ({
  getExportQueue: vi.fn(),
  PACKAGE_QUEUE_NAME: "assembly-package",
}));
vi.mock("../export/package/load", () => ({ loadPackageSource: vi.fn() }));

const { DRIVE_IGNORED_ENTITIES } = await import("./service");
const { PACKAGE_IGNORED_ENTITIES } = await import("../export/package/service");

describe("the changes the copy in Drive skips", () => {
  it("never schedule a build ahead of the package", () => {
    for (const entity of DRIVE_IGNORED_ENTITIES) {
      expect(PACKAGE_IGNORED_ENTITIES.has(entity), entity).toBe(true);
    }
  });
});
