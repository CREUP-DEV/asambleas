/**
 * The control sheet's rows, worked out from the agenda the hub already
 * holds, the sheet's own answer (GET .../control-sheet) and, for one
 * document, its amendments. Pure, so it is unit-tested on its own
 * (-model.test.ts); the rules themselves are shared with the Excel
 * (shared/utils/controlSheet.ts).
 *
 * The leading dash keeps it out of Nuxt's auto-imports (`ignorePrefix`);
 * import it by path. It lives with the composables because they read it
 * (ARQ-6).
 */

import type { AssemblyType } from "~~/shared/constants/assemblyTypes";
import { CONTROL_SHEET_STALE_REASON } from "~~/shared/constants/errorReasons";
import type {
  AssemblySettings,
  AssemblyStatus,
} from "~~/shared/constants/domain";
import type {
  AgendaItemDto,
  AmendmentDto,
  ControlSheetAmendmentRowDto,
  ControlSheetDocumentDto,
  ControlSheetDto,
  ControlSheetItemRowDto,
  ControlSheetPositionDto,
  DocumentSummaryDto,
  HeadcountDto,
  LiveEventDto,
  LiveStateDto,
  MemberRef,
  PositionDto,
  SpeakingTurnDto,
  VoteDto,
} from "~~/shared/types/api";
import {
  amendmentAutoTreated,
  controlSheetRows,
  itemDocumentsOutcome,
  itemHasVotedDocuments,
  itemTakesOwnVote,
  itemOutcome,
  latestItemVote,
  sheetSpeakers,
  type ItemOutcome,
  type SheetItemOwn,
  type SheetSpeaker,
} from "~~/shared/utils/controlSheet";
import { itemsAwaitingVote } from "~~/shared/utils/sessionProgress";
import { buildAgendaTree, flattenAgendaTree } from "~/utils/agendaTree";
import {
  liveAmendmentNote,
  liveAmendmentState,
  type LiveAmendmentNote,
  type LiveAmendmentRow,
  type LiveAmendmentState,
} from "~/components/live-view/-model";
import { sortSessionAmendments } from "~/composables/session/sessionModel";
import { errorPayload } from "~/composables/api/useApi";
import type { AmendmentOrderOptions } from "~~/shared/utils/amendmentOrder";

/** A document as a row of «General» shows it. */
export interface SheetRowDocument {
  id: string;
  slug: string;
  title: string;
  /** Its kind: the final vote of minutes starts on assent (ENM-12). */
  kind: DocumentSummaryDto["kind"];
  status: DocumentSummaryDto["status"];
  voted: boolean;
  finalVote: VoteDto | null;
  /** The majority its final vote takes. */
  majority: DocumentSummaryDto["majority"];
  /** Its amendments still presented and undecided, validated or not. */
  undecided: number;
  /**
   * What holds its final vote back, and what that vote lapses
   * (ControlSheetDocumentDto.finalVoteBlocking and finalVoteLapsing, user's
   * decision of 2026-12-09): never validated amendments no longer hold it.
   */
  finalVoteBlocking: NonNullable<ControlSheetDocumentDto["finalVoteBlocking"]>;
  finalVoteLapsing: NonNullable<ControlSheetDocumentDto["finalVoteLapsing"]>;
  /**
   * The reader presents it, main or co-presenter («Mis documentos»;
   * ControlSheetDocumentDto.presenting).
   */
  presenting: boolean;
  /** Of its amendments, those waiting for its presenters' answer (if so). */
  awaitingAnswer: number;
  /**
   * Of its amendments, those the reader's member signs («Mis enmiendas»,
   * ControlSheetDocumentDto.ownAmendments, UXM-13).
   */
  ownAmendments: number;
  /** Optimistic lock token, for annulling its final vote. */
  updatedAt: string;
  /** The main presenter, as the server redacts it (offices may read "CEA"). */
  proponent: MemberRef | null;
  /** Those who present it with the main presenter, redacted the same way. */
  coProponents: MemberRef[];
}

