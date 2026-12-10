import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create as createFont } from "fontkit";
import JSZip from "jszip";
import type { TDocumentDefinitions } from "pdfmake/interfaces";
import { beforeAll, describe, expect, it } from "vitest";
import type { AmendmentOp, Block } from "~~/shared/types/content";
import { previewAmendment } from "~~/shared/utils/content/consolidate";
import { BRAND_FILES, type ExportBrand } from "../brand";
import { buildDocumentDocx } from "../docxWriter";
import { createTranslator, EXPORT_LOCALES } from "../labels";
import {
  amendmentLocations,
  amendmentTypology,
  buildAgendaPdf,
  buildAmendmentPdf,
  buildConvocationPdf,
  type PackagePdfAssembly,
} from "../packagePdf";
import {
  PDF_FONT_FILES,
  pdfmake,
  registerPdfFonts,
  type RalewayFile,
} from "../pdfmake";
import { serializePdfDefinition } from "../pdfSerial";
import {
  FULL_PACKAGE_FILTER,
  filterPackagePlan,
  normalizePackageFilter,
  packageDocumentGroups,
  packageDownloadName,
  packageFilterKey,
  type PackageFilter,
} from "./filter";
import { NameRegistry, safeName } from "./names";
import {
  PACKAGE_LAYOUT_VERSION,
  olderPackageServable,
  packageStillPublic,
  planPackage,
  type PackageAmendment,
  type PackageDocument,
  type PackageSource,
} from "./plan";
import { PACKAGE_VARIANTS, PACKAGE_ZIP_PATTERN, zipFileName } from "./storage";
import { loadAllExportLabels } from "../../../testing/labels";

await loadAllExportLabels();

const FONTS_DIR = resolve(__dirname, "../../../assets/fonts");
const ASSETS_DIR = resolve(__dirname, "../../../assets");
const brand: ExportBrand = {
  creupLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.creupLogo)),
  esuLogoPng: readFileSync(resolve(ASSETS_DIR, BRAND_FILES.esuLogo)),
  labelFont: createFont(readFileSync(resolve(FONTS_DIR, "Raleway-Bold.woff"))),
};

beforeAll(() => {
  registerPdfFonts(
    Object.fromEntries(
      PDF_FONT_FILES.map((name) => [
        name,
        readFileSync(resolve(FONTS_DIR, name)),
      ]),
    ) as Record<RalewayFile, Buffer>,
  );
});

/** Renders as the render process would, after checking it crosses as JSON. */
async function render(definition: TDocumentDefinitions): Promise<string> {
  expect(() => serializePdfDefinition(definition)).not.toThrow();
  const buffer = await pdfmake.createPdf(definition).getBuffer();
  expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  return buffer.toString("latin1");
}

const t = createTranslator("es");

// Names -------------------------------------------------------------------------

describe("package names", () => {
  it("drops what Windows refuses and trailing dots", () => {
    expect(safeName("Elección de la sede de la 82.ª AGO..")).toBe(
      "Elección de la sede de la 82.ª AGO",
    );
    expect(safeName('Plan 2026/2027: "Ruta" <a|b>?*')).toBe(
      "Plan 2026 2027 Ruta a b",
    );
    expect(safeName("con")).toBe("_con");
    expect(safeName("  ...  ")).toBe("_");
    expect(safeName("x".repeat(100), 10)).toBe("xxxxxxxxx…");
    expect(
      safeName("Informe de la Comisión Ejecutiva Ampliada (CEA)", 40),
    ).toBe("Informe de la Comisión Ejecutiva…");
    // The drive's names join their words with «_».
    expect(safeName("Enmiendas 80AGO_RES_4_Resolución_sobre_becas", 32)).toBe(
      "Enmiendas 80AGO_RES_4…",
    );
  });

  it("names twins apart, ignoring case", () => {
    const names = new NameRegistry();
    expect(names.claim("Informe", ".pdf")).toBe("Informe.pdf");
    expect(names.claim("informe", ".pdf")).toBe("informe (2).pdf");
    expect(names.claim("Informe", ".docx")).toBe("Informe.docx");
  });
});

// Plan --------------------------------------------------------------------------

function amendment(
  overrides: Partial<PackageAmendment> = {},
): PackageAmendment {
  return {
    id: "am1",
    number: 1,
    code: "UGR1",
    kind: "partial",
    status: "submitted",
    approvalMethod: null,
    updatedAt: new Date("2026-11-10T10:00:00Z"),
    authors: ["UGR"],
    authorIds: ["m-ugr"],
    sourceCodes: [],
    transactedInto: [],
    ...overrides,
  };
}

