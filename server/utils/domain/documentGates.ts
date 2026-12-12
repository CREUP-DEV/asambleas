/**
 * Pure gates on a document's row that amendments.ts, wordings.ts and the home
 * page's filters share. A leaf module (ARQ-39): it imports nothing, so
 * wordings.ts reads them without importing amendments.ts, which imports
 * wordings.ts. amendments.ts re-exports both.
 */

/** The document's final vote is recorded, or its consolidated text exists. */
export function documentVoted(document: {
  finalVoteId: string | null;
  consolidatedVersionId: string | null;
}): boolean {
  return Boolean(document.finalVoteId || document.consolidatedVersionId);
}

/**
 * Whether the document's text takes amendments at all: published,
 * structured, amendable and with a base text. Whether it is voted
 * (documentVoted) and whether the assembly is open are checked apart.
 * The home page filters with it (workFilters.acceptsAmendmentDrafts).
 */
export function documentAmendable(document: {
  status: string;
  format: string;
  amendable: boolean;
  baseVersionId: string | null;
}): boolean {
  return (
    document.status === "published" &&
    document.format === "structured" &&
    document.amendable &&
    Boolean(document.baseVersionId)
  );
}