/** A row of «General». */
export interface GeneralSheetRow {
  id: string;
  /** `heading`: an item above listed ones, shown for its title only. */
  kind: "item" | "heading";
  number: string | null;
  unlisted: boolean;
  title: string;
  /** The reader may not read its title: `title` is the neutral label. */
  titleHidden: boolean;
  /**
   * Someone who sees only what is public does not read its title
   * (AgendaItemDto.publicTitleHidden; true when the agenda does not say),
   * whoever reads the sheet: a vote's question never starts from it.
   */
  publicTitleHidden: boolean;
  depth: number;
  /**
   * Its place in the agenda read in order (pre-order): the order of «Nº»,
   * and what breaks ties in every other order.
   */
  index: number;
  /** The items it hangs from, the nearest first. */
  ancestorIds: string[];
  /**
   * The item it hangs from, for the orders that leave the headings out
   * ("Dentro de 14. Resoluciones"); null for a root item.
   */
  parent: { number: string | null; title: string } | null;
  documents: SheetRowDocument[];
  outcome: ItemOutcome;
  /**
   * Treated by its votes (its documents' or its own) or by what became of
   * its documents, whatever the Mesa marks.
   */
  autoTreated: boolean;
  /**
   * It still waits for a vote (ControlSheetDto.awaitingItemIds with a sheet
   * key, else itemsAwaitingVote over the agenda the reader gets): only its
   * votes treat it, never the Mesa's mark nor a result by hand (user's
   * decision of 2026-11-19).
   */
  awaitingVote: boolean;
  speakers: SheetSpeaker[];
  /** What the sheet noted about it; null while nothing was. */
  sheet: ControlSheetItemRowDto | null;
  /** The Mesa has it in debate. */
  live: boolean;
  /** «Se vota el punto», from the agenda. */
  voted: boolean;
  /** The votes on the item itself, voided ones too, oldest first. */
  itemVotes: VoteDto[];
  /**
   * A document of the item is voted (itemHasVotedDocuments, over every
   * document of it the reader gets): those final votes are the item's, and
   * a vote of its own counts for nothing.
   */
  votedThroughDocuments: boolean;
  /**
   * A vote of its own may be recorded here: it is not voted through its
   * documents, and it is not an item where members present documents (a
   * container), whose documents are voted in their own sub-items.
   */
  takesOwnVote: boolean;
}

/** The votes on agenda items by item, each list oldest first. */
function itemVotesById(votes: readonly VoteDto[]): Map<string, VoteDto[]> {
  const byItem = new Map<string, VoteDto[]>();
  for (const vote of votes) {
    if (vote.subjectType !== "agenda_item") continue;
    const list = byItem.get(vote.subjectId) ?? [];
    list.push(vote);
    byItem.set(vote.subjectId, list);
  }
  for (const list of byItem.values()) {
    list.sort(
      (a, b) =>
        a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id),
    );
  }
  return byItem;
}

/**
 * The rows of «General»: the items with documents past draft, the items on
 * the sheet by their own vote or added by hand, and the items above them,
 * numbered over the whole agenda (never over the rows shown), with their
 * votes (their documents' final votes or their own) and who spoke there.
 */
