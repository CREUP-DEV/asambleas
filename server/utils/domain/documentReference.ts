/**
 * Official references of documents ("RES 004/2026"): pure rules, so the
 * numbering is tested without a database. `assignReference` (documents.ts)
 * reads the references and takes the lock; these decide.
 */

/** "RES 004/2026" → "2026"; null when it does not end in a year. */
export function referenceYear(reference: string): string | null {
  return /\/(\d{4})$/.exec(reference)?.[1] ?? null;
}

/**
 * The next reference for `prefix` and `year`: one above the highest number
 * among `references` with that prefix and year, live or retired (a deleted
 * document's, or the one a document carried before its kind changed), so a
 * number once given is never given again (DAT-4). Three digits at least.
 */
export function nextReference(
  prefix: string,
  year: string,
  references: Iterable<string | null | undefined>,
): string {
  const pattern = new RegExp(`^${escapeRegExp(prefix)} (\\d+)/${year}$`);
  let last = 0;
  for (const reference of references) {
    const match = reference ? pattern.exec(reference) : null;
    if (match) last = Math.max(last, Number(match[1]));
  }
  return `${prefix} ${String(last + 1).padStart(3, "0")}/${year}`;
}

/**
 * What a published document's reference becomes when its kind changes
 * (DAT-4): `keep` while the new kind has the same prefix (or the assembly is
 * closed, or the document had its final vote: what was voted or closed is
 * cited by its reference and is never renumbered), `clear` when
 * the new kind has none, `assign` (a new number with the new prefix, in the
 * year of the old reference) otherwise. A document never published keeps
 * none: publishing gives it one. A published one without a reference (its
 * kind had no prefix) gets one when the new kind has a prefix (`year` null:
 * the caller numbers it in the year it was published).
 */
export function referenceOnKindChange(input: {
  reference: string | null;
  nextPrefix: string | null;
  assemblyClosed: boolean;
  /** The document had its final vote. */
  voted?: boolean;
  /** The document was published (a draft gets its reference on publishing). */
  published?: boolean;
}):
  | { action: "keep" }
  | { action: "clear" }
  | { action: "assign"; year: string | null } {
  const {
    reference,
    nextPrefix,
    assemblyClosed,
    voted = false,
    published = reference !== null,
  } = input;
  if (assemblyClosed || voted) return { action: "keep" };
  if (reference === null) {
    return published && nextPrefix
      ? { action: "assign", year: null }
      : { action: "keep" };
  }
  if (nextPrefix && reference.startsWith(`${nextPrefix} `)) {
    return { action: "keep" };
  }
  if (!nextPrefix) return { action: "clear" };
  return { action: "assign", year: referenceYear(reference) };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
