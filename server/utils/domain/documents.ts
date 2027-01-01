import type { H3Event } from "h3";
import { fail } from "../core/http";
import { getRequestHeader, getRouterParam, readMultipartFormData } from "h3";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  like,
  ne,
  not,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { db } from "../../db";
import type { Executor, Tx } from "../../db/types";
import {
  agendaItems,
  agreementRecordSignings,
  amendmentAcceptances,
  amendmentAuthors,
  amendments,
  assemblies,
  assemblyMilestones,
  documentFiles,
  documentFormCorrections,
  documentImages,
  documents,
  documentVersions,
  events,
  liveState,
  members,
  roles,
  users,
  votes,
} from "../../db/schema";
import { getUploadDir, STORED_PDF_NAME } from "../core/uploadPaths";
import { endLiveTally } from "../live/scroll";
import { logError } from "../core/logger";
import { assertOptimisticLock, STALE_WRITE_DATA } from "../optimisticLock";
import {
  canCorrectForm,
  canManageAssemblies,
  canManageDocuments,
  canModerate,
  canRecordResults,
  requireActor,
  type Actor,
} from "./actor";
import { applyAcceptedAmendmentsRule } from "./acceptedRule";
import { clearLateOnDocumentDeadline } from "./lateOnExtension";
import {
  bindAutoItem,
  findRemovableAutoItem,
  insertAutoItem,
  lockAssembly,
  moveSheetItemRow,
  removeAutoItem,
  syncAutoItemTitle,
  unbindAutoItem,
  withholdItemTitles,
} from "./agendaWrites";
import { diffChanges, sortedIds } from "./changes";
import { DOCUMENTS_DEADLINE_PASSED_MESSAGE } from "./documentRefusals";
import { recordEvent } from "./events";
import { applyLiveChange } from "./liveStateWrites";
import {
  nextReference,
  reclaimedReference,
  referenceOnKindChange,
} from "./documentReference";
import {
  hasSigning,
  canSignDocument,
  discardSigning,
  isSignedDocument,
  loadDocumentSigning,
  loadSignedRecordFile,
  removeAllSigningFiles,
  signedRecordStoredName,
  voidSigning,
  type SigningFiles,
} from "./agreementsSignedFile";
import { signingChange } from "~~/shared/utils/signingChange";
import { assertSessionOpen } from "./sessionOpen";
import { stampDebateStarted } from "./positionsPublication";
import { applyOnScreenMarks } from "./sessionProgress";
import { loadExecutiveMask, resolveBodyMembers } from "./executiveMembers";
import { withHeadcount } from "./headcounts";
import {
  impersonatedByFor,
  loadImpersonators,
  seesImpersonator,
} from "./impersonators";
import {
  loadCoProponentIds,
  loadCoProponents,
  loadSourceAuthorIds,
  planPresenters,
  presentersChanged,
  PRESENTERS_MESSAGES,
  saveCoProponents,
  withCoPresenterIds,
} from "./presenters";
import { toMemberRefOrNull } from "../members/dto";
import { resolveAssembly, resolveDocument } from "./resolvers";
import { eventActorOffice } from "./eventOffice";
import { toVoteDto, VOTE_MESSAGE_KEYS, type VoteRow } from "./votes";
import {
  canSeeAmendment,
  canSeeDocument,
  canSeePositions,
  decisionAmendmentIds,
  filterDecisionsByAmendment,
  isAmendmentInsider,
  isDocumentPresenter,
  redactCorrectionNote,
  redactDocumentChanges,
  redactOfficeEventActor,
  redactPayloadMembers,
  redactPresenters,
  seesAllPresentedAmendments,
  type AmendmentVisibilityContext,
  type DocumentPresenters,
} from "./visibility";
import { publicAmendmentWhere } from "./publicAmendments";
import { loadLateDocumentDecisions } from "./lateDocumentDecisions";
import {
  isLateDocumentDecisionKind,
  lateDecisionApplies,
} from "~~/shared/utils/lateDocument";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DOCUMENT_KIND_DEFAULTS,
  isLowerMajority,
  type AssemblySettings,
  type DocumentKind,
  type DocumentStatus,
  type LateDocumentDecision,
  type Majority,
  type MilestoneKey,
  type VoteResult,
} from "~~/shared/constants/domain";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { assemblyYear } from "~~/shared/utils/dates";
import { assemblyWritable, lockWrites } from "~~/shared/utils/closedAssembly";
import type {
  AmendmentWindowDto,
  CorrectionBody,
  PositionsPublicationBody,
  DecisionDto,
  DocumentCapabilities,
  DocumentContentBody,
  DocumentDto,
  DocumentSummaryDto,
  DocumentUpdateBody,
  EventDto,
  FinalVoteVoidBody,
  FinalVoteBody,
  FinalVoteResultDto,
  MemberRef,
  VersionDto,
  VoteInput,
} from "~~/shared/types/api";
import type { Block, ConsolidationConflict } from "~~/shared/types/content";
import {
  amendmentWindow,
  isWindowOpen,
  type AmendmentWindow,
  type Milestones,
} from "~~/shared/utils/calendar";
import { isAutoItem, itemAcceptsKind } from "~~/shared/utils/agendaSubmissions";
import {
  documentStatusChangeRefusal,
  documentStatusChanges,
  expectedBySecretaria,
  presentationDeadlineExempt,
  type DocumentStatusRefusal,
} from "~~/shared/utils/documentStateRules";
import { inApprovalOrder } from "~~/shared/utils/approvalOrder";
import {
  consolidateApproved,
  type ApprovedConsolidation,
} from "~~/shared/utils/content/passages";
import {
  pendingPassagesOf,
  storedPendingPassages,
  storedUnappliedAmendments,
  type PendingPassage,
} from "~~/shared/utils/content/pendingPassages";
import { loadPassageWordings, wordingInputs } from "./wordings";
import { hashContent } from "~~/shared/utils/hash";
import { fileFormatRefused } from "~~/shared/utils/documentFormat";
import {
  documentCameLate,
  presentationDeadlinePassed,
} from "~~/shared/utils/documentDeadline";
import { barredPresenters } from "~~/shared/utils/presenterKinds";
import { pickDocumentSlug, slugify } from "~~/shared/utils/slug";
import { computeVoteOutcome } from "~~/shared/utils/votes";
import {
  changedLiveFields,
  normalizeBloc,
  normalizeBlocOptions,
  normalizeBlocPurpose,
  type LivePointerFields,
} from "~~/shared/utils/liveBloc";
import {
  ASSEMBLY_CLOSED_REASON,
  AUTO_ITEM_REFUSED_REASON,
  DOCUMENTS_DEADLINE_PASSED_REASON,
  DOCUMENT_LATE_UNDECIDED_REASON,
  DOCUMENT_NOT_TREATED_REASON,
  FILE_FORMAT_REFUSED_REASON,
  PRESENTERS_MAIN_ONLY_REASON,
  PRESENTER_KIND_REASON,
  FINAL_VOTE_AMENDMENTS_OPEN_REASON,
  FINAL_VOTE_MAJORITY_LOWERED_REASON,
  SUBMISSION_KIND_REFUSED_REASON,
  VOTE_TIE_REASON,
} from "~~/shared/constants/errorReasons";
import {
  FINAL_VOTE_ANNULLED_REASON,
  FINAL_VOTE_LAPSE_REASON,
  finalVoteGate,
  finalVoteLapsesToRestore,
} from "~~/shared/utils/finalVoteGate";

/**
 * The document API (docs/api.md, "Documents"). Handlers resolve the route
 * with `resolveDocumentRoute`, parse the body and call one function of this
 * module. Never import from ./amendments here: it imports this module.
 */

type AssemblyRow = typeof assemblies.$inferSelect;
type AgendaItemRow = typeof agendaItems.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
/** A document row with its co-presenters, as resolveDocument returns it. */
export type PresentedDocumentRow = DocumentRow & {
  coProponentMemberIds: string[];
};
type VersionRow = typeof documentVersions.$inferSelect;
type MemberRow = typeof members.$inferSelect;

export interface DocumentRouteContext {
  actor: Actor;
  assembly: AssemblyRow;
  document: PresentedDocumentRow;
}

/** Statuses from which a never-published document can be published. */
export const PUBLISHABLE_STATUSES: DocumentStatus[] = ["draft", "submitted"];

const STALE_DOCUMENT_MESSAGE = "El documento ha cambiado. Recarga la página";

// Small helpers -----------------------------------------------------------

function toIso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/**
 * Stored settings merged over the defaults, as every reader must do. Only the
 * known keys are read: settings stored before a policy was removed (such as
 * `amendmentVisibility`) neither reach clients nor survive the next update,
 * which writes this result back.
 */
export function assemblySettings(
  assembly: Pick<AssemblyRow, "settings">,
): AssemblySettings {
  const stored = (assembly.settings ?? {}) as Partial<AssemblySettings>;
  const settings: AssemblySettings = { ...DEFAULT_ASSEMBLY_SETTINGS };
  for (const key of Object.keys(settings) as (keyof AssemblySettings)[]) {
    if (Object.hasOwn(stored, key) && stored[key] !== undefined) {
      Object.assign(settings, { [key]: stored[key] });
    }
  }
  return settings;
}

/**
 * Hash of a block list, stored as `contentHash`. Treat it as opaque: jsonb
 * reorders object keys, so blocks read back from the database may hash
 * differently. Always compare against the stored column.
 */
export function hashBlocks(blocks: Block[]): Promise<string> {
  return hashContent(JSON.stringify(blocks));
}

// Calendar ------------------------------------------------------------------

export async function loadMilestones(
  executor: Executor,
  assemblyId: string,
): Promise<Milestones> {
  const rows = await executor
    .select({ key: assemblyMilestones.key, at: assemblyMilestones.at })
    .from(assemblyMilestones)
    .where(eq(assemblyMilestones.assemblyId, assemblyId));
  const milestones: Milestones = {};
  for (const row of rows) milestones[row.key] = row.at;
  return milestones;
}

/**
 * The amendment window of a document. `open` only holds for published,
 * amendable, structured documents, since `isWindowOpen` treats an empty
 * calendar as open.
 */
export function documentWindow(
  document: Pick<
    DocumentRow,
    "status" | "format" | "amendable" | "amendmentsOpenAt" | "amendmentsCloseAt"
  >,
  milestones: Milestones,
  now = new Date(),
): AmendmentWindowDto {
  const window = amendmentWindow(document, milestones);
  return {
    opensAt: toIso(window.opensAt),
    closesAt: toIso(window.closesAt),
    open:
      document.status === "published" &&
      document.amendable &&
      document.format === "structured" &&
      isWindowOpen(window, now),
  };
}

/** What the presentation rules read of the agenda item a document hangs from. */
export interface PresentationItem {
  acceptsSubmissions: boolean;
  /** Set on an automatic sub-item (isAutoItem). */
  generatedForDocumentId: string | null;
}

/**
 * Whether the Secretaría expects this document from its member rather than
 * the member choosing to present it: it has an internal deadline (`dueAt`),
 * or it hangs from an agenda item that does not accept submissions, where
 * only a manager could have created it (a CEA report, say). An automatic
 * sub-item takes no submissions itself but exists because a document was
 * presented under an item that does, so it never makes a document expected.
 */
export function isExpectedDocument(
  document: Pick<DocumentRow, "dueAt">,
  item: PresentationItem,
): boolean {
  return expectedBySecretaria(document, presentationItemFlags(item));
}

/** What the shared rules read of an item (shared/utils/documentStateRules.ts). */
function presentationItemFlags(item: PresentationItem): {
  acceptsSubmissions: boolean;
  auto: boolean;
} {
  return {
    acceptsSubmissions: item.acceptsSubmissions,
    auto: isAutoItem(item),
  };
}

/**
 * Whether a presenter (not a manager) can no longer present this document.
 * Its kind's own deadline applies (presentationDeadlinePassed:
 * `candidacies_close` for candidacies and venues, `documents_close` for the
 * rest and for a kind whose own milestone the assembly lacks; never for a
 * report, which only reads late after `reports_close`), the same one
 * createDocuments checks, so a member never holds a draft it can no longer
 * send. The documents the Secretaría expects
 * (isExpectedDocument) are not bound by it: their internal deadline, if any,
 * governs, and an overdue one can still be presented (the tracking panel
 * flags it).
 */
export function presentationClosed(
  document: Pick<DocumentRow, "kind" | "dueAt" | "correctionRequestedAt">,
  item: PresentationItem,
  milestones: Milestones,
  now = new Date(),
): boolean {
  // A correction the Secretaría asked for reopens presentation for that
  // document, whatever the deadline: it was presented in time once. The
  // client reads the same rule (presentationDeadlineExempt).
  if (presentationDeadlineExempt(document, presentationItemFlags(item))) {
    return false;
  }
  return presentationDeadlinePassed(
    document.kind,
    (key) => milestones[key],
    now,
  );
}

/**
 * Where a moved document hangs, as the presentation rules read it. Under an
 * item that accepts submissions it gets a new automatic sub-item
 * (`autoItem`): insertAutoItem leaves its generatedForDocumentId null until
 * bindAutoItem, which runs after the checks, and read that way it would
 * pass for an item reserved to the Secretaría (isExpectedDocument), so it
 * is read bound to the document already. Otherwise it hangs from `target`.
 */
export function presentationItemAfterMove(
  documentId: string,
  target: PresentationItem,
  autoItem: PresentationItem | null,
): PresentationItem {
  if (!autoItem) {
    return {
      acceptsSubmissions: target.acceptsSubmissions,
      generatedForDocumentId: target.generatedForDocumentId,
    };
  }
  return {
    acceptsSubmissions: autoItem.acceptsSubmissions,
    generatedForDocumentId: documentId,
  };
}

/**
 * A presenter (not a manager) never changes a draft's kind or item into one
 * it can no longer present: refused (409) when the change leaves it closed
 * (presentationClosed with the new kind where it hangs `after` the change)
 * and it was not closed before (with its kind where it hangs `before`).
 * This guards the member, not the deadline: submitDocument already checks
 * the deadline of the kind the draft has when it is sent, and a presenter
 * only edits drafts, so a switch could never get a document past it. Without
 * this check the switch would be stored and the member would only learn on
 * sending that the draft is stranded. The same holds for a document the
 * Secretaría expected under an item reserved to it: a move out of that item
 * past its kind's deadline would lose the exemption. A draft already closed,
 * or still open after the change, may change freely, and the same
 * exemptions hold: an internal deadline or a correction requested keep it
 * open wherever it goes.
 */
export function requirePresentationChangeOpen(
  document: Pick<DocumentRow, "kind" | "dueAt" | "correctionRequestedAt">,
  change: {
    kind: DocumentKind;
    before: PresentationItem;
    after: PresentationItem;
  },
  milestones: Milestones,
  now = new Date(),
): void {
  const closedAfter = presentationClosed(
    { ...document, kind: change.kind },
    change.after,
    milestones,
    now,
  );
  if (
    closedAfter &&
    !presentationClosed(document, change.before, milestones, now)
  ) {
    fail(409, DOCUMENTS_DEADLINE_PASSED_MESSAGE, {
      reason: DOCUMENTS_DEADLINE_PASSED_REASON,
    });
  }
}

/** Presenters and managers read the correction the Secretaría asked for. */
export function canSeeDocumentCorrection(
  actor: Actor,
  document: DocumentPresenters & Pick<DocumentRow, "submittedByUserId">,
): boolean {
  return canManageDocuments(actor) || isProponentSide(actor, document);
}

// Capabilities --------------------------------------------------------------

/**
 * The actor presents the document: acts for its main presenter or a
 * co-presenter, or created it.
 */
export function isProponentSide(
  actor: Actor,
  document: DocumentPresenters & Pick<DocumentRow, "submittedByUserId">,
): boolean {
  return (
    isDocumentPresenter(actor, document) ||
    (document.submittedByUserId !== null &&
      document.submittedByUserId === actor.user.id)
  );
}

/**
 * Editors hold document:manage, or present the document while it is still a
 * draft. Managers keep editing metadata after publication (windows, status);
 * the text itself is frozen once a base version exists.
 */
export function canEditDocument(
  actor: Actor,
  document: DocumentPresenters &
    Pick<DocumentRow, "status" | "submittedByUserId">,
): boolean {
  if (canManageDocuments(actor)) return true;
  return document.status === "draft" && isProponentSide(actor, document);
}

export function requireDocumentEditor(
  actor: Actor,
  document: DocumentPresenters &
    Pick<DocumentRow, "status" | "submittedByUserId">,
): void {
  if (!canEditDocument(actor, document)) {
    fail(403, "No tienes permiso para editar este documento");
  }
}

/** The text can no longer change: it was published and frozen as a base. */
export function isTextFrozen(
  document: Pick<DocumentRow, "status" | "baseVersionId" | "publishedAt">,
): boolean {
  return (
    document.status === "published" ||
    document.baseVersionId !== null ||
    document.publishedAt !== null
  );
}

/**
 * Drafts and submissions can be published. A withdrawn or postponed document
 * that was already published can be published again: it keeps its base
 * version, its reference and its amendments.
 */
export function isPublishable(
  document: Pick<DocumentRow, "status" | "publishedAt">,
): boolean {
  if (PUBLISHABLE_STATUSES.includes(document.status))
    return document.publishedAt === null;
  return (
    (document.status === "withdrawn" || document.status === "postponed") &&
    document.publishedAt !== null
  );
}

export function canAmendDocument(
  actor: Actor,
  assembly: Pick<AssemblyRow, "status">,
  document: Pick<
    DocumentRow,
    "status" | "format" | "amendable" | "baseVersionId" | "finalVoteId"
  >,
  window: AmendmentWindow,
  now = new Date(),
): boolean {
  if (
    document.status !== "published" ||
    document.format !== "structured" ||
    !document.amendable ||
    !document.baseVersionId ||
    document.finalVoteId ||
    assembly.status === "closed"
  ) {
    return false;
  }
  const moderator = canModerate(actor);
  if (!actor.can(PERMISSION_KEYS.AMENDMENT_CREATE) && !moderator) return false;
  if (!actor.memberId && !moderator) return false;
  // Late amendments are allowed (they wait for admission); early ones are not.
  return moderator || !window.opensAt || now >= window.opensAt;
}

/**
 * Why a document cannot be deleted, or null when it can. A final vote settled
 * it (annul the vote first). Once published, its amendments are other
 * members' work that would go with it, so a published document with any
 * amendment (drafts included) is withdrawn instead; one without them, and
 * any document never published, can go.
 */
export function deleteBlocker(
  document: Pick<
    DocumentRow,
    "status" | "baseVersionId" | "publishedAt" | "finalVoteId"
  >,
  hasAmendments: boolean,
): string | null {
  if (document.finalVoteId) {
    return "El documento ya se ha votado: anula la votación final antes de eliminarlo";
  }
  if (isTextFrozen(document) && hasAmendments) {
    return "No se puede eliminar un documento publicado que tiene enmiendas: retíralo en su lugar";
  }
  return null;
}

