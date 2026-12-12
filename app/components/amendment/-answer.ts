import type { AmendmentDto } from "~~/shared/types/api";

/**
 * The line «Mías» shows for the main presenter's answer to one of the
 * reader's own amendments (UXM-5), as an `amendment.card.answer.*` key:
 * only while it is presented and undecided, and only for a rejection or a
 * transactional, which ask the author what to do next. A rejection promises
 * the assembly's vote only once the amendment is admitted: a late one may
 * still be declared not admitted.
 */
export function ownAnswerKey(
  amendment: Pick<AmendmentDto, "status" | "admission" | "position">,
  mine: boolean,
): string | null {
  if (!mine || amendment.status !== "submitted") return null;
  const value = amendment.position?.position;
  if (value === "reject") {
    return amendment.admission === "admitted"
      ? "amendment.card.answer.rejectAdmitted"
      : "amendment.card.answer.reject";
  }
  return value === "transact" ? "amendment.card.answer.transact" : null;
}
