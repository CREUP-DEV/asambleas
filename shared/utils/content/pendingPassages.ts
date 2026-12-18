import type { AmendmentOp, ConsolidationConflict } from "../../types/content";
import { passageFragment, type ApprovedConsolidation } from "./passages";

/**
 * Passages approved pending conciliation (user's decisions of 2026-11-21).
 * The final vote may approve a document while approved amendments still
 * collide in a passage the Mesa has not worded: the consolidated version is
 * stored with the automatic proposal there (the last approved wins over the
 * same text, touching changes both apply) and lists those passages as
 * pending (`document_versions.pending_passages`). Each conciliation after
 * the vote words one of them and gives a new consolidated version without
 * it; the text is final once the list is empty.
 *
 * Unapplied amendments (user's decision of 2026-12-09). An approved
 * amendment the consolidation cannot apply (its ops no longer fit the base,
 * or a collision no wording settles) never refuses the final vote either:
 * an approval stores the text without it and lists it in
 * `document_versions.unapplied_amendments`. The text is not final while that
 * list has entries: a conciliation carries it forward, recomputed from its
 * rebuild, and a correction of form clears it only when it is marked as
 * incorporating them; an unmarked one carries it over unchanged
 * (correctionUnapplied; user's decision of 2026-12-09).
 */

/** A passage the final vote left to conciliate, as the version stores it. */
export interface PendingPassage {
  /** passageKey of the passage: what its wording is set for. */
  key: string;
  /** The approved amendments that collide there, in approval order. */
  amendmentIds: string[];
  /** The run of base blocks the passage covers. */
  blockIds: string[];
  /**
   * Its blocks in the stored text (base blocks it keeps and blocks inserted
   * after them), which every reader marks. Empty when it deletes them all.
   */
  textBlockIds: string[];
}

/** A conciliation: the wording of one pending passage, over the base. */
export interface ConciliationPassage {
  key: string;
  amendmentIds: string[];
  blockIds: string[];
  ops: AmendmentOp[];
}

/**
 * The passages of a consolidation still pending, with their blocks in its
 * text. `only` keeps those whose key it holds (a conciliation never makes a
 * passage pending that was not).
 */
export function pendingPassagesOf(
  outcome: Pick<ApprovedConsolidation, "passages" | "annotated">,
  only?: ReadonlySet<string>,
): PendingPassage[] {
  return outcome.passages
    .filter(
      (passage) =>
        passage.status === "pending" && (!only || only.has(passage.key)),
    )
    .map((passage) => ({
      key: passage.key,
      amendmentIds: [...passage.amendmentIds],
      blockIds: [...passage.blockIds],
      textBlockIds: passageFragment(outcome.annotated, passage.blockIds)
        .filter((block) => block.status !== "deleted")
        .map((block) => block.id),
    }));
}

/** The pending passages of a stored version: an empty list when final. */
export function storedPendingPassages(
  value: readonly PendingPassage[] | null | undefined,
): PendingPassage[] {
  return Array.isArray(value) ? [...value] : [];
}

/** An approved amendment the stored text could not apply. */
export type UnappliedAmendment = ConsolidationConflict;

/** The unapplied amendments of a stored version: empty for none. */
export function storedUnappliedAmendments(
  value: readonly ConsolidationConflict[] | null | undefined,
): ConsolidationConflict[] {
  return Array.isArray(value) ? [...value] : [];
}

/**
 * What a correction of form does to the unapplied amendments of the version
 * it was made on (user's decision of 2026-12-09): marked «Esta corrección
 * incorpora …», it empties the list and the text becomes final; unmarked,
 * the new version keeps the list. The mark only counts while the list has
 * entries (`incorporates` false otherwise). A correction that changes
 * nothing is only accepted marked (`refused` "no_change"): it means the
 * text needs no change to incorporate them.
 */
export function correctionUnapplied(
  unapplied: readonly ConsolidationConflict[] | null | undefined,
  input: { marked: boolean; changed: boolean },
):
  | { refused: "no_change" }
  | {
      refused: null;
      incorporates: boolean;
      /** The list the new version stores: empty once incorporated. */
      after: ConsolidationConflict[];
    } {
  const list = storedUnappliedAmendments(unapplied);
  const incorporates = input.marked && list.length > 0;
  if (!input.changed && !incorporates) return { refused: "no_change" };
  return { refused: null, incorporates, after: incorporates ? [] : list };
}

/**
 * Whether a stored version still awaits its final text: passages pending
 * conciliation or approved amendments it could not apply.
 */
export function awaitsFinalText(
  version:
    | {
        pendingPassages?: readonly PendingPassage[] | null;
        unappliedAmendments?: readonly ConsolidationConflict[] | null;
      }
    | null
    | undefined,
): boolean {
  return (
    storedPendingPassages(version?.pendingPassages).length > 0 ||
    storedUnappliedAmendments(version?.unappliedAmendments).length > 0
  );
}

/**
 * The first block of each pending passage in the text, with the amendments
 * that collide there: where readers put «Pendiente de conciliar E3 y E5».
 */
export function pendingPassageStarts(
  pending: readonly PendingPassage[],
): Map<string, string[]> {
  const starts = new Map<string, string[]>();
  for (const passage of pending) {
    const first = passage.textBlockIds[0];
    if (first && !starts.has(first)) starts.set(first, passage.amendmentIds);
  }
  return starts;
}

/**
 * The note that opens each passage a final vote left pending conciliation,
 * by the id of its first block in the clean text: «Pendiente de conciliar
 * E3 y E5», worded by `text` from its amendments' codes. None unless the
 * final vote approved the text, and none for an unapplied amendment, which
 * has no block (only the line under the title says it). Read by the PDF
 * (pdfBuilder.ts, blocksToPdf) and the package's Word file (package/build.ts,
 * buildDocumentDocx's `notes`), which print it alike, so neither renderer
 * owns it (ARQ-33).
 */
export function pendingConciliationNotes(
  {
    finalVote,
    pendingConciliation,
  }: {
    finalVote?: { result: string } | null;
    pendingConciliation?: readonly {
      blockId: string | null;
      codes: readonly string[];
    }[];
  },
  text: (codes: readonly string[]) => string,
): Map<string, string> {
  const notes = new Map<string, string>();
  if (finalVote?.result !== "approved") return notes;
  for (const passage of pendingConciliation ?? []) {
    if (!passage.blockId || notes.has(passage.blockId)) continue;
    notes.set(passage.blockId, text(passage.codes));
  }
  return notes;
}
