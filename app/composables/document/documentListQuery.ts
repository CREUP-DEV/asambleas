import type { LocationQuery } from "vue-router";
import { DOCUMENT_KINDS, type DocumentKind } from "~~/shared/constants/domain";
import { PROGRESS_LABEL_ORDER } from "./documentProgress";

/**
 * The filters of the documents list (`/documentos`) in the URL, so «Atrás»
 * from a document brings the list back as it was left, and a filtered list
 * can be shared (CLI-7, UXM-7). Spanish keys, like those of the control
 * sheet (SHEET_QUERY). Pure: the page reads and writes the route.
 */
export const DOCUMENT_LIST_QUERY = {
  search: "q",
  /** The badge's name, by the last part of its key: `published`… */
  status: "estado",
  kind: "tipo",
  /** «Solo los míos»: `si`. */
  mine: "mios",
  /** «Solo lo que me queda por leer»: `si`. */
  left: "pendiente",
} as const;

export interface DocumentListFilters {
  search: string;
  /** A key of PROGRESS_LABEL_ORDER, or "all". */
  status: string;
  /** One of DOCUMENT_KINDS, or "all". */
  kind: string;
  onlyMine: boolean;
  onlyLeft: boolean;
}

export const NO_DOCUMENT_LIST_FILTERS: DocumentListFilters = {
  search: "",
  status: "all",
  kind: "all",
  onlyMine: false,
  onlyLeft: false,
};

const YES = "si";

/** The slug of a status in the URL: the last part of its label key. */
export function documentStatusSlug(key: string): string {
  return key.slice(key.lastIndexOf(".") + 1);
}

function firstValue(value: LocationQuery[string] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

function isKind(value: string): value is DocumentKind {
  return (DOCUMENT_KINDS as readonly string[]).includes(value);
}

/** The filters a query asks for; anything unknown reads as no filter. */
export function parseDocumentListQuery(
  query: LocationQuery,
): DocumentListFilters {
  const statusSlug = firstValue(query[DOCUMENT_LIST_QUERY.status]);
  const status =
    PROGRESS_LABEL_ORDER.find(
      (key) => documentStatusSlug(key) === statusSlug,
    ) ?? "all";
  const kind = firstValue(query[DOCUMENT_LIST_QUERY.kind]);
  return {
    search: firstValue(query[DOCUMENT_LIST_QUERY.search]),
    status,
    kind: isKind(kind) ? kind : "all",
    onlyMine: firstValue(query[DOCUMENT_LIST_QUERY.mine]) === YES,
    onlyLeft: firstValue(query[DOCUMENT_LIST_QUERY.left]) === YES,
  };
}

/**
 * The query values for some filters: undefined drops a key, so a filter
 * left at its default never shows in the URL. Search is trimmed.
 */
export function documentListQueryPatch(
  filters: Partial<DocumentListFilters>,
): Record<string, string | undefined> {
  const patch: Record<string, string | undefined> = {};
  if (filters.search !== undefined) {
    patch[DOCUMENT_LIST_QUERY.search] = filters.search.trim() || undefined;
  }
  if (filters.status !== undefined) {
    patch[DOCUMENT_LIST_QUERY.status] =
      filters.status === "all" ? undefined : documentStatusSlug(filters.status);
  }
  if (filters.kind !== undefined) {
    patch[DOCUMENT_LIST_QUERY.kind] =
      filters.kind === "all" ? undefined : filters.kind;
  }
  if (filters.onlyMine !== undefined) {
    patch[DOCUMENT_LIST_QUERY.mine] = filters.onlyMine ? YES : undefined;
  }
  if (filters.onlyLeft !== undefined) {
    patch[DOCUMENT_LIST_QUERY.left] = filters.onlyLeft ? YES : undefined;
  }
  return patch;
}

/** A query with a patch applied: keys set to undefined go. */
export function patchQuery(
  query: LocationQuery,
  patch: Record<string, string | undefined>,
): Record<string, LocationQuery[string]> {
  const next: Record<string, LocationQuery[string]> = {};
  for (const [key, value] of Object.entries(query)) {
    if (!(key in patch)) next[key] = value;
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) next[key] = value;
  }
  return next;
}
