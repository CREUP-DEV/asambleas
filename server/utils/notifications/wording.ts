import type { EmailTranslate } from "./locale";

/**
 * Pure wording of some notices (compose.ts), apart so it is unit-tested
 * without the database. In the account's language, through `t`.
 */

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The lead and the note of the email saying an amendment was not admitted
 * (`amendment` is its code and the document's title). The Secretaría may
 * declare it so while reviewing it, instead of sending it back for a
 * correction (user's decision of 2026-11-19: amendment_inadmissible with
 * `onReview`): the email says it cannot be corrected and gives the
 * Secretaría's note. The Mesa's decision gives its note too, when it left
 * one. Null note when there is none.
 */
export function inadmissibleWording(
  payload: Record<string, unknown>,
  amendment: { code: string; title: string },
  t: EmailTranslate,
): { lead: string; note: { label: string; text: string } | null } {
  const onReview = payload.onReview === true;
  const reason = text(payload.note);
  return {
    lead: t(
      onReview
        ? "email.notices.presenterDecided.inadmissibleOnReview"
        : "email.notices.presenterDecided.inadmissible",
      amendment,
    ),
    note: reason
      ? {
          label: t(
            onReview ? "email.details.secretariaNote" : "email.details.note",
          ),
          text: reason,
        }
      : null,
  };
}
