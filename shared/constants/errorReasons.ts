/**
 * The catalog of refusals (ARQ-1): every code the server sends in
 * `data.reason` of an error, and every code of the `reasons[]` list of a
 * 422 (validateOps, and `inconsistent_counts`). The client branches only
 * on these: `errorPayload` in `app/composables/api/useApi.ts` reads them and
 * `notifyError` words them. A refusal's `message` is a diagnostic for
 * whoever reads the logs, never shown; `data.messageKey` stays for error
 * pages and the global barriers (`auth.identityChanged`,
 * `common.errors.sessionNotOpen`).
 *
 * A new code enters `ERROR_REASONS` (snake_case, with its domain as prefix)
 * and `fail` (`server/utils/core/http.ts`) refuses any other: its `data` is
 * typed with `ErrorReason`.
 */

// Stale writes -----------------------------------------------------------------

/**
 * A write refused because the row changed since the client read it
 * (`server/utils/optimisticLock.ts`): «Alguien ha modificado estos datos…».
 */
export const STALE_WRITE_REASON = "stale_write";

// Calendar rules of documents (server/utils/domain/documentRefusals.ts) --------

/** The assembly is closed: nothing in it changes any more. */
export const ASSEMBLY_CLOSED_REASON = "assembly_closed";

/**
 * A member creates or sends a document, or changes its kind, past its
 * kind's deadline (presentationDeadlinePassed, `presentationClosed`; never
 * a report); only the Secretaría may present it late.
 */
export const DOCUMENTS_DEADLINE_PASSED_REASON = "documents_deadline_passed";

// Executive members (server/utils/domain/executiveMembers.ts) ------------------

/** The 422 that refuses an executive area in a body. */
export const EXECUTIVE_MEMBER_REFUSED_REASON = "executive_member";

/**
 * The 422 for the generic id as main author or main presenter when it
 * cannot say which area: nothing was added, so it has its own wording.
 */
export const EXECUTIVE_MAIN_REFUSED_REASON = "executive_main";

/**
 * The 422 for the generic id in the body of an amendment or a
 * transactional: there every office is named by its real id, so the generic
 * id is never an author.
 */
export const EXECUTIVE_AUTHOR_REFUSED_REASON = "executive_author";

// Control sheet (server/utils/domain/controlSheet.ts) --------------------------

/**
 * The 409 of a sheet field someone else changed since it was read; `data`
 * also carries `fields` and the row as it is now (`row`).
 */
export const CONTROL_SHEET_STALE_REASON = "control_sheet_stale";

/** The 422 an addition to observations already near full gets. */
export const CONTROL_SHEET_OBSERVATIONS_TOO_LONG_REASON =
  "control_sheet_observations_too_long";

/** The 422 a «Retirado» by hand gets on an item with documents. */
export const CONTROL_SHEET_WITHDRAWN_REASON =
  "control_sheet_withdrawn_document";

/**
 * The 422 the Mesa's mark, or a «Retirado» or «Decaído» by hand, gets on an
 * item that still waits for a vote (itemsAwaitingVote): it is treated only
 * by its votes (user's decision of 2026-11-19).
 */
export const CONTROL_SHEET_AWAITING_VOTE_REASON = "control_sheet_awaiting_vote";

/**
 * The 422 the Mesa's mark gets on an amendment still to be decided: it is
 * treated when the Mesa settles it (user's decision of 2026-11-19).
 */
export const CONTROL_SHEET_UNDECIDED_REASON =
  "control_sheet_amendment_undecided";

// Votes on an agenda item (server/utils/domain/itemVotes.ts) -------------------

/** The 422 a vote on an item with voted documents gets. */
export const ITEM_HAS_VOTED_DOCUMENTS_REASON = "item_has_voted_documents";

/**
 * The same refusal, worded for someone who may not see those documents
 * (none of them is public yet), so it names none.
 */
export const ITEM_TAKES_NO_VOTE_REASON = "item_takes_no_vote";

/** The 422 for an item where members present. */
export const ITEM_IS_CONTAINER_REASON = "item_is_container";

/**
 * The 409 when another vote was recorded on the item since the form opened
 * (`ItemVoteBody.expectedLatestVoteId`, CON-8).
 */
