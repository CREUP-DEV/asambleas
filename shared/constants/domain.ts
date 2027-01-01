/**
 * Enumerations of the assembly domain, shared by the database schema, the
 * API validation and the UI. See docs/design.md.
 */

export const ASSEMBLY_STATUSES = [
  "draft",
  "convened",
  "in_session",
  "closed",
] as const;
export type AssemblyStatus = (typeof ASSEMBLY_STATUSES)[number];

/** Allowed status transitions. Going back is possible except from draft. */
export const ASSEMBLY_STATUS_TRANSITIONS: Record<
  AssemblyStatus,
  AssemblyStatus[]
> = {
  draft: ["convened"],
  convened: ["draft", "in_session"],
  in_session: ["convened", "closed"],
  closed: ["in_session"],
};

export const MILESTONE_KEYS = [
  "convocation",
  "agenda_requests_close",
  "agenda_final",
  "documents_close",
  "reports_close",
  "documents_publish",
  "amendments_open",
  "amendments_close",
  "candidacies_close",
] as const;
export type MilestoneKey = (typeof MILESTONE_KEYS)[number];

export const MEMBER_KINDS = [
  "asociado",
  "sectorial",
  "executive",
  "other",
] as const;
export type MemberKind = (typeof MEMBER_KINDS)[number];

/**
 * The id of the generic presenter the server returns instead of an executive
 * area to accounts that may not see the areas (canSeeExecutiveMembers). It is
 * never the id of a `members` row: it has the shape of an entity id so bodies
 * that carry it validate, and the server refuses it or reads it as "the areas
 * already there", never as a member.
 */
export const GENERIC_EXECUTIVE_MEMBER_ID = "ceagenericexecutivemember";

/** The generic presenter itself (a MemberRef). Content, not UI: never translated. */
export const GENERIC_EXECUTIVE_MEMBER = {
  id: GENERIC_EXECUTIVE_MEMBER_ID,
  acronym: "CEA",
  name: "Comisión Ejecutiva Ampliada",
  kind: "executive",
} as const satisfies {
  id: string;
  acronym: string;
  name: string;
  kind: MemberKind;
};

/**
 * Amendments whose main author is an executive area are coded "CEA n" for
 * everyone, numbered per document across all the areas.
 */
export const EXECUTIVE_AMENDMENT_CODE_PREFIX = "CEA";

export const MEMBER_SOURCES = ["intranet", "manual"] as const;
export type MemberSource = (typeof MEMBER_SOURCES)[number];