/** The text can be corrected in form: structured, approved by the final vote. */
export function hasApprovedText(
  document: Pick<
    DocumentRow,
    "format" | "finalVoteId" | "consolidatedVersionId"
  >,
): boolean {
  return (
    document.format === "structured" &&
    document.finalVoteId !== null &&
    document.consolidatedVersionId !== null
  );
}

/**
 * How the actor may correct the approved text in form (user's decisions of
 * 2026-11-21; server/utils/domain/formCorrections.ts): directly
 * (document:correct_form, the Secretaría and the Mesa by default), by
 * proposing it (its presenters), or not at all. No deadline, and the assembly may be closed.
 */
export function formCorrectionMode(
  actor: Actor,
  document: PresentedDocumentRow,
): "direct" | "propose" | null {
  if (!hasApprovedText(document)) return null;
  if (canCorrectForm(actor)) return "direct";
  if (isProponentSide(actor, document)) return "propose";
  return null;
}

/**
 * How the actor may conciliate a passage the final vote left pending
 * (user's decisions of 2026-11-21; formCorrections.ts createConciliation):
 * as a correction of form, directly with document:correct_form or by
 * proposing it as a presenter. Null when nothing is pending.
 */
export function conciliationMode(
  actor: Actor,
  document: PresentedDocumentRow,
  pendingPassages: number,
): "direct" | "propose" | null {
  if (pendingPassages === 0) return null;
  return formCorrectionMode(actor, document);
}

export function documentCapabilities(
  actor: Actor,
  assembly: Pick<AssemblyRow, "status">,
  document: PresentedDocumentRow,
  window: AmendmentWindow,
  /** Any amendment row at all, drafts and other members' included. */
  hasAmendments: boolean,
  now = new Date(),
  /** Passages of the consolidated version still pending conciliation. */
  pendingPassages = 0,
): DocumentCapabilities {
  // A closed assembly is read-only but for an Admin (assemblyWritable):
  // corrections of form, conciliations and the Mesa's and the Secretaría's
  // reading rights (`manage`, `moderate`) stay.
  return lockWrites(
    documentCapabilitiesInForce(
      actor,
      assembly,
      document,
      window,
      hasAmendments,
      now,
      pendingPassages,
    ),
    assemblyWritable(actor, assembly),
    [
      "edit",
      "publish",
      "delete",
      "position",
      "withdraw",
      "postpone",
      "restore",
    ],
  );
}

function documentCapabilitiesInForce(
  actor: Actor,
  assembly: Pick<AssemblyRow, "status">,
  document: PresentedDocumentRow,
  window: AmendmentWindow,
  hasAmendments: boolean,
  now: Date,
  pendingPassages: number,
): DocumentCapabilities {
  return {
    edit: canEditDocument(actor, document) && !isTextFrozen(document),
    manage: canManageDocuments(actor),
    publish: canManageDocuments(actor) && isPublishable(document),
    delete:
      canManageDocuments(actor) &&
      deleteBlocker(document, hasAmendments) === null,
    amend: canAmendDocument(actor, assembly, document, window, now),
    // Its presenters answer the amendments, the main presenter or a
    // co-presenter (or the Mesa for them).
    position:
      document.status === "published" &&
      (isDocumentPresenter(actor, document) || canModerate(actor)),
    moderate: canModerate(actor),
    // While a passage is pending conciliation, no correction of form
    // (createFormCorrection answers 409): conciliating comes first.
    correctForm:
      pendingPassages > 0 ? null : formCorrectionMode(actor, document),
    conciliate: conciliationMode(actor, document, pendingPassages),
    // The Secretaría's status changes, by assertStatusChange's own rule.
    ...(canManageDocuments(actor)
      ? documentStatusChanges(document)
      : { withdraw: false, postpone: false, restore: false }),
  };
}

// Mappers -------------------------------------------------------------------

export function toVersionDto(version: VersionRow): VersionDto {
  return {
    id: version.id,
    number: version.number,
    kind: version.kind,
    blocks: version.blocks,
    contentHash: version.contentHash,
    replacesVersionId: version.replacesVersionId ?? null,
    note: version.kind === "consolidated" ? (version.note ?? null) : null,
    pendingPassages:
      version.kind === "consolidated"
        ? storedPendingPassages(version.pendingPassages)
        : [],
    unappliedAmendments:
      version.kind === "consolidated"
        ? storedUnappliedAmendments(version.unappliedAmendments)
        : [],
    createdAt: version.createdAt.toISOString(),
  };
}

export function toDocumentSummaryDto(
  document: DocumentRow,
  extra: {
    proponent: MemberRef | null;
    coProponents: MemberRef[];
    amendmentCount: number;
    /**
     * Any amendment row at all, drafts included; null for an actor who is
     * not told (see DocumentSummaryDto.hasAmendments).
     */
    hasAmendments: boolean | null;
    window: AmendmentWindowDto;
    hasContent: boolean;
    /** The actor may read the correction note (canSeeDocumentCorrection). */
    showCorrection: boolean;
    /**
     * What keeps its consolidated version from being final: passages
     * pending conciliation plus approved amendments it could not apply.
     */
    pendingConciliation?: number;
    /** The result of its final vote (DOC-4), read with finalVoteId. */
    finalVoteResult?: VoteResult | null;
    /** It came in after its deadline (documentCameLate). */
    late: boolean;
  },
): DocumentSummaryDto {
  return {
    id: document.id,
    slug: document.slug,
    agendaItemId: document.agendaItemId,
    kind: document.kind,
    format: document.format,
    title: document.title,
    reference: document.reference,
    status: document.status,
    proponent: extra.proponent,
    coProponents: extra.coProponents,
    positionsPublishedAt: toIso(document.positionsPublishedAt),
    positionsDebateStartedAt: toIso(document.positionsDebateStartedAt),
    amendable: document.amendable,
    acceptedAmendments: document.acceptedAmendments,
    voted: document.voted,
    majority: document.majority,
    amendmentCount: extra.amendmentCount,
    hasAmendments: extra.hasAmendments,
    window: extra.window,
    publishedAt: toIso(document.publishedAt),
    submittedAt: toIso(document.submittedAt),
    dueAt: toIso(document.dueAt),
    late: extra.late,
    hasContent: extra.hasContent,
    correctionNote: extra.showCorrection ? document.correctionNote : null,
    correctionRequestedAt: extra.showCorrection
      ? toIso(document.correctionRequestedAt)
      : null,
    consolidated: document.consolidatedVersionId !== null,
    pendingConciliation:
      document.consolidatedVersionId !== null
        ? (extra.pendingConciliation ?? 0)
        : 0,
    finalVoteResult: document.finalVoteId
      ? (extra.finalVoteResult ?? null)
      : null,
    updatedAt: document.updatedAt.toISOString(),
  };
}

export interface DocumentDtoInput {
  actor: Actor;
  assembly: AssemblyRow;
  document: PresentedDocumentRow;
  milestones: Milestones;
  proponent: MemberRef | null;
  coProponents: MemberRef[];
  amendmentCount: number;
  /** Any amendment row, visible to the actor or not (deleteBlocker). */
  hasAmendments: boolean;
  hasContent: boolean;
  workingVersion: VersionRow | null;
  baseVersion: VersionRow | null;
  consolidatedVersion: VersionRow | null;
  finalVote: VoteRow | null;
  /** The signed PDF that leads it (agreementsSigning.ts). */
  signedFile?: DocumentDto["signedFile"];
  /** An acta's signing, for its managers (documentSigning.ts). */
  signing?: DocumentDto["signing"];
  /**
   * It was sent after its deadline, judged on its first presentation
   * (lateDocumentIds with its item counting as expected: only a late
   * sending marks it).
   */
  late: boolean;
  now?: Date;
}

/** Pure mapper. Use loadDocumentDto to fetch everything it needs. */
export function toDocumentDto(input: DocumentDtoInput): DocumentDto {
  const { actor, assembly, document, milestones } = input;
  const now = input.now ?? new Date();
  const window = amendmentWindow(document, milestones);
  const frozen = isTextFrozen(document);
  // Passages only: correcting in form stays available while only unapplied
  // amendments remain, and conciliating does not.
  const pendingPassages = storedPendingPassages(
    input.consolidatedVersion?.pendingPassages,
  ).length;
  const unapplied = storedUnappliedAmendments(
    input.consolidatedVersion?.unappliedAmendments,
  ).length;
  return {
    ...toDocumentSummaryDto(document, {
      proponent: input.proponent,
      coProponents: input.coProponents,
      amendmentCount: input.amendmentCount,
      hasAmendments: seesAmendmentExistence(actor) ? input.hasAmendments : null,
      window: documentWindow(document, milestones, now),
      hasContent: input.hasContent,
      showCorrection: canSeeDocumentCorrection(actor, document),
      pendingConciliation: pendingPassages + unapplied,
      finalVoteResult: input.finalVote?.result ?? null,
      // Its item is not read here: only a late sending marks it (the
      // summaries also mark a late publication, buildDocumentSummaries).
      late: input.late,
    }),
    summary: document.summary,
    signed: document.signed,
    // A PDF left behind by a switch to text is not the document's.
    fileUrl: document.format === "file" ? document.fileUrl : null,
    fileName: document.format === "file" ? document.fileName : null,
    amendmentsOpenAt: toIso(document.amendmentsOpenAt),
    amendmentsCloseAt: toIso(document.amendmentsCloseAt),
    // Everyone who can see an unpublished document (its presenters, managers
    // and the Mesa) needs to read its text; editing is governed by can.edit.
    workingVersion:
      !frozen && input.workingVersion
        ? toVersionDto(input.workingVersion)
        : null,
    baseVersion: input.baseVersion ? toVersionDto(input.baseVersion) : null,
    consolidatedVersion: input.consolidatedVersion
      ? toVersionDto(input.consolidatedVersion)
      : null,
    finalVote: input.finalVote ? toVoteDto(input.finalVote) : null,
    positionsVisible: canSeePositions(actor, {
      document,
      isPresenter: isDocumentPresenter(actor, document),
    }),
    generated: document.generated ?? null,
    signedFile: input.signedFile ?? null,
    signing: input.signing ?? null,
    can: documentCapabilities(
      actor,
      assembly,
      document,
      window,
      input.hasAmendments,
      now,
      pendingPassages,
    ),
  };
}

// Loaders -------------------------------------------------------------------

/** An amendment with what `canSeeAmendment` needs to judge it. */
interface AmendmentVisibilityRow extends AmendmentVisibilityContext {
  id: string;
  documentId: string;
}

/**
 * Loads the amendments matching `where` with their authors and parties, and
 * the presenters of their documents.
 */
async function loadAmendmentVisibilityRows(
  executor: Executor,
  where: SQL | undefined,
): Promise<AmendmentVisibilityRow[]> {
  const rows = await executor
    .select({
      id: amendments.id,
      documentId: amendments.documentId,
      kind: amendments.kind,
      status: amendments.status,
      publishedAt: amendments.publishedAt,
      validatedAt: amendments.validatedAt,
      createdByUserId: amendments.createdByUserId,
      proponentMemberId: documents.proponentMemberId,
    })
    .from(amendments)
    .innerJoin(documents, eq(documents.id, amendments.documentId))
    .where(where);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const [authorRows, partyRows, sourceAuthors, coProponents] =
    await Promise.all([
      executor
        .select({
          amendmentId: amendmentAuthors.amendmentId,
          memberId: amendmentAuthors.memberId,
        })
        .from(amendmentAuthors)
        .where(inArray(amendmentAuthors.amendmentId, ids)),
      executor
        .select({
          amendmentId: amendmentAcceptances.amendmentId,
          memberId: amendmentAcceptances.memberId,
        })
        .from(amendmentAcceptances)
        .where(inArray(amendmentAcceptances.amendmentId, ids)),
      loadSourceAuthorIds(executor, ids),
      loadCoProponentIds(executor, [
        ...new Set(rows.map((row) => row.documentId)),
      ]),
    ]);
  const group = (list: { amendmentId: string; memberId: string }[]) => {
    const map = new Map<string, string[]>();
    for (const row of list) {
      const entry = map.get(row.amendmentId) ?? [];
      entry.push(row.memberId);
      map.set(row.amendmentId, entry);
    }
    return map;
  };
  const authors = group(authorRows);
  const parties = group(partyRows);
  return rows.map(({ proponentMemberId, ...row }) => ({
    ...row,
    documentPresenters: {
      proponentMemberId,
      coProponentMemberIds: coProponents.get(row.documentId) ?? [],
    },
    authorMemberIds: authors.get(row.id) ?? [],
    partyMemberIds: [
      ...(parties.get(row.id) ?? []),
      ...(sourceAuthors.get(row.id) ?? []),
    ],
  }));
}

/**
 * Amendments past draft that the actor can see, per document. The Secretaría
 * and the Mesa see all of them, counted in SQL. Everyone else sees the
 * public ones (publicAmendmentWhere), also counted in SQL, plus the
 * unpublished and withdrawn ones `canSeeAmendment` lets them read (they
 * wrote, created or are a party to them; the CEA reads the withdrawn).
 */
export async function countVisibleAmendments(
  executor: Executor,
  actor: Actor,
  documentIds: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (documentIds.length === 0) return counts;
  const seesAll = seesAllPresentedAmendments(actor);
  const presented = and(
    inArray(amendments.documentId, documentIds),
    ne(amendments.status, "draft"),
  );
  const [totals, unpublished] = await Promise.all([
    executor
      .select({ documentId: amendments.documentId, total: count() })
      .from(amendments)
      .where(
        and(
          presented,
          // What everyone reads (presented already leaves drafts out).
          seesAll ? undefined : publicAmendmentWhere(),
        ),
      )
      .groupBy(amendments.documentId),
    seesAll
      ? Promise.resolve([])
      : loadAmendmentVisibilityRows(
          executor,
          // The rest: unpublished or withdrawn.
          and(presented, not(publicAmendmentWhere())),
        ),
  ]);
  for (const row of totals) counts.set(row.documentId, Number(row.total));
  for (const row of unpublished) {
    if (!canSeeAmendment(actor, row)) continue;
    counts.set(row.documentId, (counts.get(row.documentId) ?? 0) + 1);
  }
  return counts;
}

type ContentFlagRow = Pick<
  DocumentRow,
  "id" | "format" | "fileUrl" | "workingVersionId" | "baseVersionId"
>;

/**
 * What loadContentFlags knows without a query, and the working versions it
 * still has to measure: a PDF has content once uploaded; a structured text
 * frozen as a base (with its working copy) has it, since publishing refuses
 * an empty text and the base never changes (as documentHasContent reads
 * it), so its working version, held in TOAST, is never decompressed for
 * the size (REN-6); only the others are measured.
 */
export function contentFlagPlan(rows: readonly ContentFlagRow[]): {
  withContent: Set<string>;
  versionIds: string[];
} {
  const withContent = new Set<string>();
  const versionIds: string[] = [];
  for (const row of rows) {
    if (row.format === "file") {
      if (row.fileUrl) withContent.add(row.id);
    } else if (row.workingVersionId) {
      if (row.baseVersionId) withContent.add(row.id);
      else versionIds.push(row.workingVersionId);
    }
  }
  return { withContent, versionIds };
}

/**
 * Documents with text or a PDF (`hasContent`): a placeholder the Secretaría
 * created for an expected document has neither. One query reads the size of
 * the working versions of the structured ones still without a base
 * (contentFlagPlan).
 */
async function loadContentFlags(
  executor: Executor,
  rows: ContentFlagRow[],
): Promise<Set<string>> {
  const { withContent, versionIds } = contentFlagPlan(rows);
  if (versionIds.length === 0) return withContent;
  const versions = await executor
    .select({
      documentId: documentVersions.documentId,
      size: sql<number>`jsonb_array_length(${documentVersions.blocks})`,
    })
    .from(documentVersions)
    .where(inArray(documentVersions.id, versionIds));
  for (const version of versions) {
    if (Number(version.size) > 0) withContent.add(version.documentId);
  }
  return withContent;
}

/**
 * Who is told whether a document has any amendment at all, unpublished
 * drafts included (DocumentSummaryDto.hasAmendments): those who delete
 * documents or agenda items, which is what it blocks.
 */
export function seesAmendmentExistence(actor: Actor): boolean {
  return canManageDocuments(actor) || canManageAssemblies(actor);
}

/** The documents with any amendment row, of any status. */
export async function loadAmendedDocumentIds(
  executor: Executor,
  documentIds: string[],
): Promise<Set<string>> {
  if (documentIds.length === 0) return new Set();
  const rows = await executor
    .selectDistinct({ documentId: amendments.documentId })
    .from(amendments)
    .where(inArray(amendments.documentId, documentIds));
  return new Set(rows.map((row) => row.documentId));
}

/** The calendar of several assemblies in one query. */
export async function loadMilestonesByAssembly(
  executor: Executor,
  assemblyIds: string[],
): Promise<Map<string, Milestones>> {
  const result = new Map<string, Milestones>(assemblyIds.map((id) => [id, {}]));
  if (assemblyIds.length === 0) return result;
  const rows = await executor
    .select({
      assemblyId: assemblyMilestones.assemblyId,
      key: assemblyMilestones.key,
      at: assemblyMilestones.at,
    })
    .from(assemblyMilestones)
    .where(inArray(assemblyMilestones.assemblyId, assemblyIds));
  for (const row of rows) {
    const milestones = result.get(row.assemblyId) ?? {};
    milestones[row.key] = row.at;
    result.set(row.assemblyId, milestones);
  }
  return result;
}

export type DocumentWithProponent = DocumentRow & {
  proponent: MemberRow | null;
};

/**
 * Summaries of document rows the caller already checked with canSeeDocument,
 * from any assembly: `milestones` holds the calendar of each one.
 * `amendmentCount` counts the amendments past draft that the actor can see
 * (see countVisibleAmendments). `loadedCoProponents` are the co-presenters
 * of those rows when the caller already read them (loadCoProponents).
 */