export const ITEM_VOTE_CHANGED_REASON = "item_vote_changed";

/**
 * The 409 of a counted vote whose majority takes the members present from
 * the latest headcount, when that count is not the one the form showed
 * (`VoteInput.expectedHeadcountId`, CON-3): a count taken meanwhile would
 * change the base the Mesa saw. The console reads the headcounts again and
 * the form shows the new one; nothing is stored.
 */
export const VOTE_HEADCOUNT_CHANGED_REASON = "vote_headcount_changed";

/**
 * The 409 of a new headcount when another was saved since the form opened
 * (`HeadcountBody.expectedLatestId`, CON-8): two Mesa devices counting the
 * same moment would store it twice. The form keeps what was marked and
 * says so; saving again records it.
 */
export const HEADCOUNT_TAKEN_REASON = "headcount_taken";

/**
 * The 422 for an election by assent on an item that is not a venue point
 * (electionMethodAllowed; user's decision of 2026-12-09): only a single
 * venue is chosen so.
 */
export const ELECTION_ASSENT_REFUSED_REASON = "election_assent_refused";

// Seating (server/utils/domain/seating.ts) -------------------------------------

/** The room changed under a write; `data` carries the room as it is now. */
export const SEATING_STALE_REASON = "seating_stale";

/** A layout save that removes occupied seats, until the client confirms it. */
export const SEATING_SEATS_OCCUPIED_REASON = "seating_seats_occupied";

/** A group, a person or a whole room that is no longer there (or an AGET). */
export const SEATING_NOT_FOUND_REASON = "seating_not_found";

// Agenda (shared/utils/agendaSubmissions.ts, shared/utils/schemas/assembly.ts) -

/** The 422 a member gets for a kind the item refuses. */
export const SUBMISSION_KIND_REFUSED_REASON = "submission_kind";

/** The 422 for putting a document in the automatic sub-item of another one. */
export const AUTO_ITEM_REFUSED_REASON = "auto_item";

/**
 * The 409 a delete of an agenda item gets while a document under it has
 * amendments. `data` also carries `documents` (how many documents have any)
 * and `amendments` (how many rows in all).
 */
export const AGENDA_DELETE_AMENDMENTS_REASON = "agenda_item_amendments";

/**
 * The 409 a delete of an agenda item gets during the session while the
 * item, a sub-item or one of their documents is being projected, or one of
 * them has speaking turns still open.
 */
export const AGENDA_DELETE_LIVE_REASON = "agenda_item_live";

/**
 * The 409 a delete of an agenda item gets while the control sheet noted
 * something about it or a sub-item (a listing, a result by hand, a treated
 * mark or observations): the record of the session is never deleted along
 * with the agenda.
 */
export const AGENDA_DELETE_SHEET_REASON = "agenda_item_sheet";

/**
 * The 409 a delete of an agenda item gets while it holds the acta de
 * acuerdos with its final vote: the ratified acta never goes with the
 * agenda, as a single document with a final vote is never deleted either,
 * so a closed assembly always keeps it (art. 29.2 RFAG, user's decision of
 * 2026-12-09).
 */
export const AGENDA_DELETE_AGREEMENTS_REASON = "agenda_item_agreements";

/**
 * The 409 a change of the assembly's type gets in session or once it is
 * closed: whether closing needs the acta de acuerdos voted depends on the
 * type (art. 29.2 RFAG), so it is frozen from the session on (user's
 * decision of 2026-12-09).
 */
export const ASSEMBLY_TYPE_LOCKED_REASON = "assembly_type_locked";

/**
 * The 409 a change to the root items gets once the agenda is final and the
 * request does not say `confirmFinal: true`. The client asks and sends the
 * request again with it.
 */
export const AGENDA_FINAL_CONFLICT_REASON = "agenda_final";

/**
 * The 409 of copying the agenda of another assembly (`POST .../agenda/copy`,
 * UXS-16) into one that already has items: the copy only fills an empty
 * agenda, so a second click never doubles it.
 */
export const AGENDA_NOT_EMPTY_REASON = "agenda_not_empty";

/**
 * The 422 of copying the agenda of an assembly that has nothing to copy: no
 * item written by hand (automatic sub-items and items that carry a
 * document's title are never copied).
 */
