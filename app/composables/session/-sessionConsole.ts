/**
 * Types and constants the Mesa console's controller shares between the
 * pieces it is made of (useSessionConsole.ts composes them, ARQ-13). The
 * components read them through `~/composables/session/useSessionConsole`,
 * which re-exports them.
 */
import type {
  DocumentAmendmentsDto,
  DocumentDto,
  VoteDto,
} from "~~/shared/types/api";
import type { ConsolidationConflict } from "~~/shared/types/content";
import type { Passage } from "~~/shared/utils/content/passages";
import type { SessionDecisionPlace } from "./decisionFocus";

/**
 * Busy key of the "who sees the speaking turns" switch. It must not start
 * with "speaker-", the prefix the floor buttons wait for.
 */
export const SPEAKERS_VISIBLE_BUSY_KEY = "speakers-visible";

/**
 * What a console without control of the projection works on: its own
 * agenda item, document and amendment (useSessionConsole's cursor).
 */
export interface SessionCursor {
  agendaItemId: string | null;
  documentId: string | null;
  amendmentId: string | null;
}

/** What the console's `confirm` shows (SessionConfirmDialog's props). */
export interface SessionConfirmProps {
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  confirmIcon?: string;
  confirmColor?: "primary" | "warning" | "error";
}

export type SessionFinalVoteResult =
  | { ok: true; document: DocumentDto }
  | {
      ok: false;
      conflicts: ConsolidationConflict[];
      undecided: string[];
      tie: boolean;
      /** Passages the Mesa has not worded yet (consolidateApproved). */
      pendingPassages: Passage[];
    };

/** What recording an agenda item's vote came to, for its dialog. */
export type SessionItemVoteResult =
  | { ok: true; vote: VoteDto }
  | {
      ok: false;
      /** A tie the tie rule sends back to the vote: the dialog says so. */
      tie: boolean;
      /**
       * Another vote was recorded on the item since the dialog opened (409
       * `item_vote_changed`, CON-8): the dialog says so, no toast.
       */
      changed?: boolean;
    };

/** A document's amendments, tagged with the document they were fetched for. */
export type SessionAmendmentsDto = DocumentAmendmentsDto & {
  documentId: string;
};

export interface SessionLapseDialog {
  open: boolean;
  /** The amendment just decided. */
  targetId: string | null;
  /**
   * Why they may lapse: linked to one just approved, or depending on one
   * that no longer goes on (rejected, withdrawn, lapsed or inadmissible).
   */
  cause: "approved" | "dropped";
  lapse: string[];
}

/** The passage the wording dialog is open on (its key), if any. */
export interface SessionWordingDialog {
  open: boolean;
  passageKey: string | null;
  /** Open on the editor: a deletion that wins first asks whether to keep it. */
  editing: boolean;
}

/** How a one-click decision was asked for. */
export interface SettleOptions {
  /**
   * Taken by key on an amendment that is not the one in debate: its
   * confirmation says so too (one dialog with the transactional's, if any).
   */
  notDebated?: boolean;
  /**
   * Where it was asked for, for the focus once decided (focusAfterDecision):
   * «Ahora en debate» or the amendment's row. By default «Ahora en debate»
   * for the amendment in debate, else its row.
   */
  place?: SessionDecisionPlace;
}

/** How an outcome is run (runOutcome in useConsoleOutcomes). */
export interface OutcomeOptions {
  /** Offer to lapse what the decision leaves without object. Default true. */
  offer?: boolean;
  /** Show a toast with an undo action. Default true. */
  toast?: boolean;
  /**
   * Where the decision was taken: the focus goes back there if the
   * decision lost it (not for a vote: the form does it as it closes), and
   * so does the toast's undo.
   */
  place?: SessionDecisionPlace;
}