export function buildGeneralRows(
  items: readonly AgendaItemDto[],
  documents: readonly DocumentSummaryDto[],
  sheet: ControlSheetDto | null,
  liveItemId: string | null,
): GeneralSheetRow[] {
  const nodes = flattenAgendaTree(buildAgendaTree(items));
  const presented = documents.filter((document) => document.status !== "draft");
  const allDocumentsByItem = new Map<string, DocumentSummaryDto[]>();
  for (const document of documents) {
    const list = allDocumentsByItem.get(document.agendaItemId) ?? [];
    list.push(document);
    allDocumentsByItem.set(document.agendaItemId, list);
  }
  const itemVotes = sheet?.itemVotes ?? [];
  const votesByItem = itemVotesById(itemVotes);
  const finalVotes = new Map(
    (sheet?.documents ?? []).map((document) => [
      document.id,
      document.finalVote,
    ]),
  );
  const undecidedBy = new Map(
    (sheet?.documents ?? []).map((document) => [
      document.id,
      document.undecided,
    ]),
  );
  const sheetDocuments = new Map(
    (sheet?.documents ?? []).map((document) => [document.id, document]),
  );
  const documentsByItem = new Map<string, SheetRowDocument[]>();
  for (const document of presented) {
    const list = documentsByItem.get(document.agendaItemId) ?? [];
    list.push({
      id: document.id,
      slug: document.slug,
      title: document.title,
      kind: document.kind,
      status: document.status,
      voted: document.voted,
      finalVote: finalVotes.get(document.id) ?? null,
      majority: document.majority,
      undecided: undecidedBy.get(document.id) ?? 0,
      finalVoteBlocking:
        sheetDocuments.get(document.id)?.finalVoteBlocking ?? [],
      finalVoteLapsing: sheetDocuments.get(document.id)?.finalVoteLapsing ?? [],
      presenting: sheetDocuments.get(document.id)?.presenting ?? false,
      awaitingAnswer: sheetDocuments.get(document.id)?.awaitingAnswer ?? 0,
      ownAmendments: sheetDocuments.get(document.id)?.ownAmendments ?? 0,
      updatedAt: document.updatedAt,
      proponent: document.proponent,
      coProponents: document.coProponents,
    });
    documentsByItem.set(document.agendaItemId, list);
  }
  const turnsByItem = new Map<string, NonNullable<typeof sheet>["turns"]>();
  for (const turn of sheet?.turns ?? []) {
    // A turn on an amendment counts in the amendment's row, not the item's.
    if (!turn.agendaItemId || turn.amendmentId) continue;
    const list = turnsByItem.get(turn.agendaItemId) ?? [];
    list.push(turn);
    turnsByItem.set(turn.agendaItemId, list);
  }
  const nodeById = new Map(nodes.map((node) => [node.item.id, node]));
  const notes = new Map(
    (sheet?.itemRows ?? []).map((row) => [row.agendaItemId, row]),
  );
  // Without a sheet key there are no rows: whether each was treated by hand
  // comes as plain ids (ControlSheetDto.treated).
  const treatedIds = new Set(sheet?.treated?.itemIds ?? []);
  // The server's set when it sends one (a sheet key: over every document,
  // those this reader cannot see included, as its 422 guard reads it);
  // otherwise, or until the sheet loads, over the documents the reader gets.
  const awaiting = sheet?.awaitingItemIds
    ? new Set(sheet.awaitingItemIds)
    : itemsAwaitingVote(
        items,
        documents.map((document) => ({
          id: document.id,
          agendaItemId: document.agendaItemId,
          voted: document.voted,
          status: document.status,
          finalVoteId: finalVotes.get(document.id)?.id ?? null,
        })),
        new Set(
          itemVotes
            .filter(
              (vote) =>
                vote.subjectType === "agenda_item" && vote.voidedAt === null,
            )
            .map((vote) => vote.subjectId),
        ),
      );
  const rows = controlSheetRows(nodes.map((node) => node.item));
  const indexById = new Map(nodes.map((node, index) => [node.item.id, index]));
  return rows.map(({ item, kind }) => {
    const node = nodeById.get(item.id)!;
    const rowDocuments = documentsByItem.get(item.id) ?? [];
    const sheetDocuments = rowDocuments.map((document) => ({
      ...document,
      agendaItemId: item.id,
    }));
    const note = notes.get(item.id) ?? null;
    const votes = votesByItem.get(item.id) ?? [];
    const own: SheetItemOwn = { voted: item.voted, votes };
    const votedThroughDocuments = itemHasVotedDocuments(
      allDocumentsByItem.get(item.id) ?? [],
    );
    const ancestorIds: string[] = [];
    let parentId = node.parentId;
    while (parentId && !ancestorIds.includes(parentId)) {
      ancestorIds.push(parentId);
      parentId = nodeById.get(parentId)?.parentId ?? null;
    }
    const parentNode = node.parentId ? nodeById.get(node.parentId) : undefined;
    return {
      id: item.id,
      kind,
      number: node.number,
      unlisted: item.unlisted,
      title: item.title,
      titleHidden: item.titleHidden,
      publicTitleHidden: item.publicTitleHidden !== false,
      depth: node.depth,
      index: indexById.get(item.id) ?? 0,
      ancestorIds,
      parent: parentNode
        ? { number: parentNode.number, title: parentNode.item.title }
        : null,
      documents: rowDocuments,
      outcome: itemOutcome(
        sheetDocuments,
        note
          ? { manualResult: note.manualResult, treated: note.treated !== null }
          : treatedIds.has(item.id)
            ? { manualResult: null, treated: true }
            : null,
        own,
        awaiting.has(item.id),
      ),
      autoTreated: itemDocumentsOutcome(sheetDocuments, own).treated,
      awaitingVote: awaiting.has(item.id),
      speakers: sheetSpeakers(turnsByItem.get(item.id) ?? []),
      sheet: note,
      live: item.id === liveItemId,
      voted: item.voted,
      itemVotes: votes,
      votedThroughDocuments,
      takesOwnVote: itemTakesOwnVote(
        item,
        allDocumentsByItem.get(item.id) ?? [],
      ),
    };
  });
}

/**
 * What recording, voiding and marking unanimous a vote on an item depend on
 * besides the row: the assembly's state, type (the voting portal is for
 * AGETs only) and settings, and the Mesa's latest headcount (undefined
 * until it loads, null when there is none).
 */
export interface ItemVoteContext {
  status: AssemblyStatus;
  type: AssemblyType;
  settings: AssemblySettings;
  headcount: HeadcountDto | null | undefined;
}

/** One vote in the «Votaciones» cell of a row of «General». */
export interface RowVoteEntry {
  id: string;
  vote: VoteDto;
  /**
   * What was voted: the document's title when several documents have their
   * final vote, the question of a vote on the item; null otherwise.
   */
  label: string | null;
  /** A vote on the item itself. */
  ownVote: boolean;
  /** The vote on the item that gives its result (the latest in force). */
  decides: boolean;
}