export const AGENDA_COPY_SOURCE_EMPTY_REASON = "agenda_copy_source_empty";

// Documents ----------------------------------------------------------------------

/** The 422 of a PDF for a type that takes amendments (documentFormat.ts). */
export const FILE_FORMAT_REFUSED_REASON = "file_kind";

/**
 * A DOCX with no text the import reads (blank, or text only in images,
 * headers or shapes). It shares its 422 with «too extensive», so the client
 * tells the member that splitting the file cannot help.
 */
export const DOCX_EMPTY_REASON = "docx_empty";

// Approved text: corrections of form and conciliations (formCorrections.ts) ---

/**
 * A proposed correction whose text another correction changed since it was
 * proposed: it is corrected directly with what it proposed.
 */
export const FORM_CORRECTION_STALE_REASON = "form_correction_stale";

/** A correction of form while a passage is pending conciliation. */
export const FORM_CORRECTION_PENDING_CONCILIATION_REASON =
  "form_correction_pending_conciliation";

/** A correction of form that changes nothing. */
export const FORM_CORRECTION_NO_CHANGE_REASON = "form_correction_no_change";

/**
 * A correction of form that empties every block of the text: emptied
 * blocks are deleted (withoutEmptied), and an approved text keeps some.
 */
export const FORM_CORRECTION_EMPTY_REASON = "form_correction_empty";

/** The passage is no longer pending (or no longer the same). */
export const PASSAGE_CHANGED_REASON = "passage_changed";

/** A passage's wording that changes text outside the passage. */
export const WORDING_OUTSIDE_REASON = "wording_outside";

/** A presenter that is not a member of a kind that may present it. */
export const PRESENTER_KIND_REASON = "presenter_kind";

/** A change of presenters only the main presenter may make (403). */
export const PRESENTERS_MAIN_ONLY_REASON = "main_only";

// Signing (server/utils/domain/agreementsSigning.ts) ---------------------------

/**
 * The 422 for a signed PDF that is not the one prepared: it must start with
 * the prepared PDF's bytes, with the signature appended as a new revision
 * (`checkSignedPdf`).
 */
export const SIGNING_PREPARED_MISMATCH_REASON = "signing_prepared_mismatch";

/** The 422 for a PDF uploaded as signed that carries no digital signature. */
export const SIGNING_UNSIGNED_REASON = "signing_unsigned";

// Amendments in the room (server/utils/domain/amendments.ts) -------------------

/**
 * The 409 of a decision on an amendment the Mesa (or someone else) has
 * already decided: approved, rejected, withdrawn or lapsed meanwhile.
 */
export const AMENDMENT_DECIDED_REASON = "amendment_decided";

/** The 409 of settling an amendment the Secretaría has not validated yet. */
export const AMENDMENT_NOT_VALIDATED_REASON = "amendment_not_validated";

/**
 * The 409 of settling a late amendment whose admission the assembly has
 * not decided yet.
 */
export const AMENDMENT_ADMISSION_PENDING_REASON = "amendment_admission_pending";

/**
 * The 409 of approving or voting an amendment the Secretaría validated but
 * has not published: nothing is decided that delegates cannot read.
 */
export const AMENDMENT_NOT_PUBLISHED_REASON = "amendment_not_published";

/**
 * The 409 of a vote on several amendments (a bloc, alternatives) when one
 * of them was decided meanwhile: the whole vote is refused.
 */
export const AMENDMENTS_DECIDED_REASON = "amendments_decided";

/**
 * The 409 of a vote on several amendments when one of them is not in the
 * debate (not validated, or late and not admitted by the assembly).
 */
export const AMENDMENTS_NOT_ADMITTED_REASON = "amendments_not_admitted";

/**
 * The 409 of a vote on several amendments when the Secretaría has not
 * published one of them.
 */
export const AMENDMENTS_NOT_PUBLISHED_REASON = "amendments_not_published";

/**
 * The 409 of approving or voting a transactional the main authors of what
 * it replaces have not all accepted yet (an acceptance withdrawn while the
 * form was open).
 */
export const AMENDMENT_AWAITS_AUTHORS_REASON = "amendment_awaits_authors";