export async function buildDocumentSummaries(
  executor: Executor,
  actor: Actor,
  rows: DocumentWithProponent[],
  milestones: Map<string, Milestones>,
  now = new Date(),
  loadedCoProponents?: Map<string, MemberRef[]>,
): Promise<DocumentSummaryDto[]> {
  const ids = rows.map((row) => row.id);
  const [counts, content, coProponents, amended, pending, results, items] =
    await Promise.all([
      countVisibleAmendments(executor, actor, ids),
      loadContentFlags(executor, rows),
      loadedCoProponents
        ? Promise.resolve(loadedCoProponents)
        : loadCoProponents(executor, ids),
      seesAmendmentExistence(actor)
        ? loadAmendedDocumentIds(executor, ids)
        : Promise.resolve(null),
      countPendingConciliation(
        executor,
        rows.map((row) => row.consolidatedVersionId),
      ),
      loadFinalVoteResults(
        executor,
        rows.map((row) => row.finalVoteId),
      ),
      loadPresentationItems(
        executor,
        rows.map((row) => row.agendaItemId),
      ),
    ]);
  // Without its item it counts as expected: never marked unless sent.
  const late = await lateDocumentIds(
    executor,
    rows.map((document) => {
      const item = document.agendaItemId
        ? items.get(document.agendaItemId)
        : undefined;
      return {
        document,
        expected: item ? isExpectedDocument(document, item) : true,
        milestoneAt: (key: MilestoneKey) =>
          milestones.get(document.assemblyId)?.[key],
      };
    }),
  );
  // What the assembly decided on the late ones (owner's decision of
  // 2026-12-16), read only when one came in late.
  const lateRows = rows.filter((row) => late.has(row.id));
  const lateDecisions =
    lateRows.length > 0
      ? await loadLateDocumentDecisions(
          executor,
          lateRows.map((row) => row.assemblyId),
          lateRows.map((row) => row.id),
        )
      : new Map<string, LateDocumentDecision>();
  return rows.map(({ proponent, ...document }) => {
    const co = coProponents.get(document.id) ?? [];
    const calendar = milestones.get(document.assemblyId) ?? {};
    const summary = toDocumentSummaryDto(document, {
      // An executive area reads as "CEA" to whoever may not see the areas.
      ...redactPresenters(actor, toMemberRefOrNull(proponent), co),
      amendmentCount: counts.get(document.id) ?? 0,
      hasAmendments: amended ? amended.has(document.id) : null,
      window: documentWindow(document, calendar, now),
      hasContent: content.has(document.id),
      showCorrection: canSeeDocumentCorrection(actor, {
        ...document,
        coProponentMemberIds: co.map((member) => member.id),
      }),
      pendingConciliation: document.consolidatedVersionId
        ? (pending.get(document.consolidatedVersionId) ?? 0)
        : 0,
      finalVoteResult: document.finalVoteId
        ? (results.get(document.finalVoteId) ?? null)
        : null,
      late: late.has(document.id),
    });
    return {
      ...summary,
      lateDecision: late.has(document.id)
        ? (lateDecisions.get(document.id) ?? null)
        : null,
    };
  });
}

/** The agenda items `ids` name, with what isExpectedDocument reads. */
async function loadPresentationItems(
  executor: Executor,
  ids: (string | null)[],
): Promise<Map<string, PresentationItem>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await executor
    .select({
      id: agendaItems.id,
      acceptsSubmissions: agendaItems.acceptsSubmissions,
      generatedForDocumentId: agendaItems.generatedForDocumentId,
    })
    .from(agendaItems)
    .where(inArray(agendaItems.id, wanted));
  return new Map(rows.map(({ id, ...item }) => [id, item]));
}

/**
 * When each of `ids` was first presented: its earliest `document_submitted`
 * event (owner's decision of 2026-12-17). A correction the Secretaría asks
 * for clears `submittedAt` and the new sending stores its own time, but a
 * document presented in time once is never late, as it may be presented
 * again past the deadline (presentationDeadlineExempt). A document with no
 * such event (one written directly, as the seed does) is left out.
 */
async function loadFirstSubmissions(
  executor: Executor,
  ids: string[],
): Promise<Map<string, Date>> {
  if (ids.length === 0) return new Map();
  const first = sql<Date>`min(${events.createdAt})`.mapWith(events.createdAt);
  const rows = await executor
    .select({ id: events.entityId, first })
    .from(events)
    .where(
      and(
        eq(events.entityType, "document"),
        inArray(events.entityId, ids),
        eq(events.type, "document_submitted"),
      ),
    )
    .groupBy(events.entityId);
  return new Map(rows.map((row) => [row.id, row.first]));
}

/** What documentCameLate reads of a document, with its id. */
type LatenessRow = Pick<
  DocumentRow,
  "id" | "kind" | "submittedAt" | "publishedAt" | "dueAt"
>;

/**
 * The ids among `entries` that came in late (documentCameLate), judged on
 * each one's first presentation (loadFirstSubmissions): the one rule of the
 * «Fuera de plazo» badge, the summaries, the document and the final vote's
 * wait (loadLateStanding). The events are read only for the documents
 * whose current `submittedAt` reads late, since an earlier presentation can
 * only make a document on time.
 */
async function lateDocumentIds(
  executor: Executor,
  entries: {
    document: LatenessRow;
    expected: boolean;
    milestoneAt: (key: MilestoneKey) => string | Date | null | undefined;
  }[],
): Promise<Set<string>> {
  const late = entries.filter((entry) =>
    documentCameLate(entry.document, entry.expected, entry.milestoneAt),
  );
  const resent = late.filter((entry) => entry.document.submittedAt !== null);
  if (resent.length === 0) {
    return new Set(late.map((entry) => entry.document.id));
  }
  const firsts = await loadFirstSubmissions(
    executor,
    resent.map((entry) => entry.document.id),
  );
  return new Set(
    late
      .filter((entry) => {
        const first = firsts.get(entry.document.id);
        const current = entry.document.submittedAt;
        if (!first || !current || first.getTime() >= current.getTime()) {
          return true;
        }
        return documentCameLate(
          { ...entry.document, submittedAt: first },
          entry.expected,
          entry.milestoneAt,
        );
      })
      .map((entry) => entry.document.id),
  );
}

/**
 * Where a document stands on the assembly's decision to treat it (owner's
 * decisions of 2026-12-16 and 2026-12-17): `needsDecision` when it came in
 * late as its summary reads it (lateDocumentIds: on its first presentation,
 * a later `dueAt` governing) and the decision applies to it
 * (lateDecisionApplies: put to a final vote, not a report), and the
 * decision in force on it, null while undecided (or when it needs none).
 * The final vote and decideLateDocument read it under the document's lock.
 */
export async function loadLateStanding(
  executor: Executor,
  document: Pick<
    DocumentRow,
    | "id"
    | "assemblyId"
    | "kind"
    | "submittedAt"
    | "publishedAt"
    | "dueAt"
    | "agendaItemId"
    | "voted"
  >,
): Promise<{ needsDecision: boolean; decision: LateDocumentDecision | null }> {
  const [milestones, items] = await Promise.all([
    loadMilestones(executor, document.assemblyId),
    loadPresentationItems(
      executor,
      document.agendaItemId ? [document.agendaItemId] : [],
    ),
  ]);
  const item = document.agendaItemId
    ? items.get(document.agendaItemId)
    : undefined;
  const needsDecision =
    lateDecisionApplies(document) &&
    (
      await lateDocumentIds(executor, [
        {
          document,
          expected: item ? isExpectedDocument(document, item) : true,
          milestoneAt: (key) => milestones[key],
        },
      ])
    ).has(document.id);
  if (!needsDecision) return { needsDecision, decision: null };
  const decision =
    (
      await loadLateDocumentDecisions(
        executor,
        [document.assemblyId],
        [document.id],
      )
    ).get(document.id) ?? null;
  return { needsDecision, decision };
}

/**
 * What keeps each consolidated version from being final, by version id:
 * its passages pending conciliation (user's decisions of 2026-11-21) plus
 * the approved amendments it could not apply (user's decision of
 * 2026-12-09). Final ones are left out.
 */
async function countPendingConciliation(
  executor: Executor,
  versionIds: (string | null)[],
): Promise<Map<string, number>> {
  const ids = [...new Set(versionIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({
      id: documentVersions.id,
      pending: documentVersions.pendingPassages,
      unapplied: documentVersions.unappliedAmendments,
    })
    .from(documentVersions)
    .where(inArray(documentVersions.id, ids));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const count =
      storedPendingPassages(row.pending).length +
      storedUnappliedAmendments(row.unapplied).length;
    if (count > 0) counts.set(row.id, count);
  }
  return counts;
}

/**
 * The result of each final vote, by vote id (DOC-4): what the lists and the
 * agenda show in place of «Texto final».
 */
async function loadFinalVoteResults(
  executor: Executor,
  voteIds: (string | null)[],
): Promise<Map<string, VoteResult>> {
  const ids = [...new Set(voteIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ id: votes.id, result: votes.result })
    .from(votes)
    .where(inArray(votes.id, ids));
  return new Map(rows.map((row) => [row.id, row.result]));
}

/** Summaries of the documents of an assembly that the actor can see, in creation order. */
export async function loadDocumentSummaries(
  assembly: typeof assemblies.$inferSelect,
  actor: Actor,
): Promise<DocumentSummaryDto[]> {
  const [rows, milestones] = await Promise.all([
    db.query.documents.findMany({
      where: eq(documents.assemblyId, assembly.id),
      with: { proponent: true },
      orderBy: (table, { asc: ascending }) => [
        ascending(table.createdAt),
        ascending(table.id),
      ],
    }),
    loadMilestones(db, assembly.id),
  ]);
  // One read of the co-presenters serves both the visibility check (their
  // ids) and the summaries (their references).
  const coProponents = await loadCoProponents(
    db,
    rows.map((row) => row.id),
  );
  return buildDocumentSummaries(
    db,
    actor,
    rows
      .map((row) => ({
        ...row,
        coProponentMemberIds: (coProponents.get(row.id) ?? []).map(
          (member) => member.id,
        ),
      }))
      .filter((row) => canSeeDocument(actor, row)),
    new Map([[assembly.id, milestones]]),
    undefined,
    coProponents,
  );
}

async function loadVersion(id: string | null, executor: Executor) {
  if (!id) return null;
  const [version] = await executor
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.id, id));
  return version ?? null;
}

/**
 * Whether loadDocumentDto needs the blocks of the working version: only
 * while the text can change, since a frozen text is the base and the DTO
 * drops the working copy. A structured text frozen without a base (none is
 * expected: publishing makes one) still reads it, for `hasContent`.
 */
export function needsWorkingBlocks(
  document: Pick<
    DocumentRow,
    "status" | "format" | "baseVersionId" | "publishedAt"
  >,
): boolean {
  return (
    !isTextFrozen(document) ||
    (document.format === "structured" && document.baseVersionId === null)
  );
}

/**
 * `hasContent` of one document from the versions loadDocumentDto already
 * has (what loadContentFlags reads with a query): the PDF in `file` format;
 * otherwise a working version with blocks. Once the text is frozen the
 * working version is the copy publishing made of the base, so the base's
 * blocks answer for it (needsWorkingBlocks).
 */
export function documentHasContent(
  document: Pick<
    DocumentRow,
    | "status"
    | "format"
    | "fileUrl"
    | "workingVersionId"
    | "baseVersionId"
    | "publishedAt"
  >,
  versions: {
    working: { blocks: readonly unknown[] } | null;
    base: { blocks: readonly unknown[] } | null;
  },
): boolean {
  if (document.format === "file") return Boolean(document.fileUrl);
  if (!document.workingVersionId) return false;
  const source = needsWorkingBlocks(document)
    ? versions.working
    : versions.base;
  return (source?.blocks.length ?? 0) > 0;
}

/**
 * Loads the current row (by id) and everything DocumentDto needs. `resolved`
 * is that row when the caller has just read it (the document GET, through
 * resolveDocument), so it is not read again; mutations leave it out and
 * read the row they wrote.
 */
export async function loadDocumentDto(
  executor: Executor,
  assembly: AssemblyRow,
  documentId: string,
  actor: Actor,
  resolved?: DocumentRow,
): Promise<DocumentDto> {
  const [row] =
    resolved && resolved.id === documentId
      ? [resolved]
      : await executor
          .select()
          .from(documents)
          .where(eq(documents.id, documentId));
  if (!row) fail(404, "Documento no encontrado");
  const now = new Date();
  const coProponents =
    (await loadCoProponents(executor, [row.id])).get(row.id) ?? [];
  const document: PresentedDocumentRow = {
    ...row,
    coProponentMemberIds: coProponents.map((member) => member.id),
  };
  const [
    milestones,
    proponent,
    workingVersion,
    baseVersion,
    consolidatedVersion,
    finalVote,
  ] = await Promise.all([
    loadMilestones(executor, assembly.id),
    document.proponentMemberId
      ? executor
          .select()
          .from(members)
          .where(eq(members.id, document.proponentMemberId))
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    // A frozen text is the base: its working copy is not sent.
    needsWorkingBlocks(document)
      ? loadVersion(document.workingVersionId, executor)
      : Promise.resolve(null),
    loadVersion(document.baseVersionId, executor),
    loadVersion(document.consolidatedVersionId, executor),
    document.finalVoteId
      ? executor
          .select()
          .from(votes)
          .where(eq(votes.id, document.finalVoteId))
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);
  const [counts, anyAmendment, signedFile, signing] = await Promise.all([
    countVisibleAmendments(executor, actor, [document.id]),
    hasAnyAmendment(executor, document.id),
    hasSigning(document)
      ? loadSignedRecordFile(executor, document)
      : Promise.resolve(null),
    // Only whoever signs it reads its signing, and only once its text can
    // be in force: a voted text once approved (a rejected one shows none),
    // any other once published.
    isSignedDocument(document) &&
    canSignDocument(actor, document) &&
    (document.voted
      ? finalVote?.result === "approved"
      : document.status === "published")
      ? loadDocumentSigning(
          executor,
          document,
          document.voted
            ? consolidatedVersion
            : (consolidatedVersion ?? baseVersion),
          finalVote,
        )
      : Promise.resolve(null),
  ]);
  // Only a late sending marks it here, on its first presentation.
  const late = (
    await lateDocumentIds(executor, [
      { document, expected: true, milestoneAt: (key) => milestones[key] },
    ])
  ).has(document.id);
  return toDocumentDto({
    actor,
    assembly,
    document,
    milestones,
    signedFile,
    signing,
    late,
    ...redactPresenters(actor, toMemberRefOrNull(proponent), coProponents),
    amendmentCount: counts.get(document.id) ?? 0,
    hasAmendments: anyAmendment,
    hasContent: documentHasContent(document, {
      working: workingVersion,
      base: baseVersion,
    }),
    workingVersion,
    baseVersion,
    consolidatedVersion,
    finalVote,
    now,
  });
}

/** requireActor + resolveAssembly + resolveDocument for document routes. */
export async function resolveDocumentRoute(
  event: H3Event,
): Promise<DocumentRouteContext> {
  const actor = await requireActor(event);
  const assembly = await resolveAssembly(
    actor,
    getRouterParam(event, "assembly"),
  );
  const document = await resolveDocument(
    actor,
    assembly.id,
    getRouterParam(event, "document"),
  );
  return { actor, assembly, document };
}

/** Members referenced by documents must exist. */
/**
 * A member given a document as its new main presenter: it must exist and be
 * active. A member the roster sync deactivated has no account acting for it,
 * so nobody could prepare or send the document (the same rule as linking an
 * account, PUT /api/admin/users/[id]/member). Presenters that were already
 * set are never checked again.
 */
export async function requireMember(executor: Executor, memberId: string) {
  const [member] = await executor
    .select({ id: members.id, active: members.active })
    .from(members)
    .where(eq(members.id, memberId));
  if (!member) fail(422, "El miembro indicado no existe");
  if (!member.active) fail(422, "El miembro indicado está dado de baja");
  return member;
}

/** Every new co-presenter must exist and be active (see requireMember). */
export async function requireMembers(
  executor: Executor,
  memberIds: readonly string[],
): Promise<void> {
  if (memberIds.length === 0) return;
  const rows = await executor
    .select({ id: members.id, active: members.active })
    .from(members)
    .where(inArray(members.id, [...memberIds]));
  if (rows.length !== new Set(memberIds).size) {
    fail(422, "Algún miembro indicado no existe");
  }
  if (rows.some((row) => !row.active)) {
    fail(422, "Algún miembro indicado está dado de baja");
  }
}

/**
 * Every presenter (main or co-presenter) may present a document of this kind
 * (memberMayPresent): a sectorial never presents an internal motion. Applies
 * to managers too, since the rule is the member's, not the account's.
 */
export async function requirePresentersMayPresent(
  executor: Executor,
  kind: DocumentKind,
  memberIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(memberIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return;
  const rows = await executor
    .select({ acronym: members.acronym, kind: members.kind })
    .from(members)
    .where(inArray(members.id, ids));
  const barred = barredPresenters(kind, rows);
  if (barred.length > 0) {
    fail(
      422,
      `Las sectoriales no pueden presentar mociones internas: ${barred
        .map((member) => member.acronym)
        .sort()
        .join(", ")} no puede estar entre quienes la presentan`,
      { reason: PRESENTER_KIND_REASON },
    );
  }
}

/**
 * Reads and locks the current row until the transaction ends, with its
 * co-presenters (they change only under this lock). `no key update`
 * serializes every change of the document and still lets other transactions
 * insert rows that reference it (see "Row locks" by shareLockAssembly); only
 * a transaction that deletes the row takes `update`.
 */
export async function lockDocument(
  executor: Tx,
  documentId: string,
  strength: "no key update" | "update" = "no key update",
): Promise<PresentedDocumentRow> {
  const [row] = await executor
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .for(strength);
  if (!row) fail(404, "Documento no encontrado");
  return {
    ...row,
    coProponentMemberIds:
      (await loadCoProponentIds(executor, [row.id])).get(row.id) ?? [],
  };
}

/** Whether the document has something to submit or publish. */
async function hasContent(
  executor: Executor,
  document: DocumentRow,
): Promise<boolean> {
  if (document.format === "file") return Boolean(document.fileUrl);
  if (!document.workingVersionId) return false;
  const [row] = await executor
    .select({
      size: sql<number>`jsonb_array_length(${documentVersions.blocks})`,
    })
    .from(documentVersions)
    .where(eq(documentVersions.id, document.workingVersionId));
  return Number(row?.size ?? 0) > 0;
}

function emptyDocumentError(document: Pick<DocumentRow, "format">): never {
  fail(
    422,
    document.format === "file"
      ? "Falta subir el PDF del documento"
      : "El documento no tiene texto",
  );
}

// Slugs, versions and references ------------------------------------------

/**
 * slugify(title), unique within the assembly (pickDocumentSlug). Serialized
 * per assembly with an advisory lock held until the transaction ends; the
 * slug recalculation (`drizzle/reslug-documents.ts`) takes the same one.
 */
export async function uniqueDocumentSlug(
  executor: Executor,
  assemblyId: string,
  title: string,
): Promise<string> {
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`document_slug:${assemblyId}`}))`,
  );
  // Only the slugs pickDocumentSlug may compare with: the title's and its -n.
  const base = slugify(title) || "documento";
  const rows = await executor
    .select({ slug: documents.slug })
    .from(documents)
    .where(
      and(
        eq(documents.assemblyId, assemblyId),
        like(documents.slug, `${base}%`),
      ),
    );
  return pickDocumentSlug(title, new Set(rows.map((row) => row.slug)));
}

export async function nextVersionNumber(
  executor: Executor,
  documentId: string,
): Promise<number> {
  const [row] = await executor
    .select({ last: sql<number>`coalesce(max(${documentVersions.number}), 0)` })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId));
  return Number(row?.last ?? 0) + 1;
}

/**
 * Next official reference for kinds that use one: "{PREFIX} {NNN}/{YYYY}",
 * numbered per prefix and year (of `at`, in Madrid time) across every
 * assembly. Returns null for kinds without a prefix.
 */
export async function assignReference(
  executor: Executor,
  kind: DocumentKind,
  at: Date,
  /** The year to number in, instead of `at`'s (a kind change keeps it). */
  yearOverride?: string | null,
  /**
   * The document whose kind changes: it gets back the reference it held
   * under this prefix and year, if nobody holds it now (DAT-4).
   */
  reclaimFor?: string,
): Promise<string | null> {
  const prefix = DOCUMENT_KIND_DEFAULTS[kind].referencePrefix;
  if (!prefix) return null;
  const year = yearOverride ?? assemblyYear(at);
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`document_reference:${prefix}:${year}`}))`,
  );
  const shape = `${prefix} %/${year}`;
  const rows = await executor
    .select({ id: documents.id, reference: documents.reference })
    .from(documents)
    .where(like(documents.reference, shape));
  if (reclaimFor) {
    const reclaimed = reclaimedReference(
      prefix,
      year,
      await heldReferences(executor, reclaimFor),
      new Set(
        rows
          .filter((row) => row.id !== reclaimFor && row.reference)
          .map((row) => row.reference!),
      ),
    );
    if (reclaimed) return reclaimed;
  }
  // Retired ones count too, so a number is never given twice (DAT-4): a
  // deleted document's, and the one a document carried before its kind
  // changed.
  const retiredReference = sql<
    string | null
  >`coalesce(${events.payload}->>'reference', ${events.payload}->'changes'->'reference'->>'from')`;
  const retired = await executor
    .select({ reference: retiredReference })
    .from(events)
    .where(
      and(
        inArray(events.type, ["document_deleted", "document_updated"]),
        sql`${retiredReference} like ${shape}`,
      ),
    );
  return nextReference(prefix, year, [
    ...rows.map((row) => row.reference),
    ...retired.map((row) => row.reference),
  ]);
}

