import { describe, expect, it } from "vitest";
import type {
  AmendmentDto,
  DocumentAmendmentsDto,
  DocumentDto,
  VersionDto,
} from "~~/shared/types/api";
import {
  keepUnchangedAmendments,
  keepUnchangedVersion,
  keepUnchangedVersions,
} from "./keepUnchanged";

function version(overrides: Partial<VersionDto> = {}): VersionDto {
  return {
    id: "v1",
    number: 1,
    kind: "base",
    blocks: [{ id: "b1", type: "paragraph", text: "Uno" }] as never,
    contentHash: "hash-1",
    replacesVersionId: null,
    note: null,
    pendingPassages: [],
    unappliedAmendments: [],
    createdAt: "2026-11-15T09:00:00.000Z",
    ...overrides,
  } as VersionDto;
}

describe("keepUnchangedVersion", () => {
  it("keeps the previous object when the read is the same", () => {
    const previous = version();
    expect(keepUnchangedVersion(previous, structuredClone(previous))).toBe(
      previous,
    );
  });

  it("keeps only the blocks when something else of the version moved", () => {
    const previous = version();
    const next = version({ note: "Corrección de forma" });
    const kept = keepUnchangedVersion(previous, next);
    expect(kept).not.toBe(previous);
    expect(kept?.note).toBe("Corrección de forma");
    expect(kept?.blocks).toBe(previous.blocks);
  });

  it("takes the new read for another version or other content", () => {
    const previous = version();
    const other = version({ id: "v2" });
    expect(keepUnchangedVersion(previous, other)).toBe(other);
    const edited = version({ contentHash: "hash-2" });
    expect(keepUnchangedVersion(previous, edited)).toBe(edited);
    expect(keepUnchangedVersion(previous, null)).toBeNull();
    expect(keepUnchangedVersion(null, other)).toBe(other);
  });
});

describe("keepUnchangedVersions", () => {
  it("keeps the base and consolidated texts, never the working one", () => {
    const previous = {
      id: "d1",
      workingVersion: version({ id: "w", kind: "draft" }),
      baseVersion: version(),
      consolidatedVersion: null,
      updatedAt: "2026-11-15T09:00:00.000Z",
    } as unknown as DocumentDto;
    const next = structuredClone(previous);
    next.updatedAt = "2026-11-15T09:01:00.000Z";
    const kept = keepUnchangedVersions(previous, next);
    expect(kept).not.toBe(next);
    expect(kept.updatedAt).toBe(next.updatedAt);
    expect(kept.baseVersion).toBe(previous.baseVersion);
    expect(kept.workingVersion).toBe(next.workingVersion);
    const otherDocument = { ...next, id: "d2" };
    expect(keepUnchangedVersions(previous, otherDocument)).toBe(otherDocument);
  });
});

function amendment(id: string, overrides: object = {}): AmendmentDto {
  return {
    id,
    number: 1,
    ops: [{ op: "replace", blockId: "b1" }],
    can: { edit: false },
    ...overrides,
  } as unknown as AmendmentDto;
}

describe("keepUnchangedAmendments", () => {
  const previous: DocumentAmendmentsDto = {
    amendments: [amendment("a"), amendment("b")],
    relations: [],
    wordings: [],
    baseVersionId: "v1",
  };

  it("keeps each amendment that came back equal, and only those", () => {
    const next = structuredClone(previous);
    next.amendments[1] = amendment("b", { can: { edit: true } });
    const kept = keepUnchangedAmendments(previous, next);
    expect(kept.amendments[0]).toBe(previous.amendments[0]);
    expect(kept.amendments[1]).toBe(next.amendments[1]);
    expect(kept.relations).toBe(previous.relations);
  });

  it("takes the new list for another base text, or with nothing equal", () => {
    const other = { ...structuredClone(previous), baseVersionId: "v2" };
    expect(keepUnchangedAmendments(previous, other)).toBe(other);
    const changed: DocumentAmendmentsDto = {
      amendments: [amendment("c")],
      relations: [{ fromId: "c", toId: "a" } as never],
      wordings: [{ id: "w" } as never],
      baseVersionId: "v1",
    };
    expect(keepUnchangedAmendments(previous, changed)).toBe(changed);
    expect(keepUnchangedAmendments(previous, null)).toBeNull();
  });
});