/** A title without its agenda number («1. », «3.2. ») nor case or spaces. */
function bareTitle(text: string): string {
  return text
    .replace(/^\s*\d+(?:\.\d+)*\.?\s*/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("es");
}

/**
 * The row's own document when the item is just that document (its
 * automatic sub-item, titled after it): its title links to it, and the
 * list under the title does not repeat it.
 */
export function ownSheetDocument(
  row: Pick<GeneralSheetRow, "title" | "documents">,
): SheetRowDocument | null {
  const [only] = row.documents;
  return row.documents.length === 1 && only && only.title === row.title
    ? only
    : null;
}

/** The documents listed under a row's title: all but its own. */
export function listedSheetDocuments(
  row: Pick<GeneralSheetRow, "title" | "documents">,
): SheetRowDocument[] {
  return ownSheetDocument(row) ? [] : row.documents;
}

/**
 * Whether a vote on the item needs its question over it in «Votaciones»
 * (user's decision of 2026-11-19): only when the item has more than one
 * vote in force, or the question says something its title does not. A
 * single vote whose question is the item's title (the console offers it,
 * with or without the number) or none would only repeat the row.
 */
export function itemVoteNeedsLabel(
  question: string | null,
  title: string,
  votesInForce: number,
): boolean {
  if (votesInForce > 1) return true;
  if (!question?.trim()) return false;
  return bareTitle(question) !== bareTitle(title);
}

/**
 * What the «Votaciones» cell shows: the documents' final votes, or, for an
 * item not voted through its documents, the votes on the item in force,
 * oldest first (the latest gives the result). Voided votes stay in the
 * panel only.
 */
export function rowVoteEntries(row: GeneralSheetRow): RowVoteEntry[] {
  const documentVotes = row.documents.filter((document) => document.finalVote);
  const entries: RowVoteEntry[] = documentVotes.map((document) => ({
    id: document.id,
    vote: document.finalVote!,
    label: documentVotes.length > 1 ? document.title : null,
    ownVote: false,
    decides: false,
  }));
  if (row.votedThroughDocuments) return entries;
  const latest = latestItemVote(row.itemVotes);
  for (const vote of row.itemVotes) {
    if (vote.voidedAt !== null) continue;
    entries.push({
      id: vote.id,
      vote,
      label: vote.question,
      ownVote: true,
      decides: vote.id === latest?.id,
    });
  }
  return entries;
}

/** A row of «Enmiendas». */
export interface AmendmentSheetRow {
  amendment: AmendmentDto;
  state: LiveAmendmentState;
  /**
   * What the badge alone does not say (replaced by T1, incorporated...);
   * never for one out of time, whose badge says it.
   */
  note: LiveAmendmentNote | null;
  treated: boolean;
  /** Treated because the Mesa settled it in session. */
  autoTreated: boolean;
  sheet: ControlSheetAmendmentRowDto | null;
  /**
   * The main presenter's answer: the one the sheet's own answer carries
   * (ControlSheetDto.positions, every sheet reader reads it), else the
   * amendment's (AmendmentDto.position, null when the assembly's rule hides
   * it from the reader).
   */
  position: PositionDto | null;
  live: boolean;
  /** Who spoke on it, each once (sheetSpeakers). */
  speakers: SheetSpeaker[];
  /**
   * It waits for the reader's answer as a presenter of its document
   * (awaitsPresenterAnswer, set by the page): «Responder», «Pendiente de tu
   * respuesta» and the filter «Por responder». Absent reads as false.
   */
  awaitsAnswer?: boolean;
  /**
   * The reader's member is among its authors (set by the page): the filter
   * «De mi consejo» (UXM-13). Absent reads as false.
   */
  own?: boolean;
}

/**
 * The presenter's answer to show: the sheet's and the amendment's come from
 * two fetches that may land in any order, so the later one wins (the
 * sheet's on a tie, since it reaches every sheet reader).
 */
export function newerPosition(
  sheet: PositionDto | null,
  amendment: PositionDto | null,
): PositionDto | null {
  if (!sheet || !amendment) return sheet ?? amendment;
  // Without a time (a reader not told when), the sheet's stands.
  if (!amendment.updatedAt || !sheet.updatedAt) return sheet;
  return Date.parse(amendment.updatedAt) > Date.parse(sheet.updatedAt)
    ? amendment
    : sheet;
}

/** Approvals a rule makes without any vote: incorporated, formal. */
const APPROVED_WITHOUT_VOTE: ReadonlySet<string> = new Set([
  "proponent",
  "formal",
]);

/**
 * What «Votación» says of an amendment with no vote recorded, as an i18n
 * key: «No aplica» when a rule put it in the text without a vote (its
 * presenter's acceptance, a formal one; user's decision of 2026-11-21),
 * how it was approved otherwise (by assent); null for «Sin votar».
 */
export function amendmentNoVoteKey(
  amendment: Pick<AmendmentDto, "outcomeVote" | "status" | "approvalMethod">,
): string | null {
  if (amendment.outcomeVote || amendment.status !== "approved") return null;
  if (!amendment.approvalMethod) return null;
  return APPROVED_WITHOUT_VOTE.has(amendment.approvalMethod)
    ? "controlSheet.result.not_applicable"
    : `controlSheet.approval.${amendment.approvalMethod}`;
}

/**
 * The amendments the Mesa has on screen that the server stamps projected
 * as it puts them there (stampAmendmentsProjected): the one in debate and
 * the bloc's, only while the assembly is in session, as the server's own
 * stamping. The bloc's options hold the bloc's own amendments.
 */
export function liveProjectedAmendmentIds(
  live: Pick<LiveStateDto, "amendmentId" | "amendmentBloc"> | null,
  status: AssemblyStatus | null | undefined,
): string[] {
  if (!live || status !== "in_session") return [];
  return [
    ...new Set([
      ...(live.amendmentId ? [live.amendmentId] : []),
      ...(live.amendmentBloc ?? []),
    ]),
  ];
}

/**
 * The amendments the sheet reads as projected (HOJ-9): those of its last
 * read (ControlSheetDto.projectedAmendmentIds), those seen on screen since
 * (rememberProjectedAmendments) and those on screen now. A first projection
 * only sends `live_changed`, which never reads the sheet again
 * (affectsControlSheet), so without the live state the row would stay
 * untreated until another event.
 */
export function sheetProjectedAmendmentIds(
  read: readonly string[],
  seen: ReadonlySet<string>,
  live: Pick<LiveStateDto, "amendmentId" | "amendmentBloc"> | null,
  status: AssemblyStatus | null | undefined,
): Set<string> {
  return new Set([
    ...read,
    ...seen,
    ...liveProjectedAmendmentIds(live, status),
  ]);
}

/**
 * The amendments seen on screen that the sheet's last read does not hold
 * yet: those on screen now are added, and those the read holds leave. A
 * read that began before the Mesa moved lacks what it put on screen, so
 * only what a read holds leaves, never the whole set: the server's stamp
 * is never cleared, so what was on screen in session stays projected.
 * Returns `seen` itself when nothing changes.
 */
export function rememberProjectedAmendments(
  seen: ReadonlySet<string>,
  read: readonly string[],
  live: Pick<LiveStateDto, "amendmentId" | "amendmentBloc"> | null,
  status: AssemblyStatus | null | undefined,
): ReadonlySet<string> {
  const held = new Set(read);
  const next = new Set(
    [...seen, ...liveProjectedAmendmentIds(live, status)].filter(
      (id) => !held.has(id),
    ),
  );
  return next.size === seen.size && [...next].every((id) => seen.has(id))
    ? seen
    : next;
}

/** The amendments of a document past draft, in the console's order. */
export function buildAmendmentRows(
  list: readonly AmendmentDto[],
  /**
   * The amendments the Mesa has put on screen
   * (ControlSheetDto.projectedAmendmentIds): a pending one counts as treated.
   */
  projectedIds: ReadonlySet<string>,
  liveAmendmentId: string | null,
  sheetRows: readonly ControlSheetAmendmentRowDto[] = [],
  positions: readonly ControlSheetPositionDto[] = [],
  turns: readonly SpeakingTurnDto[] = [],
  /** The console's order: by answer once the answers are public. */
  order: AmendmentOrderOptions = {},
  /**
   * The amendments treated, as every reader gets them
   * (ControlSheetDto.treated.amendmentIds): what decides a row the sheet
   * has no row of its own for (always, without a sheet key).
   */
  treatedIds: ReadonlySet<string> = new Set(),
): AmendmentSheetRow[] {
  const notes = new Map(sheetRows.map((row) => [row.amendmentId, row]));
  const turnsByAmendment = new Map<string, SpeakingTurnDto[]>();
  for (const turn of turns) {
    if (!turn.amendmentId) continue;
    const list = turnsByAmendment.get(turn.amendmentId) ?? [];
    list.push(turn);
    turnsByAmendment.set(turn.amendmentId, list);
  }
  const answers = new Map(
    positions.map((entry) => [entry.amendmentId, entry.position]),
  );
  // Sorted by the answer the row shows (the sheet's own, which a sheet
  // reader gets before it is public), so the order matches what it reads.
  const presented = list.filter((amendment) => amendment.status !== "draft");
  const originals = new Map(
    presented.map((amendment) => [amendment.id, amendment]),
  );
  const rows: LiveAmendmentRow[] = sortSessionAmendments(
    presented.map((amendment) => ({
      ...amendment,
      position: newerPosition(
        answers.get(amendment.id) ?? null,
        amendment.position,
      ),
    })),
    order,
  )
    .map((sorted) => originals.get(sorted.id)!)
    .map((amendment) => ({
      amendment,
      state: liveAmendmentState(amendment, liveAmendmentId),
      current: amendment.id === liveAmendmentId,
    }));
  return rows.map((row) => {
    const autoTreated = amendmentAutoTreated({
      status: row.amendment.status,
      projected: projectedIds.has(row.amendment.id),
    });
    const sheet = notes.get(row.amendment.id) ?? null;
    return {
      amendment: row.amendment,
      state: row.state,
      // «Fuera de plazo» and «Incorporada» say it all (user's decision of
      // 2026-11-21): the live view's sentence is left out.
      note:
        row.state === "late" || row.state === "incorporated"
          ? null
          : liveAmendmentNote(row, rows),
      treated:
        autoTreated ||
        (sheet ? sheet.treated !== null : treatedIds.has(row.amendment.id)),
      autoTreated,
      sheet,
      position: newerPosition(
        answers.get(row.amendment.id) ?? null,
        row.amendment.position,
      ),
      live: row.current,
      speakers: sheetSpeakers(turnsByAmendment.get(row.amendment.id) ?? []),
    };
  });
}

/**
 * Why the Mesa cannot change a row's treated mark by hand: `auto` when it
 * counts by itself (an item's documents' votes or what became of them; an
 * amendment the Mesa settled in session), `vote` while only a vote or a
 * decision will treat it (an item still waiting for a vote, an amendment
 * still to be decided, user's decision of 2026-11-19), `result` when an
 * item's «Retirado» or «Decaído» noted by hand makes it count. Null when
 * the Mesa's mark decides.
 */
export type TreatedLock = "auto" | "vote" | "result" | null;

/** A row's treated mark as the panel edits it and the lists show it. */
export interface TreatedControl {
  treated: boolean;
  lock: TreatedLock;
  /** The lock token a change of the mark sends (`treated.updatedAt`). */
  token: string | null;
}

/** What the box in the lists draws: the value (the one on its way while it saves). */
export interface TreatedBox {
  treated: boolean;
  saving: boolean;
}

export function itemTreatedControl(row: GeneralSheetRow): TreatedControl {
  const byResult =
    row.sheet?.manualResult === "withdrawn" ||
    row.sheet?.manualResult === "lapsed";
  // A mark set before the item came to wait for a vote counts for nothing
  // meanwhile, but stays undoable: it shows ticked and free, so the Mesa
  // takes it away (only setting one is refused; a result by hand counts for
  // nothing either while it waits, so it never locks it).
  const staleMark = row.awaitingVote && Boolean(row.sheet?.treated);
  return {
    treated: row.outcome.treated || staleMark,
    lock: row.autoTreated
      ? "auto"
      : row.awaitingVote
        ? staleMark
          ? null
          : "vote"
        : byResult
          ? "result"
          : null,
    token: row.sheet?.progressUpdatedAt ?? null,
  };
}

export function amendmentTreatedControl(
  row: AmendmentSheetRow,
): TreatedControl {
  // A mark set before the rule stays undoable: only setting one is refused.
  const undecided = row.amendment.status === "submitted" && !row.treated;
  return {
    treated: row.treated,
    lock: row.autoTreated ? "auto" : undecided ? "vote" : null,
    token: row.sheet?.treatedUpdatedAt ?? null,
  };
}

/**
 * The sheet's turns once a speaker note answered (`turns`, every turn that
 * spoke in the assembly as the reader may read it), keeping only those of
 * items the reader gets, or of no item, as GET .../control-sheet does: the
 * column and the panel show the note at once.
 */
export function sheetTurnsFromNotes(
  turns: readonly SpeakingTurnDto[],
  itemIds: ReadonlySet<string>,
): SpeakingTurnDto[] {
  return turns.filter(
    (turn) => turn.agendaItemId === null || itemIds.has(turn.agendaItemId),
  );
}

/**
 * The rows the floating preview of an amendment pages through
 * (LiveViewAmendmentWindow), from rows of «Enmiendas»: each with the answer
 * the row shows (the sheet's own, which its readers get before it is
 * public), its state, and whether the Mesa has it on screen.
 */
export function previewAmendmentRows(
  rows: readonly AmendmentSheetRow[],
): LiveAmendmentRow[] {
  return rows.map((row) => ({
    amendment: { ...row.amendment, position: row.position },
    state: row.state,
    current: row.live,
  }));
}

/**
 * The row a write to the sheet answered 409 `control_sheet_stale` with (the
 * row as it is now), or null for any other failure.
 */
export function staleSheetRow<T>(error: unknown): T | null {
  const { reason, data } = errorPayload(error);
  return reason === CONTROL_SHEET_STALE_REASON ? (data.row as T) : null;
}

/**
 * Whether an amendment changes the form or the content, as «Tipo» in
 * «Enmiendas» reads it: «De forma» for a formal one, «De contenido» for
 * every other kind (CONTENT_AMENDMENT_KINDS).
 */
export function amendmentSheetKind(
  amendment: Pick<AmendmentDto, "kind">,
): "formal" | "content" {
  return amendment.kind === "formal" ? "formal" : "content";
}

/** One step of the agenda trail of a document, the root item first. */
export interface AgendaTrailStep {
  id: string;
  slug: string;
  number: string | null;
  title: string;
  /**
   * The document's own automatic sub-item, titled after it: shown by its
   * number alone, so the trail never repeats the document's title.
   */
  ownItem: boolean;
}

/**
 * Where a document hangs in the agenda: the item it hangs from and every
 * item above it, root first, numbered over the whole agenda as everywhere
 * else (numberAgendaItems). Empty when its item is not in the agenda the
 * reader gets.
 */
export function documentAgendaTrail(
  items: readonly AgendaItemDto[],
  document: Pick<DocumentSummaryDto, "id" | "agendaItemId">,
): AgendaTrailStep[] {
  const nodes = new Map(
    flattenAgendaTree(buildAgendaTree(items)).map((node) => [
      node.item.id,
      node,
    ]),
  );
  const trail: AgendaTrailStep[] = [];
  const seen = new Set<string>();
  let node = nodes.get(document.agendaItemId);
  while (node && !seen.has(node.item.id)) {
    seen.add(node.item.id);
    trail.unshift({
      id: node.item.id,
      slug: node.item.slug,
      number: node.number,
      title: node.item.title,
      ownItem: node.item.generatedForDocumentId === document.id,
    });
    node = node.parentId ? nodes.get(node.parentId) : undefined;
  }
  return trail;
}

/** The documents «Enmiendas» offers: those with amendments the reader sees. */
export function amendedDocuments(
  documents: readonly DocumentSummaryDto[],
  sheet: ControlSheetDto | null,
  ordered: readonly AgendaItemDto[],
): (DocumentSummaryDto & {
  amendments: number;
  undecided: number;
  presenting: boolean;
  awaitingAnswer: number;
})[] {
  const counts = new Map(
    (sheet?.documents ?? []).map((document) => [document.id, document]),
  );
  const position = new Map(
    flattenAgendaTree(buildAgendaTree(ordered)).map((node, index) => [
      node.item.id,
      index,
    ]),
  );
  return documents
    .flatMap((document) => {
      const count = counts.get(document.id);
      if (!count || count.amendments === 0) return [];
      return [
        {
          ...document,
          amendments: count.amendments,
          undecided: count.undecided,
          presenting: count.presenting ?? false,
          awaitingAnswer: count.awaitingAnswer ?? 0,
        },
      ];
    })
    .sort(
      (a, b) =>
        (position.get(a.agendaItemId) ?? Number.MAX_SAFE_INTEGER) -
        (position.get(b.agendaItemId) ?? Number.MAX_SAFE_INTEGER),
    );
}

/**
 * What never changes the sheet a reader without its key reads (HOJ-3): no
 * turns, notes nor observations reach it, and the seating and who drives
 * the projection are not in it.
 */
const PUBLIC_SHEET_UNAFFECTED_ENTITIES: ReadonlySet<string> = new Set([
  "speakers",
  "seating",
  "projection",
]);

/**
 * Of the sheet's own events, those that change what a reader without its
 * key reads: whether each row was treated (a result by hand settles it).
 */
const PUBLIC_SHEET_EVENTS: ReadonlySet<string> = new Set([
  "control_sheet_treated_changed",
  "control_sheet_result_changed",
]);

/**
 * Turns that never spoke: the queue growing or moving, and whether the
 * room sees it. The sheet only reads turns that spoke (loadSpokenTurns).
 */
const QUEUE_ONLY_EVENTS: ReadonlySet<string> = new Set([
  "speaking_turn_added",
  "speaking_turn_moved",
  "speakers_visibility_changed",
]);

/**
 * Whether a batch of live events may change the sheet: anything recorded
 * but the Mesa moving what is on screen, the headcounts and the queue of
 * turns not yet given. Without a sheet key (`internal` false) neither the
 * speakers, the seating, the projection's control nor the sheet's notes
 * (HOJ-3): only its marks of «Tratado» and results by hand. "poll" (the
 * stream was down) always does. While the sheet is not read yet, `internal`
 * defaults to true, which lets everything through.
 */
export function affectsControlSheet(
  events: readonly Pick<LiveEventDto, "type" | "entityType">[],
  internal = true,
): boolean {
  return events.some((event) => {
    if (event.type === "poll") return true;
    if (event.type === "live_changed" || event.entityType === "headcount") {
      return false;
    }
    if (QUEUE_ONLY_EVENTS.has(event.type)) return false;
    if (internal) return true;
    if (PUBLIC_SHEET_UNAFFECTED_ENTITIES.has(event.entityType)) return false;
    return (
      event.entityType !== "control_sheet" ||
      PUBLIC_SHEET_EVENTS.has(event.type)
    );
  });
}

/**
 * What never changes a document as the sheet's «Vista previa» reads it
 * (DocumentDto: its text, its amendments' answers, its final vote): the
 * speakers, the seating, the sheet's own notes (never in a shared DTO), the
 * headcounts and what the Mesa has on screen.
 */
const PREVIEW_UNAFFECTED_ENTITIES: ReadonlySet<string> = new Set([
  "speakers",
  "seating",
  "control_sheet",
  "headcount",
  "live",
  "projection",
]);

/**
 * Whether a batch of live events may change the document an open preview
 * shows (`documentId`), so it is fetched again: "poll" (the stream was
 * down), anything about the assembly (its status and calendar decide what
 * it reads), and what is about that document (`documentId`, or the
 * document itself), never PREVIEW_UNAFFECTED_ENTITIES. A vote on another
 * document, or on an item without one, leaves it alone (HOJ-8).
 */
export function affectsSheetPreview(
  events: readonly Pick<
    LiveEventDto,
    "type" | "entityType" | "entityId" | "documentId"
  >[],
  documentId: string | null | undefined,
): boolean {
  return events.some(
    (event) =>
      event.type === "poll" ||
      (!PREVIEW_UNAFFECTED_ENTITIES.has(event.entityType) &&
        (event.entityType === "assembly" ||
          (Boolean(documentId) &&
            (event.documentId === documentId ||
              (event.entityType === "document" &&
                event.entityId === documentId))))),
  );
}

/**
 * Whether a batch of live events may change the chosen document's
 * amendments as the sheet reads them (DocumentAmendmentsDto), so they are
 * fetched again: "poll" (the stream was down); anything about the assembly
 * (its status and calendar decide `can`) or its agenda (rare, and it can
 * hide documents); and what is about that document (`documentId`, or the
 * document itself): every change of one of its amendments, their votes,
 * decisions and answers carries it. Never the speakers, the seating, the
 * sheet's own notes, the headcounts, the projection, a vote on an item nor
 * what happens to another document. What the Mesa moves on screen
 * (`live_changed`) never changes them either, as for the sheet.
 */
export function affectsSheetAmendments(
  events: readonly Pick<
    LiveEventDto,
    "type" | "entityType" | "entityId" | "documentId"
  >[],
  documentId: string | null | undefined,
): boolean {
  return events.some(
    (event) =>
      event.type === "poll" ||
      (event.type !== "live_changed" &&
        (event.entityType === "assembly" ||
          event.entityType === "agenda_item" ||
          (Boolean(documentId) &&
            (event.documentId === documentId ||
              (event.entityType === "document" &&
                event.entityId === documentId))))),
  );
}

/**
 * Whether following the debate waits to change the document shown: while
 * an amendment's panel is open, the debate moving to another document
 * would take its row out of the list and leave the panel on a frozen copy
 * of it. It moves once the panel closes. Same document, or no amendment
 * panel open: it follows at once.
 */
export function followWaitsForPanel(
  panel: { open: boolean; kind: "item" | "amendment" | null },
  shownDocumentId: string | null | undefined,
  targetDocumentId: string | null | undefined,
): boolean {
  return (
    panel.open &&
    panel.kind === "amendment" &&
    Boolean(targetDocumentId) &&
    targetDocumentId !== shownDocumentId
  );
}

/** Whether a batch of live events moved what the Mesa has on screen. */
export function affectsLiveDebate(
  events: readonly Pick<LiveEventDto, "type">[],
): boolean {
  return events.some(
    (event) => event.type === "poll" || event.type === "live_changed",
  );
}
