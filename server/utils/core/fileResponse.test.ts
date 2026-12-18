import { describe, expect, it } from "vitest";
import {
  attachmentDisposition,
  exportDisposition,
  FILE_CACHE,
  inlineDisposition,
} from "./fileResponse";
import { REVALIDATED_FILE_CACHE_CONTROL } from "./fileValidators";

// One rule names a file in every route (ARQ-43, owner's decision of
// 2026-12-16): the same ASCII fallback inline and as a download, and the
// real name as filename*.

describe("inlineDisposition", () => {
  it("folds «ª» and accents in the fallback, as a download does", () => {
    expect(inlineDisposition("Acta 80.ª AGO.pdf")).toBe(
      `inline; filename="Acta 80.a AGO.pdf"; filename*=UTF-8''Acta%2080.%C2%AA%20AGO.pdf`,
    );
    expect(inlineDisposition("Órgano 2.º.pdf")).toBe(
      `inline; filename="Organo 2.o.pdf"; filename*=UTF-8''%C3%93rgano%202.%C2%BA.pdf`,
    );
    // The same fallback as the download of the same name.
    const name = "Acta 80.ª AGO (l'Alt).pdf";
    const fallback = (header: string) => /filename="([^"]*)"/.exec(header)?.[1];
    expect(fallback(inlineDisposition(name))).toBe(
      fallback(attachmentDisposition(name)),
    );
  });

  it("never lets a quote or a backslash close the fallback", () => {
    expect(inlineDisposition('a"b\\c.pdf')).toBe(
      `inline; filename="abc.pdf"; filename*=UTF-8''a%22b%5Cc.pdf`,
    );
  });

  it("falls back to a PDF's name when nothing but the extension is ASCII", () => {
    expect(inlineDisposition("Ψήφισμα.pdf")).toBe(
      `inline; filename="documento.pdf"; filename*=UTF-8''%CE%A8%CE%AE%CF%86%CE%B9%CF%83%CE%BC%CE%B1.pdf`,
    );
  });
});

describe("attachmentDisposition", () => {
  it("folds «ª» to a and escapes '()* in the UTF-8 name", () => {
    expect(attachmentDisposition("Acta 80.ª AGO (l'Alt).pdf")).toBe(
      `attachment; filename="Acta 80.a AGO (l'Alt).pdf"; filename*=UTF-8''Acta%2080.%C2%AA%20AGO%20%28l%27Alt%29.pdf`,
    );
  });

  it("falls back to the ZIP's name, or the one given, when nothing is ASCII", () => {
    expect(attachmentDisposition("日本")).toBe(
      `attachment; filename="documentacion.zip"; filename*=UTF-8''%E6%97%A5%E6%9C%AC`,
    );
    expect(attachmentDisposition("日本", "acta.pdf")).toContain(
      'filename="acta.pdf"',
    );
  });

  it("keeps the real file's extension in the fallback", () => {
    // A signed PDF named in Greek is never offered as a ZIP.
    expect(attachmentDisposition("Ψήφισμα.pdf")).toContain(
      'filename="documentacion.pdf"',
    );
  });
});

describe("exportDisposition", () => {
  it("names the export's file as every download, filename* included", () => {
    expect(exportDisposition("acta-80-ago-2026.pdf")).toBe(
      `attachment; filename="acta-80-ago-2026.pdf"; filename*=UTF-8''acta-80-ago-2026.pdf`,
    );
  });
});

describe("FILE_CACHE", () => {
  it("keeps the values each kind of file has always had", () => {
    expect(FILE_CACHE).toEqual({
      revalidated: REVALIDATED_FILE_CACHE_CONTROL,
      immutable: "private, max-age=31536000, immutable",
      day: "private, max-age=86400",
      hour: "private, max-age=3600",
      noStore: "private, no-store",
    });
    expect(REVALIDATED_FILE_CACHE_CONTROL).toBe("private, no-cache");
  });
});
