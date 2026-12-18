/**
 * The API paths of an assembly's documents and amendments (ARQ-24): every
 * id is encoded, so a reader builds them from here instead of writing the
 * segments by hand.
 */

/**
 * An assembly's API, by id (`useCurrentAssembly().apiBase` inside the hub,
 * which is this same path).
 */
export function assemblyApi(assemblyId: string): string {
  return `/api/assemblies/${encodeURIComponent(assemblyId)}`;
}

/** A document's API under an assembly's (`apiBase`). */
export function documentApi(apiBase: string, documentId: string): string {
  return `${apiBase}/documents/${encodeURIComponent(documentId)}`;
}

/** A document's amendments, or one of them when its id is given. */
export function amendmentsApi(
  apiBase: string,
  documentId: string,
  amendmentId?: string,
): string {
  const path = `${documentApi(apiBase, documentId)}/amendments`;
  return amendmentId === undefined
    ? path
    : `${path}/${encodeURIComponent(amendmentId)}`;
}