/**
 * The references a document held, oldest first, as its own
 * `document_updated` events recorded them (`changes.reference`, both sides).
 */
async function heldReferences(
  executor: Executor,
  documentId: string,
): Promise<(string | null)[]> {
  const change = sql`${events.payload}->'changes'->'reference'`;
  const rows = await executor
    .select({
      from: sql<string | null>`${change}->>'from'`,
      to: sql<string | null>`${change}->>'to'`,
    })
    .from(events)
    .where(
      and(
        eq(events.entityType, "document"),
        eq(events.entityId, documentId),
        eq(events.type, "document_updated"),
        sql`${change} is not null`,
      ),
    )
    .orderBy(asc(events.createdAt), asc(events.id));
  return rows.flatMap((row) => [row.from, row.to]);
}

// Metadata (PUT) ----------------------------------------------------------

/**
 * Fields only managers may change; the presenters get the kind defaults.
 * The presenters themselves (proponentMemberId, coProponentMemberIds) follow
 * planPresenters.
 */
const MANAGER_FIELDS = [
  "amendable",
  "voted",
  "majority",
  "acceptedAmendments",
  "amendmentsOpenAt",
  "amendmentsCloseAt",
  "dueAt",
  "status",
] as const satisfies readonly (keyof DocumentUpdateBody)[];

function sameDate(a: Date | null, b: string | null): boolean {
  if (a === null || b === null) return a === null && b === null;
  return a.getTime() === new Date(b).getTime();
}

/** Body fields that differ from the stored row. */
function changedFields(
  document: PresentedDocumentRow,
  body: DocumentUpdateBody,
): (keyof DocumentUpdateBody)[] {
  const changed: (keyof DocumentUpdateBody)[] = [];
  const plain = [
    "title",
    "summary",
    "kind",
    "format",
    "agendaItemId",
    "proponentMemberId",
    "amendable",
    "voted",
    "signed",
    "majority",
    "acceptedAmendments",
    "status",
  ] as const;
  for (const key of plain) {
    if (body[key] !== undefined && body[key] !== document[key])
      changed.push(key);
  }
  if (
    body.coProponentMemberIds !== undefined &&
    presentersChanged(
      {
        proponentMemberId: null,
        coProponentMemberIds: document.coProponentMemberIds,
      },
      {
        proponentMemberId: null,
        coProponentMemberIds: body.coProponentMemberIds,
      },
    )
  ) {
    changed.push("coProponentMemberIds");
  }
  if (
    body.amendmentsOpenAt !== undefined &&
    !sameDate(document.amendmentsOpenAt, body.amendmentsOpenAt)
  ) {
    changed.push("amendmentsOpenAt");
  }
  if (
    body.amendmentsCloseAt !== undefined &&
    !sameDate(document.amendmentsCloseAt, body.amendmentsCloseAt)
  ) {
    changed.push("amendmentsCloseAt");
  }
  if (body.dueAt !== undefined && !sameDate(document.dueAt, body.dueAt)) {
    changed.push("dueAt");
  }
  return changed;
}

/** How assertStatusChange answers each refusal of the shared rule. */
const STATUS_REFUSALS: Record<
  DocumentStatusRefusal,
  { status: 409 | 422; message: string }
> = {
  final_vote: {
    status: 409,
    message:
      "El documento ya se ha votado: anula la votación final antes de cambiar su estado",
  },
  not_withdrawable: {
    status: 409,
    message: "Un borrador no se puede retirar: si ya no hace falta, elimínalo",
  },
  not_published: {
    status: 409,
    message: "Solo se pueden aplazar documentos ya publicados",
  },
  republish: {
    status: 409,
    message:
      "Este documento ya se publicó: vuelve a publicarlo en lugar de presentarlo",
  },
  not_withdrawn: {
    status: 409,
    message: "Solo se puede recuperar un documento retirado",
  },
  never_presented: {
    status: 409,
    message:
      "El documento se retiró sin llegar a presentarse y no se puede recuperar como presentado",
  },
  invalid: { status: 422, message: "Cambio de estado no válido" },
};

/**
 * Status changes allowed through PUT (managers only), by the shared rule
 * (documentStatusChangeRefusal in shared/utils/documentStateRules.ts, which
 * DocumentCapabilities also reads): withdraw a presented document, postpone
 * a published one, restore a withdrawn submission never published; none
 * while a final vote decided it.
 */
export function assertStatusChange(
  document: Pick<
    DocumentRow,
    "status" | "finalVoteId" | "publishedAt" | "baseVersionId" | "submittedAt"
  >,
  next: DocumentStatus,
): void {
  const refusal = documentStatusChangeRefusal(document, next);
  if (refusal) {
    const { status, message } = STATUS_REFUSALS[refusal];
    fail(status, message);
  }
}

/** What a member reads when the item does not take the kind (itemAcceptsKind). */
export const SUBMISSION_KIND_REFUSED_MESSAGE =
  "Este punto del orden del día no admite documentos de este tipo";

/** A member presents under an item only what the item takes. */
export function requireSubmissionTarget(
  item: Pick<AgendaItemRow, "acceptsSubmissions" | "submissionKinds">,
  kind: DocumentKind,
): void {
  if (!item.acceptsSubmissions) {
    fail(
      403,
      "Este punto del orden del día no admite documentos de los miembros",
    );
  }
  if (!itemAcceptsKind(item, kind)) {
    fail(422, SUBMISSION_KIND_REFUSED_MESSAGE, {
      reason: SUBMISSION_KIND_REFUSED_REASON,
    });
  }
}

/** What anyone reads when the item chosen is another document's sub-item. */
export const AUTO_ITEM_REFUSED_MESSAGE =
  "Este subpunto es el de otro documento. Elige otro punto";

/**
 * Nobody, managers included, puts a document in the automatic sub-item of
 * another one: that item carries the other document's title, which may be
 * a draft's, and would show to everyone who sees the newcomer.
 * `documentId` is the document being moved (null when creating one).
 */
export function requireNotOthersAutoItem(
  item: Pick<AgendaItemRow, "generatedForDocumentId">,
  documentId: string | null,
): void {
  if (isAutoItem(item) && item.generatedForDocumentId !== documentId) {
    fail(422, AUTO_ITEM_REFUSED_MESSAGE, { reason: AUTO_ITEM_REFUSED_REASON });
  }
}

/**
 * The agenda item a document moves to, read under the assembly lock so
 * neither an agenda delete nor a change of what the item accepts (both
 * under lockAssembly) can happen between this check and the commit. A
 * member moves a document only to an item that takes its kind.
 */
async function requireAgendaTarget(
  executor: Executor,
  assemblyId: string,
  agendaItemId: string,
  manager: boolean,
  kind: DocumentKind,
  documentId: string,
): Promise<AgendaItemRow> {
  const [item] = await executor
    .select()
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.id, agendaItemId),
        eq(agendaItems.assemblyId, assemblyId),
      ),
    );
  if (!item) fail(404, "Punto no encontrado");
  requireNotOthersAutoItem(item, documentId);
  if (!manager) requireSubmissionTarget(item, kind);
  return item;
}

/**
 * The item whose submission rules bind a document where it hangs now: the
 * item itself, or its parent when the item is the document's automatic
 * sub-item. Null when no such item exists.
 */
async function loadSubmissionContainer(
  executor: Executor,
  document: Pick<DocumentRow, "id" | "agendaItemId">,
): Promise<AgendaItemRow | null> {
  const [item] = await executor
    .select()
    .from(agendaItems)
    .where(eq(agendaItems.id, document.agendaItemId));
  if (!item) return null;
  if (item.generatedForDocumentId !== document.id || !item.parentId) {
    return item;
  }
  const [parent] = await executor
    .select()
    .from(agendaItems)
    .where(eq(agendaItems.id, item.parentId));
  return parent ?? null;
}

/** What a presenter reads when a PDF is refused (fileFormatRefused). */
export const FILE_FORMAT_REFUSED_MESSAGE =
  "Este tipo de documento admite enmiendas, así que se presenta como texto en la plataforma. Solo la Secretaría puede subirlo en PDF.";

/**
 * Updates the metadata of a document. Presenters may change title, summary,
 * kind, format (text or PDF, until it is published; a PDF only for the types
 * that take no amendments), agenda item and
 * presenters (planPresenters) of their draft, a kind or an item only when
 * the change does not strand a draft they could still send
 * (requirePresentationChangeOpen);
 * everything else needs document:manage. The slug never changes, since it is
 * part of the URLs already shared.
 */