export const DOCUMENT_KINDS = [
  "positioning",
  "resolution",
  "internal_motion",
  "executive_report",
  "regulation",
  "statutes",
  "budget",
  "accounts",
  "work_plan",
  "agreement",
  "report",
  "minutes",
  "candidacy",
  "venue",
  "other",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_FORMATS = ["structured", "file"] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export const DOCUMENT_STATUSES = [
  "draft",
  "submitted",
  "published",
  "withdrawn",
  "postponed",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/**
 * The statuses of a document the Secretaría has not published yet: a draft,
 * or presented and not validated (the console's «Sin publicar»). Only a
 * public document is put under debate in session (UXS-8, user's decision
 * of 2026-12-08: isPublicDocumentStatus, published or postponed), so these
 * and a withdrawn one are refused: `PUT .../live-state` answers 409
 * `document_not_published` for these, `document_withdrawn` for a
 * withdrawn one.
 */
export const UNPUBLISHED_DOCUMENT_STATUSES = [
  "draft",
  "submitted",
] as const satisfies readonly DocumentStatus[];

/** Whether a document waits for the Secretaría to publish it. */
export function isUnpublishedDocumentStatus(status: string): boolean {
  return (UNPUBLISHED_DOCUMENT_STATUSES as readonly string[]).includes(status);
}

/** From the lowest to the highest. */
export const MAJORITIES = ["simple", "absolute", "two_thirds"] as const;
export type Majority = (typeof MAJORITIES)[number];

/** Whether `majority` asks for fewer votes than `other` (MAJORITIES' order). */
export function isLowerMajority(majority: Majority, other: Majority): boolean {
  return MAJORITIES.indexOf(majority) < MAJORITIES.indexOf(other);
}

/**
 * What happens to an amendment the document's presenter accepts:
 * "incorporate" puts it in the text without a vote (regulations), "vote"
 * leaves it to the assembly like any other.
 */
export const ACCEPTED_AMENDMENT_RULES = ["incorporate", "vote"] as const;
export type AcceptedAmendmentRule = (typeof ACCEPTED_AMENDMENT_RULES)[number];

export interface DocumentKindDefaults {
  amendable: boolean;
  voted: boolean;
  /**
   * «Se firma»: a signed PDF is made from its text, with the signature of
   * whoever presents it (the Secretaría Ejecutiva for an acta). Never for a
   * document in `file` format.
   */
  signed: boolean;
  majority: Majority;
  acceptedAmendments: AcceptedAmendmentRule;
  /** Prefix of the reference assigned on admission, e.g. "RES 012/2026". */
  referencePrefix?: string;
}

/**
 * Kinds whose amendments follow the reform rules of RRI art. 65 (Estatutos
 * and regulations): a minimum amendment window (65.3), the amendments the
 * presenter accepts join the text (65.5) and the rest need an absolute
 * majority (65.5).
 */
export const REGULATION_DOCUMENT_KINDS: readonly DocumentKind[] = [
  "regulation",
  "statutes",
];

/**
 * The majority an amendment vote proposes: absolute in a reform of the
 * Estatutos or a regulation (RRI art. 65.5), simple otherwise (RRI art.
 * 18.3, RFAG art. 23.2). The Mesa may pick another one for each vote.
 */
export function amendmentVoteMajority(kind: DocumentKind): Majority {
  return REGULATION_DOCUMENT_KINDS.includes(kind) ? "absolute" : "simple";
}

/**
 * Defaults per document kind, all editable per document. Rules in force
 * (2025): agreements need two thirds (RFAG art. 23.1, RRI art. 18.2); in a
 * reform of the Estatutos or a regulation the amendments the presenter
 * accepts join the text (RRI art. 65.5), elsewhere every substantive
 * amendment is voted (RRI art. 18.6). The rest is usual practice.
 */
export const DOCUMENT_KIND_DEFAULTS: Record<
  DocumentKind,
  DocumentKindDefaults
> = {
  positioning: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "two_thirds",
    referencePrefix: "POS",
  },
  resolution: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "two_thirds",
    referencePrefix: "RES",
  },
  internal_motion: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "two_thirds",
    referencePrefix: "MI",
  },
  executive_report: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "two_thirds",
    referencePrefix: "IEJ",
  },
  regulation: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "incorporate",
    majority: "two_thirds",
  },
  statutes: {
    amendable: true,
    voted: true,
    signed: false,
    acceptedAmendments: "incorporate",
    majority: "two_thirds",
  },
  budget: {
    amendable: true,
    voted: true,
    signed: true,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  accounts: {
    amendable: false,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  work_plan: {
    amendable: false,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  agreement: {
    amendable: false,
    voted: true,
    signed: false,
    acceptedAmendments: "vote",
    // RFAG 2025 art. 23.1: two thirds of the valid votes. The 77.ª AGO
    // rejected the CANAE agreement with 18 for, 2 against and 10 abstentions.
    majority: "two_thirds",
  },
  report: {
    amendable: false,
    voted: false,
    signed: true,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  minutes: {
    amendable: false,
    voted: true,
    signed: true,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  // Not voted by themselves: candidacies and venues are elected in the vote
  // of their agenda item, an election among them (user's decisions of
  // 2026-11-21 and 2026-12-09, ENM-7). A document stored before keeps its
  // own «Se vota».
  candidacy: {
    amendable: false,
    voted: false,
    signed: false,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  venue: {
    amendable: false,
    voted: false,
    signed: false,
    acceptedAmendments: "vote",
    majority: "simple",
  },
  other: {
    amendable: false,
    voted: false,
    signed: false,
    acceptedAmendments: "vote",
    majority: "simple",
  },
};

/**
 * The kinds of amendment. Amendments to the whole text (returning the
 * document, an alternative text) were removed on 2026-11-17; their enum
 * values stay in the database, unused (amendmentKindEnum).
 */
export const AMENDMENT_KINDS = ["partial", "formal", "transactional"] as const;
export type AmendmentKind = (typeof AMENDMENT_KINDS)[number];

export const AMENDMENT_STATUSES = [
  "draft",
  "submitted",
  "inadmissible",
  "withdrawn",
  "transacted",
  "lapsed",
  "approved",
  "rejected",
] as const;
export type AmendmentStatus = (typeof AMENDMENT_STATUSES)[number];

/** Statuses after which an amendment is no longer debated. */
export const AMENDMENT_CLOSED_STATUSES: AmendmentStatus[] = [
  "inadmissible",
  "withdrawn",
  "transacted",
  "lapsed",
  "approved",
  "rejected",
];

export const ADMISSION_STATUSES = [
  "pending",
  "admitted",
  "inadmissible",
] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];

/** How an approved amendment got into the text. */
export const APPROVAL_METHODS = [
  "proponent",
  "assent",
  "vote",
  "formal",
] as const;
export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];

export const PROPONENT_POSITIONS = [
  "pending",
  "accept",
  "reject",
  "transact",
] as const;
export type ProponentPosition = (typeof PROPONENT_POSITIONS)[number];

export const ACCEPTANCE_DECISIONS = [
  "pending",
  "accepted",
  "rejected",
] as const;
export type AcceptanceDecision = (typeof ACCEPTANCE_DECISIONS)[number];

export const ACCEPTANCE_ROLES = ["author", "proponent"] as const;

/** A request to speak, from asking for the floor until it ends. */
export const SPEAKING_TURN_STATUSES = [
  "waiting",
  "speaking",
  "done",
  "cancelled",
] as const;
export type SpeakingTurnStatus = (typeof SPEAKING_TURN_STATUSES)[number];
export type AcceptanceRole = (typeof ACCEPTANCE_ROLES)[number];

export const RELATION_KINDS = [
  "incompatible",
  "duplicate",
  "depends_on",
  "consequence_of",
  "subsumed_by",
  "same_in_other_document",
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/**
 * A result the control sheet notes by hand for an agenda item that no vote
 * settled: withdrawn («Retirado»), lapsed («Decaído») or not applicable.
 */
export const CONTROL_SHEET_MANUAL_RESULTS = [
  "withdrawn",
  "lapsed",
  "not_applicable",
] as const;
export type ControlSheetManualResult =
  (typeof CONTROL_SHEET_MANUAL_RESULTS)[number];

/**
 * The room's seating view («Sala», docs/seating-plan.md, section 3). A
 * group is what the tray lists and what a block of seats belongs to: an
 * Intranet account that registered attendees, the Mesa, or a group made by
 * hand (say «Prensa»). Its kind decides where Proponer reparto puts it;
 * its colour comes from the kind and the Intranet type together
 * (seatingGroupColour in shared/utils/seating/groups.ts).
 */
export const SEATING_GROUP_KINDS = [
  "mesa",
  "cea",
  "asociado",
  "sectorial",
  "other",
] as const;
export type SeatingGroupKind = (typeof SEATING_GROUP_KINDS)[number];

/** The kinds a group made by hand may take: the Mesa is the platform's own. */
export const SEATING_MANUAL_GROUP_KINDS = [
  "cea",
  "asociado",
  "sectorial",
  "other",
] as const satisfies readonly SeatingGroupKind[];
export type SeatingManualGroupKind =
  (typeof SEATING_MANUAL_GROUP_KINDS)[number];

export const SEATING_GROUP_SOURCES = ["intranet", "manual"] as const;
export type SeatingGroupSource = (typeof SEATING_GROUP_SOURCES)[number];

/** The Intranet's account category: one person, or several («Multiusuario»). */
export const SEATING_GROUP_CATEGORIES = ["individual", "multiuser"] as const;
export type SeatingGroupCategory = (typeof SEATING_GROUP_CATEGORIES)[number];

/**
 * Where a person comes from: an Intranet registration, added by hand with a
 * name, or a seat kept without a name («Plaza sin nombre»).
 */
export const SEATING_PERSON_SOURCES = [
  "intranet",
  "manual",
  "placeholder",
] as const;
export type SeatingPersonSource = (typeof SEATING_PERSON_SOURCES)[number];

/** An Intranet registration confirmed or pending; `manual` for the rest. */
export const SEATING_PERSON_STATUSES = [
  "confirmed",
  "pending",
  "manual",
] as const;
export type SeatingPersonStatus = (typeof SEATING_PERSON_STATUSES)[number];

/**
 * Days after the assembly closed when the room's attendee photos are
 * deleted (server/utils/seating/retention.ts); logos stay.
 */
export const SEATING_PHOTO_RETENTION_DAYS = 30;

/**
 * How the last read of the Intranet's attendees went:
 * - `ok`: the attendees were read;
 * - `not_found`: no Intranet event carries the assembly's type and number
 *   (404 with exactly `{"error":"not_found"}`);
 * - `unavailable`: the Intranet does not have the attendees route yet (any
 *   other 404): the plan works with groups made by hand, quietly;
 * - `failed`: a timeout, a 5xx or an answer that does not parse;
 * - `unconfigured`: no usable Intranet URL.
 */
export const SEATING_SYNC_STATUSES = [
  "ok",
  "not_found",
  "unavailable",
  "failed",
  "unconfigured",
] as const;
export type SeatingSyncStatus = (typeof SEATING_SYNC_STATUSES)[number];

export const VOTE_METHODS = [
  "assent",
  "show_of_hands",
  "secret",
  "roll_call",
  "portal",
] as const;
export type VoteMethod = (typeof VOTE_METHODS)[number];

export const VOTE_RESULTS = ["approved", "rejected"] as const;
export type VoteResult = (typeof VOTE_RESULTS)[number];

/**
 * What a vote decides. New values go at the end (never in the middle, nor
 * removed), and no migration of the release that adds one may use it: they
 * all run in one transaction.
 */
export const VOTE_SUBJECTS = [
  "amendment",
  "document",
  "decision",
  "other",
  "agenda_item",
  "procedural_motion",
] as const;
export type VoteSubject = (typeof VOTE_SUBJECTS)[number];

/** New values go at the end, as VOTE_SUBJECTS says. */
/**
 * A correction of form to an approved text (user's decisions of
 * 2026-11-21): the Secretaría and the Mesa apply theirs at once
 * (`applied`); one by a presenter waits (`pending`) until the Secretaría
 * applies or rejects it, or its author withdraws it; annulling the final
 * vote voids the ones still waiting (`void`).
 */
export const FORM_CORRECTION_STATUSES = [
  "pending",
  "applied",
  "rejected",
  "withdrawn",
  "void",
] as const;
export type FormCorrectionStatus = (typeof FORM_CORRECTION_STATUSES)[number];

/**
 * Who made a correction of form, as the record names them
 * (`document_form_corrections.made_as`, text): the office, or a presenter.
 */
export const FORM_CORRECTION_AUTHORS = [
  "secretaria",
  "mesa",
  "authorized",
  "presenter",
] as const;
export type FormCorrectionAuthor = (typeof FORM_CORRECTION_AUTHORS)[number];

/** A document version's kind (pgEnum `document_version_kind`, in this order). */
export const DOCUMENT_VERSION_KINDS = [
  "draft",
  "base",
  "consolidated",
] as const;
export type DocumentVersionKind = (typeof DOCUMENT_VERSION_KINDS)[number];

/**
 * What wrote a text when the platform did (`documents.generated`, text):
 * only the acta de acuerdos, AGREEMENTS_RECORD.
 */
export const AGREEMENTS_RECORD = "agreements_record" as const;
export const GENERATED_DOCUMENT_KINDS = [AGREEMENTS_RECORD] as const;
export type GeneratedDocumentKind = (typeof GENERATED_DOCUMENT_KINDS)[number];

/**
 * How a member takes part in a headcount (pgEnum `attendance_mark`, in this
 * order); absent ones are not listed. Only an asociado delegates.
 */
export const ATTENDANCE_MARKS = ["present", "delegated"] as const;
export type AttendanceMark = (typeof ATTENDANCE_MARKS)[number];

/**
 * What the winning option's amendments become in a vote between
 * alternatives (`votes.winner_outcome`, text; user's decision of
 * 2026-11-21): approved (`approve`, the default), or left undecided
 * (`keep`), only the other options' rejected, so the winner is voted next
 * against the original text, as the 80.ª AGO did.
 */
export const ALTERNATIVES_WINNER_OUTCOMES = ["approve", "keep"] as const;
export type AlternativesWinnerOutcome =
  (typeof ALTERNATIVES_WINNER_OUTCOMES)[number];

/**
 * What the Mesa does when no option of a vote between alternatives wins
 * (`votes.tie_resolution`, text). Repeating records nothing.
 */
export const ALTERNATIVES_TIE_RESOLUTIONS = [
  "reject_all",
  "no_effect",
] as const;
export type AlternativesTieResolution =
  (typeof ALTERNATIVES_TIE_RESOLUTIONS)[number];

/**
 * Which accounts GET /api/admin/users lists: every one (`all`, the default),
 * only those that lost access to the platform (`revoked`), or those with
 * permissions on top of their role (`extra`).
 */
export const ADMIN_USERS_ACCESS_FILTERS = ["all", "revoked", "extra"] as const;
export type AdminUsersAccessFilter =
  (typeof ADMIN_USERS_ACCESS_FILTERS)[number];
/** Default page of GET /api/admin/users (`limit`). */
export const ADMIN_USERS_PAGE_DEFAULT_LIMIT = 50;
/** Largest page of GET /api/admin/users. */
export const ADMIN_USERS_MAX_LIMIT = 100;
/** Longest search (`q`) of GET /api/admin/users. */
export const ADMIN_USERS_SEARCH_MAX_LENGTH = 100;
/** Longest role id (`role`) of GET /api/admin/users. */
export const ADMIN_USERS_ROLE_MAX_LENGTH = 64;
/** Longest `cursor` of GET /api/admin/users: a long name, encoded. */
export const ADMIN_USERS_CURSOR_MAX_LENGTH = 2048;

/**
 * Where an inclusion in a transactional stands (pgEnum
 * `transactional_revision_status`, in this order): waiting for its parties,
 * then (proposed by a member) for the Secretaría; applied, rejected by a
 * party, or cancelled by whoever proposed it. The open ones are
 * OPEN_REVISION_STATUSES, which the partial index
 * `transactional_revisions_open_unique` also lists in its SQL.
 */
export const TRANSACTIONAL_REVISION_STATUSES = [
  "pending_parties",
  "pending_validation",
  "applied",
  "rejected",
  "cancelled",
] as const;
export type TransactionalRevisionStatus =
  (typeof TRANSACTIONAL_REVISION_STATUSES)[number];
export const OPEN_REVISION_STATUSES = [
  "pending_parties",
  "pending_validation",
] as const satisfies readonly TransactionalRevisionStatus[];
export type OpenRevisionStatus = (typeof OPEN_REVISION_STATUSES)[number];

/**
 * What a proposal on screen asks the room, besides approving its
 * amendments (the bloc, stored as null; user's decision of 2026-11-21): to
 * admit late amendments to debate («Se propone admitir a debate»), or not
 * to admit them («Se propone no admitir»).
 */
export const LIVE_BLOC_PURPOSES = ["admit", "inadmit"] as const;
export type LiveBlocPurpose = (typeof LIVE_BLOC_PURPOSES)[number];

export const DECISION_KINDS = [
  "admit_late",
  "inadmission",
  "unify",
  "agenda_change",
  "other",
  /**
   * A vote between alternatives: sets of amendments, the winner's approved
   * and the others' rejected (shared/utils/alternativesVote.ts).
   */
  "alternatives",
  /**
   * A vote on a bloc of amendments (user's decision of 2026-11-21): one
   * vote, every amendment approved or every one rejected.
   */
  "bloc",
  /**
   * The assembly treats a document that came in late («Tratarlo», owner's
   * decision of 2026-12-16; UXS-5): `subjectIds` holds that one document's
   * id, never an amendment's. As `admit_late`, a vote on it that does not
   * pass means the opposite (lateDocumentOutcome).
   */
  "admit_late_document",
  /** The assembly does not treat a late document («No tratarlo»). */
  "inadmission_document",
] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/**
 * The decisions on a late document (owner's decision of 2026-12-16), whose
 * `subjectIds` is one document id. Every other kind names amendments, or
 * nothing.
 */
export const LATE_DOCUMENT_DECISION_KINDS = [
  "admit_late_document",
  "inadmission_document",
] as const satisfies readonly DecisionKind[];
export type LateDocumentDecisionKind =
  (typeof LATE_DOCUMENT_DECISION_KINDS)[number];

/**
 * What the assembly decided on a late document: «Tratarlo» or «No
 * tratarlo» (DocumentSummaryDto.lateDecision).
 */
export const LATE_DOCUMENT_DECISIONS = ["treated", "not_treated"] as const;
export type LateDocumentDecision = (typeof LATE_DOCUMENT_DECISIONS)[number];

export const DECISION_METHODS = [
  "mesa",
  "secretaria",
  "assent",
  "vote",
] as const;
export type DecisionMethod = (typeof DECISION_METHODS)[number];

/**
 * Per-assembly policies. Who sees a presented amendment is no longer a
 * policy: the Secretaría validates and publishes each one (see
 * amendments.publishedAt); nor who sees the presenter's answers, public per
 * document (documents.positions_published_at and
 * positions_debate_started_at). A stored `positionVisibility` is from
 * before and is dropped when read (assemblySettings).
 */
export interface AssemblySettings {
  /** Outcome of a tied vote. */
  tieRule: "rejected" | "repeat";
  /** Denominator for majorities. */
  denominator: "valid_votes" | "present";
  /**
   * Who may present a transactional (user's decision of 2026-11-20):
   * `involved`, the authors of the original amendments it combines and the
   * document's presenters (the default); `anyone`, any member who may
   * present amendments. The Mesa always may.
   */
  transactionalProposers: "involved" | "anyone";
}

export const DEFAULT_ASSEMBLY_SETTINGS: AssemblySettings = {
  tieRule: "rejected",
  denominator: "present",
  transactionalProposers: "involved",
};