function document(overrides: Partial<PackageDocument> = {}): PackageDocument {
  return {
    id: "doc1",
    agendaItemId: "item-1-1",
    title: "Resolución sobre becas",
    reference: "RES 4",
    kind: "resolution",
    format: "structured",
    amended: true,
    proponent: "UGR",
    finalVote: null,
    baseVersionId: "v-base",
    consolidatedVersionId: null,
    fileUrl: null,
    storedFile: null,
    amendments: [amendment()],
    ...overrides,
  };
}

function source(overrides: Partial<PackageSource> = {}): PackageSource {
  return {
    assembly: {
      id: "assembly1",
      label: "80.ª AGO",
      number: 80,
      type: "AGO",
      startDate: new Date("2026-11-18T09:00:00Z"),
      endDate: new Date("2026-11-22T14:00:00Z"),
      location: "Universidad de León",
      agendaFinal: true,
      convocationIntro: null,
      convocationFileUrl: null,
      convocationStoredFile: null,
      milestones: [],
    },
    items: [
      {
        id: "item-1",
        parentId: null,
        numbering: "1",
        title: "Aprobación de Resoluciones",
        depth: 0,
        automaticFor: null,
        documents: [],
      },
      {
        id: "item-1-1",
        parentId: "item-1",
        numbering: "1.1",
        title: "Resolución sobre becas",
        depth: 1,
        automaticFor: "doc1",
        documents: [{ title: "Resolución sobre becas", reference: "RES 4" }],
      },
      {
        id: "item-2",
        parentId: null,
        numbering: "2",
        title: "Ruegos y preguntas",
        depth: 0,
        automaticFor: null,
        documents: [],
      },
    ],
    documents: [document()],
    ...overrides,
  };
}

describe("package ZIP names", () => {
  it("a state accepts the ZIP of every language and variant", () => {
    // "val" has three letters, and the ragged variants a hyphen: a state
    // rejecting its ZIP reads as missing and the sweep deletes the ZIP.
    for (const locale of EXPORT_LOCALES) {
      for (const variant of PACKAGE_VARIANTS) {
        expect(zipFileName(locale, variant, "a".repeat(32))).toMatch(
          PACKAGE_ZIP_PATTERN,
        );
      }
    }
    expect("xx-pdf-" + "a".repeat(32) + ".zip").not.toMatch(
      PACKAGE_ZIP_PATTERN,
    );
  });
});