/**
 * The 409 of approving or voting a transactional one of whose grouped
 * amendments is late and still waits for the assembly's admission: the
 * Mesa decides that first.
 */
export const AMENDMENT_SOURCES_ADMISSION_REASON = "amendment_sources_admission";

/**
 * AMENDMENT_AWAITS_AUTHORS_REASON in a vote on several amendments (a bloc,
 * alternatives): the whole vote is refused.
 */
export const AMENDMENTS_AWAIT_AUTHORS_REASON = "amendments_await_authors";

/**
 * AMENDMENT_SOURCES_ADMISSION_REASON in a vote on several amendments: the
 * whole vote is refused.
 */
export const AMENDMENTS_SOURCES_ADMISSION_REASON =
  "amendments_sources_admission";

/**
 * The 403 of a co-author withdrawing an amendment: only its main author
 * (or the Mesa) withdraws it (user's decision of 2026-12-11, UXM-14).
 */
export const AMENDMENT_WITHDRAW_MAIN_AUTHOR_REASON =
  "amendment_withdraw_main_author";

/**
 * The 409 of a change to a document's amendments once its final vote is
 * recorded: its text no longer changes.
 */
export const DOCUMENT_VOTED_REASON = "document_voted";

/**
 * The 409 of a document's final vote, whatever its result, while some of
 * its amendments still matter for the text and are unpublished (validated,
 * undecided or approved) or published and undecided (user's decision of
 * 2026-12-09; finalVoteGate in `shared/utils/finalVoteGate.ts`): the
 * Secretaría publishes them, or the Mesa settles them, first. `data.blocking`
 * lists each `{ id, cause }` (FinalVoteBlockCause, no code: the page names
 * the ones it can read).
 */
export const FINAL_VOTE_AMENDMENTS_OPEN_REASON = "final_vote_amendments_open";

// Members, the session -----------------------------------------------------------

/**
 * A sync of the roster that would deactivate too many members, until it is
 * confirmed; `data` also carries `kinds` (MemberSyncBlockedData).
 */
export const LARGE_DEACTIVATION_REASON = "large_deactivation";

/** Another console controls the projection: its `messageKey` words it. */
export const PROJECTION_CONTROL_REASON = "projection_control";

/**
 * The 409 of `PUT .../live-state` that puts under debate a document the
 * Secretaría has not published (a draft, or presented and not validated;
 * UXS-8, user's decision of 2026-12-08): it is published first.
 */
export const DOCUMENT_NOT_PUBLISHED_REASON = "document_not_published";

/**
 * The 409 of `PUT .../live-state` that puts under debate a withdrawn
 * document (UXS-8): only a public one is debated, and a withdrawn one is
 * not public (isPublicDocumentStatus).
 */
export const DOCUMENT_WITHDRAWN_REASON = "document_withdrawn";

/**
 * The 409 of POST .../late-decision on a document that did not come in late,
 * or that is a report, which never needs the assembly to treat it
 * (lateNeedsAssembly; owner's decision of 2026-12-16).
 */
export const DOCUMENT_NOT_LATE_REASON = "document_not_late";

/**
 * The 409 of POST .../late-decision that asks for what is already decided
 * (another console recorded it meanwhile): only the opposite corrects it.
 */
export const DOCUMENT_LATE_DECIDED_REASON = "document_late_decided";

/**
 * The 409 of the final vote on a late document the assembly decided not to
 * treat («No tratarlo», owner's decision of 2026-12-16): a new decision to
 * treat it comes first.
 */
export const DOCUMENT_NOT_TREATED_REASON = "document_not_treated";

/**
 * The 409 of the final vote on a late document the assembly has not decided
 * to treat yet (owner's decision of 2026-12-16): «Tratarlo» comes first.
 */
export const DOCUMENT_LATE_UNDECIDED_REASON = "document_late_undecided";

/**
 * The 409 of a decision on treating a late document that is not put to a
 * final vote (a candidacy, a venue, «other»; owner's decision of
 * 2026-12-17): the decision would hold nothing back.
 */
export const DOCUMENT_LATE_NOT_VOTED_REASON = "document_late_not_voted";

