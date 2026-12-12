import type { AmendmentStatus } from "../constants/domain";
import type { AdmissionBody } from "../types/api";

/**
 * State rules of amendments that the server enforces and the client mirrors
 * (MAN-4): one copy here, imported by server/utils/domain/amendments.ts and
 * by the session console's model (app/composables/session/sessionModel.ts).
 * Pure: no database, no actor beyond what the caller passes.
 */

/**
 * Statuses a decided amendment can be reopened from (the outcome endpoint,
 * `action: "reopen"`). Not `inadmissible` (the assembly readmits those
 * through the admission endpoint) nor `transacted` (its transactional
 * replaced it).
 */
export const AMENDMENT_REOPENABLE_STATUSES: AmendmentStatus[] = [
  "approved",
  "rejected",
  "withdrawn",
  "lapsed",
];

/**
 * Whether an amendment may take the requested admission decision: admitting
 * needs one that is still pending (submitted and not yet admitted) or
 * inadmissible; declaring it inadmissible needs one still submitted. Keyed on
 * the decision requested, not on the outcome of its vote, so a failed vote to
 * admit cannot overturn an admission that committed in the meantime.
 */
export function admissionEligible(
  row: { status: string; admission: string | null },
  decision: AdmissionBody["decision"],
): boolean {
  return decision === "admitted"
    ? (row.status === "submitted" && row.admission !== "admitted") ||
        row.status === "inadmissible"
    : row.status === "submitted";
}

/**
 * Whether the actor may propose a transactional: the Mesa always; a member,
 * when it is a party (`isParty`: it presents the document, or it is an
 * author of an original amendment the transactional combines, through any
 * transactional it combines); any member account that presents amendments
 * (amendment:create) only when the assembly opens it to anyone
 * (`transactionalProposers: "anyone"`; user's decision of 2026-11-20, the
 * default being only the parties). docs/design.md, "Transactionals".
 */
export function canProposeTransactional(input: {
  moderate: boolean;
  canCreate: boolean;
  actorMemberId: string | null;
  isParty: boolean;
  anyone: boolean;
}): boolean {
  if (input.moderate) return true;
  if (!input.actorMemberId) return false;
  if (input.isParty) return true;
  return input.anyone && input.canCreate;
}
