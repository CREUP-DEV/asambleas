import { describe, expect, it } from "vitest";
import {
  documentListQueryPatch,
  documentStatusSlug,
  NO_DOCUMENT_LIST_FILTERS,
  parseDocumentListQuery,
  patchQuery,
} from "./documentListQuery";
import { PROGRESS_LABEL_ORDER } from "./documentProgress";

describe("documents list query", () => {
  it("reads no filter from an empty query", () => {
    expect(parseDocumentListQuery({})).toEqual(NO_DOCUMENT_LIST_FILTERS);
  });

  it("reads every filter back from what it writes", () => {
    for (const status of PROGRESS_LABEL_ORDER) {
      const filters = {
        search: "CEUM",
        status,
        kind: "resolution" as const,
        onlyMine: true,
        onlyLeft: true,
      };
      const query = patchQuery({}, documentListQueryPatch(filters));
      expect(parseDocumentListQuery(query)).toEqual(filters);
    }
  });

  it("writes short Spanish keys and slugs, never an i18n key", () => {
    expect(
      documentListQueryPatch({
        search: "  resol ",
        status: "common.status.document.published",
        kind: "budget",
        onlyMine: true,
        onlyLeft: false,
      }),
    ).toEqual({
      q: "resol",
      estado: "published",
      tipo: "budget",
      mios: "si",
      pendiente: undefined,
    });
    expect(documentStatusSlug("common.status.document.withdrawn")).toBe(
      "withdrawn",
    );
  });

  it("gives every status a slug of its own", () => {
    const slugs = PROGRESS_LABEL_ORDER.map(documentStatusSlug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("ignores unknown values and takes the first of repeated ones", () => {
    expect(
      parseDocumentListQuery({
        estado: "nonsense",
        tipo: "poem",
        mios: "1",
        pendiente: ["si", "no"],
        q: ["a", "b"],
      }),
    ).toEqual({
      ...NO_DOCUMENT_LIST_FILTERS,
      search: "a",
      onlyLeft: true,
    });
  });

  it("drops a filter at its default and keeps the other keys", () => {
    expect(
      patchQuery(
        { q: "x", tipo: "budget", organizar: "1" },
        documentListQueryPatch({ search: "", kind: "all" }),
      ),
    ).toEqual({ organizar: "1" });
  });
});
