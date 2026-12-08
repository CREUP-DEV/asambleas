import { describe, expect, it } from "vitest";
import { ca, en, es, eu, gl } from "@nuxt/ui/locale";
import { LOCALE_CODES } from "~~/shared/constants/locales";
import { htmlLangFor, uiLocaleFor } from "./-uiLocale";

describe("uiLocaleFor", () => {
  it("gives Nuxt UI's texts of every language, Catalan's for Valencian", () => {
    expect(uiLocaleFor("es")).toBe(es);
    expect(uiLocaleFor("en")).toBe(en);
    expect(uiLocaleFor("ca")).toBe(ca);
    expect(uiLocaleFor("eu")).toBe(eu);
    expect(uiLocaleFor("gl")).toBe(gl);
    expect(uiLocaleFor("val")).toBe(ca);
  });

  it("falls back to Spanish", () => {
    expect(uiLocaleFor("fr")).toBe(es);
  });

  it("has one for every locale of the platform", () => {
    for (const code of LOCALE_CODES) expect(uiLocaleFor(code)).toBeTruthy();
  });
});

describe("htmlLangFor", () => {
  it("gives the BCP 47 tag, never the app code", () => {
    expect(htmlLangFor("es")).toBe("es-ES");
    expect(htmlLangFor("eu")).toBe("eu-ES");
    expect(htmlLangFor("val")).toBe("ca-ES-valencia");
  });

  it("falls back to Spanish", () => {
    expect(htmlLangFor("xx")).toBe("es-ES");
  });
});