export async function updateDocument(
  ctx: DocumentRouteContext,
  body: DocumentUpdateBody,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  requireDocumentEditor(actor, ctx.document);
  const manager = canManageDocuments(actor);

  // An account that does not see the executive areas neither adds nor
  // removes one, and the generic "CEA" id is never a member.
  const named = await resolveBodyMembers(db, actor, {
    listed: body.coProponentMemberIds,
    named: body.proponentMemberId,
    current: [
      ...(ctx.document.proponentMemberId
        ? [ctx.document.proponentMemberId]
        : []),
      ...ctx.document.coProponentMemberIds,
    ],
    currentMain: ctx.document.proponentMemberId,
    listedCurrent: ctx.document.coProponentMemberIds,
  });
  body = {
    ...body,
    ...(named.listed !== undefined
      ? { coProponentMemberIds: named.listed }
      : {}),
    ...(body.proponentMemberId !== undefined
      ? { proponentMemberId: named.named }
      : {}),
  };

  const pending = changedFields(ctx.document, body);
  if (
    !manager &&
    pending.some((key) => (MANAGER_FIELDS as readonly string[]).includes(key))
  ) {
    fail(403, "No tienes permiso para cambiar estos datos del documento");
  }
  if (
    body.proponentMemberId &&
    body.proponentMemberId !== ctx.document.proponentMemberId
  ) {
    await requireMember(db, body.proponentMemberId);
  }
  const added = (body.coProponentMemberIds ?? []).filter(
    (id) => !ctx.document.coProponentMemberIds.includes(id),
  );
  await requireMembers(db, added);

  // A move or a new title may write agenda rows: the automatic sub-item of
  // the document is created, removed or renamed with it.
  const writesAgenda =
    (body.agendaItemId !== undefined &&
      body.agendaItemId !== ctx.document.agendaItemId) ||
    (body.title !== undefined && body.title !== ctx.document.title);

  const voided = await db.transaction(async (tx) => {
    // Agenda writes take the assembly before the document ("Row locks"), as
    // the agenda endpoints do, so the two serialize: an agenda delete then
    // finds the document under its new item and takes it into account, or
    // the move finds its target gone (requireAgendaTarget).
    if (writesAgenda) await lockAssembly(tx, assembly.id);
    const current = await lockDocument(tx, ctx.document.id);
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
    );
    requireDocumentEditor(actor, current);

    let changed = changedFields(current, body);
    if (changed.length === 0) return null;
    // The row changed since it was resolved in a way the optimistic lock
    // did not catch: never write the agenda without the assembly lock.
    if (
      !writesAgenda &&
      (changed.includes("title") || changed.includes("agendaItemId"))
    ) {
      fail(409, STALE_DOCUMENT_MESSAGE, STALE_WRITE_DATA);
    }
    // Published text (or PDF) is what amendments and the vote refer to.
    if (changed.includes("format") && isTextFrozen(current)) {
      fail(
        409,
        "El documento ya está publicado: ya no se puede cambiar entre texto y PDF",
      );
    }
    const format = body.format ?? current.format;
    // A presenter never ends with a PDF of a type that takes amendments,
    // by switching the format or by changing the type of a PDF.
    if (
      fileFormatRefused({
        manager,
        current: { kind: current.kind, format: current.format },
        next: {
          kind: changed.includes("kind") ? body.kind! : current.kind,
          format,
        },
      })
    ) {
      fail(422, FILE_FORMAT_REFUSED_MESSAGE, {
        reason: FILE_FORMAT_REFUSED_REASON,
      });
    }
    const nextKind = changed.includes("kind") ? body.kind! : current.kind;
    const patch: Partial<typeof documents.$inferInsert> = {};
    if (changed.includes("title")) patch.title = body.title;
    if (changed.includes("summary")) patch.summary = body.summary ?? null;

    // The automatic sub-item the document leaves behind (removed once it is
    // empty) and the one it gets under an item that accepts submissions.
    // `keptItem` is its automatic sub-item when that one stays because it
    // holds something else: it stops being the document's.
    let leftItem: AgendaItemRow | null = null;
    let keptItem: AgendaItemRow | null = null;
    let newItem: AgendaItemRow | null = null;
    // Where the document hangs now, and where it ends up hanging when it
    // moves (null: it stays), as the presentation rules read them.
    let hangsFrom: PresentationItem | null = null;
    let movedTo: PresentationItem | null = null;
    if (changed.includes("agendaItemId")) {
      const target = await requireAgendaTarget(
        tx,
        assembly.id,
        body.agendaItemId!,
        manager,
        nextKind,
        current.id,
      );
      const [here] = await tx
        .select()
        .from(agendaItems)
        .where(eq(agendaItems.id, current.agendaItemId));
      hangsFrom = here ?? null;
      const ownItem =
        here && here.generatedForDocumentId === current.id ? here : null;
      if (
        ownItem &&
        ownItem.parentId === target.id &&
        target.acceptsSubmissions
      ) {
        // Picking the item its own sub-item hangs from moves nothing,
        // whatever else that sub-item holds. Once that item takes no
        // submissions, picking it moves the document up to it, and the
        // sub-item goes as after any move away.
        changed = changed.filter((key) => key !== "agendaItemId");
        if (changed.length === 0) return null;
      } else {
        if (target.acceptsSubmissions) {
          newItem = await insertAutoItem(tx, {
            assemblyId: assembly.id,
            parentId: target.id,
            title: patch.title ?? current.title,
          });
          patch.agendaItemId = newItem.id;
          // What the control sheet noted about the old sub-item, its votes
          // and its «Se vota el punto» follow the document to its new one.
          if (ownItem) await moveSheetItemRow(tx, ownItem.id, newItem.id);
        } else {
          patch.agendaItemId = target.id;
        }
        movedTo = presentationItemAfterMove(current.id, target, newItem);
        leftItem = await findRemovableAutoItem(tx, current);
        if (!leftItem) keptItem = ownItem;
      }
    } else if (!manager && changed.includes("kind")) {
      // A member's document stays of a kind its item takes.
      const container = await loadSubmissionContainer(tx, current);
      if (
        container?.acceptsSubmissions &&
        !itemAcceptsKind(container, nextKind)
      ) {
        fail(422, SUBMISSION_KIND_REFUSED_MESSAGE, {
          reason: SUBMISSION_KIND_REFUSED_REASON,
        });
      }
    }
    if (!manager && (movedTo || changed.includes("kind"))) {
      // The kind's own deadline where the document hangs once stored, as
      // for creating and sending it: a change never leaves the member a
      // draft it cannot send that it could send before.
      const before =
        hangsFrom ??
        (
          await tx
            .select({
              acceptsSubmissions: agendaItems.acceptsSubmissions,
              generatedForDocumentId: agendaItems.generatedForDocumentId,
            })
            .from(agendaItems)
            .where(eq(agendaItems.id, current.agendaItemId))
        )[0];
      if (before) {
        requirePresentationChangeOpen(
          current,
          { kind: nextKind, before, after: movedTo ?? before },
          await loadMilestones(tx, assembly.id),
        );
      }
    }
    if (changed.includes("kind")) {
      patch.kind = body.kind;
      if (!manager) {
        // Presenters always get the defaults of the kind they pick.
        const defaults = DOCUMENT_KIND_DEFAULTS[body.kind!];
        patch.amendable = format === "file" ? false : defaults.amendable;
        patch.voted = defaults.voted;
        patch.signed = format === "file" ? false : defaults.signed;
        patch.majority = defaults.majority;
        patch.acceptedAmendments = defaults.acceptedAmendments;
      }
      // The official reference follows the kind (DAT-4): a number with the
      // new prefix (the one it held under it, if nobody holds it now, else
      // the next), or none for a kind without one. Never in a closed
      // assembly nor once voted, whose references stay as they were cited.
      const referenceChange = referenceOnKindChange({
        reference: current.reference,
        nextPrefix: DOCUMENT_KIND_DEFAULTS[body.kind!].referencePrefix ?? null,
        assemblyClosed: assembly.status === "closed",
        published: current.publishedAt !== null,
        // As the form reads it (DocumentDto.finalVote).
        voted: current.finalVoteId !== null,
      });
      if (referenceChange.action === "clear") {
        patch.reference = null;
      } else if (referenceChange.action === "assign") {
        patch.reference = await assignReference(
          tx,
          body.kind!,
          current.publishedAt ?? new Date(),
          referenceChange.year,
          current.id,
        );
      }
    }
    let presenters: ReturnType<typeof planPresenters> | null = null;
    if (
      changed.includes("proponentMemberId") ||
      changed.includes("coProponentMemberIds")
    ) {
      presenters = planPresenters({
        manager,
        actorMemberId: actor.memberId,
        current: {
          proponentMemberId: current.proponentMemberId,
          coProponentMemberIds: current.coProponentMemberIds,
        },
        proponentMemberId: body.proponentMemberId,
        coProponentMemberIds: body.coProponentMemberIds,
      });
      if (typeof presenters === "string") {
        // Only the main presenter or the Secretaría choose who it is.
        if (presenters === "main_only") {
          fail(403, PRESENTERS_MESSAGES.main_only, {
            reason: PRESENTERS_MAIN_ONLY_REASON,
          });
        }
        fail(422, PRESENTERS_MESSAGES[presenters]);
      }
      patch.proponentMemberId = presenters.proponentMemberId;
    }
    // The kind and the presenters it ends with: a sectorial never presents
    // an internal motion, whichever of the two changed.
    if (presenters || changed.includes("kind")) {
      const final = presenters ?? current;
      await requirePresentersMayPresent(tx, patch.kind ?? current.kind, [
        final.proponentMemberId,
        ...final.coProponentMemberIds,
      ]);
    }
    // Whether it is signed: its presenters choose it too while they edit it
    // (user's decision of 2026-11-28), after the defaults of a new kind.
    if (changed.includes("signed")) patch.signed = body.signed;
    if (manager) {
      if (changed.includes("amendable")) patch.amendable = body.amendable;
      if (changed.includes("acceptedAmendments")) {
        // The final vote settled what each amendment became.
        if (current.finalVoteId || current.consolidatedVersionId) {
          fail(
            409,
            "El documento ya se ha votado: ya no se puede cambiar qué pasa con las enmiendas aceptadas",
          );
        }
        patch.acceptedAmendments = body.acceptedAmendments;
      }
      if (changed.includes("voted")) patch.voted = body.voted;
      if (changed.includes("majority")) patch.majority = body.majority;
      if (changed.includes("amendmentsOpenAt")) {
        patch.amendmentsOpenAt = body.amendmentsOpenAt
          ? new Date(body.amendmentsOpenAt)
          : null;
      }
      if (changed.includes("amendmentsCloseAt")) {
        patch.amendmentsCloseAt = body.amendmentsCloseAt
          ? new Date(body.amendmentsCloseAt)
          : null;
      }
      if (changed.includes("dueAt")) {
        patch.dueAt = body.dueAt ? new Date(body.dueAt) : null;
      }
      if (changed.includes("status")) {
        // Restoring keeps the original submittedAt (assertStatusChange).
        assertStatusChange(current, body.status!);
        patch.status = body.status;
      }
    }

    if (changed.includes("format")) {
      // The draft text and the PDF both stay where they are, so switching
      // back loses nothing; the format says which one the document uses.
      patch.format = format;
      if (format === "file") {
        patch.amendable = false;
        patch.signed = false;
      } else {
        const defaults = DOCUMENT_KIND_DEFAULTS[patch.kind ?? current.kind];
        if (patch.amendable === undefined) patch.amendable = defaults.amendable;
        if (patch.signed === undefined) patch.signed = defaults.signed;
      }
      if (format === "structured" && !current.workingVersionId) {
        const [version] = await tx
          .insert(documentVersions)
          .values({
            documentId: current.id,
            number: await nextVersionNumber(tx, current.id),
            kind: "draft",
            blocks: [],
            contentHash: await hashBlocks([]),
            createdByUserId: actor.user.id,
          })
          .returning({ id: documentVersions.id });
        patch.workingVersionId = version!.id;
      }
    }

    if (format === "file" && (patch.amendable ?? current.amendable)) {
      fail(422, "Un documento en PDF no puede ser enmendable");
    }
    // A PDF is never signed (it is not made from a text).
    if (format === "file" && (patch.signed ?? current.signed)) {
      patch.signed = false;
    }
    const opensAt =
      patch.amendmentsOpenAt !== undefined
        ? patch.amendmentsOpenAt
        : current.amendmentsOpenAt;
    const closesAt =
      patch.amendmentsCloseAt !== undefined
        ? patch.amendmentsCloseAt
        : current.amendmentsCloseAt;
    if (opensAt && closesAt && closesAt <= opensAt) {
      fail(422, "El cierre de enmiendas debe ser posterior a la apertura");
    }

    await tx.update(documents).set(patch).where(eq(documents.id, current.id));
    // Who signs it, its kind or whether it is signed changed: the signing
    // goes, and whoever signs it now is told (user's decision of
    // 2026-12-06, signingChange). The acta de acuerdos signs on its own
    // page whatever its fields say.
    let dropped: SigningFiles | null = null;
    if (current.generated === null) {
      const signs = (signed: boolean, documentFormat: string) =>
        signed && documentFormat === "structured";
      const before = {
        kind: current.kind,
        proponentMemberId: current.proponentMemberId,
        signed: signs(current.signed, current.format),
      };
      const after = {
        kind: patch.kind ?? current.kind,
        proponentMemberId:
          patch.proponentMemberId !== undefined
            ? patch.proponentMemberId
            : current.proponentMemberId,
        signed: signs(patch.signed ?? current.signed, format),
      };
      const reason = signingChange(before, after);
      if (reason) {
        dropped = await voidSigning(
          tx,
          { assemblyId: assembly.id, documentId: current.id },
          actor,
          reason,
        );
      } else if (!before.signed && after.signed) {
        // A signing left from when it stopped being signed (before
        // 2026-12-06) never comes back with it.
        dropped = await discardSigning(tx, current.id);
      }
    }
    if (presenters) {
      await saveCoProponents(tx, current.id, presenters.coProponentMemberIds);
    }
    if (newItem) {
      await bindAutoItem(tx, {
        assemblyId: assembly.id,
        item: newItem,
        documentId: current.id,
        actor,
      });
    }
    if (leftItem) {
      await removeAutoItem(tx, {
        assemblyId: assembly.id,
        item: leftItem,
        documentId: current.id,
        actor,
      });
    }
    if (keptItem) {
      await unbindAutoItem(tx, {
        assemblyId: assembly.id,
        item: keptItem,
        documentId: current.id,
        actor,
      });
    }
    if (patch.title !== undefined && patch.agendaItemId === undefined) {
      await syncAutoItemTitle(tx, {
        assemblyId: assembly.id,
        document: current,
        title: patch.title,
        actor,
      });
    }
    // The amendments already answered follow the new rule: accepted ones
    // are incorporated, or the incorporated ones go back to the vote.
    if (
      patch.acceptedAmendments !== undefined &&
      patch.acceptedAmendments !== current.acceptedAmendments
    ) {
      await applyAcceptedAmendmentsRule(tx, {
        assemblyId: assembly.id,
        documentId: current.id,
        rule: patch.acceptedAmendments,
        mainPresenterId:
          patch.proponentMemberId !== undefined
            ? patch.proponentMemberId
            : current.proponentMemberId,
        actor,
        now: new Date(),
      });
    }
    // An extended deadline puts its late amendments back on time (ENM-10).
    if (patch.amendmentsCloseAt !== undefined) {
      await clearLateOnDocumentDeadline(tx, {
        actor,
        assembly,
        documentId: current.id,
        milestones: await loadMilestones(tx, assembly.id),
        previousCloseAt: current.amendmentsCloseAt,
      });
    }

    const fields = changed.filter((key) => key !== "status");
    if (fields.length > 0) {
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: current.id,
        documentId: current.id,
        type: "document_updated",
        payload: {
          fields,
          ...(presenters
            ? {
                proponentMemberId: presenters.proponentMemberId,
                coProponentMemberIds: presenters.coProponentMemberIds,
              }
            : {}),
          // What was written, kind defaults included; the status has its own
          // event below.
          changes: {
            ...diffChanges(current, {
              ...patch,
              status: undefined,
              workingVersionId: undefined,
            }),
            ...(presenters
              ? diffChanges(
                  {
                    coProponentMemberIds: sortedIds(
                      current.coProponentMemberIds,
                    ),
                  },
                  {
                    coProponentMemberIds: sortedIds(
                      presenters.coProponentMemberIds,
                    ),
                  },
                )
              : {}),
          },
        },
        actor,
      });
    }
    if (patch.status) {
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: current.id,
        documentId: current.id,
        type: "document_status_changed",
        payload: { from: current.status, to: patch.status },
        actor,
      });
    }
    return dropped;
  });
  await removeAllSigningFiles([voided]);

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

// Working draft -----------------------------------------------------------

/** The actor may replace the working text: structured, editable, not frozen. */
export function requireTextEditor(
  actor: Actor,
  document: PresentedDocumentRow,
): void {
  requireDocumentEditor(actor, document);
  if (document.format !== "structured") {
    fail(409, "Este documento es un PDF y no tiene texto editable");
  }
  if (isTextFrozen(document)) {
    fail(409, "El documento ya está publicado y su texto no se puede editar");
  }
}

/**
 * Replaces the blocks of the working draft in place. `baseHash` must be the
 * stored contentHash the client edited; a stale hash answers 409
 * `stale_write`. The document's updatedAt is left alone, so saving the text
 * never invalidates a metadata form open at the same time.
 */
