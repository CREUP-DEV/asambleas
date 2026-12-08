import { describe, expect, it } from "vitest";
import { localeItemsOf, nativeLocaleName } from "./useLocaleSwitcher";

const LOCALES = [
  { code: "es", name: "Español" },
  { code: "en", name: "English" },
];

describe("nativeLocaleName", () => {
  it("names each language in itself", () => {
    expect(nativeLocaleName(LOCALES, "es")).toBe("Español");
    expect(nativeLocaleName(LOCALES, "en")).toBe("English");
  });

  it("falls back to the code when the locale has no name", () => {
    expect(nativeLocaleName([{ code: "es" }], "es")).toBe("es");
    expect(nativeLocaleName([], "en")).toBe("en");
  });
});

describe("localeItemsOf", () => {
  it("tags each language's name with its own BCP 47 tag", () => {
    const items = localeItemsOf([
      ...LOCALES,
      { code: "eu", name: "Euskara" },
      { code: "val", name: "Valencià" },
    ]);
    expect(items.find((item) => item.value === "en")).toMatchObject({
      label: "English",
      language: "en-GB",
    });
    expect(items.find((item) => item.value === "eu")).toMatchObject({
      label: "Euskara",
      language: "eu-ES",
    });
    expect(items.find((item) => item.value === "val")).toMatchObject({
      label: "Valencià",
      language: "ca-ES-valencia",
    });
    expect(items).toHaveLength(6);
  });
});
