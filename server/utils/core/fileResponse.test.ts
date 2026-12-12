import { describe, expect, it } from "vitest";
import {
  attachmentDisposition,
  FILE_CACHE,
  inlineDisposition,
} from "./fileResponse";
import { REVALIDATED_FILE_CACHE_CONTROL } from "./fileValidators";

// The headers the file routes have always sent (ARQ-43): moving them here
// changed no byte of them.

describe("inlineDisposition", () => {
  it("drops accents and writes any other non-ASCII as _ in the fallback", () => {
    expect(inlineDisposition("Acta 80.ª AGO.pdf")).toBe(
      `inline; filename="Acta 80._ AGO.pdf"; filename*=UTF-8''Acta%2080.%C2%AA%20AGO.pdf`,
    );
    expect(inlineDisposition("Órgano.pdf")).toBe(
      `inline; filename="Organo.pdf"; filename*=UTF-8''%C3%93rgano.pdf`,
    );
  });

  it("never lets a quote or a backslash close the fallback", () => {
    expect(inlineDisposition('a"b\\c.pdf')).toBe(
      `inline; filename="a_b_c.pdf"; filename*=UTF-8''a%22b%5Cc.pdf`,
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