export async function updateDocumentContent(
  ctx: DocumentRouteContext,
  body: DocumentContentBody,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  requireTextEditor(actor, ctx.document);
  const contentHash = await hashBlocks(body.blocks);

  await db.transaction(async (tx) => {
    const current = await lockDocument(tx, ctx.document.id);
    requireTextEditor(actor, current);
    if (!current.workingVersionId) fail(409, "El documento no tiene borrador");

    const [updated] = await tx
      .update(documentVersions)
      .set({ blocks: body.blocks, contentHash })
      .where(
        and(
          eq(documentVersions.id, current.workingVersionId),
          eq(documentVersions.kind, "draft"),
          eq(documentVersions.contentHash, body.baseHash),
        ),
      )
      .returning({ id: documentVersions.id });
    if (!updated) {
      fail(
        409,
        "El texto ha cambiado desde que lo abriste. Recarga la página",
        STALE_WRITE_DATA,
      );
    }
    if (contentHash === body.baseHash) return;

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_content_updated",
      payload: { contentHash, blockCount: body.blocks.length },
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

// Submission and publication ------------------------------------------------

/**
 * A presenter sends a draft to the Secretaría (`submitted`), which then
 * validates it (publishes it) or asks for a correction. Members must do it
 * before its kind's deadline (presentationDeadlinePassed; a report has none
 * and is only marked late), unless the Secretaría expects the document (see
 * presentationClosed); managers are not bound by it.
 * Presenting it again after a correction clears the correction note.
 */
export async function submitDocument(
  ctx: DocumentRouteContext,
  body: { updatedAt?: string },
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  const manager = canManageDocuments(actor);
  if (!manager && !isProponentSide(actor, ctx.document)) {
    fail(403, "Solo quien presenta el documento puede enviarlo");
  }
  if (assembly.status === "closed") {
    fail(409, "La asamblea ya está cerrada", {
      reason: ASSEMBLY_CLOSED_REASON,
    });
  }
  const milestones = manager ? {} : await loadMilestones(db, assembly.id);

  await db.transaction(async (tx) => {
    const current = await lockDocument(tx, ctx.document.id);
    // Optional on purpose: the body of submit may be empty
    // (documentActionSchema).
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
      { optional: true },
    );
    if (current.status !== "draft")
      fail(409, "Solo se pueden presentar borradores");
    if (!manager) {
      const [item] = await tx
        .select({
          acceptsSubmissions: agendaItems.acceptsSubmissions,
          generatedForDocumentId: agendaItems.generatedForDocumentId,
        })
        .from(agendaItems)
        .where(eq(agendaItems.id, current.agendaItemId));
      if (item && presentationClosed(current, item, milestones)) {
        fail(409, DOCUMENTS_DEADLINE_PASSED_MESSAGE, {
          reason: DOCUMENTS_DEADLINE_PASSED_REASON,
        });
      }
    }
    if (!(await hasContent(tx, current))) emptyDocumentError(current);

    const submittedAt = new Date();
    await tx
      .update(documents)
      .set({
        status: "submitted",
        submittedAt,
        correctionNote: null,
        correctionRequestedAt: null,
      })
      .where(eq(documents.id, current.id));
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_submitted",
      payload: {
        submittedAt: submittedAt.toISOString(),
        ...(current.correctionRequestedAt ? { afterCorrection: true } : {}),
      },
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

/**
 * The Secretaría (document:manage) sends a presented document back to its
 * presenters with a note: it returns to draft, loses its submittedAt and
 * keeps the note (correctionNote, correctionRequestedAt) until it is
 * presented again. Optimistic lock on the document.
 */
export async function requestDocumentCorrection(
  ctx: DocumentRouteContext,
  body: CorrectionBody,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  if (!canManageDocuments(actor)) {
    fail(403, "No tienes permiso para revisar documentos");
  }

  await db.transaction(async (tx) => {
    const current = await lockDocument(tx, ctx.document.id);
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
    );
    // A submitted document was never published (assertStatusChange), so it
    // can go back to an editable draft.
    if (current.status !== "submitted" || isTextFrozen(current)) {
      fail(
        409,
        "Solo se puede pedir una corrección de un documento enviado y pendiente de revisión",
      );
    }
    const requestedAt = new Date();
    await tx
      .update(documents)
      .set({
        status: "draft",
        submittedAt: null,
        correctionNote: body.note,
        correctionRequestedAt: requestedAt,
      })
      .where(eq(documents.id, current.id));
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_correction_requested",
      payload: { note: body.note },
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

/**
 * The Secretaría (document:manage) makes the main presenter's answers to a
 * published document's amendments public before their debate, or takes
 * that back. Taking it back is refused once the debate of its agenda item
 * started (`positions_debate_started_at`): the answers are public for good
 * then. Takes the assembly FOR SHARE, so a debate starting at that instant
 * (updateLiveState holds the assembly lock) is seen.
 */
export async function setPositionsPublication(
  ctx: DocumentRouteContext,
  body: PositionsPublicationBody,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  if (!canManageDocuments(actor)) {
    fail(403, "No tienes permiso para publicar las respuestas");
  }

  await db.transaction(async (tx) => {
    await shareLockAssembly(tx, assembly.id);
    const current = await lockDocument(tx, ctx.document.id);
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
    );
    if (current.status !== "published") {
      fail(
        409,
        "Solo se pueden publicar las respuestas de un documento publicado",
      );
    }
    if (body.public) {
      if (current.positionsPublishedAt !== null) return;
      await tx
        .update(documents)
        .set({
          positionsPublishedAt: new Date(),
          positionsPublishedByUserId: actor.user.id,
        })
        .where(eq(documents.id, current.id));
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: current.id,
        documentId: current.id,
        type: "document_positions_published",
        payload: { alreadyPublic: current.positionsDebateStartedAt !== null },
        actor,
      });
      return;
    }
    if (current.positionsDebateStartedAt !== null) {
      fail(
        409,
        "Ya ha empezado el debate de este documento: sus respuestas son públicas",
        { messageKey: "document.positions.errors.debateStarted" },
      );
    }
    if (current.positionsPublishedAt === null) return;
    await tx
      .update(documents)
      .set({ positionsPublishedAt: null, positionsPublishedByUserId: null })
      .where(eq(documents.id, current.id));
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_positions_unpublished",
      payload: {},
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

/**
 * Publishes a document (document:manage). A structured text is frozen as an
 * immutable `base` version, which amendments anchor to. Kinds with a
 * reference prefix get "{PREFIX} {NNN}/{YYYY}". Publishing again a withdrawn
 * or postponed document restores it with the same base and reference.
 */
export async function publishDocument(
  ctx: DocumentRouteContext,
  body: { updatedAt?: string },
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  if (!canManageDocuments(actor)) {
    fail(403, "No tienes permiso para publicar documentos");
  }

  await db.transaction(async (tx) => {
    const current = await lockDocument(tx, ctx.document.id);
    // Optional on purpose, as for submit (documentActionSchema).
    assertOptimisticLock(
      body.updatedAt,
      current.updatedAt,
      STALE_DOCUMENT_MESSAGE,
      { optional: true },
    );
    if (!isPublishable(current)) {
      fail(409, "El documento no se puede publicar en su estado actual");
    }

    const now = new Date();
    let baseVersionId = current.baseVersionId;
    if (current.format === "structured" && !baseVersionId) {
      const working = await loadVersion(current.workingVersionId, tx);
      if (!working || working.blocks.length === 0) emptyDocumentError(current);
      const [base] = await tx
        .insert(documentVersions)
        .values({
          documentId: current.id,
          number: await nextVersionNumber(tx, current.id),
          kind: "base",
          blocks: working.blocks,
          // Copied, not recomputed: jsonb may have reordered the keys.
          contentHash: working.contentHash,
          createdByUserId: actor.user.id,
        })
        .returning({ id: documentVersions.id });
      baseVersionId = base!.id;
    } else if (current.format === "file" && !current.fileUrl) {
      emptyDocumentError(current);
    }

    const reference =
      current.reference ?? (await assignReference(tx, current.kind, now));
    const republished = current.publishedAt !== null;
    await tx
      .update(documents)
      .set({
        status: "published",
        publishedAt: current.publishedAt ?? now,
        baseVersionId,
        reference,
        // Publishing is the validation: a pending correction is settled.
        correctionNote: null,
        correctionRequestedAt: null,
      })
      .where(eq(documents.id, current.id));

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: current.id,
      documentId: current.id,
      type: "document_published",
      payload: { reference, baseVersionId, republished, from: current.status },
      actor,
    });
  });

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

// Deletion ------------------------------------------------------------------

/** Whether the document has any amendment row, drafts included. */
export async function hasAnyAmendment(
  executor: Executor,
  documentId: string,
): Promise<boolean> {
  const [row] = await executor
    .select({ id: amendments.id })
    .from(amendments)
    .where(eq(amendments.documentId, documentId))
    .limit(1);
  return row !== undefined;
}

/** What a deleted document leaves on disk, removed once the delete commits. */
export interface DeletedDocumentFiles {
  /** Its PDFs: the current one and the ones it replaced once published. */
  fileUrls: string[];
  images: { id: string; mimeType: string }[];
  /**
   * Its signing's PDFs, prepared and signed (removeAllSigningFiles): the
   * prepared one carries a person's signature image (FIR-6).
   */
  signing: SigningFiles;
}

/**
 * Removes a document inside a transaction, whoever asked for it: the
 * projection stops showing it (clearLiveDocument), the votes of its final
 * vote go (their subject would point at nothing), the row goes with its
 * versions, co-presenters, PDFs, images and signing (cascade), and
 * `document_deleted` closes its history. Its automatic sub-item, if it has
 * one left empty, goes too unless `keepAgendaItem` (the agenda delete
 * removes the items itself). An item that carries its title and stays
 * keeps it withheld unless the document was public (withholdItemTitles).
 *
 * The caller checks whether the document may go (deleteBlocker, or the
 * amendments rule of the agenda delete) and holds the assembly lock
 * (lockAssembly) and the document FOR UPDATE, in that order. Returns what
 * to remove from disk after the commit (removeStoredPdf, removeImageFiles,
 * removeAllSigningFiles).
 */
export async function removeDocument(
  tx: Tx,
  input: {
    assemblyId: string;
    document: PresentedDocumentRow;
    actor: Actor;
    keepAgendaItem?: boolean;
  },
): Promise<DeletedDocumentFiles> {
  const { assemblyId, document, actor } = input;
  const autoItem = input.keepAgendaItem
    ? null
    : await findRemovableAutoItem(tx, document);
  const images = await tx
    .select({ id: documentImages.id, mimeType: documentImages.mimeType })
    .from(documentImages)
    .where(eq(documentImages.documentId, document.id));
  const files = await tx
    .select({ storedName: documentFiles.storedName })
    .from(documentFiles)
    .where(eq(documentFiles.documentId, document.id));
  const fileUrls = [
    ...new Set([
      ...(document.fileUrl ? [document.fileUrl] : []),
      ...files.map((file) => `${PDF_URL_PREFIX}${file.storedName}`),
    ]),
  ];
  // The signing row goes with the document (cascade), but its PDFs would
  // stay on disk: read them now, with no event (`document_deleted` closes
  // the history, and nobody is to sign a document that is gone).
  const signing = await discardSigning(tx, document.id);
  await clearLiveDocument(tx, {
    assemblyId,
    documentId: document.id,
    actor,
  });
  await tx
    .delete(votes)
    .where(
      and(eq(votes.subjectType, "document"), eq(votes.subjectId, document.id)),
    );
  // Before the row goes and its foreign keys clear the links.
  await withholdItemTitles(tx, {
    assemblyId,
    document,
    // With keepAgendaItem the caller deletes the item it hangs from.
    exceptItemId: input.keepAgendaItem
      ? document.agendaItemId
      : (autoItem?.id ?? null),
    actor,
  });
  await tx.delete(documents).where(eq(documents.id, document.id));
  await recordEvent(tx, {
    assemblyId,
    entityType: "document",
    entityId: document.id,
    documentId: document.id,
    type: "document_deleted",
    // An explicit allowlist (never the correction note): enough to say
    // what was deleted and to tell its presenters once the row is gone.
    payload: {
      title: document.title,
      kind: document.kind,
      format: document.format,
      reference: document.reference,
      status: document.status,
      agendaItemId: document.agendaItemId,
      proponentMemberId: document.proponentMemberId,
      coProponentMemberIds: document.coProponentMemberIds,
      submittedByUserId: document.submittedByUserId,
    },
    actor,
  });
  if (autoItem) {
    await removeAutoItem(tx, {
      assemblyId,
      item: autoItem,
      documentId: document.id,
      actor,
    });
  }
  return { fileUrls, images, signing };
}

/**
 * Groups what an assembly's documents leave on disk, per document, as
 * removeDocument hands it back: its PDFs (the current one and every
 * document_files row, once each), its images and its signing's PDFs (the
 * signed one by its stored name). Exported for tests.
 */
export function groupDocumentFiles(
  docs: { id: string; fileUrl: string | null }[],
  files: { documentId: string; storedName: string }[],
  images: { documentId: string; id: string; mimeType: string }[],
  signings: {
    documentId: string;
    prepared: string | null;
    signed: string | null;
  }[],
): DeletedDocumentFiles[] {
  const filesOf = new Map<string, string[]>();
  for (const file of files) {
    const list = filesOf.get(file.documentId) ?? [];
    list.push(`${PDF_URL_PREFIX}${file.storedName}`);
    filesOf.set(file.documentId, list);
  }
  const imagesOf = new Map<string, DeletedDocumentFiles["images"]>();
  for (const image of images) {
    const list = imagesOf.get(image.documentId) ?? [];
    list.push({ id: image.id, mimeType: image.mimeType });
    imagesOf.set(image.documentId, list);
  }
  const signingOf = new Map<string, (typeof signings)[number]>();
  for (const row of signings) signingOf.set(row.documentId, row);
  return docs.map((doc) => {
    const signing = signingOf.get(doc.id);
    return {
      fileUrls: [
        ...new Set([
          ...(doc.fileUrl ? [doc.fileUrl] : []),
          ...(filesOf.get(doc.id) ?? []),
        ]),
      ],
      images: imagesOf.get(doc.id) ?? [],
      signing: signing
        ? {
            prepared: signing.prepared,
            signed: signedRecordStoredName(signing.signed),
          }
        : { prepared: null, signed: null },
    };
  });
}

/**
 * What a draft assembly's documents leave on disk once their rows cascade
 * with it (DAT-3): plain selects inside the deletion's transaction, after
 * the assembly's row is locked; nothing changes and no event is recorded
 * (the signing rows cascade, and nobody is to sign a document that is
 * gone). The caller removes them once that commits (removeStoredPdf,
 * removeImageFiles, removeAllSigningFiles), as the agenda delete does.
 */
export async function assemblyDocumentFiles(
  tx: Executor,
  assemblyId: string,
): Promise<DeletedDocumentFiles[]> {
  const docs = await tx
    .select({ id: documents.id, fileUrl: documents.fileUrl })
    .from(documents)
    .where(eq(documents.assemblyId, assemblyId));
  if (docs.length === 0) return [];
  const files = await tx
    .select({
      documentId: documentFiles.documentId,
      storedName: documentFiles.storedName,
    })
    .from(documentFiles)
    .innerJoin(documents, eq(documents.id, documentFiles.documentId))
    .where(eq(documents.assemblyId, assemblyId));
  const images = await tx
    .select({
      documentId: documentImages.documentId,
      id: documentImages.id,
      mimeType: documentImages.mimeType,
    })
    .from(documentImages)
    .innerJoin(documents, eq(documents.id, documentImages.documentId))
    .where(eq(documents.assemblyId, assemblyId));
  const signings = await tx
    .select({
      documentId: agreementRecordSignings.documentId,
      prepared: agreementRecordSignings.preparedFile,
      signed: agreementRecordSignings.signedFileUrl,
    })
    .from(agreementRecordSignings)
    .innerJoin(documents, eq(documents.id, agreementRecordSignings.documentId))
    .where(eq(documents.assemblyId, assemblyId));
  return groupDocumentFiles(docs, files, images, signings);
}

/**
 * The documents under these agenda items, locked FOR UPDATE in id order
 * (after the assembly, "Row locks"), with their co-presenters and how many
 * amendment rows of any status each one has. For the agenda delete, which
 * removes them all or none.
 */
export async function lockDocumentsUnder(
  tx: Tx,
  agendaItemIds: string[],
): Promise<{ document: PresentedDocumentRow; amendments: number }[]> {
  if (agendaItemIds.length === 0) return [];
  const rows = await tx
    .select()
    .from(documents)
    .where(inArray(documents.agendaItemId, agendaItemIds))
    .orderBy(asc(documents.id))
    .for("update");
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [coProponents, totals] = await Promise.all([
    loadCoProponentIds(tx, ids),
    tx
      .select({ documentId: amendments.documentId, total: count() })
      .from(amendments)
      .where(inArray(amendments.documentId, ids))
      .groupBy(amendments.documentId),
  ]);
  const amendmentTotals = new Map(
    totals.map((row) => [row.documentId, Number(row.total)]),
  );
  return rows.map((row) => ({
    document: {
      ...row,
      coProponentMemberIds: coProponents.get(row.id) ?? [],
    },
    amendments: amendmentTotals.get(row.id) ?? 0,
  }));
}

/**
 * Deletes a document (document:manage) unless deleteBlocker refuses it: a
 * final vote, or a published text with amendments. What goes with it is in
 * removeDocument; the events stay in the history, closed by
 * `document_deleted`.
 *
 * The assembly is locked first: the delete may clear the live projection
 * and remove the document's automatic sub-item, an agenda write. The
 * document is locked FOR UPDATE before counting its amendments: an
 * amendment insert takes FOR KEY SHARE on it, so one in flight finishes
 * first and is counted, and one that starts later fails its foreign key.
 * Returns the image files to remove (removeImageFiles); the PDFs, its
 * signing's included, are already removed.
 */
export async function deleteDocument(
  ctx: DocumentRouteContext,
): Promise<{ success: true; images: DeletedDocumentFiles["images"] }> {
  const { actor, assembly } = ctx;
  if (!canManageDocuments(actor)) {
    fail(403, "No tienes permiso para eliminar documentos");
  }

  const files = await db.transaction(async (tx) => {
    await lockAssembly(tx, assembly.id);
    const current = await lockDocument(tx, ctx.document.id, "update");
    const blocker = deleteBlocker(
      current,
      await hasAnyAmendment(tx, current.id),
    );
    if (blocker) fail(409, blocker);
    return removeDocument(tx, {
      assemblyId: assembly.id,
      document: current,
      actor,
    });
  });

  for (const fileUrl of files.fileUrls) await removeStoredPdf(fileUrl);
  await removeAllSigningFiles([files.signing]);
  return { success: true, images: files.images };
}

// Live projection -----------------------------------------------------------

/**
 * What the projection points at (shared/utils/liveBloc.ts): the agenda item,
 * the document, the amendment or the bloc, and the vote.
 */
type LivePointer = LivePointerFields;

/**
 * Row locks. Every transaction that locks more than one of these rows takes
 * them in this order, so two transactions never wait on each other:
 *
 * 1. the assembly: FOR SHARE (shareLockAssembly) in the transactions that
 *    move the live projection from a document or amendment path, NO KEY
 *    UPDATE in lockAssembly (agenda, calendar, PUT .../live-state, the
 *    signed convocatoria's writes, and the document paths that may write
 *    agenda rows: creating a document, deleting one, and updateDocument
 *    when it moves or renames one, so they serialize with an agenda
 *    delete);
 * 2. the document: NO KEY UPDATE, or FOR SHARE in the amendment paths
 *    (lockDocument here and in amendments.ts);
 * 3. amendment rows, in id order (lockAmendments in amendments.ts);
 * 4. acceptance rows;
 * 5. the live_state row (lockLiveState, the PUT .../live-state upsert).
 *
 * A vote row (voiding a vote on an agenda item, or changing a vote's
 * unanimity, itemVotes.ts) is locked NO KEY UPDATE after the assembly and
 * the document it decides (FOR SHARE, the documents of an agenda item in id
 * order), and before live_state.
 *
 * recordItemVote (itemVotes.ts) takes a transaction advisory lock per agenda
 * item (`item_vote:<id>`, lockItemVotes) right after the assembly's share
 * lock and before the item's documents, so two recordings of one item take
 * turns (CON-8); nothing else takes it. The speaking turns' writes
 * (speakers.ts, lockSpeakers) do the same with `speakers:<assembly id>`
 * after the assembly's share lock, so they no longer wait for a vote being
 * saved and still wait for the NO KEY UPDATE writers (CON-1).
 *
 * Explicit locks on the rows of this list (vote rows included) are NO KEY
 * UPDATE or FOR SHARE, never FOR UPDATE, except on a row the transaction
 * deletes (deleteDocument, and the agenda delete, which locks the documents
 * it removes after the assembly, in id order: lockDocumentsUnder). The
 * foreign key checks of an insert or update take FOR KEY SHARE on the rows
 * they reference: the assembly for events, votes and decisions, the document
 * for versions, amendments and live_state, the amendment for relations,
 * sources and positions. Only FOR UPDATE conflicts with FOR KEY SHARE, so
 * those checks never wait on a lock of this list and may come in any order.
 * The lock helpers take Tx: called with `db`, a lock would end with its
 * statement.
 *
 * Scope (ARQ-30): the rule is for this chain, the rows the session's writes
 * reference. Outside it FOR UPDATE is deliberate where it stands: on rows no
 * foreign key check of these paths waits on (private notes, corrections of
 * form, the agreements record's texts and signings, transactional_revisions,
 * calendar rules, notification settings, avatars, the Drive binding, the
 * seating plan in lockPlan and its retention), the outbox claim (FOR UPDATE
 * SKIP LOCKED), `members` in the roster sync and `users` in role sync. The
 * signed convocatoria's writes (convocation.ts: its upload, and deleting a
 * version it replaced) lock the assembly NO KEY UPDATE, as lockAssembly and
 * before anything else (ARQ-30, 2026-12-16; the upload took FOR UPDATE
 * before, which the foreign key checks of the room's writes waited on).
 *
 * Known exception: deleting a draft assembly takes FOR UPDATE on it before
 * its cascade reaches the documents, so it can deadlock with a draft being
 * saved in that assembly at the same instant. Only managers see a draft
 * assembly, and Postgres aborts one of the two, so it is accepted.
 */
export async function shareLockAssembly(
  tx: Tx,
  assemblyId: string,
): Promise<Pick<AssemblyRow, "status" | "settings"> | null> {
  // Agenda, headcount and status writes lock the row NO KEY UPDATE, so what
  // is read under this lock (the status, the latest headcount) holds until
  // the transaction ends.
  const [row] = await tx
    .select({ status: assemblies.status, settings: assemblies.settings })
    .from(assemblies)
    .where(eq(assemblies.id, assemblyId))
    .for("share");
  return row ?? null;
}

/**
 * Locks the live_state row of a session, or returns null when the session has
 * not started (no row). The assembly is share-locked first: updateLiveState
 * locks it (lockAssembly) and then writes a full row read earlier, so without
 * it a concurrent PUT .../live-state could overwrite this change. Callers
 * take that share lock before any document lock (see "Row locks" above);
 * taking it again here is a no-op that keeps the helper safe on its own.
 * Answers the row and the assembly's status read under that lock.
 */
async function lockLiveState(
  tx: Tx,
  assemblyId: string,
): Promise<LockedLiveState | null> {
  const assembly = await shareLockAssembly(tx, assemblyId);
  const [row] = await tx
    .select({
      agendaItemId: liveState.agendaItemId,
      documentId: liveState.documentId,
      amendmentId: liveState.amendmentId,
      amendmentBloc: liveState.amendmentBloc,
      amendmentBlocOptions: liveState.amendmentBlocOptions,
      amendmentBlocPurpose: liveState.amendmentBlocPurpose,
      voteId: liveState.voteId,
    })
    .from(liveState)
    .where(eq(liveState.assemblyId, assemblyId))
    .for("no key update");
  if (!row) return null;
  const bloc = normalizeBloc(row.amendmentBloc);
  const options = normalizeBlocOptions(row.amendmentBlocOptions, bloc);
  return {
    status: assembly?.status ?? null,
    previous: {
      ...row,
      amendmentBloc: bloc,
      amendmentBlocOptions: options,
      amendmentBlocPurpose: normalizeBlocPurpose(
        row.amendmentBlocPurpose,
        bloc,
        options,
      ),
    },
  };
}

/** The live_state row under its lock (lockLiveState). */
type LockedLiveState = {
  status: AssemblyRow["status"] | null;
  previous: LivePointer;
};

async function writeLiveState(
  tx: Executor,
  assemblyId: string,
  locked: LockedLiveState,
  next: LivePointer,
  actor: Actor,
): Promise<void> {
  const { previous } = locked;
  const changed = changedLiveFields(previous, next);
  if (changed.length === 0) return;
  // Ids only, the 7 pointer fields with their nulls (liveChangedPayload,
  // `pointer`; the PUT's omits null bloc options and adds the room's own
  // fields).
  await applyLiveChange(tx, {
    assemblyId,
    actor,
    write: {
      set: { ...next, updatedByUserId: actor.user.id, updatedAt: sql`now()` },
    },
    change: { kind: "pointer", changed, next },
  });
  // The same marks as updateLiveState (sessionProgress.ts): a vote that
  // takes the screen to another document marks it projected and what it
  // presents treated, and the amendments on screen projected.
  await applyOnScreenMarks(tx, {
    assemblyId,
    status: locked.status,
    previous,
    next,
    actor,
  });
  // What goes into debate makes its answers public (as updateLiveState).
  if (changed.includes("agendaItemId") || changed.includes("documentId")) {
    await stampDebateStarted(tx, {
      assemblyId,
      agendaItemId: next.agendaItemId,
      documentId: next.documentId,
      actor,
    });
  }
}

/**
 * Projects a vote the server has just recorded, inside the transaction that
 * recorded it, when the session has a live_state row. An amendment or
 * document vote also points the projection at what was voted (choosing a new
 * document selects its agenda item, as PUT .../live-state does); a decision
 * vote only replaces the vote. Records `live_changed`, marks in session the
 * document it takes the screen to as projected (applyOnScreenMarks), and
 * forgets a secret vote's count kept for the projection (endLiveTally), so none left
 * behind covers the result. Answers whether it went on screen (false
 * without a live_state row), which the vote's response carries as
 * `projected` (CON-7).
 */
export async function pointLiveVote(
  tx: Tx,
  input: {
    assemblyId: string;
    voteId: string;
    actor: Actor;
    subject?: {
      documentId: string;
      agendaItemId: string | null;
      amendmentId: string | null;
    };
  },
): Promise<boolean> {
  const locked = await lockLiveState(tx, input.assemblyId);
  if (!locked) return false;
  const { previous } = locked;
  // A vote takes the bloc off the screen (nextLivePointer).
  const next: LivePointer = {
    ...previous,
    voteId: input.voteId,
    amendmentBloc: null,
    amendmentBlocOptions: null,
    amendmentBlocPurpose: null,
  };
  if (input.subject) {
    if (input.subject.documentId !== previous.documentId) {
      next.agendaItemId = input.subject.agendaItemId;
    }
    next.documentId = input.subject.documentId;
    next.amendmentId = input.subject.amendmentId;
  }
  await writeLiveState(tx, input.assemblyId, locked, next, input.actor);
  // A result goes on screen: no count left behind may cover it (open
  // projections drop theirs when the vote on screen changes).
  endLiveTally(input.assemblyId);
  return true;
}

/**
 * Projects a vote on an agenda item the Mesa has just recorded, inside the
 * transaction that recorded it, only while the projection is still on that
 * item: it replaces the vote and nothing else. Answers whether it went on
 * screen (false without a live_state row or on another item). Records
 * `live_changed` and forgets a count kept for the projection when it does.
 */
export async function projectItemVote(
  tx: Tx,
  input: {
    assemblyId: string;
    voteId: string;
    agendaItemId: string;
    actor: Actor;
  },
): Promise<boolean> {
  const locked = await lockLiveState(tx, input.assemblyId);
  if (!locked || locked.previous.agendaItemId !== input.agendaItemId) {
    return false;
  }
  await writeLiveState(
    tx,
    input.assemblyId,
    locked,
    {
      ...locked.previous,
      voteId: input.voteId,
      amendmentBloc: null,
      amendmentBlocOptions: null,
      amendmentBlocPurpose: null,
    },
    input.actor,
  );
  endLiveTally(input.assemblyId);
  return true;
}

/**
 * Stops projecting a vote that has just been voided (amendment reopened,
 * final vote annulled, a vote on an agenda item voided). Leaves the
 * projection alone when it shows anything else. Records `live_changed` when
 * it clears it.
 */
export async function clearLiveVote(
  tx: Tx,
  input: { assemblyId: string; voteId: string | null; actor: Actor },
): Promise<void> {
  if (!input.voteId) return;
  const locked = await lockLiveState(tx, input.assemblyId);
  if (!locked || locked.previous.voteId !== input.voteId) return;
  await writeLiveState(
    tx,
    input.assemblyId,
    locked,
    { ...locked.previous, voteId: null },
    input.actor,
  );
}

/**
 * Stops projecting a document that is being deleted, keeping its agenda item
 * on screen. Without it the foreign key would clear the pointer silently and
 * the live views would keep showing the document. Records `live_changed`.
 */
async function clearLiveDocument(
  tx: Tx,
  input: { assemblyId: string; documentId: string; actor: Actor },
): Promise<void> {
  const locked = await lockLiveState(tx, input.assemblyId);
  if (!locked || locked.previous.documentId !== input.documentId) return;
  await writeLiveState(
    tx,
    input.assemblyId,
    locked,
    {
      ...locked.previous,
      documentId: null,
      amendmentId: null,
      amendmentBloc: null,
      amendmentBlocOptions: null,
      amendmentBlocPurpose: null,
      voteId: null,
    },
    input.actor,
  );
}

// Final vote ----------------------------------------------------------------

/**
 * Result of a final vote. Assent approves without counts; a tie under
 * tieRule "repeat" answers 409 `vote_tie` (VOTE_TIE_REASON) and stores nothing.
 */
export function evaluateFinalVote(
  vote: VoteInput,
  majority: Majority,
  settings: Pick<AssemblySettings, "denominator" | "tieRule">,
): VoteResult {
  if (vote.method === "assent") return "approved";
  const outcome = computeVoteOutcome(
    {
      inFavor: vote.inFavor ?? 0,
      against: vote.against ?? 0,
      abstentions: vote.abstentions ?? 0,
      blank: vote.blank ?? 0,
      invalid: vote.invalid ?? 0,
      present: vote.present ?? null,
    },
    majority,
    settings,
  );
  if (outcome.inconsistent) {
    fail(422, "Los votos emitidos superan a los miembros presentes", {
      // Same shape as the amendment votes (evaluateVoteInput).
      reasons: [{ index: -1, reason: "inconsistent_counts" }],
    });
  }
  if (outcome.result === "tie") {
    fail(409, "Empate: hay que repetir la votación", {
      reason: VOTE_TIE_REASON,
    });
  }
  return outcome.result;
}

/** What the final vote stores of a structured text. */
export interface FinalVoteConsolidation {
  blocks: Block[];
  applied: string[];
  wordingIds: string[];
  /** Approved pending conciliation (allowPendingPassages). */
  pending: PendingPassage[];
  /** Approved amendments the text could not apply. */
  unapplied: ConsolidationConflict[];
}

/**
 * What the final vote stores of a structured text (user's decisions of
 * 2026-11-21 and 2026-12-09): passages still to word refuse an approval
 * unless left pending; approved amendments it cannot apply never refuse it:
 * the text is stored without them and stays pending until a correction of
 * form incorporates them.
 */
export function finalVoteConsolidation(
  outcome: ApprovedConsolidation,
  result: VoteResult,
  allowPendingPassages: boolean,
): FinalVoteConsolidation {
  // Where approved amendments collide, the Mesa words the passage first
  // (shared/utils/content/passages.ts), unless it chose to vote leaving it
  // pending conciliation (user's decisions of 2026-11-21): the text then
  // carries the automatic proposal there.
  const pendingPassages = outcome.passages.filter(
    (passage) => passage.status === "pending",
  );
  // A rejection fixes no text: nothing is left pending then.
  if (
    pendingPassages.length > 0 &&
    result === "approved" &&
    !allowPendingPassages
  ) {
    fail(409, "Falta que la Mesa fije la redacción de algún pasaje", {
      pendingPassages,
    });
  }
  return {
    blocks: outcome.blocks,
    applied: outcome.applied,
    wordingIds: outcome.wordingIds,
    pending: pendingPassagesOf(outcome),
    unapplied: outcome.conflicts.map((conflict) => ({
      amendmentId: conflict.amendmentId,
      conflictsWith: [...conflict.conflictsWith],
    })),
  };
}

/**
 * The amendments a final vote lapses (finalVoteGate `lapsing`: presented,
 * never validated by the Secretaría), in its transaction (user's decision
 * of 2026-12-09): once the text is voted they lose their object. A lapse is
 * the Mesa's to record (unlike declaring one inadmissible, the
 * Secretaría's), so the vote records it: `amendment_lapsed` with
 * FINAL_VOTE_LAPSE_REASON and the vote's id, which tells their authors in
 * the platform only (eventMayNotify sends no email) and lets
 * voidFinalVote bring back exactly these. Their outcome note stays: it
 * is what they had while presented. They cannot be the parents of a
 * transactional (only published amendments are), so nothing closes with
 * them. Rows read under the document's lock: one changed meanwhile is a
 * stale write.
 */
async function lapseUnvalidated(
  tx: Executor,
  input: {
    assemblyId: string;
    documentId: string;
    voteId: string;
    ids: readonly string[];
    actor: Actor;
  },
): Promise<void> {
  if (input.ids.length === 0) return;
  const lapsed = await tx
    .update(amendments)
    .set({ status: "lapsed", decidedAt: new Date() })
    .where(
      and(
        eq(amendments.documentId, input.documentId),
        inArray(amendments.id, [...input.ids]),
        eq(amendments.status, "submitted"),
        isNull(amendments.validatedAt),
      ),
    )
    .returning({ id: amendments.id });
  if (lapsed.length !== input.ids.length) {
    fail(
      409,
      "Las enmiendas han cambiado. Recarga la página",
      STALE_WRITE_DATA,
    );
  }
  for (const row of lapsed) {
    await recordEvent(tx, {
      assemblyId: input.assemblyId,
      documentId: input.documentId,
      entityType: "amendment",
      entityId: row.id,
      type: "amendment_lapsed",
      payload: { reason: FINAL_VOTE_LAPSE_REASON, voteId: input.voteId },
      actor: input.actor,
    });
  }
}

/**
 * Brings back what the annulled final vote `voteId` lapsed
 * (lapseUnvalidated), and only that: each amendment still lapsed goes back
 * to presented and pending validation (`submitted`, no decision), as it
 * was, with `amendment_reopened` (`previousStatus: "lapsed"`, reason
 * FINAL_VOTE_ANNULLED_REASON) for its history and its authors' news.
 */
async function restoreFinalVoteLapses(
  tx: Executor,
  input: {
    assemblyId: string;
    documentId: string;
    voteId: string;
    actor: Actor;
  },
): Promise<void> {
  const lapses = await tx
    .select({ entityId: events.entityId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.assemblyId, input.assemblyId),
        eq(events.type, "amendment_lapsed"),
        eq(events.entityType, "amendment"),
        sql`${events.payload}->>'reason' = ${FINAL_VOTE_LAPSE_REASON}`,
        sql`${events.payload}->>'voteId' = ${input.voteId}`,
      ),
    );
  if (lapses.length === 0) return;
  const current = await tx
    .select({ id: amendments.id, status: amendments.status })
    .from(amendments)
    .where(
      and(
        eq(amendments.documentId, input.documentId),
        inArray(amendments.id, [
          ...new Set(lapses.map((event) => event.entityId)),
        ]),
      ),
    );
  const ids = finalVoteLapsesToRestore(
    lapses,
    input.voteId,
    new Map(current.map((row) => [row.id, row.status])),
  );
  if (ids.length === 0) return;
  const restored = await tx
    .update(amendments)
    .set({ status: "submitted", decidedAt: null })
    .where(
      and(
        eq(amendments.documentId, input.documentId),
        inArray(amendments.id, ids),
        eq(amendments.status, "lapsed"),
      ),
    )
    .returning({ id: amendments.id });
  for (const row of restored) {
    await recordEvent(tx, {
      assemblyId: input.assemblyId,
      documentId: input.documentId,
      entityType: "amendment",
      entityId: row.id,
      type: "amendment_reopened",
      payload: {
        previousStatus: "lapsed",
        reason: FINAL_VOTE_ANNULLED_REASON,
        voteId: input.voteId,
      },
      actor: input.actor,
    });
  }
}

/**
 * The majority a final vote is counted under: the one sent, or the
 * document's. A lower one than the document's needs a note saying why, which
 * the vote keeps: 422 FINAL_VOTE_MAJORITY_LOWERED_REASON without it. Assent
 * is counted under none.
 */
export function finalVoteMajority(
  vote: Pick<VoteInput, "method" | "majority" | "note">,
  required: Majority,
): Majority {
  const majority = vote.majority ?? required;
  if (
    vote.method !== "assent" &&
    isLowerMajority(majority, required) &&
    !vote.note?.trim()
  ) {
    fail(
      422,
      "La mayoría elegida es inferior a la del documento: explica el motivo en la nota",
      { reason: FINAL_VOTE_MAJORITY_LOWERED_REASON },
    );
  }
  return majority;
}

/**
 * The final vote on the whole text (session:moderate).
 *
 * - Whatever the result, no amendment that matters for the text may be
 *   unpublished (validated, undecided or approved) or published and
 *   undecided (user's decision of 2026-12-09, finalVoteGate): 409
 *   FINAL_VOTE_AMENDMENTS_OPEN_REASON with `{ blocking: [{ id, cause }] }`.
 * - A late document (loadLateStanding: late and not a report) waits for the
 *   assembly's decision to treat it (owner's decisions of 2026-12-16): 409
 *   DOCUMENT_LATE_UNDECIDED_REASON while undecided, DOCUMENT_NOT_TREATED_REASON
 *   after «No tratarlo».
 * - Amendments presented and never validated lapse in the vote's transaction
 *   (`amendment_lapsed` with `reason: "final_vote"` and the vote's id, in-app
 *   news for their authors, no email): voidFinalVote brings them back.
 * - Approved amendments are consolidated over the base in approval order, or
 *   in `body.order`, which must list exactly those amendments. Approved
 *   amendments that cannot be applied no longer answer 409 (user's decision
 *   of 2026-12-09): an approval stores the text without them and lists them
 *   in the version's `unappliedAmendments`; a rejection stores no text.
 * - A majority lower than the document's needs a note (finalVoteMajority).
 * - The vote is stored and linked as `finalVoteId` whatever its result, which
 *   closes the amendments of the document. When approved, a structured text
 *   gets its `consolidated` version. The live projection shows the vote when
 *   it comes from the console that controls it; the response's `projected`
 *   says whether it went on screen (CON-7).
 * - DELETE .../final-vote annuls it (voidFinalVote).
 */
export async function recordFinalVote(
  ctx: DocumentRouteContext,
  body: FinalVoteBody,
  /**
   * The request comes from the session console that controls the
   * projection (controlsProjection): only then does a vote go on screen.
   */
  options: { controlsProjection?: boolean } = {},
): Promise<FinalVoteResultDto> {
  const { actor, assembly } = ctx;
  if (!canRecordResults(actor))
    fail(403, "No tienes permiso para registrar votaciones");
  assertSessionOpen(assembly.status);
  // Recorded from the control sheet, from a console without control, or by
  // whoever only records results: the projection stays where it is.
  const project =
    body.project !== false &&
    canModerate(actor) &&
    options.controlsProjection === true;

  const projected = await db.transaction(async (tx) => {
    // The projection shows the vote: assembly before document ("Row locks").
    // The session is still open under that lock (a suspension waits), and
    // the latest headcount is read under it: a headcount write waits.
    const lockedAssembly = await shareLockAssembly(tx, assembly.id);
    if (!lockedAssembly) fail(404, "Asamblea no encontrada");
    assertSessionOpen(lockedAssembly.status);
    // The settings are read under the same lock: a settings write waits.
    const settings = assemblySettings(lockedAssembly);
    // The members present come from the Mesa's latest headcount unless typed.
    const based = await withHeadcount(tx, assembly.id, body.vote, settings);
    const vote = based.vote;
    const document = await lockDocument(tx, ctx.document.id);
    if (document.status !== "published")
      fail(409, "El documento no está publicado");
    if (!document.voted) fail(409, "Este documento no se somete a votación");
    if (document.finalVoteId) fail(409, "El documento ya se ha votado");
    // A late document is voted only once the assembly decided to treat it
    // (owner's decisions of 2026-12-16): undecided or «No tratarlo», no.
    // Its decision locks the document too, so it is read as it stands.
    const late = await loadLateStanding(tx, document);
    if (late.needsDecision && late.decision === null) {
      fail(409, "La Mesa debe decidir antes si se trata este documento", {
        reason: DOCUMENT_LATE_UNDECIDED_REASON,
      });
    }
    if (late.decision === "not_treated") {
      fail(409, "La asamblea decidió no tratar este documento", {
        reason: DOCUMENT_NOT_TREATED_REASON,
      });
    }

    const majority = finalVoteMajority(vote, document.majority);
    const result = evaluateFinalVote(vote, majority, settings);

    const rows = await tx
      .select({
        id: amendments.id,
        kind: amendments.kind,
        status: amendments.status,
        ops: amendments.ops,
        number: amendments.number,
        decidedAt: amendments.decidedAt,
        createdAt: amendments.createdAt,
        validatedAt: amendments.validatedAt,
        publishedAt: amendments.publishedAt,
      })
      .from(amendments)
      .where(eq(amendments.documentId, document.id));
    // Read under the document's lock: a validation, a publication or a
    // decision waits for this vote (they take it too), and refuses once it
    // is recorded. The gate holds whatever the result, as the undecided
    // amendments always did: a rejection also closes them.
    const gate = finalVoteGate(
      rows.map((row) => ({
        id: row.id,
        status: row.status,
        validated: row.validatedAt !== null,
        published: row.publishedAt !== null,
      })),
    );
    if (gate.blocking.length > 0) {
      fail(409, "Quedan enmiendas por publicar o por decidir", {
        reason: FINAL_VOTE_AMENDMENTS_OPEN_REASON,
        blocking: gate.blocking,
      });
    }

    const approved = inApprovalOrder(
      rows.filter((row) => row.status === "approved"),
    );
    let ordered = approved;
    // A conciliation after the vote rebuilds the text in approval order,
    // so passages may only stay pending over that order.
    if (body.order && body.allowPendingPassages) {
      fail(
        422,
        "No se puede dejar un pasaje pendiente de conciliar con otro orden de aplicación",
      );
    }
    if (body.order) {
      const byId = new Map(approved.map((row) => [row.id, row]));
      if (
        body.order.length !== approved.length ||
        body.order.some((id) => !byId.has(id))
      ) {
        fail(422, "El orden debe incluir exactamente las enmiendas aprobadas", {
          approvedIds: approved.map((row) => row.id),
        });
      }
      ordered = body.order.map((id) => byId.get(id)!);
    }

    let consolidated: FinalVoteConsolidation | null = null;
    if (document.format === "structured") {
      const base = await loadVersion(document.baseVersionId, tx);
      if (!base) fail(409, "El documento no tiene texto base");
      const wordings = await loadPassageWordings(tx, document.id);
      const outcome = consolidateApproved(
        base.blocks,
        ordered.map((row) => ({ id: row.id, ops: row.ops })),
        { wordings: wordingInputs(wordings) },
      );
      consolidated = finalVoteConsolidation(
        outcome,
        result,
        body.allowPendingPassages === true,
      );
    }

    const [voteRow] = await tx
      .insert(votes)
      .values({
        assemblyId: assembly.id,
        subjectType: "document",
        subjectId: document.id,
        method: vote.method,
        inFavor: vote.inFavor ?? 0,
        against: vote.against ?? 0,
        abstentions: vote.abstentions ?? 0,
        blank: vote.blank ?? 0,
        invalid: vote.invalid ?? 0,
        notCast: vote.notCast ?? 0,
        present: vote.present ?? null,
        headcountId: based.headcountId,
        ballots: based.ballots ?? null,
        majority,
        result,
        note: vote.note ?? null,
        // An assent nobody objected to when the Mesa asked for unanimity
        // (user's decision of 2026-11-19), as on an agenda item's vote.
        unanimous: vote.method === "assent" && vote.unanimous === true,
        recordedByUserId: actor.user.id,
      })
      .returning();

    let consolidatedVersionId: string | null = null;
    if (result === "approved" && consolidated) {
      const [version] = await tx
        .insert(documentVersions)
        .values({
          documentId: document.id,
          number: await nextVersionNumber(tx, document.id),
          kind: "consolidated",
          blocks: consolidated.blocks,
          contentHash: await hashBlocks(consolidated.blocks),
          pendingPassages:
            consolidated.pending.length > 0 ? consolidated.pending : null,
          unappliedAmendments:
            consolidated.unapplied.length > 0 ? consolidated.unapplied : null,
          createdByUserId: actor.user.id,
        })
        .returning({ id: documentVersions.id });
      consolidatedVersionId = version!.id;
    }
    const pendingPassageKeys =
      consolidatedVersionId && consolidated
        ? consolidated.pending.map((passage) => passage.key)
        : [];
    const unappliedAmendmentIds =
      consolidatedVersionId && consolidated
        ? consolidated.unapplied.map((conflict) => conflict.amendmentId)
        : [];

    await tx
      .update(documents)
      .set({
        finalVoteId: voteRow!.id,
        ...(consolidatedVersionId ? { consolidatedVersionId } : {}),
      })
      .where(eq(documents.id, document.id));

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "vote",
      entityId: voteRow!.id,
      documentId: document.id,
      type: "vote_recorded",
      payload: { subjectType: "document", subjectId: document.id, result },
      actor,
    });
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: document.id,
      documentId: document.id,
      type: "document_voted",
      payload: {
        voteId: voteRow!.id,
        result,
        method: voteRow!.method,
        majority,
        inFavor: voteRow!.inFavor,
        against: voteRow!.against,
        abstentions: voteRow!.abstentions,
        blank: voteRow!.blank,
        invalid: voteRow!.invalid,
        notCast: voteRow!.notCast,
        present: voteRow!.present,
        unanimous: voteRow!.unanimous,
        consolidatedVersionId,
        appliedAmendmentIds:
          result === "approved" ? (consolidated?.applied ?? []) : [],
        wordingIds:
          result === "approved" ? (consolidated?.wordingIds ?? []) : [],
        ...(pendingPassageKeys.length > 0 ? { pendingPassageKeys } : {}),
        ...(unappliedAmendmentIds.length > 0 ? { unappliedAmendmentIds } : {}),
      },
      actor,
    });
    await lapseUnvalidated(tx, {
      assemblyId: assembly.id,
      documentId: document.id,
      voteId: voteRow!.id,
      ids: gate.lapsing,
      actor,
    });
    return (
      project &&
      (await pointLiveVote(tx, {
        assemblyId: assembly.id,
        voteId: voteRow!.id,
        actor,
        subject: {
          documentId: document.id,
          agendaItemId: document.agendaItemId,
          amendmentId: null,
        },
      }))
    );
  });

  return {
    ...(await loadDocumentDto(db, assembly, ctx.document.id, actor)),
    projected,
  };
}

/**
 * Annuls a wrongly recorded final vote (session:moderate, assembly not
 * closed), with the optimistic lock on the document. The vote row and the
 * consolidated version stay for the record; the document loses `finalVoteId`
 * and `consolidatedVersionId`, so its amendments can be decided (or
 * reopened) and the final vote taken again; the amendments it lapsed for
 * want of validation are presented again (restoreFinalVoteLapses). Records
 * `final_vote_annulled` and stops projecting the vote.
 */
export async function voidFinalVote(
  ctx: DocumentRouteContext,
  body: FinalVoteVoidBody,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  if (!canRecordResults(actor))
    fail(403, "No tienes permiso para anular votaciones");
  if (assembly.status === "closed") {
    fail(409, "La asamblea ya está cerrada", {
      messageKey: VOTE_MESSAGE_KEYS.closed,
    });
  }

  const voided = await db.transaction(async (tx) => {
    // The projection may stop showing the vote: assembly before document.
    // A close that committed meanwhile wins: the status read under the lock
    // decides, so a closed assembly never keeps an acta de acuerdos without
    // its final vote (art. 29.2 RFAG, user's decision of 2026-12-09).
    const locked = await shareLockAssembly(tx, assembly.id);
    if (locked?.status === "closed") {
      fail(409, "La asamblea ya está cerrada", {
        messageKey: VOTE_MESSAGE_KEYS.closed,
      });
    }
    const document = await lockDocument(tx, ctx.document.id);
    assertOptimisticLock(
      body.updatedAt,
      document.updatedAt,
      STALE_DOCUMENT_MESSAGE,
    );
    if (!document.finalVoteId) {
      fail(409, "El documento no tiene votación final");
    }
    const [vote] = await tx
      .select({ id: votes.id, result: votes.result })
      .from(votes)
      .where(eq(votes.id, document.finalVoteId));

    await tx
      .update(documents)
      .set({ finalVoteId: null, consolidatedVersionId: null })
      .where(eq(documents.id, document.id));
    // What the vote lapsed for want of validation is presented again
    // (user's decision of 2026-12-09).
    await restoreFinalVoteLapses(tx, {
      assemblyId: assembly.id,
      documentId: document.id,
      voteId: document.finalVoteId,
      actor,
    });
    // The proposals of correction of form still waiting lose their text;
    // the applied ones stay for the record (formCorrections.ts).
    await tx
      .update(documentFormCorrections)
      .set({ status: "void", decidedAt: new Date() })
      .where(
        and(
          eq(documentFormCorrections.documentId, document.id),
          eq(documentFormCorrections.status, "pending"),
        ),
      );

    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: document.id,
      documentId: document.id,
      type: "final_vote_annulled",
      payload: {
        voteId: document.finalVoteId,
        result: vote?.result ?? null,
        consolidatedVersionId: document.consolidatedVersionId,
        note: body.note ?? null,
      },
      actor,
    });
    await clearLiveVote(tx, {
      assemblyId: assembly.id,
      voteId: document.finalVoteId,
      actor,
    });
    // Its signed PDF signed an approval that is gone.
    return voidSigning(
      tx,
      { assemblyId: assembly.id, documentId: document.id },
      actor,
      "final_vote_annulled",
    );
  });
  await removeAllSigningFiles([voided]);

  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}