/**
 * The 422 of a roll call whose ballots do not match the latest headcount (a
 * delegation that is not a voter, one that votes twice, or a choice the
 * vote does not take): the form only offers the headcount's voters, so it
 * happens only when that headcount changed meanwhile.
 */
export const ROLL_CALL_MISMATCH_REASON = "roll_call_mismatch";

/**
 * The 409 of a roll call called from another headcount than the latest
 * (`rollCallHeadcountId`): a count was taken while the roll was called. The
 * console reloads the headcounts and the form offers to call the new one
 * («Pasar lista con el nuevo»).
 */
export const ROLL_CALL_HEADCOUNT_CHANGED_REASON = "roll_call_headcount_changed";

/**
 * The 409 of a roll call without a headcount to call: none was taken, nobody
 * votes at the latest one, or its voters are not as many as its `present`. A
 * registered vote never stores typed counts.
 */
export const ROLL_CALL_HEADCOUNT_REQUIRED_REASON =
  "roll_call_headcount_required";

/**
 * The 422 of a roll call that leaves out a delegation of the headcount
 * (`data.members`, their ids): one that does not vote is sent as
 * `not_voting`.
 */
export const ROLL_CALL_INCOMPLETE_REASON = "roll_call_incomplete";

/**
 * The 422 of a final vote under a majority lower than the document's with no
 * note saying why.
 */
export const FINAL_VOTE_MAJORITY_LOWERED_REASON = "final_vote_majority_lowered";

/**
 * The 409 of a vote that ends in a tie the request did not say how to
 * settle (the tie rule «repeat», or alternatives with no winner): nothing
 * is stored. `data.undecided` says "tie" or "short" for alternatives. The
 * vote dialogs word it (`isVoteTie`), the key covers a dialog that does not.
 */
export const VOTE_TIE_REASON = "vote_tie";

/**
 * The 409 of an assembly created or renumbered to a type and number
 * another assembly has (`assemblies_type_number_unique`).
 */
export const ASSEMBLY_NUMBER_TAKEN_REASON = "assembly_number_taken";

/**
 * The 409 of finishing an in-person assembly (`PUT .../status` to `closed`
 * from `in_session`) while its acta de acuerdos does not exist or has no
 * final vote (RFAG art. 29.2, user's decision of 2026-12-09;
 * `agreementsRecordCloseBlock` in `shared/utils/sessionGate.ts`).
 * `data.state` says which: `missing` or `unvoted`
 * (AssemblyCloseRefusedData). Admins too: there is no override.
 */
export const ASSEMBLY_CLOSE_AGREEMENTS_UNVOTED_REASON =
  "assembly_close_agreements_unvoted";

/** The 409 of a member created or renamed to another's acronym. */
export const MEMBER_ACRONYM_TAKEN_REASON = "member_acronym_taken";

// Copy in Drive (server/utils/drive/service.ts) --------------------------------

/** The copy in Drive is not configured on this server (no credentials). */
export const DRIVE_UNCONFIGURED_REASON = "drive_unconfigured";

/** The folder given is not one the platform's account can see in the drive. */
export const DRIVE_FOLDER_NOT_FOUND_REASON = "drive_folder_not_found";

/** The folder given is outside the configured shared drive. */
export const DRIVE_FOLDER_OUTSIDE_REASON = "drive_folder_outside";

/** Google refused or did not answer; `data.code` says which (DriveErrorCode). */
export const DRIVE_UNAVAILABLE_REASON = "drive_unavailable";

/**
 * The drive's top has no folder for the assembly's type («01. AGO»…), or
 * more than one: the platform makes no type folder of its own.
 */
export const DRIVE_TYPE_FOLDER_MISSING_REASON = "drive_type_folder_missing";

/**
 * Two folders in the type's folder are this assembly's (same number and
 * type): `data.names` lists them; a person pastes the link of the right one.
 */
export const DRIVE_FOLDER_AMBIGUOUS_REASON = "drive_folder_ambiguous";

/**
 * «Crear la carpeta» was asked for a moment ago and Google has not shown
 * the folder yet (or another request is making it): try again in a few
 * minutes, when it is used if it is there.
 */
export const DRIVE_FOLDER_PENDING_REASON = "drive_folder_pending";

