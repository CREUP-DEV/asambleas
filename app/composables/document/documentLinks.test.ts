import { describe, expect, it } from "vitest";
import {
  amendDocumentPath,
  documentPagePath,
  openAmendmentPath,
  parseAmendSelection,
  unreadAmendmentsPath,
} from "./documentLinks";

describe("document links", () => {
  it("builds a document's page and its subpages, the slug encoded (ARQ-24)", () => {
    expect(documentPagePath("/asambleas/80-ago", "informe-cea")).toBe(
      "/asambleas/80-ago/documentos/informe-cea",
    );
    expect(documentPagePath("/en/asambleas/80-ago", "a b", "editar")).toBe(
      "/en/asambleas/80-ago/documentos/a%20b/editar",
    );
  });

  it("builds what the local helpers built by hand (ARQ-24)", () => {
    const basePath = "/en/asambleas/80-ago";
    const sectionPath = (section?: string) =>
      section ? `${basePath}/${section}` : basePath;
    for (const slug of ["informe-cea", "a b/Ã±"]) {
      const page = sectionPath(`documentos/${encodeURIComponent(slug)}`);
      expect(documentPagePath(sectionPath(), slug)).toBe(page);
      expect(documentPagePath(sectionPath(), slug)).toBe(
        `${sectionPath("documentos")}/${encodeURIComponent(slug)}`,
      );
      for (const sub of ["editar", "revisar", "consolidado"] as const) {
        expect(documentPagePath(sectionPath(), slug, sub)).toBe(
          `${page}/${sub}`,
        );
      }
    }
    // The query of home/-work.ts on its own, with no path before it.
    expect(openAmendmentPath("", "a b&c")).toBe("?enmienda=a%20b%26c");
  });

  it("opens one amendment on a document's page", () => {
    expect(openAmendmentPath("/a/documentos/x", "abc/1")).toBe(
      "/a/documentos/x?enmienda=abc%2F1",
    );
  });

  it("asks for the amendments left to read", () => {
    expect(unreadAmendmentsPath("/a/documentos/x")).toBe(
      "/a/documentos/x?enmiendas=sin-leer",
    );
  });

  it("opens the editor at a paragraph", () => {
    expect(amendDocumentPath("/d", "b1")).toBe("/d?enmendar=b1");
    // No paragraph: an id no text holds, so the editor opens at the start.
    expect(amendDocumentPath("/d", null)).toBe("/d?enmendar=1");
  });

  it("carries the selection and reads it back", () => {
    const span = {
      start: { blockId: "b1", offset: 4 },
      end: { blockId: "b2", offset: 17 },
    };
    const path = amendDocumentPath("/d", "b1", span);
    expect(path).toBe("/d?enmendar=b1&seleccion=4.b2.17");
    expect(parseAmendSelection("b1", "4.b2.17")).toEqual(span);
  });

  it("leaves out a selection that starts in another paragraph", () => {
    expect(
      amendDocumentPath("/d", "b1", {
        start: { blockId: "b9", offset: 0 },
        end: { blockId: "b9", offset: 3 },
      }),
    ).toBe("/d?enmendar=b1");
  });

  it("ignores a broken selection", () => {
    expect(parseAmendSelection("b1", undefined)).toBeNull();
    expect(parseAmendSelection("b1", ["4.b2.17"])).toBeNull();
    expect(parseAmendSelection("b1", "4.b2")).toBeNull();
    expect(parseAmendSelection("b1", "x.b2.3")).toBeNull();
    expect(parseAmendSelection("b1", "4.b 2.3")).toBeNull();
  });
});