// History -------------------------------------------------------------------

/**
 * Ids of the document's amendments, split by whether the actor can see them,
 * using the same rules as the amendment endpoints. `notes` holds the ones
 * whose correction notes the actor may read: their authors, creator and
 * parties, the Secretaría and the Mesa.
 */
export async function loadAmendmentVisibility(
  executor: Executor,
  actor: Actor,
  document: Pick<DocumentRow, "id">,
): Promise<{ all: Set<string>; visible: Set<string>; notes: Set<string> }> {
  const rows = await loadAmendmentVisibilityRows(
    executor,
    eq(amendments.documentId, document.id),
  );
  const privileged = seesAllPresentedAmendments(actor);
  const all = new Set<string>();
  const visible = new Set<string>();
  const notes = new Set<string>();
  for (const row of rows) {
    all.add(row.id);
    if (canSeeAmendment(actor, row)) visible.add(row.id);
    if (privileged || isAmendmentInsider(actor, row)) notes.add(row.id);
  }
  return { all, visible, notes };
}

/**
 * The amendments of several documents that `actor` may read
 * (canSeeAmendment), in one round of queries: what loadAmendmentVisibility
 * answers for one document. The caller checks the documents themselves.
 */
export async function loadVisibleAmendmentIds(
  executor: Executor,
  actor: Actor,
  documentIds: readonly string[],
): Promise<Set<string>> {
  if (documentIds.length === 0) return new Set();
  const rows = await loadAmendmentVisibilityRows(
    executor,
    inArray(amendments.documentId, [...documentIds]),
  );
  return new Set(
    rows.filter((row) => canSeeAmendment(actor, row)).map((row) => row.id),
  );
}

