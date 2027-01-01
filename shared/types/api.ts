/**
 * API contract shared by Nitro handlers and the Vue client. Dates travel as
 * ISO strings. See docs/api.md for the endpoints that return each shape.
 */
import type { DriveFailureCode } from "../constants/drive";
import type { AssemblyType } from "../constants/assemblyTypes";
import type { AttendanceMark, QuorumThreshold } from "../utils/headcount";
import type { AgreementsRecord } from "../utils/agreementsRecord";
import type { FinalVoteBlockCause } from "../utils/finalVoteGate";
import type { BlockLabel } from "../utils/content/locations";
import type {
  AcceptanceDecision,
  AcceptanceRole,
  AcceptedAmendmentRule,
  AdminUsersAccessFilter,
  SpeakingTurnStatus,
  AdmissionStatus,
  AmendmentKind,
  AmendmentStatus,
  ApprovalMethod,
  AssemblySettings,
  AssemblyStatus,
  ControlSheetManualResult,
  DecisionKind,
  DecisionMethod,
  LateDocumentDecision,
  DocumentFormat,
  DocumentKind,
  DocumentStatus,
  DocumentVersionKind,
  FormCorrectionAuthor,
  FormCorrectionStatus,
  GeneratedDocumentKind,
  LiveBlocPurpose,
  OpenRevisionStatus,
  Majority,
  MemberKind,
  MemberSource,
  MilestoneKey,
  ProponentPosition,
  RelationKind,
  SeatingGroupCategory,
  SeatingGroupKind,
  SeatingGroupSource,
  SeatingManualGroupKind,
  SeatingPersonSource,
  SeatingPersonStatus,
  SeatingSyncStatus,
  VoteMethod,
  VoteResult,
  VoteSubject,
} from "../constants/domain";
import type {
  AlternativesTieResolution,
  AlternativesWinnerOutcome,
} from "../utils/alternativesVote";
import type { VoteBallot, VoteBallotInput } from "../utils/rollCall";
import type {
  ElectionInput,
  ElectionRecord,
  ElectionRule,
} from "../utils/election";
import type { SeatAssignment } from "../utils/seating/groups";
import type { SeatingLayout, SeatingTemplate } from "../utils/seating/layout";
import type { SeatingAssignmentOp } from "../utils/seating/proposal";
import type { IdentityResolution } from "../constants/identity";
import type { PermissionKey } from "../constants/permissions";
import type { ErrorReason } from "../constants/errorReasons";
import type {
  EmailDeliveryStatus,
  EmailSkipReason,
  NotificationFrequency,
  NotificationSettings,
} from "../constants/notifications";
import type {
  AccessRevokedReason,
  ActivityCategory,
  ActivityKind,
  AuditSource,
  ImpersonationEndReason,
  LiveType,
  MeActivityTab,
} from "../constants/activity";
import type {
  AmendmentOp,
  Block,
  ChangeKind,
  ConsolidationConflict,
} from "./content";
import type {
  CalendarDocument,
  CalendarRules,
  CalendarWarning,
} from "../utils/calendar";

/** A document as the calendar check reads it, with ISO dates. */
export type CalendarDocumentDto = Omit<
  CalendarDocument,
  "amendmentsOpenAt" | "amendmentsCloseAt"
> & {
  amendmentsOpenAt: string | null;
  amendmentsCloseAt: string | null;
};

export type IsoDate = string;

// Members ----------------------------------------------------------------

/**
 * A member as the account may read it. An executive area is itself only for
 * the accounts that see the areas (the CEA, the Secretaría, the Presidencia,
 * the Mesa, managers and Admins); everyone else gets GENERIC_EXECUTIVE_MEMBER
 * instead (id GENERIC_EXECUTIVE_MEMBER_ID, "CEA"), once per list. That id is
 * not a member: the body of a document may carry it only as a stand-in for
 * the areas already there (422 `executive_member` otherwise), and the body
 * of an amendment never (422 `executive_author`). docs/api.md, "Executive
 * areas".
 */
export interface MemberRef {
  id: string;
  acronym: string;
  name: string;
  kind: MemberKind;
}

export interface MemberDto extends MemberRef {
  university: string | null;
  /** The university's acronym (UGR, UVa), from the roster; asociados only. */
  universityAcronym: string | null;
  /**
   * Who holds a CEA office (name and surnames, from the Intranet); null for
   * any other member, and for everyone who may not see the offices.
   */
  holderName: string | null;
  /**
   * The stored photo of an account that acts for it (its logo, for a
   * council or a sectorial), for its avatar; only in GET /api/members, and
   * for an office only to those who see the offices (like `holderName`).
   * Null otherwise and without one.
   */
  image: string | null;
  region: string | null;
  source: MemberSource;
  active: boolean;
  syncedAt: IsoDate | null;
  /** Optimistic lock token for PUT /api/members/[id]. */
  updatedAt: IsoDate;
}

export interface MemberSyncResult {
  created: number;
  updated: number;
  deactivated: number;
  /**
   * Lists the Intranet could not give (the CEA's places, the CAS): the sync
   * left those members as they were.
   */
  skipped: MemberSyncSkippedKind[];
  /** What the Intranet listed that the sync could not store. */
  ignored: MemberSyncIgnored;
}

/** The lists a roster sync does without when the Intranet cannot give them. */
export type MemberSyncSkippedKind = Extract<MemberKind, "executive" | "other">;

export interface MemberSyncIgnored {
  /**
   * Acronyms listed twice (the first one is kept) or held by another
   * member: those accounts were not synced.
   */
  acronyms: string[];
  /** Accounts without initials, which cannot be a member. */
  withoutInitials: number;
}

/** The member kinds the Intranet roster lists (asociados, sectorials, CEA offices). */
export type RosterMemberKind = Extract<
  MemberKind,
  "asociado" | "sectorial" | "executive"
>;

/**
 * Body of POST /api/members/sync (memberSyncBodySchema). The body may be
 * absent, as it was before: that is the same as `{}`.
 */
export interface MemberSyncBody {
  /**
   * Applies a sync that would deactivate every active intranet member of a
   * kind, or more than max(3, 30%) of them, together with `confirmedKinds`.
   * Without it such a sync writes nothing but a `members.sync_blocked` audit
   * row and answers 409 with MemberSyncBlockedData. The scheduled sync never
   * sends it.
   */
  confirmDeactivation?: boolean;
  /**
   * What the account confirmed: the `kinds` of the 409 it was shown. The
   * sync applies only when every kind it would now deactivate too much of is
   * here with at least as many members (isDeactivationConfirmed); if the
   * Intranet returns less on the retry, it answers 409 again with the new
   * counts. Without it `confirmDeactivation` confirms nothing.
   */
  confirmedKinds?: MemberSyncConfirmedKind[];
}

/** One kind the account agreed to deactivate members of, and how many. */
export type MemberSyncConfirmedKind = Pick<
  MemberSyncDeactivationKind,
  "kind" | "toDeactivate"
>;

/** One member kind a refused roster sync would deactivate too much of. */
export interface MemberSyncDeactivationKind {
  kind: RosterMemberKind;
  /** Active intranet members of the kind before the sync. */
  active: number;
  /** How many of them the sync would deactivate. */
  toDeactivate: number;
}

/**
 * `data` of the 409 that POST /api/members/sync answers when the sync needs
 * `confirmDeactivation: true` (only the kinds over the limit are listed).
 * The client shows the counts and repeats the request with it.
 */
export interface MemberSyncBlockedData {
  reason: "large_deactivation";
  kinds: MemberSyncDeactivationKind[];
}

export interface MeDto {
  id: string;
  name: string;
  email: string;
  /**
   * The account's stored photo (GET /api/uploads/avatars/[file],
   * user_avatars), never the Google picture; null until one is stored, and
   * the avatar then reads `avatarText`.
   */
  image: string | null;
  role: string | null;
  permissions: PermissionKey[];
  isAdmin: boolean;
  member: MemberRef | null;
  /** What its avatar reads without a photo (AdminUserDto.avatarText). */
  avatarText: string | null;
  /**
   * Whether the account sees the CEA offices as they are
   * (canSeeExecutiveMembers). When false, every answer shows it the generic
   * "CEA" instead; the composers of amendments use it to say that the
   * offices it names will read as "CEA".
   */
  seesExecutiveMembers: boolean;
  /**
   * Set while an Admin acts as this account: every field above is then the
   * account acted as (permissions, member, isAdmin false), and this names
   * the real Admin for the banner. null otherwise. Identity comes only from
   * here: better-auth's own get-session keeps reporting the Admin.
   */
  impersonation: MeImpersonationDto | null;
}

/** MeDto.impersonation: the impersonation the current request runs under. */
export interface MeImpersonationDto {
  /** impersonations.id. */
  id: string;
  /** The real Admin acting as the account. */
  by: UserRef;
  startedAt: IsoDate;
  /** When it ends by itself (fixed, never renewed): the banner counts down and reloads. */
  expiresAt: IsoDate;
}

/**
 * GET /api/me/work: what the signed-in user has to do or is waiting for,
 * across assemblies that are not closed. Drives the home page.
 */
export interface MeWorkDto {
  /** Documents the user's member presents: drafts, expected, presented, published. */
  documents: MeWorkDocumentDto[];
  /** Amendments the user's member authored that are not decided yet. */
  amendments: MeWorkAmendmentDto[];
  /** For the Secretaría (document:manage / amendment:review): items waiting for it. */
  review: MeWorkReviewDto[];
  /** Published documents the user's member presents with amendments to answer. */
  proponent: MeWorkProponentDto[];
  /** Transactionals waiting for the user's member's answer. */
  acceptances: MeWorkAcceptanceDto[];
  /**
   * Signed documents to sign (loadWorkSigning): an acta for the
   * Secretaría Ejecutiva's accounts, any other for its main presenter's,
   * once its text is in force and until it is signed for it; closed
   * assemblies too.
   */
  signing: MeWorkSigningDto[];
}

/**
 * GET /api/me/notices («Avisos»): recent decisions others took on the
 * member's documents and amendments, and, for the Mesa (session:moderate),
 * the latest about the amendments of the assembly; and the account's mark
 * of how far it has seen them.
 */
export interface MeNoticesDto {
  /** Newest first, without repeats (dedupeNews in shared/utils/notices.ts). */
  items: MeWorkNewsDto[];
  /**
   * The account's mark (notice_seen): the items later than it are new.
   * null when it has none yet, and then every item is new.
   */
  seenAt: IsoDate | null;
  /** How many `items` are new (countNewNotices): never one the list leaves out. */
  unread: number;
  /**
   * The documents a notice may come from (presented by the member, or with
   * amendments it wrote, and the documents the member signs): inside an
   * assembly, a live event about one of them reads the notices again.
   */
  watchDocumentIds: string[];
  /**
   * The assemblies where any amendment may bring a notice: every one the
   * notices cover, for an account with the Mesa's scope (session:moderate);
   * empty otherwise. Inside one of them, an amendment event of the types the
   * Mesa is told (NOTICE_MESA_EVENT_TYPES) reads the notices again (still at
   * most every 30 s).
   */
  watchAssemblyIds: string[];
  /**
   * The documents the member presents (main or co-presenter): inside an
   * assembly, an event about any amendment to them, of the types their
   * presenters are told (NOTICE_PRESENTER_EVENT_TYPES), reads the notices
   * again. On the other documents of watchDocumentIds only the amendments
   * of watchAmendmentIds do (shared/constants/notices.ts).
   */
  watchPresentedDocumentIds: string[];
  /**
   * The amendments the member wrote and the transactionals over them: an
   * event about one of them, of the types their authors are told
   * (NOTICE_AUTHOR_EVENT_TYPES), reads the notices again.
   */
  watchAmendmentIds: string[];
}

/** PUT /api/me/notices/seen: the newest notice the panel showed. */
export interface MeNoticesSeenBody {
  at: IsoDate;
}

export interface MeWorkProponentDto {
  assembly: MeWorkAssemblyRef;
  document: { id: string; slug: string; title: string };
  /** Undecided amendments with no position from the main presenter yet. */
  positionsPending: number;
  /**
   * When the assembly starts (assemblies.startDate): the main presenter is
   * expected to answer every amendment before then. null once the assembly
   * is in session, when that moment has passed whatever the date says.
   */
  answerBy: IsoDate | null;
}

/** A signed document waiting for the user to sign it (MeWorkDto.signing). */
export interface MeWorkSigningDto {
  assembly: MeWorkAssemblyRef;
  document: { id: string; slug: string; title: string };
  /**
   * Where it is signed: its «Consolidado» once voted, else its own page;
   * the acta de acuerdos on the assembly's «Acta de acuerdos» page
   * (`agreements`, for the Secretaría Ejecutiva's accounts once approved
   * and frozen).
   */
  place: "consolidated" | "document" | "agreements";
}

/** A transactional waiting for the user's member to accept or reject it. */
export interface MeWorkAcceptanceDto {
  assembly: MeWorkAssemblyRef;
  document: { id: string; slug: string; title: string };
  transactional: { id: string; code: string | null };
  /**
   * Who proposes it: its main author, or null when the Mesa presented it on
   * nobody's behalf.
   */
  proposedBy: MemberRef | null;
  /** The user's amendments it would replace. */
  replaces: { id: string; code: string | null }[];
}

/**
 * Something decided about the user's member's work by someone else: the
 * main presenter answering an amendment to a document the member co-presents,
 * a main author answering a transactional over an amendment the member
 * co-authored, the Secretaría or the assembly settling them, for the
 * document's presenters, the amendments new to it (`asPresenter`), and,
 * for the Mesa, the latest about the assembly's amendments (`asMesa`).
 * In «Avisos» only, for whoever manages assemblies: an assembly whose copy
 * in Drive has failed for over an hour (`type` DRIVE_FAILING_NOTICE_TYPE,
 * `value` the code of its last failure, `at` when the failures began,
 * `visibleAt` an hour later), the one row with no document.
 */
export interface MeWorkNewsDto {
  id: string;
  assembly: MeWorkAssemblyRef;
  /** Null only on the Drive row (DRIVE_FAILING_NOTICE_TYPE). */
  document: { id: string; slug: string; title: string } | null;
  /**
   * `code` is null until the amendment is published (numbered then);
   * `kind` names a transactional without one.
   */
  amendment: { id: string; code: string | null; kind: AmendmentKind } | null;
  /**
   * The amendment is one the user's member authored ("tu enmienda"); on a
   * grouped row (`count`), every one of them is.
   */
  ownAmendment: boolean;
  /** The event type (position_changed, acceptance_recorded, amendment_validated...). */
  type: string;
  /**
   * Who decided: the member acting, when there is one. Null in an event
   * done as an office (`byOffice`) by a cargo the reader may not see.
   */
  by: MemberRef | null;
  /**
   * The office the actor acted as, in an event only the staff records
   * (EventDto.actorOffice, SEG-6). Absent otherwise.
   */
  byOffice?: ActorOffice | null;
  /**
   * The Admin who did it while acting as this very account (so the account
   * did not decide it). Filled only on that account's own acts.
   */
  impersonatedBy?: UserRef | null;
  /** The decision in short: the position, the acceptance decision, the status. */
  value: string | null;
  /**
   * Nobody decided it: the automatic answer to a formal amendment (accepted
   * by itself, incorporated by that acceptance, or back to unanswered once
   * it stopped being formal). `by` is null then.
   */
  automatic?: boolean;
  /**
   * It reaches the member as a presenter of the document (main or
   * co-presenter), about an amendment to it the member did not write: new
   * to the document (amendment_validated or amendment_published, whichever
   * let the member read it first), or withdrawn, lapsed or replaced by a
   * transactional. Absent otherwise.
   */
  asPresenter?: boolean;
  /**
   * A `document_status_changed` row to `withdrawn` that reaches the member
   * as an author of amendments to the document, which it does not present
   * (2026-12-12): told while the document stays withdrawn, if it had been
   * published and its agenda still lists it (not in an assembly that ended
   * before WITHDRAWN_KEEPS_NUMBER_FROM). The member may not read a withdrawn document, so the row
   * leads to the agenda, where its item says «Retirado». Absent otherwise.
   */
  amendedDocument?: boolean;
  /**
   * It reaches the account as the Mesa's (session:moderate), about an
   * amendment of the assembly: validated by the Secretaría
   * (amendment_validated, not for an account that validates amendments), a
   * transactional every party accepted (`value: "ready"`: the last party's
   * acceptance_recorded, or its amendment_submitted when its proposer was the
   * only party), an inclusion every party accepted
   * (transactional_revision_ready), a party's rejection (acceptance_recorded,
   * `value: "rejected"`) or a withdrawal by its author (amendment_withdrawn).
   * Absent otherwise.
   */
  asMesa?: boolean;
  /**
   * «Te toca responder» (UXM-8): a transactional over the member's
   * amendment waits for its answer as a party (awaitsPartyAnswer, as the
   * home page's `acceptances`), told on the latest event that asked for it
   * (amendment_submitted awaiting its parties, or amendment_reopened) and
   * only while the answer is pending; it leads where the task does, the
   * document with the transactional open. Absent otherwise.
   */
  asParty?: boolean;
  /**
   * On a `document_signature_voided` row (for the Secretaría Ejecutiva's
   * accounts: an acta lost its signed PDF and must be signed again,
   * `value` saying why: form_correction, final_vote_annulled,
   * unanimity_changed, record_regenerated (the acta de acuerdos written
   * again), signer_changed or kind_changed; signing_disabled reaches nobody
   * but the activity, also once «Se firma» is on again, and hides the
   * document's older rows): the document is the acta de acuerdos, signed
   * on its own page rather than on the consolidated text's. Absent
   * otherwise.
   */
  agreementsRecord?: boolean;
  /**
   * On a `document_signature_voided` row: the document has no consolidated
   * text (nothing votes it, a report), so it is signed on its own page, as
   * its «Firmar» task (`MeWorkSigningDto.place: "document"`). Absent
   * otherwise.
   */
  signedOnDocument?: boolean;
  /**
   * On a `document_signature_voided` row for its main presenter: the
   * document is not an acta (a budget, a report), so the notice names it
   * as a document. Absent otherwise.
   */
  signedDocument?: boolean;
  /**
   * With `asPresenter`, for the main presenter: the amendment still waits
   * for its answer, or, on a grouped row, at least one of the group does,
   * so the row leads to the review.
   */
  awaitsAnswer?: boolean;
  /**
   * Several presenters', Mesa's or own rows of one kind about the document
   * (own: validated with the same admission, or published), close in time,
   * told as one ("12 enmiendas nuevas", "15 de tus enmiendas"): how many
   * amendments, and the first ones by code in `amendments` (at most
   * three). `amendment` is null then,
   * and so are `by` and `impersonatedBy`; `id` and `at` are the newest
   * event's. Absent on a row about one amendment.
   */
  count?: number;
  amendments?: { id: string; code: string | null; kind: AmendmentKind }[];
  at: IsoDate;
  /**
   * When the row reached the reader, if later than `at`: an answer to the
   * reader's amendment recorded before the document's answers were public
   * to it, which it reads from their publication or the start of the debate
   * on (newsVisibleAt). Whether a notice is new goes by this moment
   * (isNewNotice); `at` stays the one shown and sorted by. Absent otherwise.
   */
  visibleAt?: IsoDate;
}

/**
 * An assembly named by another DTO (home work, activity, statistics): link,
 * filter and short name. `label` is the Spanish «80.ª AGO», for stable
 * sorting; screens name it from `number` and `type` in the UI language
 * (useAssemblyLabel).
 */
export interface AssemblyRef {
  id: string;
  slug: string;
  label: string;
  number: number;
  type: AssemblyType;
}

export type MeWorkAssemblyRef = AssemblyRef;

