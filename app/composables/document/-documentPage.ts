/**
 * Who may do what on the document page, and which of its entries it shows
 * (app/pages/asambleas/[assembly]/documentos/[document]/index.vue, MAN-11):
 * the rules its computed values read, pure so that they are tested. The
 * page passes what it reads; the server checks every action again.
 */
import type { AmendmentDto, DocumentDto } from "~~/shared/types/api";
import {
  positionsArePublic,
  positionsUnpublishable,
} from "~~/shared/utils/positions";
import {
  presentsOriginal,
  transactionalSourceEligible,
} from "~/composables/amendment/transactional";

type PageDocument = DocumentDto | null | undefined;

/** The text is frozen and has blocks: there is something to amend or read. */
export function documentIsPublished(
  document: PageDocument,
  baseBlocks: number,
): boolean {
  return Boolean(document?.baseVersion) && baseBlocks > 0;
}

/** Amendments may be presented now: the window allows it and no final vote. */
export function documentCanAmend(
  document: PageDocument,
  published: boolean,
): boolean {
  return Boolean(document?.can.amend) && published && !document?.finalVote;
}

/** The working draft is edited on .../editar until the text is frozen. */
export function documentCanEditDraft(document: PageDocument): boolean {
  return Boolean(document?.can.edit) && document?.status !== "published";
}

/** The Secretaría looks at a presented document to validate it. */
export function documentInReview(document: PageDocument): boolean {
  return Boolean(document?.can.manage) && document?.status === "submitted";
}

/**
 * Secretaría manages the document record at every stage (metadata,
 * amendment window, status), also once the text is frozen, where the draft
 * can no longer be edited; never in a closed assembly but as an Admin
 * (`writable`: useAssemblyWritable).
 */
export function documentCanEditRecord(
  document: PageDocument,
  canEditDraft: boolean,
  writable: boolean,
): boolean {
  return writable && Boolean(document?.can.manage) && !canEditDraft;
}

/**
 * The member presents the document, as main presenter or co-presenter: any
 * of them answers the amendments to it.
 */
export function documentPresentedBy(
  document: PageDocument,
  memberId: string | null,
): boolean {
  if (!document || memberId === null) return false;
  return (
    document.proponent?.id === memberId ||
    document.coProponents.some((coProponent) => coProponent.id === memberId)
  );
}

/**
 * Whether the viewer may combine anyone's amendments in a transactional:
 * the Mesa, the document's presenters, or anyone when the assembly opens
 * it (`transactionalProposers: "anyone"`). Otherwise only those whose
 * originals include one the viewer's member presented.
 */
export function documentTransactsAny(
  document: PageDocument,
  presenter: boolean,
  transactionalProposers: "involved" | "anyone" | undefined,
): boolean {
  return (
    Boolean(document?.can.moderate) ||
    presenter ||
    transactionalProposers === "anyone"
  );
}

/**
 * Any member who can amend, the document's presenters and the Mesa may
 * propose a transactional over published, undecided amendments while the
 * text is open; otherwise only the parties (user's decision of
 * 2026-11-20): one of the amendments it would combine must be the member's
 * own. `transactsAny` and `ownsASource` are read only when the rule needs
 * them. The server also lets the authors of the chosen amendments do it;
 * it checks the rest.
 */
export function documentCanTransact(input: {
  document: PageDocument;
  structured: boolean;
  published: boolean;
  assemblyClosed: boolean;
  /** The viewer is linked to a member. */
  hasMember: boolean;
  presenter: boolean;
  transactsAny: () => boolean;
  /** One of the amendments it could combine was presented by the member. */
  ownsASource: () => boolean;
}): boolean {
  const document = input.document;
  if (
    !document ||
    !input.structured ||
    !input.published ||
    document.finalVote ||
    input.assemblyClosed
  ) {
    return false;
  }
  if (document.can.moderate) return true;
  if (!input.hasMember) return false;
  // A party may always propose (canProposeTransactional: isParty before
  // `anyone`), also without amendment:create.
  if (input.transactsAny()) {
    return document.can.amend || input.presenter || input.ownsASource();
  }
  return input.ownsASource();
}

