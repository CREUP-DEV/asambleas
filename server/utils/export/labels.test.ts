import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { FormatChange } from "../../../shared/types/content";
import { loadAllExportLabels } from "../../testing/labels";
import {
  createAppTranslator,
  createFormatLabeller,
  createTranslator,
  EXPORT_LOCALES,
  exportLabelsFingerprint,
  type ExportLocale,
} from "./labels";

await loadAllExportLabels();

type Messages = Record<string, unknown>;

/** A locale file as it is on disk, read apart from labels.ts. */
function localeFile(locale: ExportLocale): Messages {
  return JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, `../../../i18n/locales/${locale}.json`),
      "utf8",
    ),
  ) as Messages;
}

function subtree(messages: Messages, path: string): unknown {
  let node: unknown = messages;
  for (const part of path.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Messages)[part];
  }
  return node;
}

describe("exportLabelsFingerprint", () => {
  it("is stable for a language", () => {
    expect(exportLabelsFingerprint("es")).toMatch(/^[0-9a-f]{16}$/);
    expect(exportLabelsFingerprint("es")).toBe(exportLabelsFingerprint("es"));
  });

  it("tells the languages apart", () => {
    const fingerprints = EXPORT_LOCALES.map(exportLabelsFingerprint);
    expect(new Set(fingerprints).size).toBe(EXPORT_LOCALES.length);
  });

  // The pieces and page maps already stored are keyed by it: loading the
  // files on demand (IDI-1) must not change a single one.
  it("hashes the printed namespaces of the language and of Spanish, as before", () => {
    const es = localeFile("es");
    for (const locale of EXPORT_LOCALES) {
      const own = localeFile(locale);
      const expected = createHash("sha256")
        .update(
          JSON.stringify(
            [
              "export.pdf",
              "convocation",
              "calendar.milestones",
              "common.content.format",
              "common.content.formatted",
              "common.content.formatQuote",
              "common.content.formatSpace",
            ].map((path) => [
              subtree(own, path) ?? null,
              subtree(es, path) ?? null,
            ]),
          ),
        )
        .digest("hex")
        .slice(0, 16);
      expect(exportLabelsFingerprint(locale), locale).toBe(expected);
    }
  });
});

describe("the translators", () => {
  it("read the language's file and fall back to Spanish, then to the key", () => {
    for (const locale of EXPORT_LOCALES) {
      const file = localeFile(locale);
      const app = createAppTranslator(locale);
      expect(app("email.reasons.digest")).toBe(
        subtree(file, "email.reasons.digest") ??
          subtree(localeFile("es"), "email.reasons.digest"),
      );
      expect(app("no.such.key")).toBe("no.such.key");
      expect(createTranslator(locale)("no.such")).toBe("export.pdf.no.such");
      expect(
        createTranslator(locale)("dateRange", { start: "A", end: "B" }),
      ).toContain("A");
    }
  });

  it("name a change of format in the language", () => {
    const change: FormatChange = { code: "bold_on" };
    const label = createFormatLabeller("en")(change);
    const message = subtree(localeFile("en"), "common.content.format.bold_on");
    expect(typeof message).toBe("string");
    expect(label).toBe(message);
    expect(label).not.toBe("");
  });
});

describe("loading a language's labels (IDI-1)", () => {
  // A fresh copy of the module: nothing loaded yet, as at boot.
  async function freshLabels(): Promise<typeof import("./labels")> {
    vi.resetModules();
    return import("./labels");
  }

  it("loads nothing until an email or an export asks for a language", async () => {
    const labels = await freshLabels();
    for (const locale of EXPORT_LOCALES) {
      expect(labels.exportLabelsLoaded(locale)).toBe(false);
    }
  });

  it("refuses a translator for a language not loaded, instead of printing keys", async () => {
    const labels = await freshLabels();
    expect(() => labels.createTranslator("en")).toThrow(
      labels.ExportLabelsNotLoadedError,
    );
    expect(() => labels.createAppTranslator("en")).toThrow(
      labels.ExportLabelsNotLoadedError,
    );
    expect(() => labels.createFormatLabeller("en")).toThrow(
      labels.ExportLabelsNotLoadedError,
    );
    expect(() => labels.exportLabelsFingerprint("en")).toThrow(
      labels.ExportLabelsNotLoadedError,
    );
  });

  it("loads the language asked for and Spanish, and no other", async () => {
    const labels = await freshLabels();
    await Promise.all([
      labels.loadExportLabels("val"),
      labels.loadExportLabels("val"),
    ]);
    expect(labels.exportLabelsLoaded("val")).toBe(true);
    expect(labels.exportLabelsLoaded("es")).toBe(true);
    for (const locale of ["en", "ca", "eu", "gl"] as const) {
      expect(labels.exportLabelsLoaded(locale)).toBe(false);
      expect(() => labels.createTranslator(locale)).toThrow(
        labels.ExportLabelsNotLoadedError,
      );
    }
    // What it prints is what the copy that loaded every language prints.
    expect(labels.exportLabelsFingerprint("val")).toBe(
      exportLabelsFingerprint("val"),
    );
    expect(labels.exportLabelsFingerprint("es")).toBe(
      exportLabelsFingerprint("es"),
    );
    expect(labels.createAppTranslator("val")("email.reasons.digest")).toBe(
      createAppTranslator("val")("email.reasons.digest"),
    );
    expect(
      labels.createTranslator("es")("dateRange", { start: "1", end: "2" }),
    ).toBe(createTranslator("es")("dateRange", { start: "1", end: "2" }));
  });

  it("tries a failed load again", async () => {
    vi.resetModules();
    vi.doMock("../../../i18n/locales/gl.json", () => {
      throw new Error("chunk missing");
    });
    try {
      const labels = await import("./labels");
      await expect(labels.loadExportLabels("gl")).rejects.toThrow();
      expect(labels.exportLabelsLoaded("gl")).toBe(false);
      vi.doUnmock("../../../i18n/locales/gl.json");
      await labels.loadExportLabels("gl");
      expect(labels.exportLabelsLoaded("gl")).toBe(true);
    } finally {
      vi.doUnmock("../../../i18n/locales/gl.json");
    }
  });
});
