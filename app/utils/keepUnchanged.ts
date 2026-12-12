import type {
  DocumentAmendmentsDto,
  DocumentDto,
  VersionDto,
} from "~~/shared/types/api";

/**
 * A read of the same thing that came back as it was keeps the objects the
 * screen already holds (VIS-1, VIS-2). Every GET gives new objects, and
 * whatever Vue derives from them (an amendment's diff over the whole text,
 * the consolidation, every amendment card) would be worked out again for
 * the same data. Only what is equal is kept: a value that changed is the
 * new read's, so nothing on screen goes stale.
 */

/** Same JSON, so the same data for anything that reads it. */
function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * `next` with the previous object when the version is the same: same id and
 * `contentHash` (the hash of its blocks, documents.ts `hashBlocks`), and its
 * other fields (the note, the passages pending conciliation, the
 * amendments not applied) equal. With only the blocks the same, their array
 * is the previous one; anything else is `next`'s.
 */
export function keepUnchangedVersion(
  previous: VersionDto | null | undefined,
  next: VersionDto | null,
): VersionDto | null {
  if (
    !previous ||
    !next ||
    previous === next ||
    previous.id !== next.id ||
    previous.contentHash !== next.contentHash
  ) {
    return next;
  }
  if (sameJson({ ...previous, blocks: null }, { ...next, blocks: null })) {
    return previous;
  }
  return { ...next, blocks: previous.blocks };
}

/**
 * A document read again, its base and consolidated texts kept when they did
 * not change (VIS-1): what Directo, the document page and the consolidated
 * text derive from them is not worked out again on every read. The working
 * version is always the new read's (its `contentHash` locks the next write).
 */
export function keepUnchangedVersions<T extends DocumentDto | null>(
  previous: DocumentDto | null | undefined,
  next: T,
): T {
  if (!previous || !next || previous === next || previous.id !== next.id) {
    return next;
  }
  const baseVersion = keepUnchangedVersion(
    previous.baseVersion,
    next.baseVersion,
  );
  const consolidatedVersion = keepUnchangedVersion(
    previous.consolidatedVersion,
    next.consolidatedVersion,
  );
  if (
    baseVersion === next.baseVersion &&
    consolidatedVersion === next.consolidatedVersion
  ) {
    return next;
  }
  return { ...next, baseVersion, consolidatedVersion } as T;
}

/**
 * A whole list of amendments read again, each amendment that came back
 * equal (all of it: its permissions, vote, review state and authors, never
 * a fingerprint such as `amendmentHistoryVersion`, which leaves those out)
 * kept as the previous object, and so are the relations and the wordings
 * when equal (VIS-2). The cards of the amendments that did not change get
 * the same object and are not drawn again, and their `ops` stay the same
 * array for the diffs worked out from them (VIS-1). Only for the same base
 * text: another one is a list of its own.
 */
export function keepUnchangedAmendments<T extends DocumentAmendmentsDto | null>(
  previous: DocumentAmendmentsDto | null | undefined,
  next: T,
): T {
  if (
    !previous ||
    !next ||
    previous === next ||
    previous.baseVersionId !== next.baseVersionId
  ) {
    return next;
  }
  const byId = new Map(
    previous.amendments.map((amendment) => [amendment.id, amendment]),
  );
  let kept = 0;
  const amendments = next.amendments.map((amendment) => {
    const before = byId.get(amendment.id);
    if (before && sameJson(before, amendment)) {
      kept += 1;
      return before;
    }
    return amendment;
  });
  const relations = sameJson(previous.relations, next.relations)
    ? previous.relations
    : next.relations;
  const wordings = sameJson(previous.wordings, next.wordings)
    ? previous.wordings
    : next.wordings;
  if (
    kept === 0 &&
    relations === next.relations &&
    wordings === next.wordings
  ) {
    return next;
  }
  return { ...next, amendments, relations, wordings } as T;
}