/** What the transactional rules read of an amendment. */
type TransactSource = Pick<
  AmendmentDto,
  | "id"
  | "kind"
  | "status"
  | "admission"
  | "decidedAt"
  | "reviewState"
  | "ops"
  | "acceptances"
  | "sourceIds"
  | "authors"
>;

/**
 * `ownsASource` of documentCanTransact: one of the amendments a
 * transactional could combine (transactionalSourceEligible) has among its
 * originals one the member presented (presentsOriginal), which makes the
 * member a party on the server (canProposeTransactional, `isParty`).
 */
export function documentOwnsASource<T extends TransactSource>(
  amendments: readonly T[],
  memberId: string | null,
  byId: ReadonlyMap<string, T>,
): boolean {
  return amendments.some(
    (amendment) =>
      transactionalSourceEligible(amendment) &&
      presentsOriginal(amendment, memberId, byId),
  );
}

/**
 * The viewer may start a transactional on this amendment: it can be
 * combined, and the viewer combines anyone's (`transactsAny`, see
 * documentTransactsAny) or presents one of its originals, which makes it a
 * party on the server. Read only once documentCanTransact allows it.
 */
export function documentTransactsAmendment<T extends TransactSource>(
  amendment: T,
  transactsAny: boolean,
  memberId: string | null,
  byId: ReadonlyMap<string, T>,
): boolean {
  return (
    transactionalSourceEligible(amendment) &&
    (transactsAny || presentsOriginal(amendment, memberId, byId))
  );
}

/** «Revisar enmiendas»: who answers for the presenters, with something listed. */
export function documentShowsReviewEntry(
  document: PageDocument,
  structured: boolean,
  published: boolean,
  listed: number,
): boolean {
  return (
    Boolean(document?.can.position) && structured && published && listed > 0
  );
}

/**
 * «Revisar enmiendas» leads for the presenter with something pending,
 * unless a composer is open.
 */
export function documentReviewLeads(input: {
  reviewEntry: boolean;
  presenter: boolean;
  backlog: number;
  composing: boolean;
}): boolean {
  return (
    input.reviewEntry &&
    input.presenter &&
    input.backlog > 0 &&
    !input.composing
  );
}

/** «Proponer una transaccional», while there is something to combine. */
export function documentShowsTransactEntry(
  canTransact: boolean,
  composing: boolean,
  candidates: number,
): boolean {
  return canTransact && !composing && candidates > 0;
}

/**
 * The text as a PDF: the published one, or the draft for managers
 * (canExportWorkingDraft).
 */
export function documentCanExportClean(
  document: PageDocument,
  structured: boolean,
): boolean {
  return structured && Boolean(document?.can.manage || document?.baseVersion);
}

/**
 * A published text goes out with its amendments too (user's decision of
 * 2026-11-20): the documentation package with this document alone and the
 * annotated PDF.
 */
export function documentDownloadsWithAmendments(
  document: PageDocument,
  structured: boolean,
): boolean {
  return structured && document?.status === "published";
}

/**
 * What the Secretaría (can.manage) may do with the main presenter's answers
 * to a published document's amendments: publish them before their debate,
 * or take that back while the debate of its agenda item has not started.
 * Nothing once it started: they are public for good, nor in a closed
 * assembly but as an Admin (`writable`: useAssemblyWritable).
 */
export function documentPositionsAction(
  document: PageDocument,
  writable: boolean,
): "publish" | "unpublish" | null {
  if (!writable || !document?.can.manage || !document.amendable) return null;
  if (document.status !== "published") return null;
  if (positionsUnpublishable(document)) return "unpublish";
  return positionsArePublic(document) ? null : "publish";
}

/**
 * «Incluir las aceptadas» shows the accepted amendments as if approved,
 * while there is no final text and the answers are visible; under the
 * "incorporate" rule accepting already approves them.
 */
export function documentShowsAcceptedToggle(
  document: PageDocument,
  hasFinalText: boolean,
): boolean {
  return (
    !hasFinalText &&
    Boolean(document?.positionsVisible) &&
    document?.acceptedAmendments !== "incorporate"
  );
}
