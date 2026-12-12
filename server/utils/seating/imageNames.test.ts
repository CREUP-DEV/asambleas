import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SEATING_IMAGE_NAMES_TTL_MS,
  forgetOnSeatingMessage,
  forgetSeatingImageNames,
  seatingImageNames,
  servedImageNames,
  type SeatingImageNames,
} from "./imageNames";

const GROUP = "grp1b2c3d4e5f6g7h8i9j0k1";
const PERSON = "per1b2c3d4e5f6g7h8i9j0k1";
const LOGO = `logo-${GROUP}-aa11.webp`;
const PHOTO = `photo-${PERSON}-bb22.webp`;
const ASSEMBLY = "asm1b2c3d4e5f6g7h8i9j0k1";

afterEach(() => forgetSeatingImageNames());

describe("servedImageNames", () => {
  it("names a file only of its row's current version", () => {
    const names = servedImageNames(
      [
        { kind: "logo", id: GROUP, version: "aa11", file: LOGO },
        { kind: "photo", id: PERSON, version: "bb22", file: PHOTO },
        // A new version on its way: the older file is not served.
        {
          kind: "photo",
          id: "per2b2c3d4e5f6g7h8i9j0k1",
          version: "cc33",
          file: "photo-per2b2c3d4e5f6g7h8i9j0k1-bb22.webp",
        },
        // Another row's file, or the other kind's, never.
        {
          kind: "logo",
          id: "grp2b2c3d4e5f6g7h8i9j0k1",
          version: "aa11",
          file: LOGO,
        },
        { kind: "logo", id: PERSON, version: "bb22", file: PHOTO },
        { kind: "logo", id: GROUP, version: null, file: LOGO },
        { kind: "photo", id: PERSON, version: "bb22", file: null },
      ],
      false,
    );
    expect([...names].sort()).toEqual([LOGO, PHOTO]);
  });

  it("names no photo once the retention stamped the plan", () => {
    const names = servedImageNames(
      [
        { kind: "logo", id: GROUP, version: "aa11", file: LOGO },
        { kind: "photo", id: PERSON, version: "bb22", file: PHOTO },
      ],
      true,
    );
    expect([...names]).toEqual([LOGO]);
  });
});

describe("seatingImageNames", () => {
  const room: SeatingImageNames = { planId: "plan", names: new Set([LOGO]) };

  it("loads a room once for every request while fresh", async () => {
    const load = vi.fn(async () => room);
    const now = 1_000_000;
    const all = await Promise.all([
      seatingImageNames(ASSEMBLY, load, now),
      seatingImageNames(ASSEMBLY, load, now + 10),
      seatingImageNames(ASSEMBLY, load, now + SEATING_IMAGE_NAMES_TTL_MS - 1),
    ]);
    expect(all).toEqual([room, room, room]);
    expect(load).toHaveBeenCalledTimes(1);
    await seatingImageNames(ASSEMBLY, load, now + SEATING_IMAGE_NAMES_TTL_MS);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("forgets a room on its live events, and keeps no failed load", async () => {
    const load = vi.fn(async () => room);
    await seatingImageNames(ASSEMBLY, load, 0);
    forgetOnSeatingMessage({
      assemblyId: "other",
      entityType: "seating",
      entityId: "x",
      type: "seating_synced",
    });
    forgetOnSeatingMessage({
      assemblyId: ASSEMBLY,
      entityType: "document",
      entityId: "x",
      type: "document_updated",
    });
    await seatingImageNames(ASSEMBLY, load, 1);
    expect(load).toHaveBeenCalledTimes(1);
    forgetOnSeatingMessage({
      assemblyId: ASSEMBLY,
      entityType: "seating",
      entityId: "x",
      type: "seating_images_ready",
    });
    await seatingImageNames(ASSEMBLY, load, 2);
    expect(load).toHaveBeenCalledTimes(2);

    forgetSeatingImageNames();
    const failing = vi.fn(async (): Promise<SeatingImageNames | null> => {
      throw new Error("down");
    });
    expect(await seatingImageNames(ASSEMBLY, failing, 3)).toBeNull();
    await Promise.resolve();
    expect(await seatingImageNames(ASSEMBLY, load, 4)).toBe(room);
  });
});