export interface MeWorkDocumentDto {
  assembly: MeWorkAssemblyRef;
  document: DocumentSummaryDto;
  /**
   * A draft of the member whose presentation is closed (past its kind's
   * deadline, not expected by the Secretaría nor sent back for a
   * correction): the deadline that passed. Only the Secretaría may present
   * it late, so it is no task. Absent otherwise, and always for a report,
   * which never closes for members.
   */
  presentationClosedAt?: IsoDate;
}

export interface MeWorkAmendmentDto {
  assembly: MeWorkAssemblyRef;
  document: { id: string; slug: string; title: string };
  amendment: {
    id: string;
    code: string | null;
    status: AmendmentStatus;
    reviewState: AmendmentReviewState | null;
    correctionNote: string | null;
    late: boolean;
    admission: AdmissionStatus;
    updatedAt: IsoDate;
    /**
     * A plain draft, not a correction nor a transactional (never presented
     * late; showsAmendmentWindow): when the amendment window of its
     * document closes (amendmentWindow), past or not; the home page says
     * it in a neutral line, never as overdue (UXM-11). Absent otherwise,
     * and when the window has no close.
     */
    amendmentsCloseAt?: IsoDate;
    /**
     * A draft (a correction too): where it acts, the label of the first
     * block it changes in its document's base text (firstChangeLabel, by
     * kind as its assembly labels blocks), as «Mías» places it. The home
     * page writes it with useBlockLabels («3. Devolución · párrafo 2»;
     * UXM-11). Absent otherwise, and when nothing places it.
     */
    where?: BlockLabel;
  };
}

export interface MeWorkReviewDto {
  assembly: MeWorkAssemblyRef;
  /** Documents presented and waiting for validation (publication). */
  documentsToValidate: number;
  /** Amendments presented and waiting for validation. */
  amendmentsToValidate: number;
  /** Amendments validated but not published yet. */
  amendmentsToPublish: number;
  /** Expected documents past their internal deadline and not presented. */
  documentsOverdue: number;
}

/**
 * GET /api/assemblies/[assembly]/review (document:manage or
 * amendment:review): the Secretaría's validation inbox.
 */
export interface ReviewQueueDto {
  /** Presented documents waiting for validation (publication). */
  documents: DocumentSummaryDto[];
  /** Amendments waiting for validation or publication, by document. */
  amendments: ReviewQueueAmendmentDto[];
  /**
   * Documents whose presenters proposed corrections of form to the
   * approved text, or conciliations of a passage the final vote left
   * pending (user's decisions of 2026-11-21), that wait for the Secretaría
   * (document:manage), with how many of both («Texto aprobado»); empty for
   * anyone else.
   */
  formCorrections: {
    document: { id: string; slug: string; title: string };
    count: number;
  }[];
}

/**
 * GET .../review/validated (amendment:review): «Publicadas» in the
 * validation inbox, the amendments validated and published that are still
 * undecided and can go back to review (`can.unvalidate`), by document in
 * agenda order, then in text order. Late ones waiting for the assembly's
 * decision are in ReviewQueueDto.amendments instead.
 */
export interface ReviewValidatedDto {
  amendments: ReviewQueueAmendmentDto[];
}

export interface ReviewQueueAmendmentDto {
  document: {
    id: string;
    slug: string;
    title: string;
    reference: string | null;
  };
  amendment: AmendmentDto;
}

// Assemblies -------------------------------------------------------------

export interface MilestoneDto {
  key: MilestoneKey;
  at: IsoDate;
  note: string | null;
}

export interface AssemblyCapabilities {
  manage: boolean;
  moderate: boolean;
  /**
   * The keys to present documents; whether the assembly still takes them
   * is `write` (and the deadlines), which the screens read beside it to say
   * why not.
   */
  createDocuments: boolean;
  /**
   * The reader may still change the assembly (assemblyWritable): false once
   * it is closed, unless the reader is an Admin (owner's decision of
   * 2026-12-16). What a closed assembly still takes (notes, signing,
   * corrections of form, the acta, the control sheet's observations,
   * Drive, reopening) does not read it.
   */
  write: boolean;
}

export interface AssemblySummaryDto {
  id: string;
  slug: string;
  /**
   * Spanish «80.ª AGO» (formatAssemblyLabel), for official text and stable
   * sorting. Screens show `number` and `type` in the UI language through
   * useAssemblyLabel («80th AGO»).
   */
  label: string;
  number: number;
  type: AssemblyType;
  status: AssemblyStatus;
  startDate: IsoDate;
  endDate: IsoDate;
  location: string;
  /**
   * Since when the agenda is final (ODD definitivo): the calendar's
   * `agenda_final` date once it has come, else null (agendaFinalSince).
   */
  agendaFinalizedAt: IsoDate | null;
  /** Documents the reader can see. */
  documentCount: number;
  /**
   * Amendments past draft the reader can see on those documents, each
   * counted by its document's own rule (DocumentSummaryDto.amendmentCount).
   */
  amendmentCount: number;
  /** Next milestone still to come, for countdowns. */
  nextMilestone: MilestoneDto | null;
  updatedAt: IsoDate;
}

/** The signed convocatoria uploaded as a PDF. */
export interface ConvocationFileDto {
  /** Served by /api/uploads/convocations/[filename]. */
  url: string;
  name: string;
  uploadedAt: IsoDate;
}

/**
 * A signed convocatoria a later one replaced, kept on disk (UXS-15):
 * GET /api/assemblies/{assembly}/convocation/versions, for managers only.
 */
export interface ConvocationVersionDto {
  /** Served by /api/uploads/convocations/[filename], to managers only. */
  url: string;
  name: string;
  /** Null when its event did not record it. */
  uploadedAt: IsoDate | null;
  replacedAt: IsoDate;
}

export interface AssemblyDto extends AssemblySummaryDto {
  convocationIntro: string | null;
  /** Null until Secretaría uploads the signed convocatoria. */
  convocationFile: ConvocationFileDto | null;
  settings: AssemblySettings;
  milestones: MilestoneDto[];
  /**
   * From checkCalendar with the type's rules and, for managers, the
   * amendable regulation and statutes documents (reform window).
   */
  calendarWarnings: CalendarWarning[];
  /** The calendar rules of the assembly's type, for the calendar editor. */
  calendarRules: CalendarRules;
  /**
   * Managers only (empty otherwise): the documents the reform window check
   * needs, so the calendar editor can repeat it while dates change.
   */
  calendarDocuments: CalendarDocumentDto[];
  /**
   * Managers only, and only in session (null otherwise): why the assembly
   * may not finish yet (`agreementsRecordCloseBlock`), so the dialog that
   * closes it says so before anyone confirms; null when it may.
   */
  closeBlock: AssemblyCloseBlockDto | null;
  can: AssemblyCapabilities;
}

/**
 * Why an in-person assembly may not finish (RFAG art. 29.2, user's decision
 * of 2026-12-09): its acta de acuerdos is `missing` or `unvoted`.
 */
export type AssemblyCloseBlockState = "missing" | "unvoted";

export interface AssemblyCloseBlockDto {
  state: AssemblyCloseBlockState;
  /** The acta's slug, for the link to its page; null while `missing`. */
  documentSlug: string | null;
}

/**
 * `data` of the 409 `assembly_close_agreements_unvoted`: the same state
 * `AssemblyDto.closeBlock` carries.
 */
export type AssemblyCloseRefusedData = {
  reason: "assembly_close_agreements_unvoted";
  state: AssemblyCloseBlockState;
};

export interface AssemblyListDto {
  items: AssemblySummaryDto[];
  page: number;
  pageSize: number;
  total: number;
}

export interface AssemblyCreateBody {
  number: number;
  type: AssemblyType;
  startDate: IsoDate;
  endDate: IsoDate;
  location: string;
  /** Fill the calendar from the type defaults. Default true. */
  applyDefaultCalendar?: boolean;
}

export interface AssemblyUpdateBody {
  number?: number;
  type?: AssemblyType;
  startDate?: IsoDate;
  endDate?: IsoDate;
  location?: string;
  convocationIntro?: string | null;
  settings?: Partial<AssemblySettings>;
  updatedAt: IsoDate;
}

export interface AssemblyStatusBody {
  status: AssemblyStatus;
  updatedAt: IsoDate;
}

/** The calendar rules of one assembly type (GET /api/calendar-rules). */
export interface CalendarRulesDto {
  type: AssemblyType;
  rules: CalendarRules;
  /** For optimistic locking; null while the type has no stored row. */
  updatedAt: IsoDate | null;
  /** False while the type has no stored row and the initial rules apply. */
  stored: boolean;
}

/** PUT /api/calendar-rules/[type]. */
export interface CalendarRulesBody {
  rules: CalendarRules;
  /** The `updatedAt` the client read; null while the type had no stored row. */
  updatedAt: IsoDate | null;
}

export interface CalendarBody {
  milestones: { key: MilestoneKey; at: IsoDate | null; note?: string | null }[];
}

// Agenda -----------------------------------------------------------------

export interface AgendaItemDto {
  id: string;
  /**
   * Its page's key in the URL (`orden-del-dia/[slug]`): the slug of its
   * title, unique in the assembly (agendaItemSlugs), or its id when the title
   * is hidden. Follows the title: renaming the item changes it. The page
   * also opens by id.
   */
  slug: string;
  parentId: string | null;
  /** Empty when `titleHidden`. */
  title: string;
  /**
   * The item carries the title of a document the viewer cannot see yet
   * (another member's draft), as its automatic sub-item or as the one it
   * was before that document moved away, and stays in the list only
   * because of what it holds: the server sends no title and clients show a
   * neutral label (`agendaWithTitles`), nor `description` nor
   * `generatedForDocumentId`. False again once the document is published,
   * or deleted after it was public; a document deleted before that leaves
   * the title withheld for all but document managers until one of them
   * renames the item.
   */
  titleHidden: boolean;
  /**
   * A plain attendee, someone who sees only the public documents, does not
   * receive this item: it is the automatic sub-item of a document that is
   * not public yet (or an item that still carries such a title) and holds
   * nothing public. The viewer gets it because it sees that document. It
   * has no number (`numberAgendaItems`) and never shifts the numbers of its
   * siblings, so everyone reads the same number for the same item; clients
   * mark it as not published. False for everyone once the document is
   * published, and always for an account that sees only what is public.
   * Also false once the document is withdrawn after it was published: it
   * keeps its number (`withdrawn`).
   */
  unlisted: boolean;
  /**
   * The item carries the title of a document withdrawn after it was
   * published (keepsAgendaNumber, DOC-6, user's decision of 2026-12-11):
   * every viewer gets it, numbered and with its title, so the items after
   * it never renumber; clients mark it «Retirado». The document itself
   * stays out of `AgendaDto.documents` for whoever does not see it, so
   * `generatedForDocumentId` may name a document the viewer cannot open.
   * Absent: no.
   */
  withdrawn?: boolean;
  description: string | null;
  order: number;
  /** Members present documents under this item (a "container" item). */
  acceptsSubmissions: boolean;
  /**
   * The document kinds members may present here while `acceptsSubmissions`
   * is on. Empty means every kind (see itemAcceptsKind).
   */
  submissionKinds: DocumentKind[];
  /**
   * «Se vota el punto»: the item itself is voted, so the control sheet
   * reads it «Pendiente» until its vote. Ignored while a document of the
   * item is voted (itemHasVotedDocuments): those votes are the item's.
   */
  voted: boolean;
  /**
   * Someone who sees only what is public does not read this item's title:
   * it does not get the item (`unlisted`), or gets it without its title (a
   * withheld title, or one carrying a document that is not public). Worked
   * out for that viewer whoever asks, so a form that fills in text the room
   * will read (an item vote's question) never fills in such a title.
   */
  publicTitleHidden: boolean;
  /**
   * An automatic sub-item: the server created it for a document presented
   * under an item that accepts submissions. It goes when that document is
   * deleted or moved away, unless it holds something else by then.
   */
  auto: boolean;
  /** The document an automatic sub-item was created for; null otherwise. */
  generatedForDocumentId: string | null;
  /**
   * A manager renamed the automatic sub-item, so its title no longer
   * follows the document's.
   */
  titleCustom: boolean;
  updatedAt: IsoDate;
}

export interface AgendaDto {
  items: AgendaItemDto[];
  documents: DocumentSummaryDto[];
}

// Read marks ---------------------------------------------------------------

/**
 * Where a published document or amendment stands for the account: never
 * marked as read, marked and changed since (another text or PDF, other
 * operations), or read as it is now. Opening one never marks it.
 */
export type ReadState = "unread" | "changed" | "read";

export interface ReadMarkDocumentDto {
  id: string;
  state: ReadState;
  /** The account's member presents it: it never counts as left to read. */
  own: boolean;
}

export interface ReadMarkAmendmentDto {
  id: string;
  documentId: string;
  state: ReadState;
  /** The account's member presents it: it never counts as left to read. */
  own: boolean;
  /** Still to be debated (presented and undecided). */
  open: boolean;
}

/**
 * GET /api/assemblies/[assembly]/read-marks: the account's read marks over
 * the published documents of the assembly and their published amendments.
 */
export interface ReadMarksDto {
  documents: ReadMarkDocumentDto[];
  amendments: ReadMarkAmendmentDto[];
}

/** PUT /api/assemblies/[assembly]/read-marks: mark as read, or not read. */
export interface ReadMarksBody {
  read: boolean;
  documentIds?: string[];
  amendmentIds?: string[];
}

/**
 * Where a private note is in a document's published text: a stretch of one
 * block, as character offsets into the block's text, with the text it
 * covered when the note was written (to find it again, or to show it once
 * the text no longer holds it).
 */
export interface DocumentNoteAnchor {
  blockId: string;
  from: number;
  to: number;
  quote: string;
}

