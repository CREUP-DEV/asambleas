import type { DocumentStatus } from "../constants/domain";

/**
 * State rules of documents that the server enforces and the client reads
 * (MAN-4), as shared/utils/amendmentStateRules.ts does for amendments: one
 * copy here, imported by server/utils/domain/documents.ts. Pure: no
 * database, no actor.
 */

/** Statuses a document can be withdrawn from: it was presented. */
export const DOCUMENT_WITHDRAWABLE_STATUSES: readonly DocumentStatus[] = [
  "submitted",
  "published",
  "postponed",
];

/**
 * Why a manager's status change (PUT .../documents/[document], `status`) is
 * refused; assertStatusChange answers each with its own message.
 */
export type DocumentStatusRefusal =
  /** The final vote settled the text: annul it first. */
  | "final_vote"
  /** Only a presented document is withdrawn; a draft is deleted instead. */
  | "not_withdrawable"
  /** Only a published text is postponed. */
  | "not_published"
  /** A text that was published is published again, never restored. */
  | "republish"
  /** Only a withdrawn document is restored. */
  | "not_withdrawn"
  /** Withdrawn before it was ever presented: nothing to restore. */
  | "never_presented"
  /** No such change through PUT. */
  | "invalid";

/** What the status rules read of a document row. */
export interface DocumentStatusState {
  status: DocumentStatus;
  finalVoteId: string | null;
  publishedAt: Date | string | null;
  baseVersionId: string | null;
  submittedAt: Date | string | null;
}

/**
 * Status changes allowed through PUT (managers only), null when allowed
 * (the same status is: nothing changes):
 * - `withdrawn`: only a presented document (submitted, published or
 *   postponed). A draft is still private to its proponent and may be
 *   unfinished; an unwanted one is deleted instead.
 * - `postponed`: only a published text, since postponed documents are public.
 * - `submitted`: only to restore a withdrawn submission, back to the status
 *   it had: submitted (submittedAt is set) and never published. A text that
 *   was published is restored by publishing it again, and a draft is
 *   presented through POST .../submit, which checks its content.
 * None while a final vote decided the document.
 */
export function documentStatusChangeRefusal(
  document: DocumentStatusState,
  next: DocumentStatus,
): DocumentStatusRefusal | null {
  if (next === document.status) return null;
  if (document.finalVoteId) return "final_vote";
  if (next === "withdrawn") {
    return DOCUMENT_WITHDRAWABLE_STATUSES.includes(document.status)
      ? null
      : "not_withdrawable";
  }
  if (next === "postponed") {
    return document.publishedAt === null ? "not_published" : null;
  }
  if (next === "submitted") {
    // The text was frozen at some point (isTextFrozen).
    if (
      document.status === "published" ||
      document.baseVersionId !== null ||
      document.publishedAt !== null
    ) {
      return "republish";
    }
    if (document.status !== "withdrawn") return "not_withdrawn";
    if (document.submittedAt === null) return "never_presented";
    return null;
  }
  return "invalid";
}

/**
 * The status changes a manager may make now, each to another status than
 * the current one (DocumentCapabilities): withdraw, postpone, and restore a
 * withdrawn submission.
 */
export function documentStatusChanges(document: DocumentStatusState): {
  withdraw: boolean;
  postpone: boolean;
  restore: boolean;
} {
  const allowed = (next: DocumentStatus) =>
    next !== document.status &&
    documentStatusChangeRefusal(document, next) === null;
  return {
    withdraw: allowed("withdrawn"),
    postpone: allowed("postponed"),
    restore: allowed("submitted"),
  };
}

/**
 * A document the Secretaría expects rather than one a member chose to
 * present: it has an internal deadline (`dueAt`), or it hangs from an
 * agenda item that takes no submissions, where only a manager could have
 * created it (a CEA report, say). An automatic sub-item (`auto`) takes no
 * submissions itself but exists because a document was presented under an
 * item that does, so it never makes a document expected.
 */
export function expectedBySecretaria(
  document: { dueAt: Date | string | null },
  item: { acceptsSubmissions: boolean; auto: boolean },
): boolean {
  if (document.dueAt !== null) return true;
  return !item.acceptsSubmissions && !item.auto;
}

/**
 * Not bound by the calendar's deadline for presenting documents
 * (presentationClosed on the server): a document the Secretaría expects
 * (expectedBySecretaria), whose internal deadline governs instead, or a
 * draft sent back for a correction, which reopens the presentation. Without
 * its item (not read yet) only the document's own fields count.
 */
export function presentationDeadlineExempt(
  document: {
    dueAt: Date | string | null;
    correctionRequestedAt: Date | string | null;
  },
  item: { acceptsSubmissions: boolean; auto: boolean } | null | undefined,
): boolean {
  if (document.correctionRequestedAt !== null) return true;
  if (document.dueAt !== null) return true;
  return item ? expectedBySecretaria(document, item) : false;
}
