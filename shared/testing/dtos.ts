// Shared factories of API DTOs for tests (ARQ-45): one full default object
// per DTO, so a new required field is added here once and not in every suite
// that builds one. Kept out of shared/utils so that Nuxt never auto-imports
// it. A suite that needs other defaults passes them as overrides; one that
// needs a DTO of a special shape may keep its own builder.
import type { AmendmentDto, VoteDto } from "~~/shared/types/api";
import type { AmendmentOp } from "~~/shared/types/content";

/**
 * An admitted, published partial amendment of the document "doc" with the
 * given ops, no authors, no outcome and every `can` false.
 */
export function amendmentDto(
  id: string,
  ops: AmendmentOp[],
  extra: Partial<AmendmentDto> = {},
): AmendmentDto {
  return {
    id,
    documentId: "doc",
    number: null,
    code: null,
    kind: "partial",
    status: "submitted",
    admission: "admitted",
    late: false,
    ops,
    globalReplace: null,
    justification: "",
    positionKey: 0,
    changeKinds: [],
    authors: [],
    mainAuthorId: null,
    submittedAt: null,
    validatedAt: null,
    publishedAt: null,
    reviewState: "published",
    correctionNote: null,
    decidedAt: null,
    approvalMethod: null,
    outcomeNote: null,
    outcomeVote: null,
    position: null,
    sourceIds: [],
    transactionalIds: [],
    acceptances: [],
    updatedAt: "2026-11-01T10:00:00.000Z",
    can: {
      edit: false,
      submit: false,
      withdraw: false,
      accept: false,
      position: false,
      moderate: false,
      review: false,
      validate: false,
      publish: false,
      unvalidate: false,
      revise: false,
    },
    ...extra,
  };
}

/**
 * A show-of-hands vote on the document "d", approved by simple majority
 * (20 in favour, 2 against, 1 abstention), recorded and not voided.
 */
export function voteDto(over: Partial<VoteDto> = {}): VoteDto {
  return {
    id: "v",
    subjectType: "document",
    subjectId: "d",
    method: "show_of_hands",
    inFavor: 20,
    against: 2,
    abstentions: 1,
    blank: 0,
    invalid: 0,
    notCast: 0,
    present: null,
    majority: "simple",
    result: "approved",
    note: null,
    question: null,
    unanimous: false,
    options: null,
    winningOption: null,
    tieResolution: null,
    winnerOutcome: null,
    ballots: null,
    blocAmendmentIds: null,
    election: null,
    recordedAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    voidedAt: null,
    ...over,
  };
}