describe("planPackage", () => {
  it("lays out the convocatoria, the agenda and a folder per item with documents, named as in Drive", () => {
    const plan = planPackage(
      source(),
      { locale: "es", editable: false, justified: true },
      t,
    );
    expect(plan.root).toBe("20261118 80 AGO");
    // The drive's names; an item's folder without its final dot, which
    // Windows drops.
    expect(plan.entries.map((entry) => entry.path)).toEqual([
      "20261118 80 AGO/01. Convocatorias/80AGO_Convocatoria_202611.pdf",
      "20261118 80 AGO/01. Convocatorias/80AGO_ODD_202611.pdf",
      "20261118 80 AGO/02. Documentación/1. Aprobación de Resoluciones/1. Resolución sobre becas/80AGO_RES_4_Resolución_sobre_becas.pdf",
      "20261118 80 AGO/02. Documentación/1. Aprobación de Resoluciones/1. Resolución sobre becas/Enmiendas/1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
    ]);
    expect(plan.entries[0]!.piece).toEqual({ kind: "convocation" });
    expect(plan.includes).toEqual({
      documents: [
        {
          id: "doc1",
          baseVersionId: "v-base",
          consolidatedVersionId: null,
          fileUrl: null,
        },
      ],
      amendmentIds: ["am1"],
      convocationFileUrl: null,
    });
  });

  it("copies the signed convocatoria and uploaded PDFs as they are", () => {
    const base = source();
    const plan = planPackage(
      {
        ...base,
        assembly: {
          ...base.assembly,
          convocationFileUrl: "/api/uploads/convocations/a.pdf",
          convocationStoredFile: "a.pdf",
        },
        documents: [
          document({
            format: "file",
            storedFile: "b.pdf",
            fileUrl: "/api/uploads/documents/b.pdf",
            baseVersionId: null,
            amendments: [],
          }),
        ],
      },
      { locale: "es", editable: true, justified: true },
      t,
    );
    expect(plan.entries[0]!.piece).toEqual({ kind: "file", stored: "a.pdf" });
    const uploaded = plan.entries.filter(
      (entry) => entry.piece.kind === "file",
    );
    expect(uploaded.map((entry) => entry.key)).toEqual([
      "file:a.pdf",
      "file:b.pdf",
    ]);
    // A PDF upload has no Word version, editable or not.
    expect(plan.entries.some((entry) => entry.path.endsWith(".docx"))).toBe(
      false,
    );
  });

  it("adds the consolidated text once voted, and the Word versions when editable", () => {
    const vote = {
      inFavor: 30,
      against: 2,
      abstentions: 1,
      blank: 0,
      invalid: 0,
      majority: "simple" as const,
      result: "approved" as const,
      method: "show_of_hands" as const,
      unanimous: false,
      rejectionBase: null,
      recordedAt: new Date("2026-11-21T12:00:00Z"),
    };
    const voted = source({
      documents: [
        document({ consolidatedVersionId: "v-cons", finalVote: vote }),
      ],
    });
    const plan = planPackage(
      voted,
      { locale: "es", editable: true, justified: true },
      t,
    );
    const files = plan.entries
      .filter((entry) => entry.slot.startsWith("document:doc1:"))
      .map((entry) => entry.path.split("/").pop());
    expect(files).toEqual([
      "80AGO_RES_4_Resolución_sobre_becas.pdf",
      "80AGO_RES_4_Resolución_sobre_becas.docx",
      "[CONSOLIDADO] 80AGO_RES_4_Resolución_sobre_becas.pdf",
      "[CONSOLIDADO] 80AGO_RES_4_Resolución_sobre_becas.docx",
    ]);
    // The text as presented does not change when the vote is recorded.
    const before = planPackage(
      source(),
      { locale: "es", editable: true, justified: true },
      t,
    );
    const key = (plan: typeof before, name: string) =>
      plan.entries.find((entry) => entry.path.endsWith(`/${name}`))!.key;
    expect(key(plan, "80AGO_RES_4_Resolución_sobre_becas.pdf")).toBe(
      key(before, "80AGO_RES_4_Resolución_sobre_becas.pdf"),
    );
  });

  it("puts a text that admits no amendments as its text in force alone, as Drive does", () => {
    const vote = {
      inFavor: 30,
      against: 0,
      abstentions: 1,
      blank: 0,
      invalid: 0,
      majority: "simple" as const,
      result: "approved" as const,
      method: "show_of_hands" as const,
      unanimous: false,
      rejectionBase: null,
      recordedAt: new Date("2026-11-21T12:00:00Z"),
    };
    const minutes = (overrides: Partial<PackageDocument> = {}) =>
      source({
        documents: [
          document({
            title: "Acta de la 79.ª AGO",
            reference: null,
            kind: "minutes",
            amended: false,
            amendments: [],
            ...overrides,
          }),
        ],
      });
    const texts = (input: PackageSource) => {
      const plan = planPackage(
        input,
        { locale: "es", editable: true, justified: true },
        t,
      );
      return plan.entries
        .filter((entry) => entry.slot.startsWith("document:doc1:"))
        .map((entry) => ({
          slot: entry.slot,
          name: entry.path.split("/").pop(),
          piece: entry.piece.kind,
        }));
    };

    // Presented: the base text.
    expect(texts(minutes())).toEqual([
      {
        slot: "document:doc1:base:pdf",
        name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
        piece: "document",
      },
      {
        slot: "document:doc1:base:docx",
        name: "80AGO_Acta_de_la_79.ª_AGO.docx",
        piece: "document",
      },
    ]);
    // Approved: the approved text under the same names, no «[CONSOLIDADO]».
    const approved = { consolidatedVersionId: "v-cons", finalVote: vote };
    expect(texts(minutes(approved))).toEqual([
      {
        slot: "document:doc1:consolidated:pdf",
        name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
        piece: "document",
      },
      {
        slot: "document:doc1:consolidated:docx",
        name: "80AGO_Acta_de_la_79.ª_AGO.docx",
        piece: "document",
      },
    ]);
    // Signed: the signed PDF stands for it.
    expect(
      texts(
        minutes({
          ...approved,
          signedStoredFile: "s.pdf",
          signedFileUrl: "/api/uploads/signed/s.pdf",
        }),
      )[0],
    ).toEqual({
      slot: "document:doc1:consolidated:pdf",
      name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
      piece: "file",
    });
    // Decided by an approved amendment, not by the kind: an acta one
    // changed keeps the pair.
    expect(
      texts(minutes({ ...approved, amended: true })).map((entry) => entry.name),
    ).toEqual([
      "80AGO_Acta_de_la_79.ª_AGO.pdf",
      "80AGO_Acta_de_la_79.ª_AGO.docx",
      "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.pdf",
      "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.docx",
    ]);
    // A resolution that took amendments but approved none goes as one file
    // too: its approved text is the one presented, corrections of form
    // aside (user's decision of 2026-12-09).
    expect(
      texts(
        minutes({
          ...approved,
          title: "Resolución sobre becas",
          reference: "RES 4",
          kind: "resolution",
          amended: false,
          amendments: [amendment({ status: "rejected" })],
        }),
      )
        .filter(
          (entry) =>
            entry.slot.includes(":base:") ||
            entry.slot.includes(":consolidated:"),
        )
        .map((entry) => entry.name),
    ).toEqual([
      "80AGO_RES_4_Resolución_sobre_becas.pdf",
      "80AGO_RES_4_Resolución_sobre_becas.docx",
    ]);
  });

  it("names in Spanish whatever the language, only the files' content following it", () => {
    const plan = (locale: "es" | "en") =>
      planPackage(
        source({
          items: source().items.map((item) =>
            item.id === "item-1" ? { ...item, title: null } : item,
          ),
        }),
        { locale, editable: false, justified: true },
        createTranslator(locale),
      );
    const es = plan("es");
    const en = plan("en");
    expect(en.root).toBe(es.root);
    expect(en.entries.map((entry) => entry.path)).toEqual(
      es.entries.map((entry) => entry.path),
    );
    // «1. Punto de un documento sin publicar.», cut for Windows.
    expect(es.entries[2]!.path).toContain("/1. Punto de un documento sin…/");
    expect(en.entries.map((entry) => entry.key)).not.toEqual(
      es.entries.map((entry) => entry.key),
    );
  });

  it("makes the drive's names fit Windows and keeps them apart", () => {
    const base = source();
    const plan = planPackage(
      {
        ...base,
        assembly: {
          ...base.assembly,
          convocationFileUrl: "/api/uploads/convocations/a.pdf",
          convocationStoredFile: "a.pdf",
          convocationFileName: "Convocatoria: 80.ª AGO.PDF",
        },
        items: [
          {
            ...base.items[0]!,
            title:
              "¿Aprobación de las resoluciones presentadas a esta Asamblea General?",
          },
          ...base.items.slice(1),
        ],
        documents: [
          document({
            format: "file",
            storedFile: "b.pdf",
            fileUrl: "/api/uploads/documents/b.pdf",
            fileName: "Informe?.pdf",
            baseVersionId: null,
            amendments: [],
          }),
          document({
            id: "doc2",
            format: "file",
            storedFile: "c.pdf",
            fileUrl: "/api/uploads/documents/c.pdf",
            fileName: "Informe*.pdf",
            baseVersionId: null,
            amendments: [],
          }),
        ],
      },
      { locale: "es", editable: false, justified: true },
      t,
    );
    expect(plan.entries.map((entry) => entry.path)).toEqual([
      "20261118 80 AGO/01. Convocatorias/Convocatoria 80.ª AGO.PDF",
      "20261118 80 AGO/01. Convocatorias/80AGO_ODD_202611.pdf",
      "20261118 80 AGO/02. Documentación/1. ¿Aprobación de las…/1. Resolución sobre becas/Informe.pdf",
      "20261118 80 AGO/02. Documentación/1. ¿Aprobación de las…/1. Resolución sobre becas/Informe (2).pdf",
    ]);
    for (const entry of plan.entries) {
      for (const part of entry.path.split("/")) {
        expect(part).not.toMatch(/[<>:"\\|?*]|[. ]$/);
        expect(part.length).toBeLessThanOrEqual(115);
      }
    }
  });

  it("keeps every other piece's key when one amendment changes", () => {
    const before = planPackage(
      source(),
      { locale: "es", editable: false, justified: true },
      t,
    );
    const after = planPackage(
      source({
        documents: [
          document({
            amendments: [
              amendment({ updatedAt: new Date("2026-11-21T09:00:00Z") }),
            ],
          }),
        ],
      }),
      { locale: "es", editable: false, justified: true },
      t,
    );
    expect(after.fingerprint).not.toBe(before.fingerprint);
    const changed = after.entries.filter(
      (entry, index) => entry.key !== before.entries[index]!.key,
    );
    expect(changed.map((entry) => entry.piece.kind)).toEqual(["amendment"]);
  });

  it("gives each document its own amendments folder when an item holds several", () => {
    const plan = planPackage(
      source({
        documents: [
          document(),
          document({
            id: "doc2",
            title: "Resolución sobre vivienda",
            reference: "RES 5",
            amendments: [amendment({ id: "am2", code: "ANEM1" })],
          }),
        ],
      }),
      { locale: "es", editable: false, justified: true },
      t,
    );
    const folders = plan.entries
      .filter((entry) => entry.piece.kind === "amendment")
      .map((entry) => entry.path.split("/").slice(-2, -1)[0]);
    // «Enmiendas 80AGO_RES_4_Resolución_sobre_becas» in Drive, cut for
    // Windows.
    expect(folders).toEqual([
      "Enmiendas 80AGO_RES_4…",
      "Enmiendas 80AGO_RES_5…",
    ]);
  });

  it("files formal and transactional amendments apart, as Drive does", () => {
    const plan = planPackage(
      source({
        documents: [
          document({
            amendments: [
              amendment(),
              amendment({
                id: "am2",
                number: 2,
                code: "UGR2",
                kind: "formal",
              }),
              amendment({
                id: "am3",
                number: 3,
                code: "T1",
                kind: "transactional",
              }),
            ],
          }),
        ],
      }),
      { locale: "es", editable: false, justified: true },
      t,
    );
    expect(
      plan.entries
        .filter((entry) => entry.piece.kind === "amendment")
        .map((entry) => entry.path.split("/").slice(-3).join("/")),
    ).toEqual([
      "1. Resolución sobre becas/Enmiendas/1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
      "Enmiendas/Forma/2. 80AGO_Enmienda_RES_4_UGR_2.pdf",
      "Enmiendas/Transaccionales/3. 80AGO_Enmienda_RES_4_T_1.pdf",
    ]);
  });

  it("depends on the language and the variant", () => {
    const es = planPackage(
      source(),
      { locale: "es", editable: false, justified: true },
      t,
    );
    const en = planPackage(
      source(),
      { locale: "en", editable: false, justified: true },
      createTranslator("en"),
    );
    const editable = planPackage(
      source(),
      { locale: "es", editable: true, justified: true },
      t,
    );
    expect(
      new Set([es.fingerprint, en.fingerprint, editable.fingerprint]).size,
    ).toBe(3);
    // The root is the assembly's folder in the shared drive, in any language.
    expect(en.root).toBe("20261118 80 AGO");
  });

  it("names the root after the host university, as the folder in Drive, only when it has one", () => {
    const options = { locale: "es", editable: false, justified: true } as const;
    const hosted = (hostAcronym: string | null) =>
      planPackage(
        source({ assembly: { ...source().assembly, hostAcronym } }),
        options,
        t,
      );
    const withHost = hosted("ULE");
    expect(withHost.root).toBe("20261118 80 AGO ULE");
    expect(
      withHost.entries.every((entry) =>
        entry.path.startsWith("20261118 80 AGO ULE/"),
      ),
    ).toBe(true);
    // Another name is another ZIP.
    expect(withHost.fingerprint).not.toBe(hosted(null).fingerprint);
    // Without a host (none named, an AGET online), no acronym.
    expect(hosted(null).root).toBe("20261118 80 AGO");
    expect(
      planPackage(
        source({
          assembly: { ...source().assembly, type: "AGET", hostAcronym: null },
        }),
        options,
        t,
      ).root,
    ).toBe("20261118 80 AGET");
    // A slash as the drive writes it, and what Windows refuses cleaned.
    expect(hosted("UPV/EHU").root).toBe("20261118 80 AGO UPV_EHU");
    expect(hosted("UA:B?").root).toBe("20261118 80 AGO UA B");
    // The download is named after it too.
    expect(
      packageDownloadName(
        withHost.root,
        source(),
        { ...FULL_PACKAGE_FILTER, amendments: { mode: "none" } },
        t,
      ),
    ).toBe("20261118 80 AGO ULE - Sin enmiendas");
  });

  it("keys a piece by the assembly name it prints, not the stored label", () => {
    const keys = (label: string) =>
      planPackage(
        source({ assembly: { ...source().assembly, label } }),
        { locale: "en", editable: false, justified: true },
        createTranslator("en"),
      ).entries.map((entry) => entry.key);
    // The label is the Spanish form; an English piece prints «80th AGO»
    // whatever it holds, so it must not split the pieces.
    expect(keys("anything else")).toEqual(keys("80.ª AGO"));
  });
});

describe("filterPackagePlan", () => {
  const GENERIC = "generic-cea";
  const two = source({
    documents: [
      document({
        amendments: [
          amendment(),
          amendment({
            id: "am2",
            number: 2,
            code: "CEA1",
            authors: ["CEA", "UCO"],
            authorIds: [GENERIC, "m-uco"],
          }),
        ],
      }),
      document({
        id: "doc2",
        agendaItemId: "item-1",
        title: "Resolución sobre vivienda",
        reference: "RES 5",
        amendments: [
          amendment({
            id: "am3",
            code: "UCO1",
            authors: ["UCO"],
            authorIds: ["m-uco"],
          }),
        ],
      }),
    ],
  });
  const whole = planPackage(
    two,
    { locale: "es", editable: false, justified: true },
    t,
  );
  const part = (filter: Partial<PackageFilter>) =>
    filterPackagePlan(whole, two, { ...FULL_PACKAGE_FILTER, ...filter });

  it("takes the whole package's entries as they are, without the convocatoria", () => {
    const { plan } = part({ documentIds: ["doc2"] });
    expect(plan.root).toBe(whole.root);
    expect(plan.entries.length).toBeGreaterThan(0);
    for (const entry of plan.entries) {
      expect(whole.entries).toContainEqual(entry);
      expect(entry.documentId).toBe("doc2");
    }
    expect(plan.includes.documents.map((d) => d.id)).toEqual(["doc2"]);
    expect(plan.includes.amendmentIds).toEqual(["am3"]);
    expect(plan.fingerprint).not.toBe(whole.fingerprint);
    // No filter is the whole package itself.
    const all = filterPackagePlan(whole, two, FULL_PACKAGE_FILTER).plan;
    expect(all.entries).toEqual(whole.entries);
    expect(all.fingerprint).toBe(whole.fingerprint);
  });

  it("takes the amendments any chosen member signs, offices as one CEA", () => {
    const cea = part({
      texts: false,
      amendments: { mode: "authors", memberIds: [GENERIC] },
    });
    expect(cea.plan.entries.map((entry) => entry.amendmentId)).toEqual(["am2"]);
    expect(cea.amendmentCount).toBe(1);
    expect(cea.documentCount).toBe(1);
    const uco = part({
      texts: false,
      amendments: { mode: "authors", memberIds: ["m-uco"] },
    });
    expect(uco.plan.entries.map((entry) => entry.amendmentId).sort()).toEqual([
      "am2",
      "am3",
    ]);
  });

  it("takes the amendments chosen by id, leaving out those not public", () => {
    const chosen = part({
      documentIds: ["doc1"],
      texts: false,
      amendments: { mode: "selected", amendmentIds: ["am1", "unpublished"] },
    });
    expect(chosen.plan.entries.map((entry) => entry.amendmentId)).toEqual([
      "am1",
    ]);
    expect(chosen.dropped).toBe(1);
  });

  it("takes the texts alone, or nothing", () => {
    const texts = part({ amendments: { mode: "none" } });
    expect(texts.plan.entries.every((entry) => !entry.amendmentId)).toBe(true);
    expect(texts.documentCount).toBe(2);
    const nothing = part({ texts: false, amendments: { mode: "none" } });
    expect(nothing.plan.entries).toEqual([]);
  });

  it("reads the same choice the same way", () => {
    const a: PackageFilter = {
      documentIds: ["doc2", "doc1", "doc2"],
      texts: true,
      amendments: { mode: "authors", memberIds: ["m-uco", "m-ugr"] },
    };
    const b: PackageFilter = {
      documentIds: ["doc1", "doc2"],
      texts: true,
      amendments: { mode: "authors", memberIds: ["m-ugr", "m-uco"] },
    };
    expect(packageFilterKey(a)).toBe(packageFilterKey(b));
    expect(packageFilterKey(a)).toMatch(/^[a-f0-9]{16}$/);
    expect(
      normalizePackageFilter({
        ...FULL_PACKAGE_FILTER,
        amendments: { mode: "authors", memberIds: [] },
      }).amendments,
    ).toEqual({ mode: "none" });
  });

  it("groups a document's automatic sub-item under its parent", () => {
    expect(
      packageDocumentGroups(two).map(({ item, documentIds }) => [
        item.numbering,
        documentIds,
      ]),
    ).toEqual([["1", ["doc1", "doc2"]]]);
  });

  it("names the download after what it takes", () => {
    const name = (filter: Partial<PackageFilter>) =>
      packageDownloadName(
        whole.root,
        two,
        { ...FULL_PACKAGE_FILTER, ...filter },
        t,
      );
    expect(name({})).toBe("20261118 80 AGO");
    expect(name({ documentIds: ["doc1"] })).toBe(
      "20261118 80 AGO - Resolución sobre becas",
    );
    expect(name({ documentIds: ["doc1", "doc2"] })).toBe(
      "20261118 80 AGO - Punto 1",
    );
    expect(
      name({
        texts: false,
        amendments: { mode: "authors", memberIds: ["m-ugr", GENERIC] },
      }),
    ).toBe("20261118 80 AGO - Enmiendas de CEA, UGR");
    expect(
      name({ amendments: { mode: "selected", amendmentIds: ["am1"] } }),
    ).toBe("20261118 80 AGO - Selección");
    expect(name({ amendments: { mode: "none" } })).toBe(
      "20261118 80 AGO - Sin enmiendas",
    );
  });
});

describe("packageStillPublic", () => {
  const shown = planPackage(
    source(),
    { locale: "es", editable: false, justified: true },
    t,
  ).includes;

  it("hands out an older package while all of it is still public", () => {
    const now = planPackage(
      source({
        documents: [
          document({ amendments: [amendment(), amendment({ id: "am9" })] }),
        ],
      }),
      { locale: "es", editable: false, justified: true },
      t,
    ).includes;
    expect(packageStillPublic(shown, now)).toBe(true);
  });

  it("never once a document or an amendment is gone or a text was replaced", () => {
    const plan = (documents: PackageDocument[]) =>
      planPackage(
        source({ documents }),
        { locale: "es", editable: false, justified: true },
        t,
      ).includes;
    expect(packageStillPublic(shown, plan([]))).toBe(false);
    expect(
      packageStillPublic(shown, plan([document({ amendments: [] })])),
    ).toBe(false);
    expect(
      packageStillPublic(shown, plan([document({ baseVersionId: "v-new" })])),
    ).toBe(false);
    expect(
      packageStillPublic(shown, {
        ...plan([document()]),
        convocationFileUrl: "/api/uploads/convocations/new.pdf",
      }),
    ).toBe(false);
  });

  it("never hands out a ZIP named another way, as an earlier release's", () => {
    expect(
      olderPackageServable(
        { layout: PACKAGE_LAYOUT_VERSION, includes: shown },
        shown,
      ),
    ).toBe(true);
    expect(olderPackageServable({ includes: shown }, shown)).toBe(false);
    expect(
      olderPackageServable(
        { layout: PACKAGE_LAYOUT_VERSION - 1, includes: shown },
        shown,
      ),
    ).toBe(false);
  });
});

// Amendments ------------------------------------------------------------------------

const heading = (id: string, level: number, text: string): Block => ({
  id,
  type: "heading",
  level,
  text,
  marks: [],
});
const paragraph = (id: string, text: string): Block => ({
  id,
  type: "paragraph",
  text,
  marks: [],
});

const regulation: Block[] = [
  paragraph("intro", "Este reglamento regula el funcionamiento interno."),
  heading("t1", 1, "Título I. Disposiciones generales"),
  heading("a1", 2, "Artículo 1. Objeto"),
  paragraph("a1p", "La asociación se rige por estos estatutos."),
  heading("a2", 2, "Artículo 2. Sede"),
  paragraph("a2p", "La sede está en Madrid."),
];

describe("amendment typology", () => {
  const replace = (text: string, from: number, to: number): AmendmentOp => ({
    op: "replace",
    blockId: "a2p",
    from,
    to,
    text,
    baseText: "La sede está en Madrid.".slice(from, to),
  });

  it("reads the template's three typologies from the operations", () => {
    expect(amendmentTypology([{ op: "delete", blockIds: ["a2p"] }])).toBe(
      "suppression",
    );
    expect(amendmentTypology([replace("", 16, 22)])).toBe("suppression");
    expect(
      amendmentTypology([
        {
          op: "insert",
          afterBlockId: "a2p",
          blocks: [paragraph("n", "Nuevo")],
        },
      ]),
    ).toBe("addition");
    expect(amendmentTypology([replace("Sevilla", 16, 22)])).toBe("both");
    expect(
      amendmentTypology([
        { op: "delete", blockIds: ["a1p"] },
        {
          op: "insert",
          afterBlockId: "a2p",
          blocks: [paragraph("n", "Nuevo")],
        },
      ]),
    ).toBe("both");
  });

  it("locates each change under its headings, each place once", () => {
    expect(
      amendmentLocations(regulation, [
        {
          op: "replace",
          blockId: "a2p",
          from: 16,
          to: 22,
          text: "Sevilla",
          baseText: "Madrid",
        },
        { op: "delete", blockIds: ["a2p"] },
        { op: "insert", afterBlockId: null, blocks: [paragraph("n", "X")] },
        {
          op: "replace",
          blockId: "intro",
          from: 0,
          to: 4,
          text: "",
          baseText: "Este",
        },
      ]),
    ).toEqual([
      {
        kind: "section",
        headings: ["Título I. Disposiciones generales", "Artículo 2. Sede"],
      },
      { kind: "start" },
      {
        kind: "passage",
        text: "Este reglamento regula el funcionamiento interno.",
      },
    ]);
  });
});

const pdfAssembly: PackagePdfAssembly = {
  label: "80.ª AGO",
  number: 80,
  type: "AGO",
  startDate: new Date("2026-11-18T09:00:00Z"),
  endDate: new Date("2026-11-22T14:00:00Z"),
  location: "Universidad de León",
  agendaFinal: false,
};

const rows = [
  {
    numbering: "1",
    title: "Ratificación de la Mesa de Moderación.",
    depth: 0,
    documents: [],
  },
  {
    numbering: "3.10",
    title: "Informe de la Vocalía de Cooperación y Sostenibilidad.",
    depth: 1,
    documents: [{ title: "Informe", reference: null }],
  },
  { numbering: "4", title: null, depth: 0, documents: [] },
];

describe("package PDFs", () => {
  it("renders the agenda on the letterhead", async () => {
    const pdf = await render(
      buildAgendaPdf({ assembly: pdfAssembly, rows }, "es", brand),
    );
    expect(pdf).toContain("/Title");
  });

  it("renders the generated convocatoria with its annex", async () => {
    const definition = buildConvocationPdf(
      {
        assembly: pdfAssembly,
        intro: null,
        rows,
        milestones: [
          {
            key: "documents_close",
            at: new Date("2026-11-10T22:59:00Z"),
            note: null,
          },
          {
            key: "convocation",
            at: new Date("2026-10-18T10:00:00Z"),
            note: "Enviada por correo",
          },
        ],
      },
      "en",
      brand,
    );
    // pdfmake writes its layout into the nodes: read them first.
    const text = JSON.stringify(definition.content);
    await render(definition);
    expect(text).toContain(
      "Notice of meeting for the 80th Ordinary General Assembly",
    );
    // The milestones in date order: the convocation first.
    expect(text.indexOf("Notice of meeting")).toBeLessThan(
      text.indexOf("Document submissions close"),
    );
  });

  it("renders an amendment on CREUP's template, without its own code in superscript", async () => {
    const ops: AmendmentOp[] = [
      {
        op: "replace",
        blockId: "a2p",
        from: 16,
        to: 22,
        text: "Sevilla",
        baseText: "Madrid",
      },
    ];
    const definition = buildAmendmentPdf(
      {
        assembly: pdfAssembly,
        document: {
          title: "Reglamento interno",
          reference: null,
          kind: "regulation",
        },
        amendment: {
          code: "UGR1",
          kind: "partial",
          status: "lapsed",
          approvalMethod: null,
          authors: ["UGR", "CEA"],
          sourceCodes: [],
          transactedInto: [],
          justification: "Primer motivo.\n\nSegundo motivo.",
        },
        typology: amendmentTypology(ops),
        locations: amendmentLocations(regulation, ops),
        fragment: previewAmendment(regulation, { id: "am1", ops }),
      },
      "es",
      brand,
    );
    const text = JSON.stringify(definition.content);
    await render(definition);
    for (const expected of [
      "Solicitud de enmienda UGR1",
      "Documento a enmendar",
      "Título I. Disposiciones generales › Artículo 2. Sede",
      "Supresión y adición",
      "UGR, CEA",
      "Decaída",
      "Sevilla",
      "Segundo motivo.",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('"sup":true');
  });
});

// Word ------------------------------------------------------------------------------

describe("buildDocumentDocx", () => {
  it("writes the text as a Word file, numbers as the PDF shows them", async () => {
    const blocks: Block[] = [
      heading("h", 1, "Artículo 1"),
      {
        id: "p",
        type: "paragraph",
        text: "Texto con enlace y negrita.",
        marks: [
          { type: "link", from: 10, to: 16, href: "https://creup.es" },
          { type: "link", from: 0, to: 5, href: "javascript:alert(1)" },
          { type: "bold", from: 19, to: 26 },
        ],
      },
      {
        id: "l1",
        type: "list_item",
        list: "ordered",
        marker: "a)",
        start: 3,
        level: 0,
        text: "Tercero",
        marks: [],
      },
      {
        id: "l2",
        type: "list_item",
        list: "ordered",
        marker: "a)",
        level: 0,
        text: "Cuarto",
        marks: [],
      },
      {
        id: "c1",
        type: "paragraph",
        text: "Cabecera",
        marks: [],
        cell: { table: "t", row: "r1", cell: "c1", header: true },
      },
      {
        id: "c2",
        type: "paragraph",
        text: "Celda",
        marks: [],
        cell: { table: "t", row: "r2", cell: "c2", fill: "beige" },
      },
    ];
    const buffer = await buildDocumentDocx(
      {
        title: "Reglamento interno",
        assemblyLabel: "80.ª AGO",
        pageCount: "{page} de {total}",
        blocks,
      },
      brand,
    );
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    const rels = await zip
      .file("word/_rels/document.xml.rels")!
      .async("string");
    expect(xml).toContain("Reglamento interno");
    // Marker and first line in, the next lines at the margin (firstLine).
    expect(xml).toContain('<w:t xml:space="preserve">c) </w:t>');
    expect(xml).toContain('<w:t xml:space="preserve">d) </w:t>');
    expect(xml).toContain('<w:ind w:firstLine="360"/>');
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain('w:fill="F5EEE6"');
    expect(rels).toContain("https://creup.es");
    expect(rels).not.toContain("javascript:");
    expect(
      Object.keys(zip.files).some((name) => name.startsWith("word/media/")),
    ).toBe(true);
  });
});