/** The name for a new folder does not start with a day (YYYYMMDD), the assembly's number and its type. */
export const DRIVE_FOLDER_NAME_INVALID_REASON = "drive_folder_name_invalid";

/**
 * The 422 for a folder pasted for binding that is not an assembly's own:
 * the drive's root, a folder at its top, one carrying the copy's marks, a
 * «01»/«02»/«Retirados» by name or one the database knows inside a bound
 * assembly's tree (an adopted item folder included), or another
 * assembly's by name; `data.kind` says which (`assemblyFolderRefusal`,
 * `assertFolderFree`).
 */
export const DRIVE_FOLDER_NOT_ASSEMBLY_REASON = "drive_folder_not_assembly";

/**
 * The 409 for a folder another assembly is bound to; `data.holder` (its
 * `number` and `type`, while it exists) lets the sentence name it.
 */
export const DRIVE_FOLDER_BOUND_REASON = "drive_folder_bound";

/**
 * The 409 for deleting a bound draft whose copy in Drive has not retired
 * its documents yet (`driveRetractionPending`): the request asks for a sync
 * now; try again in a few minutes, or stop the copy («Dejar de copiar»).
 */
export const DRIVE_COPY_PENDING_REASON = "drive_copy_pending";

/**
 * Every code of `data.reason`, and the i18n key `notifyError` words it with.
 * `null`: the form that causes it words it itself, importing the code (a
 * test in `useApi.test.ts` checks that some file of `app/` does, ERR-1), or
 * its `messageKey` does, and `notifyError` falls back to the status. Giving one a
 * key is a wording decision: a 409 with a key no longer reads the neutral
 * `common.errors.conflictState`.
 */