/**
 * Procedural decisions as the actor may read them (filterDecisionsByAmendment):
 * an admission decision only names the amendments the actor can see, with the
 * same rules as the amendment endpoints (the document must be visible too),
 * and is left out when it names none. A late document's decision
 * (LATE_DOCUMENT_DECISION_KINDS) is left out unless the actor sees that
 * document. The decisions themselves come from loadDecisionDtos.
 */
export async function filterVisibleDecisions(
  executor: Executor,
  actor: Actor,
  assembly: AssemblyRow,
  list: DecisionDto[],
): Promise<DecisionDto[]> {
  const subjectIds = decisionAmendmentIds(list);
  const naming = list.some((decision) =>
    isLateDocumentDecisionKind(decision.kind),
  );
  if (subjectIds.length === 0 && !naming) return list;

  const [documentRows, rows] = await Promise.all([
    executor
      .select({
        id: documents.id,
        status: documents.status,
        proponentMemberId: documents.proponentMemberId,
        submittedByUserId: documents.submittedByUserId,
      })
      .from(documents)
      .where(eq(documents.assemblyId, assembly.id))
      .then((list) => withCoPresenterIds(executor, list)),
    subjectIds.length > 0
      ? loadAmendmentVisibilityRows(
          executor,
          inArray(amendments.id, subjectIds),
        )
      : Promise.resolve([]),
  ]);
  const visibleDocuments = new Set(
    documentRows
      .filter((row) => canSeeDocument(actor, row))
      .map((row) => row.id),
  );
  const visible = new Set(
    rows
      .filter(
        (row) =>
          visibleDocuments.has(row.documentId) && canSeeAmendment(actor, row),
      )
      .map((row) => row.id),
  );
  return filterDecisionsByAmendment(
    list.filter(
      (decision) =>
        !isLateDocumentDecisionKind(decision.kind) ||
        decision.subjectIds.every((id) => visibleDocuments.has(id)),
    ),
    (id) => visible.has(id),
  );
}

/** Whether the actor sees proponent positions on this document's amendments. */
export function documentPositionsVisible(ctx: DocumentRouteContext): boolean {
  return canSeePositions(ctx.actor, {
    document: ctx.document,
    isPresenter: isDocumentPresenter(ctx.actor, ctx.document),
  });
}

/**
 * History of the document and of the amendments the actor can see, oldest
 * first. Correction notes, and the field values of document edits, are
 * removed for those who may not read them (redactCorrectionNote,
 * redactDocumentChanges). Amendment payloads are otherwise returned as
 * stored: the caller redacts positions (see redactAmendmentEventPayload) when
 * they are hidden.
 */
export async function loadDocumentHistory(
  ctx: DocumentRouteContext,
): Promise<EventDto[]> {
  const { actor, assembly, document } = ctx;
  const { all, visible, notes } = await loadAmendmentVisibility(
    db,
    actor,
    document,
  );
  const documentNotes = canSeeDocumentCorrection(actor, document);
  // Payloads name members by id: the areas read as one for those who may
  // not see them.
  const mask = await loadExecutiveMask(db, actor);

  const scope = [
    and(eq(events.entityType, "document"), eq(events.entityId, document.id)),
  ];
  if (all.size > 0) {
    scope.push(
      and(
        eq(events.entityType, "amendment"),
        inArray(events.entityId, [...all]),
      ),
    );
  }

  const rows = await db
    .select({
      id: events.id,
      type: events.type,
      entityType: events.entityType,
      entityId: events.entityId,
      payload: events.payload,
      createdAt: events.createdAt,
      actorUserId: events.actorUserId,
      impersonationId: events.impersonationId,
      // The intranet's name (role sync), not the Google display name.
      actorName: sql<
        string | null
      >`coalesce(${users.externalName}, ${users.name})`,
      memberId: members.id,
      memberAcronym: members.acronym,
      memberName: members.name,
      memberKind: members.kind,
      // The office of an event recorded before it kept one (eventActorOffice).
      actorRole: roles.name,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorUserId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .leftJoin(members, eq(members.id, events.actorMemberId))
    .where(and(eq(events.assemblyId, assembly.id), or(...scope)))
    .orderBy(asc(events.createdAt), asc(events.id));

  const shown = rows.filter(
    (row) => row.entityType !== "amendment" || visible.has(row.entityId),
  );
  const impersonators = await loadImpersonators(
    shown
      .filter((row) => seesImpersonator(actor, row.actorUserId))
      .map((row) => row.impersonationId),
  );
  return shown.map((row) => ({
    id: row.id,
    type: row.type,
    entityType: row.entityType,
    entityId: row.entityId,
    payload: redactPayloadMembers(
      mask,
      redactCorrectionNote(
        row.type,
        row.entityType === "amendment"
          ? (row.payload ?? {})
          : redactDocumentChanges(row.type, row.payload ?? {}, documentNotes),
        row.entityType === "amendment"
          ? notes.has(row.entityId)
          : documentNotes,
      ),
    ),
    // Neither the area nor the person who acted for it, for those who may
    // not see the areas; the office, when one did it (SEG-6).
    ...redactOfficeEventActor(
      actor,
      {
        actorName: row.actorName,
        actorMember:
          row.memberId && row.memberAcronym && row.memberName && row.memberKind
            ? {
                id: row.memberId,
                acronym: row.memberAcronym,
                name: row.memberName,
                kind: row.memberKind,
              }
            : null,
      },
      eventActorOffice(row.type, row.payload, row.actorRole),
    ),
    impersonatedBy: impersonatedByFor(actor, row, impersonators),
    createdAt: row.createdAt.toISOString(),
  }));
}

// Uploads -------------------------------------------------------------------

export interface UploadedFile {
  data: Buffer;
  filename: string;
  type: string;
  /** Plain (non-file) multipart fields, such as `updatedAt`. */
  fields: Record<string, string>;
}

/**
 * Reads the multipart field `file`, rejecting bodies over `maxBytes` before
 * buffering them when the client declares a length.
 */
export async function readUploadedFile(
  event: H3Event,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<UploadedFile> {
  const declared = Number(getRequestHeader(event, "content-length") ?? 0);
  // Multipart framing adds a few hundred bytes around the file.
  if (declared > maxBytes + 64 * 1024) fail(413, tooLargeMessage);
  const parts = await readMultipartFormData(event);
  const file = parts?.find(
    (part) => part.name === "file" && part.filename !== undefined,
  );
  if (!file || !file.data || file.data.length === 0) {
    fail(400, "Campo 'file' requerido");
  }
  if (file.data.length > maxBytes) fail(413, tooLargeMessage);

  const fields: Record<string, string> = {};
  for (const part of parts ?? []) {
    if (part.name && part.filename === undefined && part.data.length <= 1_000) {
      fields[part.name] = part.data.toString("utf8");
    }
  }
  return {
    data: file.data,
    filename: file.filename ?? "",
    type: file.type ?? "",
    fields,
  };
}

export { PDF_MAX_BYTES } from "~~/shared/constants/uploads";
const PDF_MIME_TYPES = ["application/pdf"];

/** Public path of stored PDFs, served by /api/uploads/documents/[filename]. */
export const PDF_URL_PREFIX = "/api/uploads/documents/";
export { STORED_PDF_NAME };

/** Display name of an uploaded file: no path, no control characters. */
export function cleanFileName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F"]/g, "")
    .trim()
    .slice(0, 200);
  return cleaned || fallback;
}

/** Validates type and signature of a PDF and stores it under a random name. */
export async function storePdf(
  file: UploadedFile,
): Promise<{ fileUrl: string; fileName: string }> {
  if (!PDF_MIME_TYPES.includes(file.type)) {
    fail(415, "Solo se admiten archivos PDF");
  }
  if (file.data.subarray(0, 5).toString("ascii") !== "%PDF-") {
    fail(415, "El archivo no parece ser un PDF válido");
  }
  const storedName = `${randomUUID()}.pdf`;
  const directory = getUploadDir();
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, storedName), file.data);
  return {
    fileUrl: `${PDF_URL_PREFIX}${storedName}`,
    fileName: cleanFileName(file.filename, "documento.pdf"),
  };
}

/** The name on disk of a stored PDF's URL; null for anything else. */
export function storedPdfName(
  fileUrl: string | null | undefined,
): string | null {
  if (!fileUrl?.startsWith(PDF_URL_PREFIX)) return null;
  const name = fileUrl.slice(PDF_URL_PREFIX.length);
  return STORED_PDF_NAME.test(name) ? name : null;
}

/** Best-effort removal of a stored PDF that no document points to any more. */
export async function removeStoredPdf(
  fileUrl: string | null | undefined,
): Promise<void> {
  if (!fileUrl?.startsWith(PDF_URL_PREFIX)) return;
  const name = fileUrl.slice(PDF_URL_PREFIX.length);
  if (!STORED_PDF_NAME.test(name)) return;
  try {
    await unlink(join(getUploadDir(), name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      logError("documents.removeStoredPdf", error);
    }
  }
}

/** The PDF that was voted cannot be replaced. */
export function assertFileReplaceable(
  document: Pick<DocumentRow, "finalVoteId">,
): void {
  if (document.finalVoteId) {
    fail(409, "El documento ya se ha votado y su PDF no se puede sustituir");
  }
}

/**
 * Attaches the PDF of a `file` document: managers until the final vote,
 * presenters while it is a draft. Every PDF gets its `document_files` row.
 * Before publication the previous file goes with its row once the change
 * commits. Once published, the previous file is kept on disk and its row
 * marked replaced (`replacedAt`), since delegates may have read it: document
 * managers still read it (listDocumentFiles), and the event names it
 * (`previousFileId`, `previousFileName`). An optional multipart field
 * `updatedAt` enables the optimistic lock.
 */
export async function attachDocumentFile(
  ctx: DocumentRouteContext,
  file: UploadedFile,
): Promise<DocumentDto> {
  const { actor, assembly } = ctx;
  requireDocumentEditor(actor, ctx.document);
  if (ctx.document.format !== "file") {
    fail(409, "Este documento no es de tipo PDF");
  }
  assertFileReplaceable(ctx.document);
  const updatedAt = file.fields.updatedAt?.trim() || undefined;
  if (updatedAt && Number.isNaN(new Date(updatedAt).getTime())) {
    fail(400, "Datos no válidos");
  }

  const stored = await storePdf(file);
  let previous: { fileUrl: string | null; keep: boolean };
  try {
    previous = await db.transaction(async (tx) => {
      const current = await lockDocument(tx, ctx.document.id);
      // The multipart `updatedAt` field is optional.
      assertOptimisticLock(
        updatedAt,
        current.updatedAt,
        STALE_DOCUMENT_MESSAGE,
        { optional: true },
      );
      requireDocumentEditor(actor, current);
      assertFileReplaceable(current);
      const keep = current.publishedAt !== null && current.fileUrl !== null;
      await tx
        .update(documents)
        .set({ fileUrl: stored.fileUrl, fileName: stored.fileName })
        .where(eq(documents.id, current.id));
      await tx.insert(documentFiles).values({
        documentId: current.id,
        storedName: storedPdfName(stored.fileUrl)!,
        fileName: stored.fileName,
        uploadedByUserId: actor.user.id,
      });
      const previousName = storedPdfName(current.fileUrl);
      let previousFileId: string | null = null;
      if (previousName && keep) {
        // A file stored before its row existed gets one now.
        const [row] = await tx
          .insert(documentFiles)
          .values({
            documentId: current.id,
            storedName: previousName,
            fileName: current.fileName ?? previousName,
            replacedAt: new Date(),
            replacedByUserId: actor.user.id,
          })
          .onConflictDoUpdate({
            target: documentFiles.storedName,
            set: { replacedAt: new Date(), replacedByUserId: actor.user.id },
            setWhere: eq(documentFiles.documentId, current.id),
          })
          .returning({ id: documentFiles.id });
        previousFileId = row?.id ?? null;
      } else if (previousName) {
        await tx
          .delete(documentFiles)
          .where(
            and(
              eq(documentFiles.documentId, current.id),
              eq(documentFiles.storedName, previousName),
            ),
          );
      }
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: current.id,
        documentId: current.id,
        type: "document_file_uploaded",
        payload: {
          fileName: stored.fileName,
          replaced: current.fileUrl !== null,
          ...(keep
            ? { previousFileId, previousFileName: current.fileName }
            : {}),
        },
        actor,
      });
      return { fileUrl: current.fileUrl, keep };
    });
  } catch (error) {
    await removeStoredPdf(stored.fileUrl);
    throw error;
  }

  if (
    previous.fileUrl &&
    !previous.keep &&
    previous.fileUrl !== stored.fileUrl
  ) {
    await removeStoredPdf(previous.fileUrl);
  }
  return loadDocumentDto(db, assembly, ctx.document.id, actor);
}
