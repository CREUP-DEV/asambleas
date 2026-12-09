import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "../labels";
import { planPackage, type PackageSource } from "./plan";
import { loadAllExportLabels } from "../../../testing/labels";

await loadAllExportLabels();

/**
 * A corrected label of `export.pdf` (or of the convocatoria's wording)
 * renders the language's pieces again (PLA-6): each piece's key carries the
 * fingerprint of the labels it prints. The fingerprint is replaced here to
 * stand for a change to the locale files.
 */

const fingerprint = vi.hoisted(() => ({ value: "labels-1" }));

vi.mock("../labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../labels")>()),
  exportLabelsFingerprint: () => fingerprint.value,
}));

function source(): PackageSource {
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
        title: "Informes",
        depth: 0,
        automaticFor: null,
        documents: [],
      },
    ],
    documents: [
      {
        id: "doc1",
        agendaItemId: "item-1",
        title: "Informe de gestión",
        reference: null,
        kind: "executive_report",
        format: "structured",
        amendable: true,
        proponent: "CEA",
        finalVote: null,
        baseVersionId: "v-base",
        consolidatedVersionId: null,
        fileUrl: null,
        storedFile: null,
        amendments: [],
      },
      {
        id: "doc2",
        agendaItemId: "item-1",
        title: "Cuentas",
        reference: null,
        kind: "accounts",
        format: "file",
        amendable: false,
        proponent: "CEA",
        finalVote: null,
        baseVersionId: null,
        consolidatedVersionId: null,
        fileUrl: "/api/uploads/documents/a.pdf",
        storedFile: "a.pdf",
        amendments: [],
      },
    ],
  };
}

const keys = () =>
  planPackage(
    source(),
    { locale: "es", editable: true, justified: true },
    createTranslator("es"),
  ).entries.map((entry) => entry.key);

describe("package piece keys and labels", () => {
  beforeEach(() => {
    fingerprint.value = "labels-1";
  });

  it("change for every rendered piece when the labels change", () => {
    const before = keys();
    fingerprint.value = "labels-2";
    const after = keys();
    expect(after).toHaveLength(before.length);
    for (const [index, key] of after.entries()) {
      if (key.startsWith("file:")) expect(key).toBe(before[index]);
      else expect(key).not.toBe(before[index]);
    }
    // The convocatoria, the agenda, the PDF and the Word file.
    expect(after.filter((key) => !key.startsWith("file:"))).toHaveLength(4);
  });

  it("stay the same while the labels do", () => {
    expect(keys()).toEqual(keys());
  });
});