/** A private note of the account on a published document. */
export interface DocumentNoteDto {
  id: string;
  /** Null for a note about the whole document. */
  anchor: DocumentNoteAnchor | null;
  body: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/**
 * GET /api/assemblies/[assembly]/documents/[document]/notes: the account's
 * own notes on the document, oldest first. `available` is false, with no
 * notes, while the document is not published: nothing can be read or
 * written then.
 */
export interface DocumentNotesDto {
  available: boolean;
  notes: DocumentNoteDto[];
}

/** POST .../documents/[document]/notes. */
export interface DocumentNoteCreateBody {
  anchor?: DocumentNoteAnchor | null;
  body: string;
}

/** PUT .../documents/[document]/notes/[note]: only its text changes. */
export interface DocumentNoteUpdateBody {
  body: string;
  /** The `updatedAt` the client saw (409 when it is no longer that). */
  updatedAt: IsoDate;
}

/** A private note of the account on an amendment, about all of it. */
export interface AmendmentNoteDto {
  id: string;
  body: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/**
 * GET .../amendments/[amendment]/notes: the account's own notes on the
 * amendment, oldest first. `available` is false, with no notes, for a
 * draft.
 */
export interface AmendmentNotesDto {
  available: boolean;
  notes: AmendmentNoteDto[];
}

/** POST .../amendments/[amendment]/notes. */
export interface AmendmentNoteCreateBody {
  body: string;
}

/** PUT .../amendments/[amendment]/notes/[note]: only its text changes. */
export interface AmendmentNoteUpdateBody {
  body: string;
  /** The `updatedAt` the client saw (409 when it is no longer that). */
  updatedAt: IsoDate;
}

export interface AgendaItemBody {
  parentId?: string | null;
  title: string;
  description?: string | null;
  acceptsSubmissions?: boolean;
  /**
   * The kinds members may present here; empty or left out on a create means
   * every kind. Stored empty while `acceptsSubmissions` is off.
   */
  submissionKinds?: DocumentKind[];
  /**
   * «Se vota el punto». Left out, a create stores false and an update
   * keeps what is stored.
   */
  voted?: boolean;
  /** The item's lock token: required on PUT, dropped on POST. */
  updatedAt?: IsoDate;
  /**
   * Go ahead although the agenda is final. Needed to create, move or rename
   * a root item then; without it the server answers 409 `agenda_final`.
   */
  confirmFinal?: boolean;
}

export interface AgendaReorderBody {
  items: { id: string; parentId: string | null; order: number }[];
  /** As in AgendaItemBody, when the sequence of root items changes. */
  confirmFinal?: boolean;
}

/**
 * POST .../agenda/copy (UXS-16): the items of another assembly's agenda,
 * written by hand, copied into this one while it has none.
 */
export interface AgendaCopyBody {
  /** The assembly whose agenda is copied: its id. */
  sourceAssemblyId: string;
  /** As in AgendaItemBody: the copy adds root items. */
  confirmFinal?: boolean;
}

// Documents --------------------------------------------------------------

export interface AmendmentWindowDto {
  opensAt: IsoDate | null;
  closesAt: IsoDate | null;
  open: boolean;
}

export interface DocumentSummaryDto {
  id: string;
  slug: string;
  agendaItemId: string;
  kind: DocumentKind;
  format: DocumentFormat;
  title: string;
  reference: string | null;
  status: DocumentStatus;
  /**
   * The main presenter, the document's proponent. It and the
   * co-presenters answer the amendments to the document.
   */
  proponent: MemberRef | null;
  /**
   * When the Secretaría made the main presenter's answers public; null
   * otherwise (and after it took that back).
   */
  positionsPublishedAt: IsoDate | null;
  /**
   * When the debate of the document's agenda item started in session: its
   * answers are public from then on, for good (positionsArePublic).
   */
  positionsDebateStartedAt: IsoDate | null;
  /** Members presenting it jointly with the main presenter. */
  coProponents: MemberRef[];
  amendable: boolean;
  /** What an amendment the main presenter accepts becomes. */
  acceptedAmendments: AcceptedAmendmentRule;
  voted: boolean;
  majority: Majority;
  /** Amendments past draft that the viewer can see. */
  amendmentCount: number;
  /**
   * Whether the document has any amendment at all, of any status, drafts
   * and other members' unpublished ones included: what keeps its agenda
   * item from being deleted. Only for those who delete documents or agenda
   * items (document:manage or assembly:manage); null for everyone else.
   */
  hasAmendments: boolean | null;
  window: AmendmentWindowDto;
  publishedAt: IsoDate | null;
  /** Presented to the Secretaría (null while it is a draft). */
  submittedAt: IsoDate | null;
  /** Internal deadline set by the Secretaría for expected documents. */
  dueAt: IsoDate | null;
  /**
   * Came in after its kind's deadline: sent late, or published late by the
   * Secretaría without being sent when it was not an expected document
   * (documentCameLate, UXS-5). Unless it is a report, the assembly has to
   * agree to treat it (lateNeedsAssembly).
   */
  late: boolean;
  /**
   * What the assembly decided on a late document, by the latest decision
   * recorded from the console (owner's decision of 2026-12-16;
   * shared/utils/lateDocument.ts): «Tratarlo» or «No tratarlo», null while
   * undecided. Only the summaries read it (buildDocumentSummaries), never
   * DocumentDto, which leaves it out.
   */
  lateDecision?: LateDocumentDecision | null;
  /** Text or PDF is present (a placeholder created by the Secretaría has none). */
  hasContent: boolean;
  /**
   * The Secretaría asked for a correction and the document went back to
   * draft. Only returned to its presenters and managers; null otherwise.
   */
  correctionNote: string | null;
  correctionRequestedAt: IsoDate | null;
  /** Final text approved and stored. */
  consolidated: boolean;
  /**
   * What keeps the approved text from being final: passages pending
   * conciliation (user's decisions of 2026-11-21) plus approved amendments
   * it could not apply (VersionDto.unappliedAmendments, user's decision of
   * 2026-12-09). While above 0 it reads «Aprobado · pendiente de
   * conciliar», never as the final text.
   */
  pendingConciliation: number;
  /**
   * The result of its final vote, null while it has none (or is not
   * voted). Public with the document, as DocumentDto.finalVote.
   */
  finalVoteResult: VoteResult | null;
  updatedAt: IsoDate;
}

/**
 * A passage the final vote left pending conciliation
 * (shared/utils/content/pendingPassages.ts): the approved amendments that
 * collide there, its base blocks and its blocks in the stored text.
 */
export interface PendingPassageDto {
  key: string;
  amendmentIds: string[];
  blockIds: string[];
  textBlockIds: string[];
}

export interface VersionDto {
  id: string;
  number: number;
  kind: DocumentVersionKind;
  blocks: Block[];
  contentHash: string;
  /**
   * A consolidated version corrected in form after the final vote: the one
   * it replaced (FormCorrectionDto), and the correction's reason in `note`.
   */
  replacesVersionId: string | null;
  note: string | null;
  /**
   * A consolidated version approved pending conciliation: the passages that
   * carry the automatic proposal until they are conciliated. Empty for a
   * final text and for any other version.
   */
  pendingPassages: PendingPassageDto[];
  /**
   * Approved amendments a consolidated version could not apply (user's
   * decision of 2026-12-09): stored without them until a correction of
   * form incorporates them. Empty for a final text and any other version.
   */
  unappliedAmendments: ConsolidationConflict[];
  createdAt: IsoDate;
}

/**
 * Where a printed page of a text's PDF starts (user's decisions of
 * 2026-11-21): page `page` (as the footer prints it, the cover uncounted)
 * starts at block `blockId`, or inside it when `inside` (the page breaks
 * in the middle of that block).
 */
export interface PageMapStart {
  blockId: string;
  page: number;
  inside: boolean;
}

/** The pages of one version's clean Spanish PDF (the package's). */
export interface PageMapDto {
  versionId: string;
  /** Printed pages. */
  total: number;
  /** One per printed page that holds a block, in order. */
  starts: PageMapStart[];
  /**
   * The map stops before the text's annexes (annexStart): the signed PDF
   * that stands for it puts its signing's closing before them, so their
   * pages are not known. Past that point no page is shown.
   */
  annexesUnmapped?: boolean;
}

/**
 * GET /api/assemblies/:assembly/documents/:document/pages: the pages of the
 * text as presented and of the consolidated text, each null when there is
 * none or it is not computed for the current text yet (`pending` then says
 * it is on its way; a later read has it).
 */
export interface DocumentPagesDto {
  base: PageMapDto | null;
  consolidated: PageMapDto | null;
  pending: boolean;
  /**
   * Only while `pending`: seconds until the queued job may run (its
   * `startAfter`, past the package's prebuild in a convened or sitting
   * assembly), never under 5. A hint for the next ask, not a promise.
   */
  retryAfter?: number;
}

/**
 * What the reader may do with a document. Once the assembly is closed,
 * unless the reader is an Admin (assemblyWritable, owner's decision of
 * 2026-12-16), `edit`, `publish`, `delete`, `position`, `withdraw`,
 * `postpone` and `restore` are false; `correctForm` and `conciliate` stay,
 * and so do `manage` and `moderate`, which the screens read beside
 * `AssemblyCapabilities.write` for the rest.
 */
export interface DocumentCapabilities {
  /** Edit metadata and the working draft (before publication). */
  edit: boolean;
  /**
   * Secretaría-level management at any stage: metadata (window override,
   * majority, voted) and status changes (withdraw, postpone).
   * document:manage.
   */
  manage: boolean;
  publish: boolean;
  /**
   * Delete the document for good (document:manage): any document without a
   * final vote, and once published only while it has no amendments
   * (deleteBlocker). A published one that has them is withdrawn instead.
   */
  delete: boolean;
  /** Present amendments now (window open or late submission allowed). */
  amend: boolean;
  /** Record proponent positions. */
  position: boolean;
  moderate: boolean;
  /**
   * Correct the approved text in form (user's decisions of 2026-11-21):
   * `direct` for the Secretaría and the Mesa, applied at once; `propose`
   * for its presenters, for the Secretaría to apply; null when there is no
   * approved text to correct or the reader may do neither.
   */
  correctForm: "direct" | "propose" | null;
  /**
   * Conciliate a passage the final vote left pending (user's decisions of
   * 2026-11-21): `direct` with document:correct_form, `propose` for its
   * presenters; null when nothing is pending or the reader may do neither.
   */
  conciliate: "direct" | "propose" | null;
  /**
   * The Secretaría's status changes (document:manage) that the server's rule
   * allows now (documentStatusChanges, shared/utils/documentStateRules.ts):
   * withdraw a presented document, postpone a published one, restore a
   * withdrawn submission never published. All false after a final vote.
   */
  withdraw: boolean;
  postpone: boolean;
  restore: boolean;
}

/**
 * Who made a correction of form, as the record names them: declared once in
 * shared/constants/domain.ts (FORM_CORRECTION_AUTHORS, ARQ-28).
 */
export type { FormCorrectionAuthor };

/**
 * A correction of form to the approved text (GET .../form-corrections):
 * the text it was made on (`before`) and the corrected one (`blocks`), its
 * reason and what came of it. Applied ones are public as the text is;
 * the others only reach the Secretaría, the Mesa and the presenters.
 */
export interface FormCorrectionDto {
  id: string;
  status: FormCorrectionStatus;
  madeAs: FormCorrectionAuthor;
  reason: string;
  fromVersionId: string;
  before: Block[];
  blocks: Block[];
  /**
   * Made on the text in force: false for a pending one another correction
   * overtook, which can no longer be applied as is.
   */
  onCurrentText: boolean;
  decisionNote: string | null;
  /**
   * A conciliation of a passage left pending by the final vote (user's
   * decisions of 2026-11-21): the amendments it conciliates and its base
   * blocks. Null for a correction of form.
   */
  passage: { key: string; amendmentIds: string[]; blockIds: string[] } | null;
  /**
   * «Esta corrección incorpora …» (user's decision of 2026-12-09): applied,
   * it empties the list of approved amendments the text could not apply and
   * leaves the text final; unmarked, the list carries over. Always false
   * for a conciliation.
   */
  incorporatesUnapplied: boolean;
  /**
   * The approved amendments the text it was made on could not apply (its
   * version's `unappliedAmendments`): what the mark incorporates. Empty
   * when there were none.
   */
  unappliedAmendmentIds: string[];
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  updatedAt: IsoDate;
  can: { apply: boolean; reject: boolean; withdraw: boolean };
}

export interface FormCorrectionsDto {
  corrections: FormCorrectionDto[];
  /** The consolidated version the final vote approved, before any correction. */
  votedVersionId: string | null;
}

/**
 * Body of POST .../form-corrections: the whole corrected text over the
 * consolidated version the editor opened (`fromVersionId`, 409 `stale`
 * when it is no longer the one in force) and why. `incorporatesUnapplied`
 * marks it as incorporating the approved amendments that version could
 * not apply (user's decision of 2026-12-09): only then does applying it
 * empty that list, and only then is a correction with no change accepted.
 * Ignored when the version has none.
 */
export interface FormCorrectionBody {
  fromVersionId: string;
  blocks: Block[];
  reason: string;
  incorporatesUnapplied?: boolean;
}

/**
 * Body of POST .../conciliations (user's decisions of 2026-11-21): the
 * wording of a passage the final vote left pending, over the base, made on
 * the consolidated version in force (`fromVersionId`, 409 `stale`
 * otherwise). Applied at once with document:correct_form; a presenter's
 * waits for the Secretaría as a correction of form does. Returns
 * FormCorrectionsDto.
 */
export interface ConciliationBody {
  fromVersionId: string;
  amendmentIds: string[];
  blockIds: string[];
  ops: AmendmentOp[];
  reason?: string | null;
}

/**
 * Body of POST .../form-corrections/[correction]/decision.
 * `incorporatesUnapplied`, on applying a correction of form: the mark the
 * Secretaría applies it with, when it may correct the text itself
 * (document:correct_form); absent, the proposal's own mark.
 */
export interface FormCorrectionDecisionBody {
  decision: "apply" | "reject";
  note?: string | null;
  updatedAt: IsoDate;
  incorporatesUnapplied?: boolean;
}

/** Body of DELETE .../form-corrections/[correction] (its author withdraws it). */
export interface FormCorrectionWithdrawBody {
  updatedAt: IsoDate;
}

export interface DocumentDto extends DocumentSummaryDto {
  summary: string | null;
  /**
   * «Se firma»: a signed PDF is made from its text. Defaults from the kind
   * (DOCUMENT_KIND_DEFAULTS); never for a document in `file` format.
   */
  signed: boolean;
  fileUrl: string | null;
  fileName: string | null;
  /**
   * Stored per-document amendment window override; null means the assembly
   * calendar applies. `window` is the effective one.
   */
  amendmentsOpenAt: IsoDate | null;
  amendmentsCloseAt: IsoDate | null;
  /**
   * Working draft, returned to everyone who can see the unpublished document
   * (proponent, managers, the Mesa) and hidden once the text is frozen.
   * Editing is governed by `can.edit`.
   */
  workingVersion: VersionDto | null;
  baseVersion: VersionDto | null;
  consolidatedVersion: VersionDto | null;
  finalVote: VoteDto | null;
  positionsVisible: boolean;
  /**
   * What wrote the text when the platform did: the acta de acuerdos, read as
   * its version in force since nothing amends it. Null for any other.
   */
  generated: GeneratedDocumentKind | null;
  /**
   * The acta de acuerdos or an approved acta: its signed PDF, once uploaded
   * for the text in force; it leads the document and replaces the
   * generated PDF.
   */
  signedFile: AgreementsRecordSignedFileDto | null;
  /**
   * An acta's signing (user's decision of 2026-11-26), to the document's
   * managers only, once its final vote approved it; null otherwise.
   */
  signing: DocumentSigningDto | null;
  can: DocumentCapabilities;
}

/**
 * The signing of a signed document, as whoever signs it reads it: an
 * acta's managers, any other's main presenter (documentSigning.ts).
 */
export interface DocumentSigningDto {
  /**
   * Its text in force exists (approved by its final vote, or published when
   * nothing votes it), with no passage pending conciliation, and somebody
   * signs it: it can be prepared.
   */
  ready: boolean;
  /**
   * Its text ends with a signing formula of its own, which the PDF made to
   * be signed would repeat: a correction of form takes it out first.
   */
  closingInText: boolean;
  /**
   * Who signs, as the roster names them: the Secretaría Ejecutiva's holder
   * (an acta), a CEA office's holder, or a council or a sectorial.
   */
  signer: string | null;
  /** Whether its PDF looks for a visible signature in the Intranet. */
  image: boolean;
  state: AgreementsRecordSigningDto | null;
}

/**
 * A PDF a published `file` document replaced (GET .../documents/{document}/files,
 * document managers only), newest replacement first. `url` opens it through
 * the uploads route, which serves it only to document managers.
 */
export interface DocumentFileVersionDto {
  id: string;
  fileName: string;
  url: string;
  uploadedAt: IsoDate;
  /** Name of the account that uploaded it; null when unknown or deleted. */
  uploadedBy: string | null;
  replacedAt: IsoDate;
  replacedBy: string | null;
}

export interface DocumentCreateBody {
  agendaItemId: string;
  kind: DocumentKind;
  format: DocumentFormat;
  title: string;
  summary?: string | null;
  /** Main presenter. Required when there are co-presenters. */
  proponentMemberId?: string | null;
  /** Members presenting it jointly (never the main presenter). */
  coProponentMemberIds?: string[];
  /** Defaults come from the kind. */
  amendable?: boolean;
  acceptedAmendments?: AcceptedAmendmentRule;
  voted?: boolean;
  /** Managers only; forced false for a `file` document. */
  signed?: boolean;
  majority?: Majority;
  blocks?: Block[];
  /** Managers only: internal deadline for an expected document. */
  dueAt?: IsoDate | null;
}

/**
 * The acta de acuerdos as the Secretaría's panel reads it (GET, POST and
 * PUT .../agreements-record): the record worded now from the votes and the
 * corrections (shared/utils/agreementsRecord.ts), and its document once
 * created.
 */
export interface AgreementsRecordDto {
  document: {
    id: string;
    slug: string;
    title: string;
    agendaItemId: string;
    status: DocumentStatus;
    /** Its own final vote settled it: the votes no longer change it. */
    frozen: boolean;
    /** Its own final vote approved it (it can be signed). */
    approved: boolean;
    /**
     * Frozen, and the record as it reads now (corrections, votes) is no
     * longer its text in force: «Regenerar» writes it as a new version.
     */
    outdated: boolean;
  } | null;
  record: AgreementsRecord;
  /** The lock of each saved correction, by key. */
  locks: Record<string, IsoDate>;
  /** Its signing, once approved (null before anything was prepared). */
  signing: AgreementsRecordSigningDto | null;
}

/**
 * The signing of the acta de acuerdos (Secretaría only): the PDF made to
 * sign and the signed one everyone reads.
 */
export interface AgreementsRecordSigningDto {
  /** The PDF to sign, made from the text in force; null when there is none. */
  prepared: {
    at: IsoDate;
    /** It shows the visible signature read from the Intranet. */
    withImage: boolean;
    /** Made from the text in force (not from an earlier version). */
    current: boolean;
  } | null;
  /** The signed PDF, published; null until it is uploaded. */
  signed: (AgreementsRecordSignedFileDto & { current: boolean }) | null;
  /** The row's lock. */
  updatedAt: IsoDate;
}

/** The signed acta de acuerdos as everyone reads it. */
export interface AgreementsRecordSignedFileDto {
  /** Served by /api/uploads/agreements/[filename]. */
  url: string;
  name: string;
  signedAt: IsoDate;
}

/** Body of POST .../agreements-record: the item it is read and voted in. */
export interface AgreementsRecordCreateBody {
  agendaItemId: string;
}

/**
 * Body of PUT .../agreements-record/texts: one correction. Null `text` and
 * `omitted` false take it back. `updatedAt` is the correction's lock (null
 * when there was none).
 */
export interface AgreementRecordTextBody {
  key: string;
  text: string | null;
  omitted: boolean;
  updatedAt: IsoDate | null;
}

/**
 * Body of POST .../agenda/[item]/documents: several documents for one
 * agenda item, created together (managers only).
 */
export interface BulkDocumentsBody {
  documents: {
    title: string;
    kind: DocumentKind;
    format: DocumentFormat;
    /** Main presenter; left out or null leaves the document without one. */
    proponentMemberId?: string | null;
    /** Internal deadline for an expected document. */
    dueAt?: IsoDate | null;
  }[];
}

/** One document the bulk create made, in the order of the request. */
export interface BulkCreatedDocumentDto {
  id: string;
  slug: string;
  title: string;
  kind: DocumentKind;
  format: DocumentFormat;
  /** The item it hangs from: its automatic sub-item, when it got one. */
  agendaItemId: string;
}

export interface BulkDocumentsDto {
  documents: BulkCreatedDocumentDto[];
}

export interface DocumentUpdateBody {
  title?: string;
  summary?: string | null;
  kind?: DocumentKind;
  /**
   * Structured text or uploaded PDF, while the text is not frozen. Switching
   * keeps the other one (the draft text or the PDF) for a switch back.
   */
  format?: DocumentFormat;
  agendaItemId?: string;
  proponentMemberId?: string | null;
  coProponentMemberIds?: string[];
  amendable?: boolean;
  voted?: boolean;
  /** Managers only; forced false for a `file` document. */
  signed?: boolean;
  majority?: Majority;
  acceptedAmendments?: AcceptedAmendmentRule;
  amendmentsOpenAt?: IsoDate | null;
  amendmentsCloseAt?: IsoDate | null;
  /** Managers only. */
  dueAt?: IsoDate | null;
  status?: "withdrawn" | "postponed" | "submitted";
  updatedAt: IsoDate;
}

/**
 * POST .../documents/[document]/correction (document:manage): a submitted
 * document goes back to draft with a note for its presenters, who fix it
 * and present it again. Returns DocumentDto.
 */
export interface CorrectionBody {
  note: string;
  updatedAt: IsoDate;
}

/**
 * PUT .../documents/[document]/positions (document:manage): the Secretaría
 * makes the main presenter's answers to the amendments public before their
 * debate (`public: true`), or takes that back (`false`, 409 once the debate
 * started). Optimistic lock on the document. Returns the DocumentDto.
 */
export interface PositionsPublicationBody {
  public: boolean;
  updatedAt: IsoDate;
}

/**
 * POST .../amendments/[amendment]/unvalidate (amendment:review): the
 * validation of an amendment is taken back and the Secretaría has it to
 * review again (validationReopenBlocker). Returns the amendment.
 */
export interface UndoValidationBody {
  updatedAt: IsoDate;
}

export interface DocumentContentBody {
  blocks: Block[];
  /** contentHash of the working version the client edited. */
  baseHash: string;
}

/**
 * POST .../documents/[document]/images: a picture stored for the draft's
 * text (server/utils/domain/documentImages.ts), the `asset` an image block
 * names, with its size in pixels.
 */
export interface StoredImageDto {
  asset: string;
  width: number;
  height: number;
}

/** Heartbeat of an open draft editor (POST .../presence). */
/** POST .../documents/[document]/reading: a beat of an open document. */
export interface DocumentReadingBody {
  /** The page just opened the document: one more view. */
  opened?: boolean;
  /** Seconds it was on show with someone at it since the last beat. */
  seconds: number;
}

export interface DocumentReadingDto {
  /** False when nothing was kept: not published, or an Admin acting. */
  recorded: boolean;
}

export interface DocumentPresenceBody {
  /** Random id of the browser tab (8 to 64 of A-Z, a-z, 0-9, "_", "-"). */
  tabId: string;
  /** The editor holds changes it has not saved yet. */
  unsaved?: boolean;
  /** The editor closes: drop this tab now. */
  leaving?: boolean;
}

/**
 * Another editor tab open on the same draft. Who acts for an executive
 * office reads as the generic "CEA", with no name, for those who may not
 * see the offices.
 */
export interface DocumentEditorPresenceDto {
  /** The intranet's name of the account; null when withheld. */
  name: string | null;
  member: MemberRef | null;
  /** The same account as the caller, in another tab or browser. */
  sameAccount: boolean;
  unsaved: boolean;
}

export interface DocumentPresenceDto {
  /** In the order they opened the editor; never the caller's own tab. */
  editors: DocumentEditorPresenceDto[];
}

export interface DocxImportDto {
  blocks: Block[];
  warnings: (
    | "tracked_changes"
    | "comments"
    | "images_dropped"
    | "images_in_tables"
    | "images_without_alt"
    | "tables_flattened"
    | "tables_split"
    | "formulas_dropped"
    | "highlight"
  )[];
}

// Amendments -------------------------------------------------------------

export interface AcceptanceDto {
  member: MemberRef;
  role: AcceptanceRole;
  decision: AcceptanceDecision;
  decidedAt: IsoDate | null;
  /**
   * The party answered, or the Mesa recorded its answer in the room, as it
   * was then (the latest acceptance_recorded event).
   */
  recordedBy: "party" | "mesa";
}

export interface PositionDto {
  position: ProponentPosition;
  comment: string | null;
  /**
   * The main presenter answered, the Mesa recorded it on its behalf, or it
   * was given by itself ("auto": a formal amendment is accepted as soon as
   * it can be answered; also set when that answer went back to pending
   * because the amendment stopped being formal). Meaningless while pending.
   * Null, with `recorder` and `updatedAt`, for whoever may read the answer
   * but not who gave it nor when (seesAnswerRecord, visibility.ts).
   */
  recordedBy: "presenter" | "mesa" | "auto" | null;
  /**
   * With `recordedBy: "mesa"`, who recorded it on the main presenter's
   * behalf: the Mesa, the Secretaría or the Presidencia, by the role of the
   * account that did (positionRecorder). Null otherwise.
   */
  recorder?: PositionRecorder | null;
  /** When it was answered; also the lock token for a new answer. */
  updatedAt: IsoDate | null;
  /**
   * With `recordedBy: "presenter"`, the member id of the presenter who
   * answered: the main presenter or a co-presenter (any of them answers).
   * An office the reader does not see reads as the generic "CEA" id, as in
   * the document's presenters. Null otherwise, and with `recordedBy` null.
   */
  answeredBy?: string | null;
}

export type PositionRecorder = "mesa" | "secretaria" | "presidencia";

/**
 * The office an account acted as in an event only the staff records
 * (EventDto.actorOffice, MeWorkNewsDto.byOffice; server/utils/domain/eventOffice.ts).
 */
export type ActorOffice = PositionRecorder;

/**
 * What the reader may do with an amendment. All false once the assembly is
 * closed, unless the reader is an Admin (assemblyWritable, owner's decision
 * of 2026-12-16), but `edit`.
 */
export interface AmendmentCapabilities {
  /**
   * The reader's own draft (an author, while it is a draft). The client
   * also reads it as ownership, so a closed assembly leaves it on: editing
   * or deleting the draft reads `AssemblyCapabilities.write` too.
   */
  edit: boolean;
  submit: boolean;
  withdraw: boolean;
  /** The actor is a pending party of this transactional. */
  accept: boolean;
  position: boolean;
  moderate: boolean;
  review: boolean;
  /** Validate it or ask for a correction (submitted, not validated yet). */
  validate: boolean;
  /** Make it visible to everyone (validated, not published yet). */
  publish: boolean;
  /**
   * Take its validation back, or send it back for a correction once
   * validated: validated (published or not), undecided, not a
   * transactional, not a late one the assembly admitted
   * (validationReopenBlocker). The server also refuses one on screen or
   * one a pending transactional builds on.
   */
  unvalidate: boolean;
  /**
   * Propose including amendments in this transactional (POST
   * .../revisions, «Incluir otra enmienda»): an undecided transactional of
   * a text open to amendments, assembly not closed, not voted, no inclusion
   * open, and the actor is the Mesa, the Secretaría (amendment:review) or
   * acts for its main author (canReviseTransactional). Never the amendment
   * window nor `transactionalProposers`, which the endpoint does not read.
   */
  revise: boolean;
}

/**
 * Where an amendment stands for its authors and the Secretaría:
 * - "pending_authors": a transactional waiting for the main author of each
 *   amendment it would replace to accept it, before the Secretaría checks it;
 * - "pending_validation": presented, the Secretaría has not checked it;
 * - "correction_requested": back to draft with a note to fix;
 * - "validated": checked but not visible to everyone yet, and still relevant
 *   to the debate (not withdrawn nor inadmissible);
 * - "published": visible to everyone who can see the document.
 * Null for drafts that were never presented, and for amendments settled
 * while private (withdrawn, lapsed or inadmissible before being published).
 */
export type AmendmentReviewState =
  | "pending_authors"
  | "pending_validation"
  | "correction_requested"
  | "validated"
  | "published";

/**
 * An inclusion proposed on a transactional and not resolved yet (user's
 * decision of 2026-11-19): the amendments it adds (those the reader sees),
 * the new text, and every party's answer. Applied once every party accepts
 * it (and, proposed by a member, the Secretaría validates it); a rejection
 * leaves the transactional as it was.
 */
export interface TransactionalRevisionDto {
  id: string;
  status: OpenRevisionStatus;
  addedSourceIds: string[];
  ops: AmendmentOp[];
  justification: string;
  /** Proposed by the Mesa or the Secretaría: applied as soon as all accept. */
  staffProposed: boolean;
  createdAt: IsoDate;
  acceptances: AcceptanceDto[];
  /** All false once the assembly is closed, unless the reader is an Admin. */
  can: {
    /** The reader's member has to answer, or the Mesa records answers. */
    answer: boolean;
    /** The Secretaría validates it (amendment:review). */
    validate: boolean;
    /** Whoever proposed it, the Mesa or the Secretaría withdraws it. */
    cancel: boolean;
  };
}

/** POST .../amendments/[amendment]/revisions. */
export interface TransactionalRevisionBody {
  addSourceIds: string[];
  ops: AmendmentOp[];
  justification: string;
}

export interface AmendmentDto {
  id: string;
  documentId: string;
  number: number | null;
  code: string | null;
  kind: AmendmentKind;
  status: AmendmentStatus;
  admission: AdmissionStatus;
  late: boolean;
  ops: AmendmentOp[];
  globalReplace: { find: string; replace: string } | null;
  justification: string;
  positionKey: number;
  changeKinds: ChangeKind[];
  /** Presenting members, the main author first. */
  authors: MemberRef[];
  /**
   * The main author: it answers the transactionals proposed over this
   * amendment. Required when there are co-authors. The generic id when it
   * is an executive area the account may not see (MemberRef).
   */
  mainAuthorId: string | null;
  submittedAt: IsoDate | null;
  validatedAt: IsoDate | null;
  publishedAt: IsoDate | null;
  reviewState: AmendmentReviewState | null;
  /** Only returned to its authors and the Secretaría/Mesa; null otherwise. */
  correctionNote: string | null;
  decidedAt: IsoDate | null;
  approvalMethod: ApprovalMethod | null;
  outcomeNote: string | null;
  outcomeVote: VoteDto | null;
  /** Null when positions are hidden from the actor. */
  position: PositionDto | null;
  /** Parents of a transactional. */
  sourceIds: string[];
  /** Transactionals built on this amendment. */
  transactionalIds: string[];
  acceptances: AcceptanceDto[];
  /**
   * A transactional a member presented (never the Mesa in session): that
   * member and when, so the card and «Quién tiene que aceptarla» say
   * «Presentada por …». When it presents the document, presenting it was
   * its answer (user's decision of 2026-11-21). Null otherwise, and when
   * that member is no longer among its authors.
   */
  proposer?: {
    member: MemberRef;
    at: IsoDate | null;
    /**
     * That member presents the document now (main presenter or
     * co-presenter), decided on the server with the real ids
     * (proposingPresenterOf): `member` may read as the generic "CEA", the
     * same as another office presenting the document.
     */
    presentsDocument: boolean;
  } | null;
  /** A transactional's inclusion still open, null otherwise. */
  openRevision?: TransactionalRevisionDto | null;
  updatedAt: IsoDate;
  can: AmendmentCapabilities;
}

export interface RelationDto {
  id: string;
  fromId: string;
  toId: string;
  kind: RelationKind;
  note: string | null;
  createdAt: IsoDate;
}

/**
 * The Mesa's wording of a passage where approved amendments collide
 * (shared/utils/content/passages.ts): `ops` against the base replace their
 * changes in `blockIds` while those amendments and blocks are still the
 * passage.
 */
export interface PassageWordingDto {
  id: string;
  amendmentIds: string[];
  blockIds: string[];
  ops: AmendmentOp[];
  note: string | null;
  updatedAt: IsoDate;
}

/** Body of PUT .../documents/[document]/wordings. */
export interface PassageWordingBody {
  amendmentIds: string[];
  blockIds: string[];
  ops: AmendmentOp[];
  note?: string | null;
}

export interface DocumentAmendmentsDto {
  amendments: AmendmentDto[];
  relations: RelationDto[];
  /** The Mesa's wordings, those over amendments the reader sees. */
  wordings: PassageWordingDto[];
  baseVersionId: string | null;
}

/**
 * GET .../documents/[document]/amendments?ids=a,b: some amendments of the
 * list, for a reader that already holds it (listDocumentAmendmentsByIds).
 * `amendments` are the asked ones and those whose DTO reads them (the
 * amendments a transactional groups, the transactionals over one), built
 * as the full list builds them, in its order. `gone` are the asked ones
 * the reader does not get (deleted or hidden, never told apart).
 * Relations and wordings are not sent: the reader keeps its own.
 */
export interface PartialDocumentAmendmentsDto {
  amendments: AmendmentDto[];
  gone: string[];
  baseVersionId: string | null;
}

/**
 * GET .../live's `amendments` push: what GET .../amendments?ids= would
 * answer this stream's reader for the amendments a committed change
 * touched (`ids`: those of PARTIAL_AMENDMENT_TYPES events it was told of),
 * sent after their `change` events, so the room's copies of the list read
 * them without a request (server/utils/live/amendmentsPush.ts).
 */
export interface LiveAmendmentsPushDto extends PartialDocumentAmendmentsDto {
  documentId: string;
  /** The asked ids this push answers; `gone` holds those not sent. */
  ids: string[];
}

export interface AmendmentDraftBody {
  kind: Exclude<AmendmentKind, "transactional">;
  ops: AmendmentOp[];
  justification: string;
  /** Co-presenting members. The actor's member is always included. */
  authorMemberIds?: string[];
  /** Main author among the authors; required when there are several. */
  mainAuthorMemberId?: string | null;
  globalReplace?: { find: string; replace: string } | null;
  /** Moderators may present on behalf of a member (e.g. dictated in session). */
  onBehalfOfMemberId?: string | null;
}

export interface AmendmentUpdateBody extends Partial<AmendmentDraftBody> {
  updatedAt: IsoDate;
}

export interface TransactionalBody {
  sourceIds: string[];
  ops: AmendmentOp[];
  justification: string;
  /** Proposed by these members; defaults to the actor's member. */
  authorMemberIds?: string[];
  /** Main author among the proposers; required when there are several. */
  mainAuthorMemberId?: string | null;
  /** Submit right away (typical in session). Default true. */
  submit?: boolean;
}

export interface AdmissionBody {
  amendmentIds: string[];
  decision: "admitted" | "inadmissible";
  method: DecisionMethod;
  note?: string | null;
  vote?: VoteInput | null;
}

/**
 * POST .../amendments/[amendment]/reclassify (amendment:review): moves a
 * presented, undecided amendment between "de forma" (`formal`) and the
 * content kind (`partial`). Returns AmendmentDto.
 */
export interface ReclassifyBody {
  /** The kind it becomes: the other one of the two. */
  kind: "formal" | "partial";
  updatedAt: IsoDate;
}

/**
 * GET .../amendments/[amendment]/authors: the real authors of a draft, for
 * its composer only. Answered to whoever may edit the draft, under the
 * checks of the PUT (an author, a draft, a document that still takes
 * amendments). It is the one answer about an
 * amendment where such an account reads the offices instead of the generic
 * "CEA" (MemberRef); it carries members, never who acted for them.
 */
export interface AmendmentComposerAuthorsDto {
  /** Presenting members as they are, the main author first. */
  authors: MemberRef[];
  mainAuthorId: string | null;
}

/**
 * POST .../amendments/[amendment]/authors (amendment:review): corrects who
 * presents a presented, undecided amendment or transactional, in case it
 * was presented wrong. The lists replace the stored ones. Returns
 * AmendmentDto, with a new code when the main author changes to a member
 * with another code prefix.
 */
export interface AmendmentAuthorsBody {
  /** Every author, the main one included. At least one. */
  authorMemberIds: string[];
  /** One of `authorMemberIds`. */
  mainAuthorMemberId: string;
  updatedAt: IsoDate;
}

export interface PositionBody {
  position: ProponentPosition;
  comment?: string | null;
  /**
   * PositionDto.updatedAt the client saw (null when there was none), so two
   * people answering at once get a 409 instead of overwriting each other.
   */
  positionUpdatedAt?: IsoDate | null;
}

export interface AcceptanceBody {
  decision: "accepted" | "rejected";
  /** Moderators record a party's answer given in the room. */
  memberId?: string | null;
}

export interface VoteInput {
  method: VoteMethod;
  inFavor?: number;
  against?: number;
  /** Show of hands, roll call and the portal only. */
  abstentions?: number;
  /** A secret vote only, like `invalid` (user's decision of 2026-11-19). */
  blank?: number;
  invalid?: number;
  /** Members present who cast nothing (votos no emitidos). */
  notCast?: number;
  present?: number | null;
  /**
   * A registered vote (`roll_call`): what each delegation at the headcount
   * the roll is called from votes (the latest one when the Mesa marked the
   * first ballot). The server rebuilds the voters from the latest count,
   * refuses a stranger, a repeat or a voter left out (422: one that does not
   * vote is sent as `not_voting`) and takes the counts and `present` from
   * the ballots, whatever the body says. Required with that method, never
   * with another.
   */
  ballots?: VoteBallotInput[];
  /**
   * The headcount the roll call was called from, pinned at the first mark,
   * with `ballots`: 409 `roll_call_headcount_changed` when a newer one was
   * taken meanwhile, so the Mesa calls the new voters.
   */
  rollCallHeadcountId?: string;
  /**
   * The latest headcount the form showed, null for none (CON-3): when the
   * vote takes its members present from the latest count (majorities on
   * those present, no figure typed) and that count is another, 409
   * `vote_headcount_changed` and nothing stored. Left out (a page of an
   * earlier release), nothing is checked; never with assent or ballots.
   */
  expectedHeadcountId?: string | null;
  /** In a final vote, one lower than the document's needs a `note` (422). */
  majority?: Majority;
  note?: string | null;
  /**
   * An assent vote nobody objected to when unanimity was asked. An agenda
   * item's vote and a document's final vote take it when they are recorded
   * (ignored elsewhere and on any other method); PATCH
   * .../votes/[vote]/unanimity sets it later.
   */
  unanimous?: boolean;
}

export type OutcomeAction =
  | {
      action: "approve";
      method: Exclude<ApprovalMethod, "vote">;
      note?: string | null;
    }
  | { action: "vote"; vote: VoteInput }
  | { action: "withdraw"; note?: string | null }
  | { action: "lapse"; note?: string | null }
  | {
      action: "reopen";
      note?: string | null;
      /**
       * It was decided in a vote between alternatives: reopening it voids
       * that vote and reopens every amendment it decided (409
       * `amendment.reopenAlternatives.required` without it).
       */
      wholeVote?: boolean;
    };

export type OutcomeBody = (
  | Exclude<OutcomeAction, { action: "vote" }>
  | (Extract<OutcomeAction, { action: "vote" }> & {
      /**
       * A vote goes on screen (the console's default); false records it and
       * leaves the projection where it is (the control sheet). Only the Mesa
       * projects. Only a vote carries it: the schema drops it elsewhere.
       */
      project?: boolean;
    })
) & {
  updatedAt: IsoDate;
};

/**
 * POST .../documents/[document]/amendments/validate (amendment:review):
 * validates submitted amendments in bulk. On-time ones are admitted at the
 * same time (method "secretaria"); late ones keep admission "pending" for the
 * Mesa. With `publish` they become visible to everyone at once.
 * Returns DocumentAmendmentsDto.
 */
export interface ValidateAmendmentsBody {
  amendmentIds: string[];
  publish: boolean;
}

/**
 * POST .../documents/[document]/amendments/publish (amendment:review):
 * makes validated amendments visible to everyone. Returns
 * DocumentAmendmentsDto.
 */
export interface PublishAmendmentsBody {
  amendmentIds: string[];
}

/**
 * POST .../amendments/assent: a bloc approved by assent in one request
 * (user's decision of 2026-11-20), each amendment with the `updatedAt` it
 * was seen at, in the order they are approved.
 */
export interface BulkAssentBody {
  items: { id: string; updatedAt: IsoDate }[];
}

/**
 * One amendment a bulk outcome left out, with why as the single outcome's
 * refusal says it: its HTTP status and the catalog's `reason` or a
 * `messageKey`, which the client words in its own language (as
 * `useApi().notifyError` words a refusal).
 */
export interface BulkOutcomeFailure {
  id: string;
  status: number;
  reason: ErrorReason | null;
  messageKey: string | null;
}

/**
 * Response of POST .../amendments/assent: what each approval returned, in
 * order, and those that could not be approved (decided meanwhile, changed,
 * gone), with the reason the single approval would have given.
 */
export interface BulkAssentDto {
  results: AmendmentOutcomeDto[];
  failed: BulkOutcomeFailure[];
}

/**
 * POST .../amendments/lapse (whoever records results): several undecided
 * amendments marked as lapsed in one request (the lapse offer after a
 * decision), each with the `updatedAt` it was seen at. Same shape as
 * BulkAssentBody.
 */
export type BulkLapseBody = BulkAssentBody;

/** Response of POST .../amendments/lapse: as BulkAssentDto. */
export type BulkLapseDto = BulkAssentDto;

/**
 * POST .../amendments/[amendment]/correction (amendment:review): a submitted,
 * undecided amendment goes back to draft with a note for its authors. With
 * `correctable: false` (user's decision of 2026-11-19) it cannot be
 * corrected: the Secretaría declares it not admitted with that note instead,
 * also one it already sent back. Returns AmendmentDto.
 */
export interface AmendmentCorrectionBody extends CorrectionBody {
  /** It can be corrected and presented again; true when absent. */
  correctable?: boolean;
}

export interface RelationBody {
  fromId: string;
  toId: string;
  kind: RelationKind;
  note?: string | null;
}

export interface FinalVoteBody {
  vote: VoteInput;
  /** Amendment ids in application order; defaults to approval order. */
  order?: string[];
  /** As OutcomeBody.project: false leaves the projection where it is. */
  project?: boolean;
  /**
   * Approve the text with passages still to word (user's decisions of
   * 2026-11-21): the version carries their automatic proposal and lists
   * them as pending conciliation. Without it a pending passage answers 409
   * `{ pendingPassages }`. Never together with `order`. Approved amendments
   * that cannot be applied never refuse the vote (user's decision of
   * 2026-12-09): an approval stores the text without them
   * (VersionDto.unappliedAmendments).
   */
  allowPendingPassages?: boolean;
}

/**
 * DELETE .../documents/[document]/final-vote: annuls a wrongly recorded final
 * vote (session:moderate, assembly not closed). The vote row stays for the
 * record; the document loses finalVoteId and its consolidated version, and a
 * `final_vote_annulled` event is recorded. Returns DocumentDto.
 */
export interface FinalVoteVoidBody {
  updatedAt: IsoDate;
  note?: string | null;
}

/** Ids the client can offer to lapse after an approval. */
export interface ApprovalWarnings {
  /**
   * Approved amendments this one now shares a passage with: the Mesa words
   * it, or a deletion wins (shared/utils/content/passages.ts).
   */
  overlapsWithApproved: string[];
  /** Undecided or approved amendments linked by an "incompatible" relation. */
  incompatible: string[];
}

/** Response of POST .../amendments/[amendment]/outcome. */
export interface AmendmentOutcomeDto {
  amendment: AmendmentDto;
  vote: VoteDto | null;
  /** Present when the amendment ended up approved, null otherwise. */
  warnings: ApprovalWarnings | null;
  /**
   * The vote went on screen (`vote` from the console that controls the
   * projection, with a live_state row); false for every other outcome
   * (CON-7). Absent from a server before this field: unknown, never false.
   */
  projected?: boolean;
}

/**
 * Response of POST .../documents/[document]/final-vote: the document as it
 * ended up, and whether the vote went on screen (as
 * AmendmentOutcomeDto.projected; absent from a server before this field).
 */
export interface FinalVoteResultDto extends DocumentDto {
  projected?: boolean;
}

/** Response of POST .../amendments/admission. */
export interface AmendmentAdmissionDto {
  decision: DecisionDto;
  /** The admission applied to every amendment (a failed vote reverses it). */
  admission: Exclude<AdmissionStatus, "pending">;
  amendmentIds: string[];
}

/**
 * POST .../documents/[document]/late-decision (session:moderate, in
 * session): the assembly treats a document that came in late or not
 * (owner's decision of 2026-12-16), by the Mesa, the Secretaría, assent or
 * a vote. A vote that does not pass means the opposite. `note` stays in the
 * decision's record.
 */
export interface LateDocumentDecisionBody {
  decision: LateDocumentDecision;
  method: DecisionMethod;
  note?: string | null;
  vote?: VoteInput | null;
}

/** The answer of POST .../late-decision. */
export interface LateDocumentDecisionDto {
  decision: DecisionDto;
  /** What it made of the document (a failed vote reverses it). */
  outcome: LateDocumentDecision;
  documentId: string;
  /** The vote went on screen (only from the console in control). */
  projected: boolean;
}

// Votes, decisions, live -------------------------------------------------

export interface VoteDto {
  id: string;
  subjectType: VoteSubject;
  subjectId: string;
  method: VoteMethod;
  inFavor: number;
  against: number;
  /** Show of hands, roll call and the portal (0 in a secret vote). */
  abstentions: number;
  /** A secret vote only, like `invalid` (user's decision of 2026-11-19). */
  blank: number;
  invalid: number;
  /** Members present who cast nothing (votos no emitidos). */
  notCast: number;
  present: number | null;
  majority: Majority;
  result: VoteResult;
  note: string | null;
  /**
   * What an agenda item vote decides, as the Mesa wrote it; null on other
   * votes, and for a reader who gets the item without its title (item
   * votes, the control sheet). The live state carries it to the room with
   * a projected vote.
   */
  question: string | null;
  /** An assent vote nobody objected to when unanimity was asked. */
  unanimous: boolean;
  /**
   * A vote between alternatives (user's decisions of 2026-11-20): each
   * option's amendments and votes, in order (A, B…); null on other votes,
   * where `inFavor` and `against` count instead (both 0 here).
   */
  options: VoteOptionDto[] | null;
  /** The option that won (its index); null when none did. */
  winningOption: number | null;
  /** What the Mesa did when no option won. */
  tieResolution: AlternativesTieResolution | null;
  /**
   * What the winning option's amendments became: approved, or left
   * undecided to be voted against the original text (`keep`); null on
   * other votes and where none won.
   */
  winnerOutcome: AlternativesWinnerOutcome | null;
  /**
   * A registered vote: what each delegation voted, in the headcount's
   * order (user's decision of 2026-11-21); null on other votes.
   */
  ballots: VoteBallot[] | null;
  /**
   * A vote on a bloc of amendments (user's decision of 2026-11-21): the
   * amendments it approved or rejected together; null on other votes.
   */
  blocAmendmentIds: string[] | null;
  /**
   * An election (an agenda item's vote; user's decision of 2026-11-21):
   * candidates, posts, rule, votes, who was elected and who goes to a
   * second round. Null on other votes.
   */
  election: ElectionRecord | null;
  recordedAt: IsoDate;
  /** Lock token for voiding it and changing its unanimity. */
  updatedAt: IsoDate;
  /**
   * When the Mesa voided it (agenda item votes only): it stays for the
   * record and no longer gives the item's result.
   */
  voidedAt: IsoDate | null;
}

/**
 * POST /api/assemblies/[assembly]/agenda/[item]/votes: a vote on the agenda
 * item itself (session:moderate or control_sheet:edit). Refused (422
 * `item_has_voted_documents`) while a document of the item is voted (422
 * `item_takes_no_vote` instead for a caller who sees none of them), on an
 * item where members present (422 `item_is_container`), on a draft or
 * closed assembly, and when another vote was recorded on the item since the
 * form opened (409 `item_vote_changed`, `expectedLatestVoteId`). `project`
 * (the Mesa only) puts it on screen when the item is still the one in
 * debate.
 */
export interface ItemVoteBody {
  question: string;
  vote: VoteInput;
  /**
   * The newest vote of the item (voided ones too) the form saw when it
   * opened, null for none (newestItemVoteId, CON-8): 409
   * `item_vote_changed` when another was recorded since. Left out checks
   * nothing.
   */
  expectedLatestVoteId?: string | null;
  /**
   * An election instead of a vote in favour or against (user's decision of
   * 2026-11-21): the candidates and each one's votes; the vote keeps the
   * method, blank and invalid ballots (abstentions by show of hands),
   * present and note. Never registered; by assent only a single venue of
   * a point among venues (user's decision of 2026-12-09,
   * electionMethodAllowed), recorded chosen with no count.
   */
  election?: ElectionInput;
  project?: boolean;
}

/** Response of POST .../agenda/[item]/votes. */
export interface ItemVoteResultDto {
  vote: VoteDto;
  /** It went on screen (asked for, and the item was still in debate). */
  projected: boolean;
}

/**
 * GET /api/assemblies/[assembly]/item-votes (session:moderate or a control
 * sheet key): the votes on agenda items the reader gets, voided ones too,
 * oldest first.
 */
export interface ItemVotesDto {
  votes: VoteDto[];
}

/**
 * DELETE /api/assemblies/[assembly]/votes/[vote]: voids an agenda item vote
 * (session:moderate or control_sheet:edit; not once the assembly is
 * closed). Other votes go through reopening or annulling what they decided.
 * Returns VoteDto.
 */
export interface VoteVoidBody {
  updatedAt: IsoDate;
}

/**
 * PATCH /api/assemblies/[assembly]/votes/[vote]/unanimity: an assent vote
 * in force becomes unanimous, or stops being so. The Mesa on any of them;
 * control_sheet:edit on agenda item votes. Returns VoteDto.
 */
export interface VoteUnanimityBody {
  unanimous: boolean;
  updatedAt: IsoDate;
}

/** One option of a vote between alternatives. */
export interface VoteOptionDto {
  amendmentIds: string[];
  count: number;
}

/**
 * POST .../documents/[document]/amendments/alternatives (results:record):
 * a vote between alternatives (user's decisions of 2026-11-20). Each option
 * lists its amendments, each with the `updatedAt` it was seen at, and its
 * votes. The option with most votes wins (and, where the document's
 * amendments need an absolute or two-thirds majority, reaches it): its
 * amendments are approved and the others' rejected. When none wins the
 * request needs `tieResolution` (409 `vote_tie` without it): reject
 * them all, or leave them undecided; repeating the vote sends nothing.
 */
export interface AlternativesVoteBody {
  method: Exclude<VoteMethod, "assent">;
  options: {
    items: { id: string; updatedAt: IsoDate }[];
    count: number;
  }[];
  /** Show of hands, roll call and the portal. */
  abstentions?: number;
  /** A secret vote only. */
  blank?: number;
  invalid?: number;
  notCast?: number;
  note?: string | null;
  tieResolution?: AlternativesTieResolution;
  /**
   * A registered vote: each delegation's option (`choice: "option"`),
   * abstention or none; the option counts come from them.
   */
  ballots?: VoteBallotInput[];
  /** As VoteInput's: the headcount the roll call was called from. */
  rollCallHeadcountId?: string;
  /** As VoteInput's: the headcount the form showed (CON-3). */
  expectedHeadcountId?: string | null;
  /**
   * What a win does to the winning option's amendments: approve them (the
   * default), or keep them undecided and only reject the others.
   */
  winnerOutcome?: AlternativesWinnerOutcome;
  /** As OutcomeBody's: false leaves the projection where it is. */
  project?: boolean;
}

/**
 * POST .../documents/[document]/amendments/bloc-vote (results:record): one
 * vote on a bloc of amendments (user's decision of 2026-11-21), each with
 * the `updatedAt` it was seen at. Carried, every one is approved; not
 * carried, every one is rejected, under the majority the document's
 * amendments need (absolute on the Estatutos and the regulations). Any
 * counted method, registered and secret included; assent has its own
 * request (POST .../amendments/assent). A tie under `tieRule: "repeat"`
 * answers 409 `vote_tie`.
 */
export interface BlocVoteBody {
  items: { id: string; updatedAt: IsoDate }[];
  vote: VoteInput;
  /** As OutcomeBody's: false leaves the projection where it is. */
  project?: boolean;
}

/** Response of POST .../amendments/bloc-vote, as AlternativesVoteDto's. */
export type BlocVoteDto = AlternativesVoteDto;

/** Response of POST .../amendments/alternatives. */
export interface AlternativesVoteDto {
  decision: DecisionDto;
  /** The amendments of every option, as they ended up. */
  amendments: AmendmentDto[];
  /**
   * What the approved ones now collide with outside the vote (the lapse
   * offer); null when none was approved.
   */
  warnings: ApprovalWarnings | null;
  /**
   * The vote went on screen (asked for, from the console that controls the
   * projection, with a live_state row; CON-7). Absent from a server before
   * this field: unknown, never false.
   */
  projected?: boolean;
}

export interface DecisionDto {
  id: string;
  kind: DecisionKind;
  method: DecisionMethod;
  subjectIds: string[];
  note: string | null;
  vote: VoteDto | null;
  decidedAt: IsoDate;
}

/**
 * GET /api/assemblies/[assembly]/session-progress (session:moderate): the
 * documents the Mesa has put on screen during the session and the agenda
 * items its mark in the control sheet says are treated (set by hand or as
 * the debate moved on).
 */
export interface SessionProgressDto {
  projectedDocumentIds: string[];
  /**
   * Where every agenda item stands, by the control sheet's own rule
   * (sessionTreatedItems in shared/utils/sessionProgress.ts): treated or
   * not, why (`auto` by its votes or its documents, `result` by a result
   * by hand, `mark` the Mesa's mark, `children` a group whose items all
   * are), whether it still waits for a vote, and the mark's lock token
   * (`progressUpdatedAt`, null while the sheet has no row for it), which
   * PATCH .../control-sheet/items/[item] takes to set or undo the mark.
   */
  items: {
    id: string;
    treated: boolean;
    by: "auto" | "result" | "mark" | "children" | null;
    awaitingVote: boolean;
    /**
     * The Mesa's mark is set, whether it counts or not: one set before the
     * item came to wait for a vote counts for nothing meanwhile, yet the
     * console still takes it away.
     */
    marked: boolean;
    token: IsoDate | null;
  }[];
}

/** The decision a decision vote on screen recorded (LiveStateDto.voteDecision). */
export interface LiveVoteDecisionDto {
  kind: DecisionKind;
  /**
   * What it decided on: amendment ids for an admission, the document's id
   * for a late document (LATE_DOCUMENT_DECISION_KINDS).
   */
  subjectIds: string[];
}

/** A recess the Mesa called: since when and, if it said, until when. */
export interface LiveRecessDto {
  startedAt: IsoDate;
  until: IsoDate | null;
}

export interface LiveStateDto {
  agendaItemId: string | null;
  documentId: string | null;
  amendmentId: string | null;
  /**
   * Amendments of the document on screen the Mesa proposes to approve
   * together («Se propone aprobar en bloque»); empty when there is no bloc.
   * Never with `amendmentId` or `vote`.
   */
  amendmentBloc: string[];
  /**
   * The bloc as alternatives to vote between (user's decision of
   * 2026-11-20): the amendments of each option, in order (A, B…); null for
   * a bloc proposed for approval.
   */
  amendmentBlocOptions: string[][] | null;
  /**
   * What the bloc on screen proposes (user's decision of 2026-11-21): null
   * to approve it (and without a bloc); `admit` or `inadmit` for late
   * amendments the Mesa proposes to admit to debate or not to admit
   * (published ones pending admission when put on screen). It stays on
   * screen, each one showing what was decided, until the Mesa moves on.
   */
  amendmentBlocPurpose: LiveBlocPurpose | null;
  vote: VoteDto | null;
  /**
   * What the decision vote on screen decided (a vote with subject
   * "decision"): the kind and the subjects of its `decisions` row, so the
   * room reads «Admitidas a debate: UCLM1, UCLM2» instead of a generic
   * heading. Null for any other vote, and without one.
   */
  voteDecision: LiveVoteDecisionDto | null;
  message: string | null;
  /** Attendees see who has the floor and who is next. */
  speakersVisible: boolean;
  /** The room is in a recess; the projection says so and when it resumes. */
  recess: LiveRecessDto | null;
  /** The time a speaking turn with a limit gets unless the Mesa changes it. */
  speakingLimitSeconds: number;
  /**
   * When the Mesa last changed it (the change's transaction start): clients
   * keep a read state only if it is not older than what they hold, and a
   * pushed one only if it is not older than their last read (equal is fine;
   * followLiveState).
   */
  updatedAt: IsoDate | null;
}

/**
 * The `state` event of GET .../live (`?channels=state`): the live state
 * after each `live_changed`, one copy for every stream of the assembly, as
 * someone who sees only what is public gets it. `voteQuestionRedacted`: the
 * question of the point vote on screen was taken out (its item's title is
 * not public), so a client reads GET .../live-state, which answers each
 * reader as it may see it, instead of applying this one.
 */
export interface LiveStatePushDto {
  state: LiveStateDto;
  voteQuestionRedacted: boolean;
}

export interface LiveStateBody {
  agendaItemId?: string | null;
  documentId?: string | null;
  amendmentId?: string | null;
  /**
   * Puts a bloc on screen (published amendments of one document, which it
   * selects with its agenda item), taking off the amendment and the vote;
   * null or empty takes it off. A non-empty bloc with a non-null
   * `amendmentId` or `voteId` is refused (422).
   */
  amendmentBloc?: string[] | null;
  /**
   * The bloc as alternatives (user's decision of 2026-11-20): each option's
   * amendments, which must be exactly those of `amendmentBloc`; null or
   * left out puts it on screen as a bloc proposed for approval.
   */
  amendmentBlocOptions?: string[][] | null;
  /**
   * What the bloc sent proposes (user's decision of 2026-11-21): null or
   * left out to approve it; `admit` or `inadmit` for late amendments
   * pending admission, all published (409 otherwise), never with options
   * nor without a bloc (422).
   */
  amendmentBlocPurpose?: LiveBlocPurpose | null;
  voteId?: string | null;
  message?: string | null;
  speakersVisible?: boolean;
  /**
   * Starts a recess (or changes when it resumes, `until` optional), or ends
   * it with null. Only while the session is open; ending it, always.
   */
  recess?: { until: IsoDate | null } | null;
  /** The default limit of a speaking turn, in seconds. */
  speakingLimitSeconds?: number;
}

// Headcounts ---------------------------------------------------------------

/** A member as a headcount lists it: the university orders the roll call. */
export interface HeadcountMemberDto extends MemberRef {
  university: string | null;
}

/** One member counted in a headcount. */
export interface HeadcountEntryDto {
  member: HeadcountMemberDto;
  mark: AttendanceMark;
  /** The member in the room that votes for this one (when delegated). */
  delegate: HeadcountMemberDto | null;
  /**
   * It had a vote when the count was taken (an asociado). Sectorials only
   * attend: they are always `present` and never count.
   */
  voting: boolean;
}

/**
 * A guest at a headcount: an account with the role Invitado. Never an
 * email. `userId` is null once the account is deleted; `name` is the one it
 * had at the count.
 */
export interface HeadcountGuestDto {
  userId: string | null;
  name: string;
}

/** A headcount the Mesa took: a snapshot of that moment. */
export interface HeadcountDto {
  id: string;
  /** Active asociados when it was taken. */
  eligible: number;
  inRoom: number;
  delegated: number;
  /** In the room plus delegated. */
  present: number;
  /** Sectorials and guests in the room, who neither vote nor count. */
  attending: number;
  /** Members needed for quorum under the rules then in force. */
  required: number;
  quorum: boolean;
  note: string | null;
  takenAt: IsoDate;
  updatedAt: IsoDate;
  /**
   * When a correction last changed it (who, delegations, guests or note);
   * for a count corrected before the platform kept the versions, its last
   * recorded correction, changed or not. null if never. Figures-level, the
   * same for every reader: only the Mesa's panel shows it.
   */
  correctedAt: IsoDate | null;
  entries: HeadcountEntryDto[];
  /** The guests in the room, in the order of the roll call. */
  guests: HeadcountGuestDto[];
}

/**
 * One version of a headcount: from when it was taken, or from the
 * correction that replaced the previous one (`byName` took or corrected it;
 * `impersonatedBy`, the Admin acting as that account, for whoever may know
 * it), until the next correction (null for the one in force).
 */
export interface HeadcountVersionDto {
  from: IsoDate;
  until: IsoDate | null;
  byName: string | null;
  impersonatedBy?: UserRef | null;
  inRoom: number;
  delegated: number;
  present: number;
  quorum: boolean;
  note: string | null;
  /** In the order of the count's entries (those with a vote first). */
  entries: HeadcountEntryDto[];
  /** In the order of the roll call. */
  guests: HeadcountGuestDto[];
}

/**
 * GET /api/assemblies/[assembly]/headcounts/[headcount]/history
 * (document:manage or session:moderate, the readers of «Asistencia»): every
 * version of a count, oldest first, the last one in force. `eligible` and
 * `required` are the count's, which a correction never changes. `untracked`:
 * it was corrected before the platform kept the versions a correction
 * replaces (before migration 0069, or by the previous release during a
 * deploy or after a rollback, before its first kept version), so the first
 * version is not the count as taken.
 */
export interface HeadcountHistoryDto {
  eligible: number;
  required: number;
  untracked: boolean;
  versions: HeadcountVersionDto[];
}

/**
 * GET /api/assemblies/[assembly]/headcounts (everyone who sees the
 * assembly). Headcounts newest first; `latest` is the one in force
 * (headcounts[0]), with its entries and guests. For everyone but the Mesa
 * the items of `headcounts` carry their figures only (`entries` and
 * `guests` empty, `attending` still counted): the room reads who was
 * counted in `latest` alone, and earlier counts as a line of figures. The
 * Mesa, which corrects any count, gets every one whole. `members` are those a new count lists, in the order of
 * the roll call (compareRollCall): the active asociados, who vote, then the
 * active sectorials, who only attend; `guests`, the accounts with the role
 * Invitado and access. Only the Mesa (session:moderate) gets either list,
 * everyone else empty ones. `quorum` is the threshold of the assembly type.
 */
export interface HeadcountsDto {
  headcounts: HeadcountDto[];
  latest: HeadcountDto | null;
  members: HeadcountMemberDto[];
  guests: HeadcountGuestDto[];
  quorum: QuorumThreshold;
}

/**
 * A guest some headcount marked in the room, once however many counts did:
 * `name` as the latest of them wrote it; `role`, the guest role the account
 * holds now (CAI, CdG), `invitado` for any other or once it is deleted;
 * `acronym` and `university`, the account's Intranet initials and university
 * now (a council invited before it joins, such as an Intranet «Invitado»),
 * null when it has none or is deleted.
 */
export interface AttendanceGuestDto extends HeadcountGuestDto {
  role: "invitado" | "cai" | "cdg";
  acronym: string | null;
  university: string | null;
}

/**
 * GET /api/assemblies/[assembly]/attendance (document:manage or
 * session:moderate): who attended the assembly, for the Secretaría to read,
 * copy and export. A member attended when a headcount counted it, in the room
 * or represented through a delegation; a guest, when one marked it in the
 * room. `attendees` follow the roll-call order (asociados, then sectorials),
 * `guests` after them (compareGuests); `headcounts` is how many counts were
 * taken.
 */
export interface AttendanceDto {
  headcounts: number;
  attendees: HeadcountMemberDto[];
  guests: AttendanceGuestDto[];
}

/**
 * How the Intranet answered which accounts registered somebody for the
 * assembly: `ok`; `not_found` (no Intranet event carries its type and
 * number); `unavailable` (the Intranet has no such route yet); `failed`;
 * `unconfigured` (no Intranet URL).
 */
export type HeadcountExpectedStatus =
  | "ok"
  | "not_found"
  | "unavailable"
  | "failed"
  | "unconfigured";

/**
 * GET /api/assemblies/[assembly]/headcounts/expected (session:moderate):
 * who the headcount form marks as expected, the councils and sectorials
 * (`memberIds`) and the guest accounts (`guestIds`) with somebody
 * registered for the assembly in the Intranet. Asked of the Intranet at
 * most once a minute (`checkedAt`); empty unless `status` is `ok`.
 */
export interface HeadcountExpectedDto {
  status: HeadcountExpectedStatus;
  memberIds: string[];
  guestIds: string[];
  checkedAt: IsoDate | null;
}

/** One mark of the Mesa's form; absent members are left out. */
export interface HeadcountEntryInput {
  memberId: string;
  mark: AttendanceMark;
  delegateId?: string | null;
}

/** POST /api/assemblies/[assembly]/headcounts (session:moderate). */
export interface HeadcountBody {
  entries: HeadcountEntryInput[];
  /** The accounts with the role Invitado in the room. */
  guests?: string[];
  note?: string | null;
  /**
   * A new count only (CON-8): the latest count when the form opened, null
   * for none. 409 `headcount_taken`, nothing stored, when another was saved
   * since; left out, nothing is checked.
   */
  expectedLatestId?: string | null;
}

/**
 * PUT /api/assemblies/[assembly]/headcounts/[headcount] (session:moderate):
 * corrects a count. Eligibility and the threshold stay those of the moment
 * it was taken. Returns HeadcountsDto.
 */
export interface HeadcountUpdateBody extends Omit<
  HeadcountBody,
  "expectedLatestId"
> {
  updatedAt: IsoDate;
}

// Speaking turns -----------------------------------------------------------

/** A request to speak written down by the Mesa. */
export interface SpeakingTurnDto {
  id: string;
  /** Who speaks for: a council, sectorial or CEA area. */
  member: MemberRef | null;
  /**
   * The person's name, when the Mesa wrote it. Null for the turn of an
   * executive area the account may not see (MemberRef).
   */
  speaker: string | null;
  agendaItemId: string | null;
  /**
   * The amendment in debate when it took the floor, or the one it was noted
   * on; only in the control sheet and the noted speakers
   * (SpeakerNotesDto), null everywhere else.
   */
  amendmentId: string | null;
  /**
   * Noted by hand as having spoken (no queue, no times): it counts for
   * «Intervinientes» only, never as a turn.
   */
  noted: boolean;
  status: SpeakingTurnStatus;
  position: number;
  startedAt: IsoDate | null;
  endedAt: IsoDate | null;
  /**
   * The time the turn has, when the Mesa gave it a limit; null for none.
   * Its clock counts down and then counts the time over.
   */
  limitSeconds: number | null;
  /** Written down ahead of the queue (it jumped it). */
  priority: boolean;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/**
 * GET /api/assemblies/[assembly]/speakers. The Mesa (session:moderate) gets
 * every turn of the current agenda item and the waiting ones; anyone else
 * gets the speaking and waiting turns only while `visible` is true, and an
 * empty list otherwise.
 */
export interface SpeakersDto {
  visible: boolean;
  turns: SpeakingTurnDto[];
  /**
   * Only for the Mesa: what each member has done with the floor so far in
   * the assembly, to put those who speak most first and suggest the names
   * already written for them. Absent for anyone else.
   */
  history?: SpeakerHistoryDto[];
}

/** One member's turns in the whole assembly (SpeakersDto.history). */
export interface SpeakerHistoryDto {
  memberId: string;
  /** Turns it had the floor in (speaking or done). */
  spoken: number;
  /** The people written down for it, the latest first, each once. */
  speakers: string[];
}

/**
 * GET .../speakers/notes (the Mesa and session:record_speakers): every turn
 * of the assembly that spoke (given from the queue or noted by hand), with
 * the item and the amendment it belongs to, for noting who spoke from the
 * live view. Turns on an amendment the reader may not see are left out.
 */
export interface SpeakerNotesDto {
  turns: SpeakingTurnDto[];
}

/**
 * POST .../speakers/notes: notes that a member (or a person by name) spoke
 * on an agenda item or one of its amendments. Noting one already there,
 * from the queue or by hand, changes nothing.
 */
export interface SpeakerNoteBody {
  agendaItemId: string | null;
  amendmentId?: string | null;
  memberId?: string | null;
  speaker?: string | null;
}

/** POST /api/assemblies/[assembly]/speakers (session:moderate): add to the queue. */
export interface SpeakingTurnBody {
  memberId?: string | null;
  speaker?: string | null;
  /** Defaults to the agenda item in debate (live state). */
  agendaItemId?: string | null;
  /** The turn gets the default limit (LiveStateDto.speakingLimitSeconds). */
  limited?: boolean;
  /**
   * A priority turn: it goes ahead of the queue, after the priority turns
   * already waiting at its head, instead of at its end.
   */
  priority?: boolean;
}

/**
 * PUT /api/assemblies/[assembly]/speakers/[turn] (session:moderate).
 * Setting status "speaking" ends the turn that was speaking ("done").
 * `position` reorders the waiting queue. Returns SpeakersDto.
 */
export interface SpeakingTurnUpdateBody {
  status?: SpeakingTurnStatus;
  position?: number;
  speaker?: string | null;
  /** The turn's limit in seconds; null takes it away. */
  limitSeconds?: number | null;
  /**
   * «Siguiente»: the turn must still be the first one waiting (409
   * otherwise), as the console saw it.
   */
  expectHead?: boolean;
  /**
   * The turn the console saw speaking (null: nobody), which giving the
   * floor ends; 409 when another one speaks now.
   */
  expectedSpeakingId?: string | null;
  updatedAt: IsoDate;
}

// Control sheet ------------------------------------------------------------

/** Who changed a field of the sheet and when (the account acted as). */
export interface ControlSheetEditDto {
  /** The account's name; null once the account is gone. */
  by: string | null;
  at: IsoDate;
}

/** What the control sheet says about one row, and who said it last. */
export interface ControlSheetObservationDto {
  text: string;
  edited: ControlSheetEditDto | null;
}

/**
 * GET .../control-sheet/documents/[document] (sheet readers only): the
 * sheet's observations about a document, to read them on its page: those of
 * its agenda item, and those of each of its amendments the reader sees.
 * Only rows with something written. Never with `?view=room`.
 */
export interface ControlSheetDocumentObservationsDto {
  item: ControlSheetObservationDto | null;
  /** In the order of the document's amendments; `code` as AmendmentDto's. */
  amendments: (ControlSheetObservationDto & {
    amendmentId: string;
    code: string | null;
  })[];
}

/**
 * What the control sheet notes about one agenda item. Every field edited
 * on its own has its own lock token (`…UpdatedAt`, null while never set),
 * sent back with the next change of that field.
 */
export interface ControlSheetItemRowDto {
  /** The sheet row's own id (its history). */
  id: string;
  agendaItemId: string;
  manualResult: ControlSheetManualResult | null;
  resultUpdatedAt: IsoDate | null;
  /** The Mesa's treated mark, when it set one. */
  treated: ControlSheetEditDto | null;
  progressUpdatedAt: IsoDate | null;
  observations: string;
  observationsEdited: ControlSheetEditDto | null;
  observationsUpdatedAt: IsoDate | null;
}

/** What the control sheet notes about one amendment (lock tokens as above). */
export interface ControlSheetAmendmentRowDto {
  id: string;
  amendmentId: string;
  documentId: string;
  treated: ControlSheetEditDto | null;
  treatedUpdatedAt: IsoDate | null;
  observations: string;
  observationsEdited: ControlSheetEditDto | null;
  observationsUpdatedAt: IsoDate | null;
}

/** A field of a sheet change with the lock token it was read with. */
export interface ControlSheetField<T> {
  value: T;
  /** The field's token as read; null when it was never set. */
  updatedAt: IsoDate | null;
}

/**
 * PATCH /api/assemblies/[assembly]/control-sheet/items/[item]. Observations
 * and the result need control_sheet:edit (the result also session:moderate);
 * `treated` is the Mesa's (session:moderate). Each field is checked with its
 * own token; a stale one answers 409 with the row as it is (`data.row`).
 * Returns the row.
 */
export interface ControlSheetItemBody {
  observations?: ControlSheetField<string>;
  result?: ControlSheetField<ControlSheetManualResult | null>;
  treated?: ControlSheetField<boolean>;
}

/**
 * PATCH /api/assemblies/[assembly]/control-sheet/amendments/[amendment]:
 * the observations (control_sheet:edit) and the Mesa's treated mark
 * (session:moderate), checked as ControlSheetItemBody.
 */
export interface ControlSheetAmendmentBody {
  observations?: ControlSheetField<string>;
  /**
   * Text added after the observations already there, a blank line apart,
   * whatever they are now: it never replaces them, so it takes no lock
   * token (the amendment's notes, «Añadir a la hoja de control»). Never
   * with `observations`.
   */
  observationsAppend?: string;
  treated?: ControlSheetField<boolean>;
}

/**
 * One change in the history of a sheet row (GET .../control-sheet/history
 * ?row=<id>): who, when and what. `text` is the observations it saved.
 */
export interface ControlSheetHistoryEntryDto {
  id: string;
  type: string;
  at: IsoDate;
  actorName: string | null;
  /** The real Admin, only for the account acted as and for Admins. */
  impersonatedBy?: UserRef | null;
  text?: string;
  result?: {
    from: ControlSheetManualResult | null;
    to: ControlSheetManualResult | null;
  };
  /**
   * Only in older history (`control_sheet_listed_changed`): nothing writes
   * it any longer.
   */
  listed?: boolean;
  treated?: boolean;
}

export interface ControlSheetHistoryDto {
  entries: ControlSheetHistoryEntryDto[];
}

/**
 * One document of the assembly as the control sheet reads it. Its title,
 * status and item come from the agenda (AgendaDto.documents); this adds what
 * the agenda does not carry.
 */
export interface ControlSheetDocumentDto {
  id: string;
  /** The final vote in force (documents.finalVoteId); null before it. */
  finalVote: VoteDto | null;
  /** Amendments past draft the reader can see. */
  amendments: number;
  /** Of those, the ones still presented and undecided. */
  undecided: number;
  /**
   * Of those, what holds the final vote back, and why (finalVoteGate,
   * user's decision of 2026-12-09): unpublished (the Secretaría publishes
   * it; nobody decides an unpublished one) or undecided (published: the
   * Mesa settles it). Absent reads as none. `number` names one with no
   * code yet («#4»), as the console does.
   */
  finalVoteBlocking?: {
    id: string;
    code: string | null;
    number: number | null;
    cause: FinalVoteBlockCause;
  }[];
  /**
   * Of those, the ones never validated, which lapse when the final vote is
   * recorded. Absent reads as none.
   */
  finalVoteLapsing?: {
    id: string;
    code: string | null;
    number: number | null;
  }[];
  /**
   * The reader acts for one of its presenters, main or co-presenter
   * (isDocumentPresenter): «Mis documentos» (user's decision of
   * 2026-11-21). Absent reads as false.
   */
  presenting?: boolean;
  /**
   * For a document the reader presents, the amendments that wait for its
   * presenters' answer now (presented, undecided, no answer yet and nothing
   * holding it back: positionBlocker); 0 otherwise.
   */
  awaitingAnswer?: number;
  /**
   * Of the amendments the reader sees, those its member signs, main author
   * or co-author («Mis enmiendas», UXM-13): what «General» counts beside
   * the document and opens in «Enmiendas» with that filter. 0 for an
   * account with no member. Absent reads as 0.
   */
  ownAmendments?: number;
}

/**
 * GET /api/assemblies/[assembly]/control-sheet/notes: the account's own
 * general private notes (not anchored to a stretch of text) on what the
 * sheet shows it, for «Mis notas» (user's decision of 2026-11-21). Keyed by
 * the account (user id), never by member, and never part of
 * ControlSheetDto nor of any live message. Oldest first in each list.
 */
export interface ControlSheetNotesDto {
  /** Published documents the reader sees with general notes of its own. */
  documents: {
    documentId: string;
    notes: DocumentNoteDto[];
    /** Its notes anchored to the text, only counted: they open there. */
    anchored: number;
  }[];
  /** Amendments past draft the reader sees with notes of its own. */
  amendments: { amendmentId: string; notes: AmendmentNoteDto[] }[];
}

/** The main presenter's answer to one amendment, as the sheet reads it. */
export interface ControlSheetPositionDto {
  amendmentId: string;
  position: PositionDto;
}

/**
 * GET /api/assemblies/[assembly]/control-sheet (control_sheet:view or
 * control_sheet:edit): what the control sheet adds to the agenda, as the
 * reader may see it. The rows and their wording are worked out on the
 * client and for the Excel by shared/utils/controlSheet.ts.
 */
export interface ControlSheetDto {
  /**
   * The amendments the reader sees that the Mesa has put on screen in
   * session (amendments.firstProjectedAt): a pending one counts as treated
   * once there (amendmentAutoTreated).
   */
  projectedAmendmentIds: string[];
  /**
   * When the assembly first went into session; null before. An amendment
   * the Mesa settles from then on counts as treated.
   */
  sessionStartedAt: IsoDate | null;
  documents: ControlSheetDocumentDto[];
  /** Turns that took the floor (speaking or done), in the order they did. */
  turns: SpeakingTurnDto[];
  /** What the sheet noted about agenda items the reader gets. */
  itemRows: ControlSheetItemRowDto[];
  /** What the sheet noted about amendments the reader sees. */
  amendmentRows: ControlSheetAmendmentRowDto[];
  /**
   * The main presenter's answer to every amendment the reader sees that has
   * one: with a sheet key (`can.internal`) as soon as it is given, public
   * or not yet; for everyone else only once canSeePositions lets it read
   * them, as AmendmentDto.position everywhere else.
   */
  positions: ControlSheetPositionDto[];
  /**
   * Votes on agenda items the reader gets, voided ones too, oldest first
   * (the same as GET .../item-votes).
   */
  itemVotes: VoteDto[];
  /**
   * Whether each row was treated, as plain ids for every reader (user's
   * decision of 2026-11-19): never who marked it, when, nor the result by
   * hand. `itemIds`: agenda items the reader gets that the Mesa marked or
   * noted «Retirado» or «Decaído», never one still waiting for a vote
   * (itemsAwaitingVote over the whole agenda); what their votes treat the
   * client reads from the votes. `amendmentIds`: amendments the reader sees
   * the Mesa marked, or that count as treated by themselves
   * (amendmentAutoTreated: no longer pending, or projected).
   */
  treated: { itemIds: string[]; amendmentIds: string[] };
  /**
   * With a sheet key (`can.internal`), the agenda items the reader gets
   * that still wait for a vote (itemsAwaitingVote over every non-draft
   * document, those it cannot see included: the set the 422
   * `control_sheet_awaiting_vote` guard and the console read), so its sheet
   * never honours a mark on one. Null for everyone else, who reads the
   * treated items from `treated` (already without them) and must not learn
   * of a document it cannot see.
   */
  awaitingItemIds: string[] | null;
  can: {
    /**
     * A sheet key (canViewControlSheet): reads what the sheet notes, its
     * turns and its history. Everyone else reads only the public part
     * (user's decision of 2026-11-19): `turns`, `itemRows` and
     * `amendmentRows` come empty, `sessionStartedAt` null, and `positions`
     * only where the reader reads the answers anywhere (canSeePositions);
     * whether each row was treated reaches it through `treated` alone.
     */
    internal: boolean;
    /** control_sheet:edit. */
    edit: boolean;
    /** session:moderate: the Mesa's marks. */
    moderate: boolean;
  };
}

// Seating ------------------------------------------------------------------

/**
 * The platform member a seating group stands for (`members.intranetId`),
 * with the university the roll call reads (compareRollCall).
 */
export interface SeatingMemberRefDto extends MemberRef {
  university: string | null;
}

/**
 * A group of the seating view: an Intranet account that registered
 * attendees, the Mesa, or one made by hand. Its colour comes from `kind`
 * and `intranetType` together (seatingGroupColour).
 */
export interface SeatingGroupDto {
  id: string;
  source: SeatingGroupSource;
  kind: SeatingGroupKind;
  /** `users.type` as the Intranet sent it; null for the Mesa and manual groups. */
  intranetType: string | null;
  category: SeatingGroupCategory | null;
  acronym: string;
  name: string;
  member: SeatingMemberRefDto | null;
  /** The cached logo, served by this platform; null without one. */
  imageUrl: string | null;
  /** The Intranet's place of a CEA office; null otherwise. */
  order: number | null;
  /** The Intranet no longer lists it. */
  goneAt: IsoDate | null;
  /** Lock token for PATCH .../seating/groups/[group]. */
  updatedAt: IsoDate;
}

/**
 * A person who may take a seat. Names and photos are personal data: only
 * seating readers get them, and never in events, logs or other exports.
 */
export interface SeatingPersonDto {
  id: string;
  groupId: string;
  source: SeatingPersonSource;
  /** Null for a placeholder («Plaza sin nombre»). */
  firstName: string | null;
  surname: string | null;
  /** A cargo such as «Presidencia de la Mesa». */
  label: string | null;
  status: SeatingPersonStatus;
  /** False for «No necesita asiento». */
  needsSeat: boolean;
  /** The Intranet no longer lists them («Ya no inscrito»). */
  goneAt: IsoDate | null;
  /** A platform account, for the Mesa. */
  userId: string | null;
  /**
   * The cached photo, served by this platform; null without one, and always
   * once the retention deleted the plan's photos.
   */
  photoUrl: string | null;
  /** Order inside the group. */
  position: number;
  /** Lock token for PATCH .../seating/people/[person]. */
  updatedAt: IsoDate;
}

/** Who sits on a seat (a seat id of the layout). */
export type SeatingAssignmentDto = SeatAssignment;

/** How the last read of the Intranet's attendees went. */
export interface SeatingSyncDto {
  /** Null before the first sync. */
  status: SeatingSyncStatus | null;
  at: IsoDate | null;
  /** The Intranet event's name, for the header. */
  eventName: string | null;
}

/**
 * GET /api/assemblies/[assembly]/seating (seating:view or seating:edit;
 * never with ?view=room): the room and who sits where. An assembly without
 * a plan answers an empty one (`planId` and `layout` null).
 */
export interface SeatingPlanDto {
  planId: string | null;
  layout: SeatingLayout | null;
  /** Lock token for PUT .../seating/layout; null without a layout. */
  layoutUpdatedAt: IsoDate | null;
  /** The template the layout was generated from (layout.template). */
  template: SeatingTemplate | null;
  groups: SeatingGroupDto[];
  people: SeatingPersonDto[];
  assignments: SeatingAssignmentDto[];
  sync: SeatingSyncDto;
  /** Another assembly whose Intranet attendees this plan reads; null: its own. */
  sourceAssemblyId: string | null;
  /**
   * When the attendees' photos were deleted (30 days after the assembly
   * closed); null while they are kept, and for a plan where no person has
   * a photo version (nothing was deleted). Every `photoUrl` is null after
   * the purge.
   */
  photosRemovedAt: IsoDate | null;
  can: {
    /** seating:edit, while the assembly is writable (assemblyWritable). */
    edit: boolean;
  };
}

/**
 * PUT /api/assemblies/[assembly]/seating/layout (seating:edit). `updatedAt`
 * is the layout's token as read: a stale one answers 409 `seating_stale`
 * with SeatingLayoutStaleData. Null is valid only while the assembly has no
 * layout yet; a null token when one exists is stale too (never the early
 * return of assertOptimisticLock, which would overwrite it). Removing or
 * disabling occupied seats answers 409 `seating_seats_occupied` with
 * SeatingSeatsOccupiedData unless `releaseSeats` confirms every one of them
 * (the seats and people that 409 named): those people then go back to the
 * tray. Anyone seated there since answers the same 409 again, with the new
 * list. Returns SeatingLayoutResultDto.
 */
export interface SeatingLayoutBody {
  layout: SeatingLayout;
  updatedAt: IsoDate | null;
  releaseSeats?: SeatingAssignmentDto[];
}

export interface SeatingLayoutResultDto {
  layout: SeatingLayout;
  layoutUpdatedAt: IsoDate;
  /** Who lost their seat with the edit (they are in the tray now). */
  released: SeatingAssignmentDto[];
}

/** `data` of the 409 `seating_stale` of PUT .../seating/layout. */
export interface SeatingLayoutStaleData {
  layout: SeatingLayout | null;
  layoutUpdatedAt: IsoDate | null;
}

/** `data` of the 409 `seating_seats_occupied`: the seats and their people. */
export interface SeatingSeatsOccupiedData {
  seats: SeatingAssignmentDto[];
}

/**
 * POST /api/assemblies/[assembly]/seating/assignments (seating:edit): up to
 * 600 seat changes, all or none. Each seat is compared with `expected`; a
 * mismatch answers 409 `seating_stale` with SeatingAssignmentsStaleData.
 * A person named in `next` who sits on a seat the batch does not empty
 * (an op for that seat with another `next`) answers the same 409, naming
 * that seat: a batch moves someone only by emptying their seat too, as
 * assignmentOps does. Returns every assignment of the plan.
 */
export interface SeatingAssignmentsBody {
  ops: SeatingAssignmentOp[];
}

export interface SeatingAssignmentsResultDto {
  assignments: SeatingAssignmentDto[];
}

/** `data` of the 409 `seating_stale` of an assignment batch. */
export interface SeatingAssignmentsStaleData {
  /** The conflicting seats and who sits there now. */
  seats: { seatId: string; personId: string | null }[];
  /** Seats someone was sent to that the layout no longer has or disabled. */
  unavailableSeatIds: string[];
  /**
   * People sent to a seat whom it may not seat: the plan no longer has them
   * (deleted meanwhile), or they were marked «No necesita asiento».
   */
  unknownPersonIds: string[];
}

/** What a sync changed, counts only. */
export interface SeatingSyncCounts {
  groups: { created: number; updated: number; gone: number; back: number };
  people: { created: number; updated: number; gone: number; back: number };
}

/**
 * POST /api/assemblies/[assembly]/seating/sync (seating:edit), no body. It
 * makes the plan (with the Mesa) if there is none. Within a minute of the
 * last call to the Intranet, whatever it answered, it answers the stored
 * plan without calling it again (`called` false, `counts` null). How the
 * call went is `plan.sync.status`, always with a 200:
 * - `ok`: groups and people synced (`counts`);
 * - `not_found`: no Intranet event carries the assembly's type and number
 *   (say so, and offer another assembly's attendees: PUT .../source);
 * - `unavailable`: the Intranet does not have the route yet: the plan works
 *   with groups made by hand, and nothing is worth a notice;
 * - `failed`: the Intranet did not answer as it should (retry later);
 * - `unconfigured`: no Intranet URL.
 * Only `ok` changes groups and people; `counts` is null otherwise.
 */
export interface SeatingSyncResultDto {
  called: boolean;
  counts: SeatingSyncCounts | null;
  plan: SeatingPlanDto;
}

/** POST /api/assemblies/[assembly]/seating/groups (seating:edit). */
export interface SeatingGroupCreateBody {
  acronym: string;
  name: string;
  /** `other` when left out; never `mesa`. */
  kind?: SeatingManualGroupKind;
  memberId?: string | null;
}

/**
 * PATCH .../seating/groups/[group] (seating:edit): only groups made by
 * hand, and the Mesa's kind never changes. Returns SeatingGroupDto; a stale
 * `updatedAt` answers 409 `seating_stale` with SeatingGroupStaleData.
 */
export interface SeatingGroupUpdateBody {
  updatedAt: IsoDate;
  acronym?: string;
  name?: string;
  kind?: SeatingManualGroupKind;
  memberId?: string | null;
}

/**
 * POST .../seating/people (seating:edit): a person added by hand, or a seat
 * kept without a name. Returns SeatingPersonDto.
 */
export type SeatingPersonCreateBody =
  | {
      source: "manual";
      groupId: string;
      firstName: string;
      surname?: string | null;
      label?: string | null;
      needsSeat?: boolean;
      userId?: string | null;
    }
  | {
      source: "placeholder";
      groupId: string;
      label?: string | null;
      needsSeat?: boolean;
    };

/**
 * PATCH .../seating/people/[person] (seating:edit). Intranet people take
 * only `needsSeat`, `label` and `position`; names and `userId` are for the
 * ones added by hand and placeholders (a placeholder given a first name
 * becomes a person added by hand). «No necesita asiento» (`needsSeat`
 * false) frees the person's seat in the same write. Returns
 * SeatingPersonResultDto; a stale `updatedAt` answers 409 `seating_stale`
 * with SeatingPersonStaleData.
 */
export interface SeatingPersonUpdateBody {
  updatedAt: IsoDate;
  needsSeat?: boolean;
  label?: string | null;
  position?: number;
  firstName?: string;
  surname?: string | null;
  userId?: string | null;
}

export interface SeatingPersonResultDto {
  person: SeatingPersonDto;
  /** The seat it freed («No necesita asiento»); empty otherwise. */
  released: SeatingAssignmentDto[];
}

/** `data` of the 409 `seating_stale` of PATCH .../seating/groups/[group]. */
export interface SeatingGroupStaleData {
  group: SeatingGroupDto;
}

/** `data` of the 409 `seating_stale` of PATCH .../seating/people/[person]. */
export interface SeatingPersonStaleData {
  person: SeatingPersonDto;
}

/** DELETE .../seating/groups/[group] and .../people/[person]. */
export interface SeatingDeleteResultDto {
  /** The seats it freed. */
  released: SeatingAssignmentDto[];
}

/**
 * PUT /api/assemblies/[assembly]/seating/source (seating:edit): read
 * another assembly's Intranet attendees (an AGE without an Intranet event
 * of its own), or null for its own. `expected` is the source the client
 * read, compared as it is (null is a value: the plan's own attendees, or
 * no plan yet): another one answers 409 `seating_stale`.
 */
export interface SeatingSourceBody {
  sourceAssemblyId: string | null;
  expected: string | null;
}

export interface SeatingSourceResultDto {
  sourceAssemblyId: string | null;
}

/** `data` of the 409 `seating_stale` of PUT .../seating/source. */
export interface SeatingSourceStaleData {
  sourceAssemblyId: string | null;
}

export interface EventDto {
  id: string;
  type: string;
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  /**
   * The person who did it. Null too when they acted for an executive area
   * the account may not see (MemberRef): the name would say which area.
   */
  actorName: string | null;
  actorMember: MemberRef | null;
  /**
   * The office the actor acted as, in an event only the staff records
   * (validations, corrections, admission, votes, the Mesa's decisions...):
   * «por la Secretaría», «por la Presidencia» or «por la Mesa» (SEG-6).
   * Then whoever may not see the executive cargos reads no actor at all
   * (`actorName` and `actorMember` null) rather than the generic "CEA".
   * Null or absent otherwise (and from a server of an earlier release).
   */
  actorOffice?: ActorOffice | null;
  /**
   * The real Admin when it was done while acting as the actor's account.
   * Filled only for that account and for Admins; absent or null otherwise.
   */
  impersonatedBy?: UserRef | null;
  createdAt: IsoDate;
}

/**
 * Where in a document the Mesa is: a block of its text, or a page of its
 * PDF, and how far into it (0 at its top, 1 at its bottom). Relative to the
 * block or page, so screens of any size line up.
 */
export type LiveScrollAnchor =
  | { block: string; offset: number }
  | { page: number; offset: number };

/**
 * Where the Mesa has the document in debate scrolled: the `scroll` event of
 * GET .../live, GET .../live-scroll (the last one) and the body of POST
 * .../live-scroll (session:moderate), without `at` there.
 */
export interface LiveScrollDto {
  documentId: string;
  anchor: LiveScrollAnchor;
  at: IsoDate;
}

export type LiveScrollBody = Omit<LiveScrollDto, "at">;

/**
 * A point of the document in debate: the block of text or the page it
 * falls in and where inside it, as fractions of its box (0 to 1), so it
 * lands on the same place on any screen.
 */
export type LivePoint =
  | { block: string; x: number; y: number }
  | { page: number; x: number; y: number };

/**
 * What the Mesa's pointer does on the document in debate (user's decision
 * of 2026-11-18): it moves (null: it left the document), clicks (the
 * projection draws ripples), draws a stroke (sent piece by piece under one
 * id; `end` closes it, `pinned` keeps it until cleared instead of letting
 * it fade), selects text (a text document: the projection highlights the
 * same words; null drops it) or clears the strokes and the selection.
 */
/**
 * A stretch of a text document: from a block and a character offset into
 * its text as it shows to another, so it lands on the same words.
 */
export interface LiveTextSpan {
  start: { blockId: string; offset: number };
  end: { blockId: string; offset: number };
}

export type LivePointerEvent =
  | { type: "move"; point: LivePoint | null }
  | { type: "select"; span: LiveTextSpan | null }
  | { type: "click"; point: LivePoint }
  | {
      type: "stroke";
      id: string;
      points: LivePoint[];
      end: boolean;
      pinned: boolean;
    }
  | { type: "clear" };

/**
 * POST .../live-pointer (session:moderate), and the `pointer` event of
 * GET .../live with `at`. Never stored nor recorded.
 */
export interface LivePointerBody {
  documentId: string;
  events: LivePointerEvent[];
}

export interface LivePointerDto extends LivePointerBody {
  at: IsoDate;
}

/**
 * How the room follows a secret vote's count (user's decision of
 * 2026-11-19): `live`, ballot by ballot, or `end`, only with the result.
 */
export type LiveTallyReveal = "end" | "live";

/** The ballots of a secret vote counted so far. */
export interface LiveTallyCounts {
  inFavor: number;
  against: number;
  blank: number;
  invalid: number;
}

/**
 * A secret vote the Mesa is counting, announced on the projection (user's
 * decisions of 2026-11-18 and 2026-11-19): what is voted (`subject`, which
 * the projection names from what the room may read; no id for an
 * admission decision, which has no row yet), the question the Mesa wrote
 * (an agenda item's vote only, dropped by the server when the public does
 * not read the item's title), the method, how the count is shown and, in
 * `live`, the running count (`counts`, null in `end`). `present` is the
 * base the Mesa counts on (the latest headcount), null without one. Never
 * stored: the vote is recorded as usual once counted, and its result takes
 * over.
 */
export interface LiveTally {
  subject: { type: VoteSubject; id: string | null } | null;
  question: string | null;
  method: VoteMethod;
  reveal: LiveTallyReveal;
  counts: LiveTallyCounts | null;
  /**
   * A vote between alternatives counted ballot by ballot (user's decision
   * of 2026-11-21): each option's ballots, in order (A, B…), with `counts`
   * keeping the blank and invalid ones (in favour and against 0). Null or
   * absent on any other vote.
   */
  options?: number[] | null;
  /**
   * An election whose count the Mesa shows (user's decision of
   * 2026-11-21): its candidates, posts and rule and each candidate's votes
   * as they are entered, with `counts` keeping the blank and invalid
   * ballots (in favour and against 0). Null or absent on any other vote.
   */
  election?: LiveTallyElection | null;
  /**
   * The amendments a vote on several puts to the room (user's decision of
   * 2026-12-02): a bloc's, or each alternative's in order (A, B…), by id,
   * as VoteDto's `blocAmendmentIds` and `options[].amendmentIds`. The
   * projection names them with its own words and the codes it reads (only
   * published amendments), never in the language of the Mesa's console.
   * Null or absent on any other vote.
   */
  group?: LiveTallyGroup | null;
  present: number | null;
  majority: Majority;
}

/** The amendments a bloc or alternatives vote being counted puts to the room. */
export type LiveTallyGroup =
  | { kind: "bloc"; amendmentIds: string[] }
  | { kind: "alternatives"; options: string[][] };

/** An election being counted (LiveTally.election). */
export interface LiveTallyElection {
  candidates: string[];
  /** Each candidate's votes, in order. */
  counts: number[];
  /**
   * Ballots that marked someone, when a ballot may mark several (the votes
   * cast are these plus the blank ones); null when each marks one.
   */
  ballots: number | null;
  posts: number;
  maxChoices: number;
  rule: ElectionRule;
}

/** POST .../live-tally (session:moderate): the announcement, or null when it ends. */
export interface LiveTallyBody {
  tally: LiveTally | null;
}

/**
 * POST /api/assemblies/[assembly]/projection-control: a session console
 * beats while open, takes control of the projection or says goodbye.
 */
export interface ProjectionControlBody {
  /** The console's browser tab (CONSOLE_TAB_HEADER_NAME carries the same). */
  tabId: string;
  action: "beat" | "take" | "leave";
}

/**
 * Who controls the projection (user's decision of 2026-11-19): one console
 * tab decides what is on screen; every other works on its own and records
 * without projecting.
 */
export interface ProjectionControlDto {
  /** The holder, or null while no console is open. */
  holder: {
    /** Its account's name (intranet's, else Google's). */
    name: string;
    /** It is the caller's own tab. */
    you: boolean;
    /** Another tab of the caller's account. */
    sameAccount: boolean;
  } | null;
  /** Open consoles, the holder's included. */
  consoles: number;
}

/** The `tally` event of GET .../live, and GET .../live-tally. */
export interface LiveTallyDto extends LiveTallyBody {
  at: IsoDate;
}

/** Server-sent event pushed on GET /api/assemblies/[assembly]/live. */
export interface LiveEventDto {
  entityType: string;
  entityId: string;
  /** An event of the catalogue or a live-only notice (`poll`, …): MAN-7. */
  type: LiveType;
  documentId?: string;
}

// Session and exports (ARQ-48) ----------------------------------------------

/**
 * GET /api/auth/session, for the global auth middleware: whether the request
 * is signed in. `user` is the effective user (the account acted as while an
 * Admin impersonates it, `impersonating`); the rest comes from GET /api/me.
 */
export interface SessionDto {
  authenticated: true;
  impersonating: boolean;
  user: {
    id: string;
    name: string;
    email: string;
    image: string | null;
    university: string | null;
    initials: string | null;
    role: string | null;
    isAdmin: boolean;
  } | null;
}

/** Where a PDF export stands (GET /api/exports/[jobId]/status). */
export type ExportJobStatus = "pending" | "processing" | "done" | "failed";

/** GET /api/exports/[jobId]/status. */
export interface ExportJobStatusDto {
  jobId: string;
  status: ExportJobStatus;
}

/** The answer of a request that queues a PDF export: the job to ask about. */
export interface ExportJobDto {
  jobId: string;
}

// Admin roles ---------------------------------------------------------------

/** A role of GET /api/admin/roles (`data`), by name. */
export interface RoleDto {
  id: string;
  name: string;
  description: string | null;
  /** A role of the platform (SYSTEM_ROLES): it cannot be renamed nor deleted. */
  isSystem: boolean;
}

/** GET /api/admin/roles. */
export interface RolesDto {
  data: RoleDto[];
}

// Admin users ---------------------------------------------------------------

/**
 * A row of GET /api/admin/users (`items`), also returned by the endpoints
 * that change one user so the client can replace it in place
 * (server/utils/auth/adminUsers.ts, ADMIN_USER_COLUMNS).
 */
export interface AdminUserDto {
  /** better-auth id. */
  id: string;
  name: string;
  email: string;
  /** The stored photo's URL, or null (MeDto.image). */
  image: string | null;
  roleId: string | null;
  /** The member the account acts for (users.memberId). */
  memberId: string | null;
  /** Intranet data from the last successful role lookup. */
  externalRole: string | null;
  externalName: string | null;
  externalInitials: string | null;
  university: string | null;
  /** The last successful role lookup; a failed one never moves it. */
  lastRoleSyncAt: IsoDate | null;
  /**
   * When the account lost access to the platform (the Intranet deleted it);
   * null while it has access. It comes back by itself when the Intranet
   * knows the account again on a sign-in.
   */
  accessRevokedAt: IsoDate | null;
  /** Why it lost access; null exactly when `accessRevokedAt` is. */
  accessRevokedReason: AccessRevokedReason | null;
  createdAt: IsoDate;
  role: { id: string; name: string } | null;
  member: MemberRef | null;
  /**
   * What its avatar reads without a photo (accountAvatarText): its
   * university's acronym, or the acronym of the member it acts for. null
   * leaves the initials of its name.
   */
  avatarText: string | null;
  /** Permissions granted on top of the role (user_permissions), in catalog order. */
  extraPermissions: PermissionKey[];
  /**
   * It used the platform in the last ONLINE_WINDOW_MINUTES (a request or a
   * live stream's heartbeat; kept in memory only, false after a restart).
   */
  online: boolean;
}

/**
 * Keyset position of the users list: the last row's name and id (it is
 * ordered by name, then id). Travels encoded as an opaque string
 * (encodeAdminUsersCursor / decodeAdminUsersCursor in
 * shared/utils/schemas/adminUsers.ts).
 */
export interface AdminUsersCursor {
  name: string;
  /** better-auth id. */
  id: string;
}

/** GET /api/admin/users query, as parsed by adminUsersQuerySchema. */
export interface AdminUsersQuery {
  /** Opaque on the wire (the previous page's nextCursor); parsed into its position. */
  cursor?: AdminUsersCursor;
  /** 1..ADMIN_USERS_MAX_LIMIT, default ADMIN_USERS_PAGE_DEFAULT_LIMIT. */
  limit: number;
  /** Default `all`. */
  access: AdminUsersAccessFilter;
  /**
   * Part of the name, the email, the intranet initials or the acronym or
   * name of the member the account acts for; blank is no search.
   */
  q?: string;
  /** A role's id: only the accounts that hold it. */
  role?: string;
}

/** GET /api/admin/users: a page of accounts, by name. */
export interface AdminUsersPageDto {
  items: AdminUserDto[];
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

/** An address whose Google account is not the one its user signs in with. */
export interface IdentityConflictDto {
  id: string;
  /** The address both claim. */
  email: string;
  /** When the new account first tried to sign in. */
  createdAt: string;
  /** The user that holds the address. */
  user: { id: string; name: string; roleName: string | null };
  /**
   * Whether `same_account` is possible: not when the new Google account
   * already is another user here, which was renamed to this address. Usuarios
   * offers `release_address` then.
   */
  canRelink: boolean;
}

/** GET /api/admin/identity-conflicts: the open ones, oldest first. */
export interface IdentityConflictsDto {
  items: IdentityConflictDto[];
}

/** POST /api/admin/identity-conflicts/[id]/resolve. */
export interface IdentityConflictResolveBody {
  resolution: IdentityResolution;
}

/**
 * PUT /api/admin/users/[id]/permissions (the user's own grants) and PUT
 * /api/admin/roles/[id]/permissions (what the role grants): the whole set,
 * an empty list removing every key. A key outside the catalog
 * (PermissionKey) answers 422 with `data.unknown`.
 */
export interface PermissionsBody {
  permissions: string[];
}

// Impersonation ------------------------------------------------------------

/**
 * A user as the activity and impersonation lists name them: the intranet
 * name when known, otherwise the Google name (coalesce(external_name, name)).
 * Never carries the email.
 */
export interface UserRef {
  id: string;
  name: string;
}

/**
 * POST /api/admin/users/[id]/impersonate: the Admin starts acting as the
 * account `[id]` (better-auth id). Admin only (real role), never as itself
 * (422) nor as another Admin (403), never nested (409).
 */
export interface ImpersonationStartBody {
  /** Why the Admin needs it: 1..IMPERSONATION_REASON_MAX_LENGTH characters, one line. */
  reason: string;
}

/**
 * One impersonation (an impersonations row). Returned by POST
 * /api/admin/users/[id]/impersonate, and shown to the account acted as in
 * "Mi actividad" (MeActivityPageDto.recentImpersonations, items of kind
 * `impersonation`).
 */
export interface ImpersonationDto {
  id: string;
  /** The real Admin; null if that account no longer exists. */
  admin: UserRef | null;
  /** The account acted as; null if it no longer exists. */
  target: UserRef | null;
  /** The reason the Admin gave. */
  reason: string;
  startedAt: IsoDate;
  /** Fixed on start: start + IMPERSONATION_TTL_MINUTES, or the Admin's session end if sooner. */
  expiresAt: IsoDate;
  /** When it ended; null while open. An expiry closed lazily ends at expiresAt. */
  endedAt: IsoDate | null;
  endReason: ImpersonationEndReason | null;
  /** Open and not expired at the time of the response. */
  active: boolean;
}

/** GET /api/admin/impersonations item (Admin only): adds where it came from and what was done. */
export interface AdminImpersonationDto extends ImpersonationDto {
  /** The account acted as, with its member and current role name. */
  target: (UserRef & { member: MemberRef | null; role: string | null }) | null;
  /** The Admin's client when it started. */
  ipAddress: string | null;
  userAgent: string | null;
  /**
   * Events plus audit rows recorded under it (impersonation_id), without
   * its own impersonation.* rows. Drill down with GET
   * /api/admin/activity?impersonation=<id>.
   */
  actionCount: number;
}

/**
 * GET /api/admin/impersonations query, as parsed by
 * adminImpersonationQuerySchema. Newest first, keyset on (started_at, id).
 */
export interface AdminImpersonationQuery {
  /** Started by this Admin (better-auth user id). */
  admin?: string;
  /** On this account (better-auth user id). */
  target?: string;
  /** true: only open and not expired; false: only ended or expired. */
  active?: boolean;
  /** Opaque on the wire (the previous page's nextCursor); parsed into its position. */
  cursor?: ActivityCursor;
  /** 1..ADMIN_ACTIVITY_MAX_LIMIT, default ACTIVITY_PAGE_DEFAULT_LIMIT. */
  limit: number;
}

export interface AdminImpersonationPageDto {
  items: AdminImpersonationDto[];
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

// Activity -----------------------------------------------------------------

/**
 * Keyset position of an activity list: the last item's time and id. `at`
 * is the database timestamp with microseconds (clock_timestamp()), as text:
 * a JS Date would drop them and skip rows. Travels encoded as an opaque
 * string (encodeActivityCursor / decodeActivityCursor in
 * shared/utils/schemas/activity.ts).
 */
export interface ActivityCursor {
  /** ISO 8601 in UTC with up to microseconds, e.g. "2026-11-05T10:15:30.123456Z". */
  at: string;
  /** The row id (cuid2), unique across events, audit_log and impersonations. */
  id: string;
}

/** Who did something, in an activity item. */
export interface ActivityActorDto extends UserRef {
  /** The member the account acted for at the time (events only; null for audit rows). */
  member: MemberRef | null;
}

/** What an activity item is about. */
export interface ActivityTargetDto {
  /**
   * events.entity_type (assembly, agenda_item, document, amendment, vote,
   * decision, live, speakers) or audit_log.target_type (AuditTargetType);
   * `user` for items of kind impersonation.
   */
  type: string;
  /** events.entity_id or audit_log.target_id. */
  id: string;
  /**
   * Human label: the document title, the amendment code, the agenda item
   * title, the user's name, the role name, the member acronym. null when
   * unknown or not available.
   */
  label: string | null;
  /** The assembly it belongs to, for links and filters. */
  assembly: AssemblyRef | null;
  /** The document it belongs to (documents and amendments), for links. */
  document: { id: string; slug: string; title: string } | null;
  /**
   * false when the viewer can no longer see it, or it was deleted: the item
   * keeps its type, time and assembly, with label, document and payload
   * emptied ("Acción sobre un elemento que ya no puedes ver").
   */
  available: boolean;
}

/** Where an access came from. Only the account's own rows and Admins see it. */
export interface ActivityAccessDto {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * One row of an activity list: an event (the assembly history), an
 * audit_log row, or an impersonation window. Lists are newest first and
 * paged by (at, id).
 */
export interface ActivityItemDto {
  /** The row id (events.id, audit_log.id or impersonations.id). Key lists by `${kind}:${id}`. */
  id: string;
  kind: ActivityKind;
  at: IsoDate;
  /**
   * events.type (EVENT_TYPES), audit_log.action (AUDIT_ACTIONS), or
   * IMPERSONATION_SESSION_ACTION for kind impersonation. UI label:
   * `activity.actions.<action>`, falling back to `activity.actions.other`.
   */
  action: string;
  /** activityCategory(kind, action). */
  category: ActivityCategory;
  /** audit_log.source; "user" for events and impersonations. */
  source: AuditSource;
  /**
   * Who did it (the account acted as, when impersonated); null for the
   * system or the intranet. For an office's act whose cargo the reader may
   * not see it is the generic "CEA" (GENERIC_EXECUTIVE_MEMBER_ID), kept for
   * older clients: `actorOffice` says who, and the timeline prints the
   * office alone (officeActNamesActor).
   */
  actor: ActivityActorDto | null;
  /**
   * The office an event was done as (eventActorOffice, SEG-6: «Lo hizo la
   * Secretaría»), on "Mi actividad". Absent or null otherwise.
   */
  actorOffice?: ActorOffice | null;
  /**
   * The real Admin when it was done while acting as `actor`. Only filled
   * for the account acted as and for Admins; everyone else sees null.
   */
  impersonatedBy: UserRef | null;
  /** The impersonation it was recorded under, with the same visibility as impersonatedBy. */
  impersonationId: string | null;
  target: ActivityTargetDto;
  /**
   * Kind event: the event payload, allowlisted per type and redacted for
   * the viewer (correction notes, positions). Kind audit: { before, after },
   * allowlisted per action. Kind impersonation: {}. Empty when the target
   * is not available.
   */
  payload: Record<string, unknown>;
  /** Kind impersonation: the session window. null otherwise. */
  impersonation: ImpersonationDto | null;
  /** IP and user agent: the viewer's own access rows (tab access) and Admins only. */
  access: ActivityAccessDto | null;
  /**
   * The row is attributed to the account by an approximation (a change to
   * the permissions of a role it is assumed to have held then): show
   * `activity.approximateRole`.
   */
  approximate: boolean;
}

export interface ActivityPageDto {
  items: ActivityItemDto[];
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

/** GET /api/me/activity response. */
export interface MeActivityPageDto extends ActivityPageDto {
  /**
   * Impersonations of this account started in the last
   * IMPERSONATION_NOTICE_DAYS days, newest first, whatever the tab: drives
   * the notice at the top of "Mi actividad".
   */
  recentImpersonations: ImpersonationDto[];
}

/**
 * GET /api/me/activity query, as parsed by meActivityQuerySchema. On the
 * wire, list filters repeat (`category=a&category=b`) or comma-separate.
 */
export interface MeActivityQuery {
  /** by | to | access | member (ME_ACTIVITY_TABS). `member` needs a linked member. */
  tab: MeActivityTab;
  /** Assembly slug ("80-ago") or id. */
  assembly?: string;
  category?: ActivityCategory[];
  /** Inclusive lower bound (ISO datetime with offset). */
  from?: IsoDate;
  /** Exclusive upper bound (ISO datetime with offset): the client sends the start of the next day. */
  to?: IsoDate;
  /** Opaque on the wire (the previous page's nextCursor); parsed into its position. */
  cursor?: ActivityCursor;
  /** 1..ME_ACTIVITY_MAX_LIMIT, default ACTIVITY_PAGE_DEFAULT_LIMIT. */
  limit: number;
}

/**
 * GET /api/admin/activity query (Admin only), as parsed by
 * adminActivityQuerySchema. Every filter is optional and they combine with
 * AND. On the wire, list filters repeat or comma-separate and booleans are
 * "1"/"true"/"0"/"false".
 */
export interface AdminActivityQuery {
  /** Done by this account (better-auth user id). */
  actor?: string;
  /** Done to this account: audit rows targeting it and impersonations of it. */
  target?: string;
  /** Either actor or target. */
  user?: string;
  /** Done while acting for this member (events.actor_member_id), or audit rows targeting it. */
  member?: string;
  /** Assembly slug or id. */
  assembly?: string;
  /** Exact event types or audit actions. */
  action?: string[];
  category?: ActivityCategory[];
  kind?: ActivityKind[];
  source?: AuditSource[];
  /** true: only rows done while impersonating; false: only rows that were not. */
  impersonated?: boolean;
  /** Only rows recorded under this impersonation (cuid2), plus its window. */
  impersonation?: string;
  /** Inclusive lower bound (ISO datetime with offset). */
  from?: IsoDate;
  /** Exclusive upper bound (ISO datetime with offset). */
  to?: IsoDate;
  /** Case-insensitive search over the actor's and target's name and email. */
  q?: string;
  /** Opaque on the wire (the previous page's nextCursor); parsed into its position. */
  cursor?: ActivityCursor;
  /** 1..ADMIN_ACTIVITY_MAX_LIMIT, default ACTIVITY_PAGE_DEFAULT_LIMIT. */
  limit: number;
}

// Statistics (stats:view) ---------------------------------------------------

/**
 * Reading of one account or member over an assembly: what it marked as read
 * among the published documents and amendments it does not present itself.
 * `changed` were marked on an earlier revision.
 */
export interface StatsReadingDto {
  documents: number;
  documentsRead: number;
  documentsChanged: number;
  amendments: number;
  amendmentsRead: number;
  amendmentsChanged: number;
  /** The latest mark in the assembly, if any. */
  lastReadAt: IsoDate | null;
}

/**
 * How long one account or member had the published documents open
 * (document_views): how many of those it has to read it opened, the times
 * and the seconds it had any published document on show.
 */
export interface StatsOpeningDto {
  /** Published documents it does not present itself. */
  documents: number;
  /** Of those, the ones it opened at least once. */
  opened: number;
  /** Times it opened a published document, its own included. */
  views: number;
  /** Seconds it had a published document on show, its own included. */
  seconds: number;
  lastOpenedAt: IsoDate | null;
}

/** One account in the statistics of an assembly. */
export interface StatsAccountDto {
  id: string;
  name: string;
  /** The stored photo's URL, or null (MeDto.image). */
  image: string | null;
  /** What its avatar reads without a photo (AdminUserDto.avatarText). */
  avatarText: string | null;
  role: string | null;
  memberId: string | null;
  /** The account lost access (deleted in the Intranet). */
  revoked: boolean;
  /** It used the platform lately (AdminUserDto.online). */
  online: boolean;
  /** Sign-ins ever recorded (audit `auth.sign_in`) and the latest one. */
  signIns: number;
  lastSignInAt: IsoDate | null;
  reading: StatsReadingDto;
  opening: StatsOpeningDto;
  /** Amendments of the assembly this account wrote, drafts included. */
  amendmentsWritten: number;
  /** Amendments and documents of the assembly this account sent. */
  amendmentsSubmitted: number;
  documentsSubmitted: number;
}

/** Amendments presented by a member (any author), by how they ended. */
export type StatsAmendmentOutcomes = Record<
  Exclude<AmendmentStatus, "draft">,
  number
>;

/** One member in the statistics of an assembly. */
export interface StatsMemberDto {
  member: MemberRef & { university: string | null; active: boolean };
  /** Accounts that act for the member. */
  accounts: number;
  /** Documents it presents (main or co-presenter), drafts left out. */
  documentsPresented: number;
  /** Of those, sent after their internal deadline (`dueAt`). */
  documentsLate: number;
  /** Amendments it presents (any author), drafts left out. */
  amendmentsPresented: number;
  /** Of those, the ones it presents as main author. */
  amendmentsMain: number;
  /** Of those, presented out of time. */
  amendmentsLate: number;
  amendmentOutcomes: StatsAmendmentOutcomes;
  /** Reading of the account of the member that read most. */
  reading: StatsReadingDto;
  /** Opening of all its accounts together. */
  opening: StatsOpeningDto;
  /** Headcounts of the assembly and how the member was in each. */
  headcounts: {
    taken: number;
    inRoom: number;
    delegated: number;
    received: number;
  };
  /** Turns it spoke (done or speaking) and for how long, in seconds. */
  speakingTurns: number;
  speakingSeconds: number;
}

/** One published document and how many read it. */
export interface StatsDocumentDto {
  id: string;
  slug: string;
  title: string;
  kind: DocumentKind;
  presenter: MemberRef | null;
  /** Accounts and members that marked it as read on its current revision. */
  readers: number;
  readerMembers: number;
  /** Accounts that marked an earlier revision. */
  changed: number;
  amendments: number;
  /** Accounts and members that opened it, how often and for how long. */
  openedBy: number;
  openedByMembers: number;
  views: number;
  seconds: number;
}

/** GET /api/admin/stats?assembly= (stats:view). */
export interface StatsDto {
  assembly: AssemblyRef;
  totals: {
    documents: number;
    amendments: number;
    accounts: number;
    /** Accounts with at least one read mark in the assembly. */
    readingAccounts: number;
    /** Members with at least one account that marked something. */
    readingMembers: number;
    /** Accounts that opened at least one published document. */
    openingAccounts: number;
  };
  members: StatsMemberDto[];
  accounts: StatsAccountDto[];
  documents: StatsDocumentDto[];
}

/** One document or amendment as an account read it. */
export interface StatsReadItemDto {
  id: string;
  /** The document's title, or the amendment's code. */
  label: string;
  /** For an amendment: the title of its document. */
  documentTitle: string | null;
  /** The slug of the document (an amendment's document). */
  slug: string;
  state: ReadState;
  readAt: IsoDate | null;
  /** Presented by the account's member: it never counts as left to read. */
  own: boolean;
  /** For a document: times opened, seconds on show and the first time. */
  views: number;
  seconds: number;
  firstOpenedAt: IsoDate | null;
}

/** GET /api/admin/stats/users/[id]?assembly= (stats:view). */
export interface StatsAccountDetailDto {
  account: StatsAccountDto;
  member: MemberRef | null;
  documents: StatsReadItemDto[];
  amendments: StatsReadItemDto[];
}

// Email notifications (notification:manage) ----------------------------------

/** GET /api/admin/notifications. */
export interface NotificationSettingsDto {
  settings: NotificationSettings;
  /** For optimistic locking; null while nothing was stored. */
  updatedAt: IsoDate | null;
  /** The role names a `roles` notice may go to (roles.name). */
  roles: string[];
  smtp: {
    /** NUXT_SMTP_HOST and NUXT_SMTP_FROM_EMAIL are set. */
    configured: boolean;
    /** The sender's address, null while unconfigured. */
    from: string | null;
  };
  /** Deliveries of the last 24 hours by status. */
  lastDay: Record<EmailDeliveryStatus, number>;
}

/** PUT /api/admin/notifications. */
export interface NotificationSettingsBody {
  settings: NotificationSettings;
  updatedAt: IsoDate | null;
}

/** One email in the log of /admin/notificaciones, newest first. */
export interface EmailDeliveryDto {
  id: string;
  /** A NotificationKind, or "test". */
  kind: string;
  status: EmailDeliveryStatus;
  frequency: NotificationFrequency;
  reason: EmailSkipReason | null;
  /** The subject it went with; null until sent, and for viewers who may not read every document. */
  subject: string | null;
  recipient: { id: string; name: string } | null;
  attempts: number;
  /** The last SMTP error, shortened. */
  error: string | null;
  createdAt: IsoDate;
  sentAt: IsoDate | null;
}

/** POST /api/admin/notifications/test: sent to the caller's own address. */
export interface EmailTestResultDto {
  status: "sent" | "failed" | "skipped";
  reason: EmailSkipReason | null;
}

/**
 * GET .../package/status and POST .../package: the assembly's documentation
 * package (a ZIP of what is public), in one language, with or without the
 * Word versions of its texts.
 * - `ready`: the package of the current state can be downloaded.
 * - `building`: it is being built; `file` may still offer an earlier one.
 * - `failed`: the last build failed; asking again retries it.
 * - `idle`: not built yet, or out of date and nobody asked for it.
 * - `empty`: a part (`selection` in the request) that takes nothing.
 *
 * A part is zipped as it is downloaded, from the pieces the whole package's
 * build rendered: `ready` once they are all there (`file.bytes` is then
 * about its size), otherwise it follows that build.
 */
export interface AssemblyPackageStatusDto {
  status: "ready" | "building" | "failed" | "idle" | "empty";
  /**
   * The ZIP that can be downloaded now: the current one, or an earlier one
   * (`current` false) whose content is all still public.
   */
  file: { builtAt: IsoDate; bytes: number; current: boolean } | null;
  /** Pieces rendered so far while building, when known. */
  progress: { done: number; total: number } | null;
  /**
   * A part: the key its status and download take (`?filter=`), how many
   * documents and amendments it holds, and how many of the amendments asked
   * for by id it leaves out because they are not public.
   */
  part?: {
    key: string;
    documents: number;
    amendments: number;
    dropped: number;
  } | null;
}

/**
 * GET .../drive: the copy of the assembly's documentation in Google Drive
 * (server/utils/drive/*), for whoever manages assemblies. Read from the
 * database only, never from Google.
 *
 * - `configured`: this server has the account it writes with; without it
 *   nothing is copied, whatever is bound.
 * - `folderUrl`, `folderName`: the assembly's folder in the shared drive,
 *   once bound (its name as it was when bound).
 * - `boundAt`: when it was bound, the lock a bind or an unbind sends back
 *   (a sync never moves it).
 * - `syncedAt`: the last sync that finished.
 * - `lastError`: the code of the last failure, null after a sync that
 *   finished; `failures` counts them in a row, `failingSince` is the first.
 * - `folders`: the folders of the agenda's first level the copy writes
 *   into, `adopted` when a person had made it.
 */
export interface AssemblyDriveDto {
  configured: boolean;
  bound: boolean;
  folderUrl: string | null;
  folderName: string | null;
  boundAt: IsoDate | null;
  syncedAt: IsoDate | null;
  lastAttemptAt: IsoDate | null;
  /**
   * Whether the copy may have written into the bound folder: a sync ran or
   * failed for it, or one began writing there, also before «Dejar de
   * copiar» and the same folder bound again (the server's
   * DRIVE_COPY_WRITTEN). A draft with it has its copy retired.
   */
  copyWritten: boolean;
  lastError: DriveFailureCode | null;
  failures: number;
  failingSince: IsoDate | null;
  summary: {
    files: number;
    created: number;
    updated: number;
    renamed: number;
    moved: number;
    retired: number;
    covered: number;
    foldersCreated: number;
    foldersUpdated: number;
    foldersRetired: number;
  } | null;
  folders: {
    slot: string;
    name: string;
    url: string;
    adopted: boolean;
  }[];
}

/**
 * POST .../drive/folder: the binding after «Crear la carpeta». `created`:
 * the platform made the folder; false when it found one of the assembly's
 * already (number and type match), whose name `drive.folderName` gives.
 */
export interface AssemblyDriveFolderResultDto {
  drive: AssemblyDriveDto;
  created: boolean;
}

/**
 * GET /api/drive: whether the server has its Drive account, for the form
 * that creates an assembly (which offers its folder then). No call to
 * Google.
 */
export interface DriveStatusDto {
  configured: boolean;
}

/**
 * GET .../drive/preview: what a sync would do now, without doing it. Each
 * operation names the slot it is about and the name it would have.
 */
export interface AssemblyDrivePreviewDto {
  status: "ready" | "unbound" | "hidden";
  operations: {
    kind:
      | "folder_create"
      | "folder_adopt"
      | "folder_rename"
      | "folder_move"
      | "folder_retire"
      | "upload"
      | "update"
      | "rename"
      | "move"
      | "retire"
      | "covered"
      | "missing";
    slot: string;
    name: string;
    /** For `folder_adopt`: the name of the folder a person had made. */
    folderName?: string;
  }[];
}

/**
 * GET .../package/options: what the download's filters offer, as anyone
 * who sees only what is public reads it (every office as the generic
 * "CEA"). The documents come under the agenda items that gather them (an
 * automatic sub-item counts as its parent), in agenda order.
 */
export interface PackageOptionsDto {
  groups: {
    id: string;
    numbering: string;
    /** Null when the item carries the title of a document that is not public. */
    title: string | null;
    documentIds: string[];
  }[];
  documents: {
    id: string;
    title: string;
    reference: string | null;
    /**
     * The number of its own automatic sub-item ("17.1"), as the agenda
     * names it; null when it hangs from an ordinary item.
     */
    numbering: string | null;
    /** It has a text to download (a structured text or an uploaded PDF). */
    hasText: boolean;
    amendments: { id: string; code: string | null; authorIds: string[] }[];
  }[];
  /** Who signs the amendments. */
  authors: {
    id: string;
    acronym: string;
    name: string;
    kind: MemberKind;
    university: string | null;
  }[];
}