export const ERROR_REASONS = {
  [STALE_WRITE_REASON]: "common.errors.conflict",
  [ASSEMBLY_CLOSED_REASON]: "common.errors.assemblyClosed",
  [DOCUMENTS_DEADLINE_PASSED_REASON]: "common.errors.documentsDeadlinePassed",
  [EXECUTIVE_MEMBER_REFUSED_REASON]: "common.errors.executiveMember",
  [EXECUTIVE_MAIN_REFUSED_REASON]: "common.errors.executiveMain",
  [EXECUTIVE_AUTHOR_REFUSED_REASON]: "common.errors.executiveAuthor",
  [CONTROL_SHEET_STALE_REASON]: "common.errors.controlSheetStale",
  [CONTROL_SHEET_OBSERVATIONS_TOO_LONG_REASON]:
    "common.errors.controlSheetObservationsTooLong",
  [CONTROL_SHEET_WITHDRAWN_REASON]: "common.errors.controlSheetWithdrawn",
  [CONTROL_SHEET_AWAITING_VOTE_REASON]:
    "common.errors.controlSheetAwaitingVote",
  [CONTROL_SHEET_UNDECIDED_REASON]: "common.errors.controlSheetUndecided",
  [ITEM_HAS_VOTED_DOCUMENTS_REASON]: "common.errors.itemHasVotedDocuments",
  [ITEM_TAKES_NO_VOTE_REASON]: "common.errors.itemTakesNoVote",
  [ITEM_IS_CONTAINER_REASON]: "common.errors.itemIsContainer",
  [ITEM_VOTE_CHANGED_REASON]: "common.errors.itemVoteChanged",
  [VOTE_HEADCOUNT_CHANGED_REASON]: "common.errors.voteHeadcountChanged",
  [HEADCOUNT_TAKEN_REASON]: "common.errors.headcountTaken",
  [ELECTION_ASSENT_REFUSED_REASON]: "common.errors.electionAssentRefused",
  [SEATING_STALE_REASON]: "common.errors.seatingStale",
  [SEATING_SEATS_OCCUPIED_REASON]: "common.errors.seatingSeatsOccupied",
  [SEATING_NOT_FOUND_REASON]: "common.errors.seatingNotFound",
  [SUBMISSION_KIND_REFUSED_REASON]: null,
  [AUTO_ITEM_REFUSED_REASON]: "common.errors.autoItem",
  [AGENDA_DELETE_AMENDMENTS_REASON]: null,
  [AGENDA_DELETE_LIVE_REASON]: null,
  [AGENDA_DELETE_SHEET_REASON]: null,
  [AGENDA_DELETE_AGREEMENTS_REASON]: "common.errors.agendaDeleteAgreements",
  [ASSEMBLY_TYPE_LOCKED_REASON]: "common.errors.assemblyTypeLocked",
  [AGENDA_FINAL_CONFLICT_REASON]: null,
  [AGENDA_NOT_EMPTY_REASON]: "common.errors.agendaNotEmpty",
  [AGENDA_COPY_SOURCE_EMPTY_REASON]: "common.errors.agendaCopySourceEmpty",
  [FILE_FORMAT_REFUSED_REASON]: "common.errors.fileKind",
  [DOCX_EMPTY_REASON]: null,
  [FORM_CORRECTION_STALE_REASON]: "common.errors.formCorrectionStale",
  [FORM_CORRECTION_PENDING_CONCILIATION_REASON]:
    "common.errors.formCorrectionPendingConciliation",
  [FORM_CORRECTION_NO_CHANGE_REASON]: "common.errors.formCorrectionNoChange",
  [FORM_CORRECTION_EMPTY_REASON]: "common.errors.formCorrectionEmpty",
  [PASSAGE_CHANGED_REASON]: "common.errors.passageChanged",
  [WORDING_OUTSIDE_REASON]: "common.errors.wordingOutside",
  [PRESENTER_KIND_REASON]: "common.errors.presenterKind",
  [PRESENTERS_MAIN_ONLY_REASON]: "common.errors.presentersMainOnly",
  [SIGNING_PREPARED_MISMATCH_REASON]: "common.errors.signingPreparedMismatch",
  [SIGNING_UNSIGNED_REASON]: "common.errors.signingUnsigned",
  [AMENDMENT_DECIDED_REASON]: "common.errors.amendmentDecided",
  [AMENDMENT_NOT_VALIDATED_REASON]: "common.errors.amendmentNotValidated",
  [AMENDMENT_ADMISSION_PENDING_REASON]:
    "common.errors.amendmentAdmissionPending",
  [AMENDMENT_NOT_PUBLISHED_REASON]: "common.errors.amendmentNotPublished",
  [AMENDMENTS_DECIDED_REASON]: "common.errors.amendmentsDecided",
  [AMENDMENTS_NOT_ADMITTED_REASON]: "common.errors.amendmentsNotAdmitted",
  [AMENDMENTS_NOT_PUBLISHED_REASON]: "common.errors.amendmentsNotPublished",
  [AMENDMENT_AWAITS_AUTHORS_REASON]: "common.errors.amendmentAwaitsAuthors",
  [AMENDMENT_SOURCES_ADMISSION_REASON]:
    "common.errors.amendmentSourcesAdmission",
  [AMENDMENTS_AWAIT_AUTHORS_REASON]: "common.errors.amendmentsAwaitAuthors",
  [AMENDMENTS_SOURCES_ADMISSION_REASON]:
    "common.errors.amendmentsSourcesAdmission",
  [AMENDMENT_WITHDRAW_MAIN_AUTHOR_REASON]:
    "common.errors.amendmentWithdrawMainAuthor",
  [DOCUMENT_VOTED_REASON]: "common.errors.documentVoted",
  [FINAL_VOTE_AMENDMENTS_OPEN_REASON]: "common.errors.finalVoteAmendmentsOpen",
  [LARGE_DEACTIVATION_REASON]: null,
  [PROJECTION_CONTROL_REASON]: null,
  [DOCUMENT_NOT_PUBLISHED_REASON]: "common.errors.documentNotPublished",
  [DOCUMENT_WITHDRAWN_REASON]: "common.errors.documentWithdrawn",
  [DOCUMENT_NOT_LATE_REASON]: "common.errors.documentNotLate",
  [DOCUMENT_LATE_DECIDED_REASON]: "common.errors.documentLateDecided",
  [DOCUMENT_NOT_TREATED_REASON]: "common.errors.documentNotTreated",
  [DOCUMENT_LATE_UNDECIDED_REASON]: "common.errors.documentLateUndecided",
  [DOCUMENT_LATE_NOT_VOTED_REASON]: "common.errors.documentLateNotVoted",
  [ROLL_CALL_MISMATCH_REASON]: "common.errors.rollCallMismatch",
  [ROLL_CALL_HEADCOUNT_CHANGED_REASON]:
    "session.rollCall.errors.headcountChanged",
  [ROLL_CALL_HEADCOUNT_REQUIRED_REASON]:
    "session.rollCall.errors.headcountRequired",
  [ROLL_CALL_INCOMPLETE_REASON]: "session.rollCall.errors.incomplete",
  [FINAL_VOTE_MAJORITY_LOWERED_REASON]:
    "common.errors.finalVoteMajorityLowered",
  [VOTE_TIE_REASON]: "common.errors.voteTie",
  [ASSEMBLY_NUMBER_TAKEN_REASON]: "common.errors.assemblyNumberTaken",
  [ASSEMBLY_CLOSE_AGREEMENTS_UNVOTED_REASON]:
    "common.errors.assemblyCloseAgreementsUnvoted",
  [MEMBER_ACRONYM_TAKEN_REASON]: "common.errors.memberAcronymTaken",
  // Worded by the Drive panel of the assembly's settings.
  [DRIVE_UNCONFIGURED_REASON]: null,
  [DRIVE_FOLDER_NOT_FOUND_REASON]: null,
  [DRIVE_FOLDER_OUTSIDE_REASON]: null,
  [DRIVE_UNAVAILABLE_REASON]: null,
  [DRIVE_TYPE_FOLDER_MISSING_REASON]: null,
  [DRIVE_FOLDER_AMBIGUOUS_REASON]: null,
  [DRIVE_FOLDER_NAME_INVALID_REASON]: null,
  [DRIVE_FOLDER_PENDING_REASON]: null,
  [DRIVE_FOLDER_NOT_ASSEMBLY_REASON]: null,
  [DRIVE_FOLDER_BOUND_REASON]: null,
  // Worded for the assembly's deletion, outside the Drive panel.
  [DRIVE_COPY_PENDING_REASON]: "common.errors.driveCopyPending",
} as const satisfies Record<string, string | null>;

