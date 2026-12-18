/**
 * What the control sheet's composables share (ARQ-13): its tabs and the
 * names they take in the query, what the row panel shows, and the shape of
 * the reads they refresh. Constants and types only.
 *
 * The leading dash keeps it out of Nuxt's auto-imports (`ignorePrefix`);
 * import it by path.
 */
import type { Ref } from "vue";
import type { DocumentAmendmentsDto } from "~~/shared/types/api";

export type SheetTab = "general" | "amendments" | "turns" | "history";

/** The query value of each tab but «General», the default. */
export const TAB_SLUGS: Partial<Record<SheetTab, string>> = {
  amendments: "enmiendas",
  turns: "turnos",
  history: "historial",
};
export const TAB_QUERY = "vista";
export const DOCUMENT_QUERY = "documento";

/**
 * The tabs the debate moving on never takes a reader out of: «Turnos de
 * palabra» lists the whole assembly and «Historial» what changed in it, so
 * neither has a row to follow (E-088). Only the reader turning following on
 * there takes them to the debate, as the button says it does.
 */
export const STAY_TABS: ReadonlySet<SheetTab> = new Set(["turns", "history"]);

/** What the row panel shows, by id, so a refetch brings its row up to date. */
export type SheetPanelSubject =
  | { kind: "item"; id: string }
  | { kind: "amendment"; id: string };

/** The amendments of the chosen document, with the document they are of. */
export type SheetAmendments = DocumentAmendmentsDto & { documentId: string };

/** A read the sheet refreshes, replacing any request on its way. */
export interface SheetRefreshable {
  refresh: (options: { dedupe: "cancel" }) => Promise<unknown>;
}

/** A read the sheet refreshes and whose first load it waits for. */
export interface SheetRead extends SheetRefreshable {
  pending: Readonly<Ref<boolean>>;
}
