import type { InjectionKey, Ref } from "vue";
import type { DocumentKind } from "~~/shared/constants/domain";
import type { AgendaItemDto, DocumentSummaryDto } from "~~/shared/types/api";
import type { AgendaMove, AgendaTreeNode } from "~/utils/agendaTree";

/**
 * The context the agenda page (`orden-del-dia/index.vue`) shares with every
 * (recursive) `AgendaItemNode`: built by the page, provided once with
 * `provideAgendaTree` and read by each node with `useAgendaTree` (ARQ-13).
 */
export interface AgendaTreeContext {
  /** The actor manages the assembly (edit, move, delete items). */
  manage: Readonly<Ref<boolean>>;
  /**
   * The page is in "Organizar orden del día" mode: the editing controls
   * (move, add, edit, delete) show on every item. Off,
   * the agenda stays a clean list of items and documents.
   */
  organizing: Readonly<Ref<boolean>>;
  /**
   * Whether the sub-items of an item are folded (hidden). Always false in
   * organize mode, which shows the whole tree.
   */
  isCollapsed: (itemId: string) => boolean;
  /** Folds or unfolds the sub-items of an item. */
  toggleFold: (itemId: string) => void;
  /** The actor creates documents as a manager anywhere. */
  canCreateDocument: Readonly<Ref<boolean>>;
  /** The actor may present a document as a member right now. */
  canSubmitDocument: Readonly<Ref<boolean>>;
  /**
   * Whether members may still present a document of this kind, by its own
   * deadline (usePresentationDeadlines).
   */
  kindOpen: (kind: DocumentKind) => boolean;
  /** Item with a request in flight. */
  busyId: Readonly<Ref<string | null>>;
  documentsFor: (itemId: string) => DocumentSummaryDto[];
  documentPath: (document: DocumentSummaryDto) => string;
  /** Where the presenter prepares their own draft, if they can. */
  documentEditPath: (document: DocumentSummaryDto) => string | null;
  /**
   * Opens a document's record in a side panel (DocumentRecordDialog), for
   * whoever manages documents; offered in organize mode only. Absent: no
   * such button.
   */
  editRecord?: (document: DocumentSummaryDto) => void;
  canMove: (itemId: string, move: AgendaMove) => boolean;
  move: (itemId: string, move: AgendaMove) => void;
  /**
   * «Mover a…» (UXS-13): opens the dialog that puts the item anywhere in
   * one move (AgendaMoveToModal). Absent: no such entry.
   */
  moveTo?: (itemId: string) => void;
  /** Whether the item has anywhere else to go (more than one item). */
  canMoveTo?: (itemId: string) => boolean;
  /**
   * No longer used: editing, adding a sub-item, deleting and who presents
   * under an item belong to AgendaItemManageBar and the item form. Optional
   * so a page may stop providing them.
   */
  canDelete?: (itemId: string) => boolean;
  edit?: (item: AgendaItemDto) => void;
  addChild?: (node: AgendaTreeNode<AgendaItemDto>) => void;
  remove?: (node: AgendaTreeNode<AgendaItemDto>) => void;
  toggleSubmissions?: (item: AgendaItemDto, value: boolean) => void;
  newDocument: (
    node: AgendaTreeNode<AgendaItemDto>,
    mode: "manager" | "member",
  ) => void;
}

/**
 * The injection key. Read and provide the context only through
 * `useAgendaTree` and `provideAgendaTree`; it is exported for the
 * transitional re-export of `AgendaItemNode` alone.
 */
export const AGENDA_TREE_CONTEXT: InjectionKey<AgendaTreeContext> =
  Symbol("agenda-tree");

/** Provides the agenda tree's context to the nodes below, and returns it. */
export function provideAgendaTree(
  context: AgendaTreeContext,
): AgendaTreeContext {
  provide(AGENDA_TREE_CONTEXT, context);
  return context;
}

/** The agenda tree's context; an error outside the agenda page. */
export function useAgendaTree(): AgendaTreeContext {
  const context = inject(AGENDA_TREE_CONTEXT, null);
  if (!context) {
    throw new Error("AgendaItemNode needs the agenda tree context");
  }
  return context;
}