/** A code of `data.reason`. */
export type ErrorReason = keyof typeof ERROR_REASONS;

/** Whether a value is a code of the catalog. */
export function isErrorReason(value: unknown): value is ErrorReason {
  return typeof value === "string" && Object.hasOwn(ERROR_REASONS, value);
}

/** The i18n key of a code of `data.reason`, or null when it has none. */
export function errorReasonMessageKey(reason: ErrorReason): string | null {
  return ERROR_REASONS[reason];
}

/**
 * The codes of the `reasons[]` list (`{ index, reason }`) of a 422: the
 * problems validateOps finds (shared/utils/content/ops.ts), and
 * `inconsistent_counts` for vote counts that do not add up. Each reads
 * `amendment.errors.<code>`; a single refusal of any other kind carries
 * `data.reason` instead.
 */
export const LISTED_ERROR_REASONS = [
  "empty",
  "delete_empty",
  "unknown_block",
  "duplicate_delete",
  "unknown_anchor",
  "duplicate_anchor",
  "insert_empty",
  "duplicate_block_id",
  "out_of_range",
  "anchor_mismatch",
  "noop",
  "replace_in_deleted_block",
  "overlapping_ops",
  "inconsistent_counts",
  "format_shape",
  "format_image",
  "duplicate_format",
  "marks_out_of_range",
  "ops_too_large",
] as const;

/** A code of the `reasons[]` list. */
export type ListedErrorReason = (typeof LISTED_ERROR_REASONS)[number];

/** Whether a value is a code of the `reasons[]` list. */
export function isListedErrorReason(
  value: unknown,
): value is ListedErrorReason {
  return (
    typeof value === "string" &&
    (LISTED_ERROR_REASONS as readonly string[]).includes(value)
  );
}

/** The i18n key of a code of the `reasons[]` list. */
export function listedErrorReasonMessageKey(reason: ListedErrorReason): string {
  return `amendment.errors.${reason}`;
}

/**
 * The two lists never share a code: a client that reads `reason` and
 * `reasons[]` with one switch would mistake one for the other.
 */
type SharedCodes = Extract<ErrorReason, ListedErrorReason>;
const noSharedCodes: [SharedCodes] extends [never] ? true : never = true;
void noSharedCodes;
