/**
 * The amendment API (docs/api.md, "Amendments"). Handlers stay thin: they
 * load a context with `loadAmendmentDocumentContext` or `loadAmendmentContext`, parse
 * the body and call one function of this module.
 *
 * A barrel since MAN-11 (2026-12-16): the code lives in the amendment*.ts
 * modules below, layered so that each imports only the ones before it, and
 * every importer (and every `vi.mock("./amendments")`) keeps this path.
 * Their other exports are internal to the family: import from here.
 *
 * - amendmentRules: pure helpers, messages and stored shapes;
 * - amendmentContext: loading, contexts, visibility and guards;
 * - amendmentLocks: row locks and competing transactionals;
 * - amendmentClosing: the closers (closeDependents, replaceSources...);
 * - amendmentDtos: AmendmentDto and the document's list;
 * - amendmentReads: lookups for other modules, and the history;
 * - amendmentNumbering: reference numbers and codes;
 * - amendmentPositions: the main author's position and acceptances;
 * - amendmentDrafts, amendmentSubmission (submit, withdraw),
 *   amendmentAdmission, amendmentReview (the Secretaría), amendmentVotes
 *   (alternatives, bloc), amendmentOutcomes, amendmentTransactionals
 *   (with inclusions) and amendmentRelations: one flow each.
 */

export {
  type StoredAmendmentMeta,
  type AmendmentOutcomeResult,
  type AmendmentAdmissionResult,
  AWAITS_ADMISSION_MESSAGE,
  sourcesAwaitAdmission,
  sourcesAreOpen,
  insertedBlockIds,
  reIdInsertedBlocks,
  prepareAmendmentOps,
  amendmentSortKey,
  buildAcceptanceParties,
  nextTransactionalCode,
  sourcesToReplace,
  transactionalsShareSources,
  requestedDraftAuthorIds,
  unauthorizedTransactionalAuthors,
  type CapabilityInput,
  WITHDRAW_MAIN_AUTHOR_MESSAGE,
  REPLACED_SOURCES_WITHDRAW_MESSAGE,
  withdrawNeedsMesa,
  replacesSourcesNow,
  transactedSourceIds,
  amendmentCapabilities,
  computeApprovalWarnings,
  redactAmendmentEventPayload,
  canReviseTransactional,
} from "./amendmentRules";
export {
  type LoadedAmendment,
  type SheetLoadedAmendment,
  loadedMainAuthor,
  type DocumentAmendmentContext,
  type AmendmentContext,
  buildDocumentAmendmentContext,
  loadAmendmentDocumentContext,
  loadAmendmentContext,
  canSeeLoadedAmendment,
  evaluateVoteInput,
} from "./amendmentContext";
export {
  type AmendmentDtoData,
  loadAmendmentDtoData,
  buildAmendmentDtos,
  projectAmendmentDtos,
  type PositionRecorders,
  toPositionDto,
  loadPositionRecorders,
  acceptanceRecordedBy,
  amendmentDto,
  listDocumentAmendments,
  listDocumentAmendmentsByIds,
  type AmendmentsByIdsData,
  loadAmendmentsByIds,
  projectAmendmentsByIds,
} from "./amendmentDtos";
export {
  findAmendmentsAwaitingReview,
  findValidatedPublishedAmendments,
  findTransactionalsAwaitingMember,
  membersSourcesOf,
  findAmendmentsByIds,
  findAmendmentSummariesByIds,
  findSubmittedAmendments,
  findPresentedAmendments,
  amendmentHistory,
} from "./amendmentReads";
export { setAmendmentPosition } from "./amendmentPositions";
export {
  createAmendmentDraft,
  composerAuthorsAccess,
  amendmentComposerAuthors,
  updateAmendmentDraft,
  deleteAmendmentDraft,
} from "./amendmentDrafts";
export {
  submitAmendment,
  submittedLateUnderLock,
  withdrawAmendment,
} from "./amendmentSubmission";
export {
  decideAmendmentAdmission,
  clearLateOnExtension,
} from "./amendmentAdmission";
export {
  validateAmendments,
  publishAmendments,
  undoAmendmentValidation,
  requestAmendmentCorrection,
  declareInadmissibleOnReview,
  reclassifyAmendment,
  changeAmendmentAuthors,
} from "./amendmentReview";
export {
  lockOpenSession,
  assertAlternativesUnderLock,
  touchVotedWithoutEffect,
  decideAlternatives,
  collectApprovalWarnings,
  decideBlocVote,
} from "./amendmentVotes";
export {
  applyBulkAssent,
  applyBulkLapse,
  applyAmendmentOutcome,
} from "./amendmentOutcomes";
export {
  createTransactionalAmendment,
  recordAmendmentAcceptance,
  revisionAfterAnswers,
  proposeTransactionalRevision,
  answerTransactionalRevision,
  validateTransactionalRevision,
  cancelTransactionalRevision,
} from "./amendmentTransactionals";
export {
  createAmendmentRelation,
  deleteAmendmentRelation,
} from "./amendmentRelations";
// Rules that live elsewhere, re-exported for the callers of this module:
// documentVoted and documentAmendable in the leaf ./documentGates (ARQ-39),
// admissionEligible and canProposeTransactional in shared/ (MAN-4).
export { documentAmendable, documentVoted } from "./documentGates";
export {
  admissionEligible,
  canProposeTransactional,
} from "../../../shared/utils/amendmentStateRules";
