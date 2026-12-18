import { describe, expect, it } from "vitest";
import { createTranslator } from "../export/labels";
import {
  amendment,
  document,
  DRIVE,
  FakeDrive,
  source,
} from "../../testing/drive";
import {
  planPackage,
  type PackageDocument,
  type PackageSource,
} from "../export/package/plan";
import {
  DRIVE_FOLDER_MIME,
  DriveError,
  DriveRestClient,
  driveQueryString,
  type DriveFile,
} from "./client";
import { readDriveConfig } from "./config";
import {
  assemblyFolderRefusal,
  findOrMakeAssemblyFolder,
  type DriveRootStore,
} from "./root";
import { driveFolderUrl, parseDriveFolderId } from "./link";
import {
  CONVOCATION_FOLDER,
  DOCUMENTATION_FOLDER,
  DOCX_MIME,
  PDF_MIME,
  amendmentCodeWords,
  amendmentFileName,
  assemblyMonth,
  convocationFolderName,
  documentStem,
  fileWords,
  folderTitleKey,
  isConvocationFolderName,
  isDocumentationFolderName,
  itemFolderName,
  matchFolders,
  planDrive,
  referenceCode,
  type DriveFileSpec,
  type DrivePlan,
} from "./plan";
import {
  PROPERTY_ASSEMBLY,
  PROPERTY_KEY,
  PROPERTY_SLOT,
  RETIRED_FOLDER_NAME,
  RETIRED_ITEM_FOLDER_NAME,
  DriveSyncAborted,
  assertBoundFolders,
  syncDrive,
  type DriveSyncStore,
  type FolderBinding,
} from "./sync";
import { loadAllExportLabels } from "../../testing/labels";

await loadAllExportLabels();

const t = createTranslator("es");

// Configuration ------------------------------------------------------------------

describe("readDriveConfig", () => {
  const full = {
    NUXT_DRIVE_CLIENT_ID: "client",
    NUXT_DRIVE_CLIENT_SECRET: "secret",
    NUXT_DRIVE_REFRESH_TOKEN: "refresh",
    NUXT_DRIVE_SHARED_DRIVE_ID: "drive",
  };

  it("needs every value", () => {
    expect(readDriveConfig(full)).toEqual({
      clientId: "client",
      clientSecret: "secret",
      refreshToken: "refresh",
      sharedDriveId: "drive",
    });
    for (const key of Object.keys(full)) {
      expect(readDriveConfig({ ...full, [key]: " " })).toBeNull();
    }
  });

  it("is paused by the switch off, on when blank or unknown", () => {
    expect(readDriveConfig({ ...full, NUXT_DRIVE_SYNC: "FALSE" })).toBeNull();
    expect(readDriveConfig({ ...full, NUXT_DRIVE_SYNC: "0" })).toBeNull();
    expect(readDriveConfig({ ...full, NUXT_DRIVE_SYNC: "" })).not.toBeNull();
    expect(readDriveConfig({ ...full, NUXT_DRIVE_SYNC: "x" })).not.toBeNull();
  });
});

describe("parseDriveFolderId", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz_-0123";

  it("reads a folder's link in its usual forms, or the bare id", () => {
    for (const input of [
      id,
      ` ${id} `,
      `https://drive.google.com/drive/folders/${id}`,
      `https://drive.google.com/drive/u/0/folders/${id}?usp=sharing`,
      `https://drive.google.com/open?id=${id}`,
      driveFolderUrl(id),
    ]) {
      expect(parseDriveFolderId(input)).toBe(id);
    }
  });

  it("refuses anything else", () => {
    for (const input of [
      "",
      "short",
      `http://drive.google.com/drive/folders/${id}`,
      `https://evil.example/drive/folders/${id}`,
      `https://drive.google.com.evil.example/drive/folders/${id}`,
      "https://drive.google.com/drive/my-drive",
      `${id}/../x`,
    ]) {
      expect(parseDriveFolderId(input)).toBeNull();
    }
  });
});

// Names --------------------------------------------------------------------------

describe("drive names", () => {
  it("writes references, codes and titles as the drive's files do", () => {
    expect(referenceCode("RES 012/2026")).toBe("RES_12");
    expect(referenceCode("RES 001/2026")).toBe("RES_1");
    expect(referenceCode("RES 100/2026")).toBe("RES_100");
    expect(referenceCode("MI 010/2026")).toBe("MI_10");
    expect(referenceCode("RES 000/2026")).toBe("RES_0");
    expect(referenceCode("PRE 3")).toBe("PRE_3");
    expect(referenceCode(null)).toBeNull();
    expect(amendmentCodeWords("UGR1")).toBe("UGR_1");
    expect(amendmentCodeWords("T3")).toBe("T_3");
    expect(amendmentCodeWords("UGR_2")).toBe("UGR_2");
    expect(fileWords('Becas: "ayudas"/comedor?')).toBe("Becas_ayudas_comedor");
    expect(fileWords("uno dos tres", 8)).toBe("uno_dos");
  });

  it("names the item folders «N. Título.» with the item's own number", () => {
    expect(
      itemFolderName({ numbering: "3.2", title: "Informe de gestión" }, "x"),
    ).toBe("2. Informe de gestión.");
    expect(itemFolderName({ numbering: "4", title: "¿Ruegos?" }, "x")).toBe(
      "4. ¿Ruegos?",
    );
  });

  it("names documents and amendments", () => {
    expect(
      documentStem("80AGO", {
        title: "Resolución sobre becas",
        reference: "RES 12/2026",
      }),
    ).toBe("80AGO_RES_12_Resolución_sobre_becas");
    // Without the zeros the stored reference carries in front of its number.
    expect(
      documentStem("80AGO", {
        title: "Resolución sobre becas",
        reference: "RES 012/2026",
      }),
    ).toBe("80AGO_RES_12_Resolución_sobre_becas");
    expect(
      documentStem("80AGO", {
        title: "Acta",
        reference: null,
        generated: "agreements_record",
      }),
    ).toBe("80AGO_Acta_Acuerdos");
    expect(
      amendmentFileName(
        "80AGO",
        { title: "Resolución", reference: "RES 12" },
        { id: "a", number: 7, code: "UGR1" },
      ),
    ).toBe("7. 80AGO_Enmienda_RES_12_UGR_1.pdf");
    expect(
      amendmentFileName(
        "80AGO",
        { title: "Resolución", reference: "RES 007/2026" },
        { id: "a", number: 7, code: "UGR1" },
      ),
    ).toBe("7. 80AGO_Enmienda_RES_7_UGR_1.pdf");
  });

  it("dates by the month the session opens in Madrid", () => {
    expect(assemblyMonth(new Date("2026-11-30T23:30:00Z"))).toBe("202612");
  });

  it("knows the drive's two top folders", () => {
    expect(convocationFolderName("AGO")).toBe("01. Convocatorias");
    expect(convocationFolderName("AGE")).toBe("01. Convocatoria");
    expect(isConvocationFolderName("01. Convocatorias")).toBe(true);
    expect(isConvocationFolderName("1 convocatoria")).toBe(true);
    expect(isConvocationFolderName("01. Convocatorias viejas")).toBe(false);
    expect(isDocumentationFolderName("02. Documentación")).toBe(true);
    expect(isDocumentationFolderName("02 documentacion")).toBe(true);
  });

  it("finds the folders a person made, all siblings at once", () => {
    expect(folderTitleKey("3. Aprobación de Resoluciones.")).toBe(
      "aprobacion de resoluciones",
    );
    const ids = (map: Map<string, { id: string }>) =>
      Object.fromEntries([...map].map(([slot, c]) => [slot, c.id]));
    // By title first, whatever the number; by a unique number otherwise.
    expect(
      ids(
        matchFolders(
          [
            { slot: "a", name: "3. Aprobación de Resoluciones.", number: "3" },
            { slot: "b", name: "5. Informe.", number: "5" },
            { slot: "c", name: "6. Ruegos.", number: "6" },
            { slot: "d", name: "9. Nada.", number: "9" },
          ],
          [
            { id: "A", name: "3. Aprobacion de resoluciones" },
            { id: "B", name: "5. Otra cosa" },
            { id: "C", name: "6 - Elecciones" },
            { id: "D", name: "6. Elecciones (viejo)" },
          ],
        ),
      ),
    ).toEqual({ a: "A", b: "B" });
    // An item inserted before: the budget keeps its folder, renumbered, and
    // the new item does not take it by number.
    expect(
      ids(
        matchFolders(
          [
            { slot: "new", name: "4. Informe de la Presidencia.", number: "4" },
            { slot: "budget", name: "5. Presupuesto.", number: "5" },
            { slot: "questions", name: "6. Ruegos y preguntas.", number: "6" },
          ],
          [
            { id: "P", name: "4. Presupuesto" },
            { id: "R", name: "5. Ruegos y preguntas" },
          ],
        ),
      ),
    ).toEqual({ budget: "P", questions: "R" });
    // The same title twice: each with its own number, in any order.
    expect(
      ids(
        matchFolders(
          [
            { slot: "second", name: "2. Elecciones.", number: "2" },
            { slot: "first", name: "1. Elecciones.", number: "1" },
          ],
          [
            { id: "E1", name: "1. Elecciones" },
            { id: "E2", name: "2. Elecciones" },
          ],
        ),
      ),
    ).toEqual({ first: "E1", second: "E2" });
  });
});

// Plan -----------------------------------------------------------------------------

function drivePlan(input: PackageSource = source()): DrivePlan {
  return planDrive(
    input,
    planPackage(input, { locale: "es", editable: true, justified: true }, t),
    t,
  );
}

/** A final vote that approved the text. */
const APPROVED: NonNullable<PackageDocument["finalVote"]> = {
  inFavor: 30,
  against: 2,
  abstentions: 1,
  blank: 0,
  invalid: 0,
  majority: "simple",
  rejectionBase: null,
  result: "approved",
  method: "show_of_hands",
  unanimous: false,
  recordedAt: new Date("2026-11-21T12:00:00Z"),
};

/** The acta de acuerdos, in «2. Ruegos y preguntas.». */
function agreementsRecord(
  overrides: Partial<PackageDocument> = {},
): PackageDocument {
  return document({
    id: "rec",
    agendaItemId: "item-2",
    title: "Acta de acuerdos",
    reference: null,
    kind: "minutes",
    amended: false,
    generated: "agreements_record",
    amendments: [],
    ...overrides,
  });
}

/** An acta de sesión in «2. Ruegos y preguntas.», no amendment approved. */
function sessionMinutes(
  overrides: Partial<PackageDocument> = {},
): PackageDocument {
  return document({
    id: "min",
    agendaItemId: "item-2",
    title: "Acta de la 79.ª AGO",
    reference: null,
    kind: "minutes",
    amended: false,
    amendments: [],
    ...overrides,
  });
}

describe("planDrive", () => {
  it("puts the convocatoria and the agenda in «01» and a folder per item in «02»", () => {
    const plan = drivePlan();
    expect(plan.folders).toEqual([
      {
        slot: "item:item-1",
        parent: DOCUMENTATION_FOLDER,
        name: "1. Aprobación de Resoluciones.",
        number: "1",
      },
      {
        slot: "item:item-1-1",
        parent: "item:item-1",
        name: "1. Resolución sobre becas.",
        number: "1",
      },
      {
        slot: "item:item-2",
        parent: DOCUMENTATION_FOLDER,
        name: "2. Ruegos y preguntas.",
        number: "2",
      },
      { slot: "amendments:doc1", parent: "item:item-1-1", name: "Enmiendas" },
    ]);
    expect(
      plan.files.map(({ slot, folder, name, mimeType }) => ({
        slot,
        folder,
        name,
        mimeType,
      })),
    ).toEqual([
      {
        slot: "convocation",
        folder: CONVOCATION_FOLDER,
        name: "80AGO_Convocatoria_202611.pdf",
        mimeType: PDF_MIME,
      },
      {
        slot: "agenda",
        folder: CONVOCATION_FOLDER,
        name: "80AGO_ODD_202611.pdf",
        mimeType: PDF_MIME,
      },
      {
        slot: "document:doc1:base:pdf",
        folder: "item:item-1-1",
        name: "80AGO_RES_4_Resolución_sobre_becas.pdf",
        mimeType: PDF_MIME,
      },
      {
        slot: "document:doc1:base:docx",
        folder: "item:item-1-1",
        name: "80AGO_RES_4_Resolución_sobre_becas.docx",
        mimeType: DOCX_MIME,
      },
      {
        slot: "amendment:am1",
        folder: "amendments:doc1",
        name: "1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
        mimeType: PDF_MIME,
      },
    ]);
  });

  it("keeps uploaded PDFs' own names and files formal and transactional amendments apart", () => {
    const base = source();
    const plan = drivePlan({
      ...base,
      assembly: {
        ...base.assembly,
        convocationFileUrl: "/api/uploads/convocations/a.pdf",
        convocationStoredFile: "a.pdf",
        convocationFileName: "Convocatoria firmada",
      },
      documents: [
        document({
          amendments: [
            amendment(),
            amendment({ id: "am2", number: 2, code: "UGR2", kind: "formal" }),
            amendment({
              id: "am3",
              number: 3,
              code: "T1",
              kind: "transactional",
            }),
          ],
        }),
        document({
          id: "doc2",
          title: "Informe",
          reference: null,
          format: "file",
          storedFile: "b.pdf",
          fileUrl: "/api/uploads/documents/b.pdf",
          fileName: "Informe de la Tesorería.pdf",
          baseVersionId: null,
          amendments: [],
        }),
      ],
    });
    const byslot = new Map(plan.files.map((file) => [file.slot, file]));
    expect(byslot.get("convocation")?.name).toBe("Convocatoria firmada.pdf");
    expect(byslot.get("document:doc2:file")).toMatchObject({
      folder: "item:item-1-1",
      name: "Informe de la Tesorería.pdf",
    });
    expect(byslot.get("amendment:am2")?.folder).toBe("amendments:doc1:formal");
    expect(byslot.get("amendment:am3")?.folder).toBe(
      "amendments:doc1:transactional",
    );
    expect(
      plan.folders
        .filter((folder) => folder.slot.startsWith("amendments:"))
        .map((folder) => folder.name),
    ).toEqual(["Enmiendas", "Forma", "Transaccionales"]);
  });

  it("copies a published candidacy like any other document (plan-drive §6, decision 7)", () => {
    // Candidacies go to Drive (user's decision of 2026-12-04) by the same
    // rules: what the package publishes, under its item, its own PDF name.
    // The platform keeps no retention period for them, so none reaches
    // the copy either.
    const candidacy = document({
      id: "cand",
      agendaItemId: "item-2",
      title: "Candidatura a la Presidencia",
      reference: null,
      kind: "candidacy",
      format: "file",
      storedFile: "c.pdf",
      fileUrl: "/api/uploads/documents/c.pdf",
      fileName: "Candidatura a la Presidencia.pdf",
      baseVersionId: null,
      amended: false,
      amendments: [],
    });
    const plan = drivePlan(source({ documents: [document(), candidacy] }));
    expect(
      plan.files.find((file) => file.slot === "document:cand:file"),
    ).toMatchObject({
      folder: "item:item-2",
      name: "Candidatura a la Presidencia.pdf",
      mimeType: PDF_MIME,
    });
  });

  it("copies the acta de acuerdos as one file per format, never a «[CONSOLIDADO]»", () => {
    const record = (plan: DrivePlan) =>
      plan.files
        .filter((file) => file.entry.documentId === "rec")
        .map(({ slot, folder, name, key, mimeType, entry }) => ({
          slot,
          folder,
          name,
          key,
          mimeType,
          entry: entry.slot,
        }));

    // Approved: the text in force under the base text's slots.
    const approved = source({
      documents: [
        document({ consolidatedVersionId: "v-cons", finalVote: APPROVED }),
        agreementsRecord({
          consolidatedVersionId: "v-cons",
          finalVote: APPROVED,
        }),
      ],
    });
    const packagePlan = planPackage(
      approved,
      { locale: "es", editable: true, justified: true },
      t,
    );
    const keyOf = (slot: string) =>
      packagePlan.entries.find((entry) => entry.slot === slot)!.key;
    const plan = planDrive(approved, packagePlan, t);
    expect(record(plan)).toEqual([
      {
        slot: "document:rec:base:pdf",
        folder: "item:item-2",
        name: "80AGO_Acta_Acuerdos.pdf",
        key: keyOf("document:rec:consolidated:pdf"),
        mimeType: PDF_MIME,
        entry: "document:rec:consolidated:pdf",
      },
      {
        slot: "document:rec:base:docx",
        folder: "item:item-2",
        name: "80AGO_Acta_Acuerdos.docx",
        key: keyOf("document:rec:consolidated:docx"),
        mimeType: DOCX_MIME,
        entry: "document:rec:consolidated:docx",
      },
    ]);
    expect(
      plan.files.some((file) =>
        file.name.startsWith("[CONSOLIDADO] 80AGO_Acta"),
      ),
    ).toBe(false);
    // Any other approved text keeps its «[CONSOLIDADO]» beside the base one.
    expect(plan.files.map((file) => file.name)).toEqual(
      expect.arrayContaining([
        "80AGO_RES_4_Resolución_sobre_becas.pdf",
        "[CONSOLIDADO] 80AGO_RES_4_Resolución_sobre_becas.pdf",
        "[CONSOLIDADO] 80AGO_RES_4_Resolución_sobre_becas.docx",
      ]),
    );

    // Signed: the signed PDF stands for the text in force, in the same file.
    const signed = drivePlan(
      source({
        documents: [
          document(),
          agreementsRecord({
            consolidatedVersionId: "v-cons",
            finalVote: APPROVED,
            signedStoredFile: "s.pdf",
            signedFileUrl: "/api/uploads/agreements/s.pdf",
          }),
        ],
      }),
    ).files.find((file) => file.slot === "document:rec:base:pdf")!;
    expect(signed).toMatchObject({
      name: "80AGO_Acta_Acuerdos.pdf",
      key: "file:s.pdf",
    });
    expect(signed.entry.piece.kind).toBe("file");

    // Not approved yet: the base text, as any document.
    const draft = drivePlan(
      source({ documents: [document(), agreementsRecord()] }),
    );
    expect(
      record(draft).map(({ slot, name, entry }) => ({ slot, name, entry })),
    ).toEqual([
      {
        slot: "document:rec:base:pdf",
        name: "80AGO_Acta_Acuerdos.pdf",
        entry: "document:rec:base:pdf",
      },
      {
        slot: "document:rec:base:docx",
        name: "80AGO_Acta_Acuerdos.docx",
        entry: "document:rec:base:docx",
      },
    ]);
  });

  it("copies any text that admits no amendments as one file per format, decided by its flag", () => {
    const texts = (plan: DrivePlan) =>
      plan.files
        .filter((file) => file.entry.documentId === "min")
        .map(({ slot, name, entry }) => ({ slot, name, entry: entry.slot }));
    const plan = (minutes: PackageDocument) =>
      drivePlan(source({ documents: [document(), minutes] }));

    // Presented: the text as presented.
    expect(texts(plan(sessionMinutes()))).toEqual([
      {
        slot: "document:min:base:pdf",
        name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
        entry: "document:min:base:pdf",
      },
      {
        slot: "document:min:base:docx",
        name: "80AGO_Acta_de_la_79.ª_AGO.docx",
        entry: "document:min:base:docx",
      },
    ]);
    // Approved: the approved text under the same slots and names.
    const approved = { consolidatedVersionId: "v-cons", finalVote: APPROVED };
    expect(texts(plan(sessionMinutes(approved)))).toEqual([
      {
        slot: "document:min:base:pdf",
        name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
        entry: "document:min:consolidated:pdf",
      },
      {
        slot: "document:min:base:docx",
        name: "80AGO_Acta_de_la_79.ª_AGO.docx",
        entry: "document:min:consolidated:docx",
      },
    ]);
    // By an approved amendment, not the kind: the same acta one changed
    // keeps its «[CONSOLIDADO]».
    expect(
      texts(plan(sessionMinutes({ ...approved, amended: true }))).map(
        (file) => file.name,
      ),
    ).toEqual([
      "80AGO_Acta_de_la_79.ª_AGO.pdf",
      "80AGO_Acta_de_la_79.ª_AGO.docx",
      "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.pdf",
      "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.docx",
    ]);
  });

  it("names every file as the ZIP of «Descargar documentación» does", () => {
    const input = source({
      documents: [
        document({
          consolidatedVersionId: "v-cons",
          finalVote: APPROVED,
          amendments: [
            amendment(),
            amendment({ id: "am2", number: 2, code: "UGR2", kind: "formal" }),
          ],
        }),
        sessionMinutes({
          consolidatedVersionId: "v-cons",
          finalVote: APPROVED,
        }),
      ],
    });
    const packagePlan = planPackage(
      input,
      { locale: "en", editable: true, justified: true },
      createTranslator("en"),
    );
    // The ZIP in any language; the copy in Drive from the Spanish package.
    expect(
      packagePlan.entries.map((entry) => entry.path.split("/").pop()),
    ).toEqual(drivePlan(input).files.map((file) => file.name));
  });
});

// Sync -----------------------------------------------------------------------------

class MemoryStore implements DriveSyncStore {
  bindings = new Map<string, FolderBinding>();
  /** Items written to, and whether lately. */
  items = new Map<string, { slot: string; recent: boolean }>();
  async load() {
    return new Map(this.bindings);
  }
  async save(binding: FolderBinding) {
    this.bindings.set(binding.slot, binding);
  }
  async remove(slot: string) {
    this.bindings.delete(slot);
  }
  async loadItems() {
    return [...this.items].map(([fileId, item]) => ({
      fileId,
      recent: item.recent,
    }));
  }
  async touchItem(fileId: string, slot: string) {
    this.items.set(fileId, { slot, recent: true });
  }
  async forgetItems(fileIds: string[]) {
    for (const id of fileIds) this.items.delete(id);
  }
  /** Runs that recorded a write to the bound folder before their first one. */
  markedWritten = 0;
  async markWritten() {
    this.markedWritten += 1;
  }
  /** Time passes: nothing was written to lately. */
  settle() {
    for (const item of this.items.values()) item.recent = false;
  }
}

function setup() {
  const api = new FakeDrive();
  const root = api.folder("80.ª AGO", "drive-root");
  const convocation = api.folder("01. Convocatorias", root.id);
  const documentation = api.folder("02. Documentación", root.id);
  const store = new MemoryStore();
  const run = (
    plan: DrivePlan,
    options: {
      dryRun?: boolean;
      missing?: string[];
      guard?: () => Promise<void>;
      convocationFolderId?: string;
      documentationFolderId?: string;
    } = {},
  ) =>
    syncDrive({
      assemblyId: "assembly1",
      sharedDriveId: DRIVE,
      convocationFolderId: options.convocationFolderId ?? convocation.id,
      documentationFolderId: options.documentationFolderId ?? documentation.id,
      plan,
      api,
      store,
      dryRun: options.dryRun,
      guard: options.guard,
      readPiece: async (spec: DriveFileSpec) =>
        options.missing?.includes(spec.slot) ? null : Buffer.from(spec.key),
    });
  return { api, root, convocation, documentation, store, run };
}

describe("syncDrive", () => {
  it("makes the folders, uploads every file with its marks, then does nothing", async () => {
    const { api, root, run } = setup();
    const first = await run(drivePlan());
    expect(first.summary).toMatchObject({
      files: 5,
      created: 5,
      foldersCreated: 4,
      updated: 0,
      retired: 0,
    });
    expect(api.tree(root.id)).toEqual([
      "01. Convocatorias/",
      "  80AGO_Convocatoria_202611.pdf",
      "  80AGO_ODD_202611.pdf",
      "02. Documentación/",
      "  1. Aprobación de Resoluciones./",
      "    1. Resolución sobre becas./",
      "      80AGO_RES_4_Resolución_sobre_becas.docx",
      "      80AGO_RES_4_Resolución_sobre_becas.pdf",
      "      Enmiendas/",
      "        1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
      "  2. Ruegos y preguntas./",
    ]);
    const amendmentFile = [...api.files.values()].find(
      (file) => file.mimeType === PDF_MIME && file.name.includes("Enmienda"),
    )!;
    expect(amendmentFile.appProperties).toMatchObject({
      [PROPERTY_ASSEMBLY]: "assembly1",
      [PROPERTY_SLOT]: "amendment:am1",
    });
    expect(amendmentFile.appProperties[PROPERTY_KEY]).toBeTruthy();

    api.calls = [];
    const second = await run(drivePlan());
    expect(second.operations).toEqual([]);
    // Only reads: listings, and what it just wrote, read by id.
    expect(api.calls.filter((call) => !/^(list|get):/.test(call))).toEqual([]);
  });

  it("uploads a new revision of the same file when its content changes, and renames it", async () => {
    const { api, run } = setup();
    await run(drivePlan());
    const before = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
    )!;
    const changed = source({
      documents: [
        document({
          title: "Resolución sobre becas y ayudas",
          baseVersionId: "v-2",
        }),
      ],
    });
    const result = await run(drivePlan(changed));
    const after = api.files.get(before.id)!;
    expect(after.name).toBe("80AGO_RES_4_Resolución_sobre_becas_y_ayudas.pdf");
    expect(result.operations).toContainEqual({
      kind: "update",
      slot: "document:doc1:base:pdf",
      name: after.name,
    });
    expect(result.operations).toContainEqual({
      kind: "rename",
      slot: "document:doc1:base:pdf",
      name: after.name,
    });
    // Still one file for the slot.
    expect(
      [...api.files.values()].filter(
        (file) =>
          file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
      ),
    ).toHaveLength(1);
  });

  it("renames a renumbered item's folder it made", async () => {
    const { api, run } = setup();
    await run(drivePlan());
    const renumbered = source();
    renumbered.items[2] = { ...renumbered.items[2]!, numbering: "3" };
    const result = await run(drivePlan(renumbered));
    // The convocatoria and the agenda list the items: new revisions too.
    expect(result.operations).toEqual([
      {
        kind: "folder_rename",
        slot: "item:item-2",
        name: "3. Ruegos y preguntas.",
      },
      {
        kind: "update",
        slot: "convocation",
        name: "80AGO_Convocatoria_202611.pdf",
      },
      { kind: "update", slot: "agenda", name: "80AGO_ODD_202611.pdf" },
    ]);
    expect(result.summary).toMatchObject({ foldersUpdated: 1, updated: 2 });
    expect(
      [...api.files.values()].some(
        (file) => file.name === "3. Ruegos y preguntas.",
      ),
    ).toBe(true);
  });

  it("retires a file whose slot left the plan into «Retirados», and brings it back", async () => {
    const { api, run } = setup();
    const both = source({
      documents: [
        document({
          amendments: [
            amendment(),
            amendment({ id: "am2", number: 2, code: "UGR2" }),
          ],
        }),
      ],
    });
    await run(drivePlan(both));
    const withdrawn = source({
      documents: [
        document({
          amendments: [amendment({ id: "am2", number: 2, code: "UGR2" })],
        }),
      ],
    });
    const result = await run(drivePlan(withdrawn));
    expect(result.summary.retired).toBe(1);
    const file = [...api.files.values()].find(
      (f) => f.appProperties[PROPERTY_SLOT] === "amendment:am1",
    )!;
    const retired = api.files.get(file.parents[0]!)!;
    expect(retired.name).toBe(RETIRED_FOLDER_NAME);
    expect(retired.appProperties[PROPERTY_SLOT]).toMatch(/^retired:/);

    // A second run leaves it where it is.
    expect((await run(drivePlan(withdrawn))).summary.retired).toBe(0);

    // Back in the plan: moved back to its folder.
    const back = await run(drivePlan(both));
    expect(back.operations).toContainEqual({
      kind: "move",
      slot: "amendment:am1",
      name: "1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
    });
    expect(api.files.get(file.parents[0]!)!.name).toBe("Enmiendas");
  });

  it("leaves a person's file of the same name alone and never touches their files", async () => {
    const { api, convocation, run } = setup();
    const human = api.add({
      name: "80AGO_Convocatoria_202611.pdf",
      parents: [convocation.id],
    });
    const other = api.add({ name: "Notas.pdf", parents: [convocation.id] });
    const result = await run(drivePlan());
    expect(result.operations).toContainEqual({
      kind: "covered",
      slot: "convocation",
      name: "80AGO_Convocatoria_202611.pdf",
    });
    expect(result.summary.covered).toBe(1);
    expect(api.calls).not.toContain("upload:80AGO_Convocatoria_202611.pdf");
    expect(api.files.get(human.id)).toMatchObject({
      parents: [convocation.id],
      appProperties: {},
    });
    expect(api.files.get(other.id)!.parents).toEqual([convocation.id]);
  });

  it("adopts the folder a person made for an item, as it is, and finds another if it goes", async () => {
    const { api, documentation, store, run } = setup();
    const theirs = api.folder(
      "1. Aprobacion de resoluciones",
      documentation.id,
    );
    const result = await run(drivePlan());
    expect(result.operations).toContainEqual({
      kind: "folder_adopt",
      slot: "item:item-1",
      name: "1. Aprobación de Resoluciones.",
      folderName: "1. Aprobacion de resoluciones",
    });
    expect(store.bindings.get("item:item-1")).toMatchObject({
      folderId: theirs.id,
      adopted: true,
    });
    // Never renamed.
    expect(api.files.get(theirs.id)!.name).toBe(
      "1. Aprobacion de resoluciones",
    );

    // Deleted by a person: made again by the platform.
    api.files.get(theirs.id)!.trashed = true;
    const again = await run(drivePlan());
    expect(again.operations).toContainEqual({
      kind: "folder_create",
      slot: "item:item-1",
      name: "1. Aprobación de Resoluciones.",
    });
    expect(store.bindings.get("item:item-1")?.adopted).toBe(false);
  });

  it("puts back a file a person moved or renamed, and uploads one deleted", async () => {
    const { api, root, run } = setup();
    await run(drivePlan());
    const agenda = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "agenda",
    )!;
    agenda.name = "otro nombre.pdf";
    agenda.parents = [root.id];
    const docx = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:docx",
    )!;
    docx.trashed = true;
    const result = await run(drivePlan());
    expect(result.operations).toEqual(
      expect.arrayContaining([
        { kind: "move", slot: "agenda", name: "80AGO_ODD_202611.pdf" },
        {
          kind: "upload",
          slot: "document:doc1:base:docx",
          name: "80AGO_RES_4_Resolución_sobre_becas.docx",
        },
      ]),
    );
  });

  it("retires a second copy of one slot", async () => {
    const { api, convocation, run } = setup();
    await run(drivePlan());
    const original = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "agenda",
    )!;
    // Two copies alike: the one with the lower id stays.
    api.add({
      id: "zz-twin",
      name: original.name,
      parents: [convocation.id],
      appProperties: { ...original.appProperties },
    });
    const result = await run(drivePlan());
    expect(result.summary.retired).toBe(1);
    expect(api.files.get(original.id)!.parents).toEqual([convocation.id]);
  });

  it("keeps the copy in place when a second one is listed first, run after run", async () => {
    const { api, convocation, run } = setup();
    await run(drivePlan());
    const original = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "agenda",
    )!;
    // An older copy, listed first and with the lower id: the current one
    // stays all the same.
    const twin = api.add({
      id: "aa-twin",
      name: original.name,
      parents: [convocation.id],
      appProperties: { ...original.appProperties, [PROPERTY_KEY]: "old" },
    });
    api.reversed = true;
    const first = await run(drivePlan());
    expect(first.summary.retired).toBe(1);
    expect(api.files.get(original.id)!.parents).toEqual([convocation.id]);
    expect(api.files.get(twin.parents[0]!)!.name).toBe(RETIRED_FOLDER_NAME);
    for (const reversed of [false, true]) {
      api.reversed = reversed;
      api.calls = [];
      const again = await run(drivePlan());
      expect(again.operations).toEqual([]);
      expect(api.files.get(original.id)!.parents).toEqual([convocation.id]);
    }
  });

  it("counts a file renamed where it is", async () => {
    const { api, run } = setup();
    await run(drivePlan());
    const agenda = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "agenda",
    )!;
    agenda.name = "otro.pdf";
    const result = await run(drivePlan());
    expect(result.operations).toEqual([
      { kind: "rename", slot: "agenda", name: "80AGO_ODD_202611.pdf" },
    ]);
    expect(result.summary).toMatchObject({ renamed: 1, moved: 0 });
  });

  it("renames in place, by id, the files the previous release named with the reference's zeros", async () => {
    const { api, run } = setup();
    const padded = source({
      documents: [document({ reference: "RES 004/2026" })],
    });
    await run(drivePlan(padded));
    // As the previous release named them from «RES 004/2026».
    const before: Record<string, string> = {
      "document:doc1:base:pdf": "80AGO_RES_004_Resolución_sobre_becas.pdf",
      "document:doc1:base:docx": "80AGO_RES_004_Resolución_sobre_becas.docx",
      "amendment:am1": "1. 80AGO_Enmienda_RES_004_UGR_1.pdf",
    };
    const after: Record<string, string> = {
      "document:doc1:base:pdf": "80AGO_RES_4_Resolución_sobre_becas.pdf",
      "document:doc1:base:docx": "80AGO_RES_4_Resolución_sobre_becas.docx",
      "amendment:am1": "1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
    };
    const ofSlot = (slot: string) =>
      [...api.files.values()].filter(
        (file) => file.appProperties[PROPERTY_SLOT] === slot,
      );
    const ids = new Map<string, string>();
    for (const [slot, name] of Object.entries(before)) {
      const file = ofSlot(slot)[0]!;
      file.name = name;
      ids.set(slot, file.id);
    }
    api.calls = [];
    const result = await run(drivePlan(padded));
    expect(result.operations).toHaveLength(3);
    expect(result.operations).toEqual(
      expect.arrayContaining(
        Object.entries(after).map(([slot, name]) => ({
          kind: "rename",
          slot,
          name,
        })),
      ),
    );
    expect(result.summary).toMatchObject({
      renamed: 3,
      created: 0,
      updated: 0,
      retired: 0,
    });
    const writes = api.calls.filter((call) => /^(upload|update):/.test(call));
    expect(writes).toEqual([]);
    for (const [slot, id] of ids) {
      expect(api.files.get(id)!.name).toBe(after[slot]);
      expect(ofSlot(slot)).toHaveLength(1);
    }
  });

  it("turns the acta de acuerdos' approval and signature into new revisions of the same files", async () => {
    const { api, run } = setup();
    const ofSlot = (slot: string) =>
      [...api.files.values()].filter(
        (file) => !file.trashed && file.appProperties[PROPERTY_SLOT] === slot,
      );
    const recordOperations = (operations: { slot: string }[]) =>
      operations.filter((operation) =>
        operation.slot.startsWith("document:rec:"),
      );
    const consolidatedCopies = () =>
      [...api.files.values()].filter(
        (file) =>
          !file.trashed && file.name.startsWith("[CONSOLIDADO] 80AGO_Acta"),
      );

    // Not approved yet: the base text.
    await run(
      drivePlan(source({ documents: [document(), agreementsRecord()] })),
    );
    const pdf = ofSlot("document:rec:base:pdf")[0]!.id;
    const docx = ofSlot("document:rec:base:docx")[0]!.id;

    // Approved: new revisions of the same two files.
    const approved = await run(
      drivePlan(
        source({
          documents: [
            document(),
            agreementsRecord({
              consolidatedVersionId: "v-cons",
              finalVote: APPROVED,
            }),
          ],
        }),
      ),
    );
    expect(recordOperations(approved.operations)).toEqual([
      {
        kind: "update",
        slot: "document:rec:base:pdf",
        name: "80AGO_Acta_Acuerdos.pdf",
      },
      {
        kind: "update",
        slot: "document:rec:base:docx",
        name: "80AGO_Acta_Acuerdos.docx",
      },
    ]);
    expect(ofSlot("document:rec:base:pdf").map((file) => file.id)).toEqual([
      pdf,
    ]);
    expect(ofSlot("document:rec:base:docx").map((file) => file.id)).toEqual([
      docx,
    ]);
    expect(consolidatedCopies()).toEqual([]);

    // Signed: the PDF only, on the same file.
    const signedSource = source({
      documents: [
        document(),
        agreementsRecord({
          consolidatedVersionId: "v-cons",
          finalVote: APPROVED,
          signedStoredFile: "s.pdf",
          signedFileUrl: "/api/uploads/agreements/s.pdf",
        }),
      ],
    });
    const signed = await run(drivePlan(signedSource));
    expect(recordOperations(signed.operations)).toEqual([
      {
        kind: "update",
        slot: "document:rec:base:pdf",
        name: "80AGO_Acta_Acuerdos.pdf",
      },
    ]);
    expect(api.contents.get(pdf)).toBe("file:s.pdf");
    expect(ofSlot("document:rec:base:pdf").map((file) => file.id)).toEqual([
      pdf,
    ]);

    // A «[CONSOLIDADO]» an earlier release copied goes to «Retirados».
    const itemFolder = [...api.files.values()].find(
      (file) =>
        file.mimeType === DRIVE_FOLDER_MIME &&
        file.name === "2. Ruegos y preguntas.",
    )!;
    const old = api.add({
      name: "[CONSOLIDADO] 80AGO_Acta_Acuerdos.pdf",
      parents: [itemFolder.id],
      appProperties: {
        [PROPERTY_ASSEMBLY]: "assembly1",
        [PROPERTY_SLOT]: "document:rec:consolidated:pdf",
        [PROPERTY_KEY]: "x",
      },
    });
    const retired = await run(drivePlan(signedSource));
    // Besides making the item's «Retirados».
    expect(retired.summary.retired).toBe(1);
    expect(recordOperations(retired.operations)).toEqual([
      {
        kind: "retire",
        slot: "document:rec:consolidated:pdf",
        name: "[CONSOLIDADO] 80AGO_Acta_Acuerdos.pdf",
      },
    ]);
    const moved = api.files.get(old.id)!;
    expect(moved.trashed).toBe(false);
    expect(api.files.get(moved.parents[0]!)!.name).toBe(RETIRED_FOLDER_NAME);
  });

  it("turns a text that admits no amendments into one file per format, retiring the «[CONSOLIDADO]» copied before", async () => {
    const { api, run } = setup();
    const ofSlot = (slot: string) =>
      [...api.files.values()].filter(
        (file) => !file.trashed && file.appProperties[PROPERTY_SLOT] === slot,
      );
    const minutesOperations = (operations: { slot: string }[]) =>
      operations.filter((operation) =>
        operation.slot.startsWith("document:min:"),
      );
    const approved = (overrides: Partial<PackageDocument> = {}) =>
      drivePlan(
        source({
          documents: [
            document(),
            sessionMinutes({
              consolidatedVersionId: "v-cons",
              finalVote: APPROVED,
              ...overrides,
            }),
          ],
        }),
      );

    // As an earlier release copied it, a «[CONSOLIDADO]» beside the text
    // as presented.
    await run(approved({ amended: true }));
    const pdf = ofSlot("document:min:base:pdf")[0]!.id;
    const docx = ofSlot("document:min:base:docx")[0]!.id;
    const consolidated = ofSlot("document:min:consolidated:pdf")[0]!;
    expect(consolidated.name).toBe(
      "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.pdf",
    );

    // One file per format: the approved text as new revisions of the same
    // files, the «[CONSOLIDADO]» to «Retirados».
    const single = await run(approved());
    const operations = minutesOperations(single.operations);
    expect(operations).toHaveLength(4);
    expect(operations).toEqual(
      expect.arrayContaining([
        {
          kind: "update",
          slot: "document:min:base:pdf",
          name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
        },
        {
          kind: "update",
          slot: "document:min:base:docx",
          name: "80AGO_Acta_de_la_79.ª_AGO.docx",
        },
        {
          kind: "retire",
          slot: "document:min:consolidated:pdf",
          name: "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.pdf",
        },
        {
          kind: "retire",
          slot: "document:min:consolidated:docx",
          name: "[CONSOLIDADO] 80AGO_Acta_de_la_79.ª_AGO.docx",
        },
      ]),
    );
    expect(ofSlot("document:min:base:pdf").map((file) => file.id)).toEqual([
      pdf,
    ]);
    expect(ofSlot("document:min:base:docx").map((file) => file.id)).toEqual([
      docx,
    ]);
    const retired = api.files.get(consolidated.id)!;
    expect(retired.trashed).toBe(false);
    expect(api.files.get(retired.parents[0]!)!.name).toBe(RETIRED_FOLDER_NAME);

    // Signed: the signed PDF, on the same file.
    const signed = await run(
      approved({
        signedStoredFile: "s.pdf",
        signedFileUrl: "/api/uploads/signed/s.pdf",
      }),
    );
    expect(minutesOperations(signed.operations)).toEqual([
      {
        kind: "update",
        slot: "document:min:base:pdf",
        name: "80AGO_Acta_de_la_79.ª_AGO.pdf",
      },
    ]);
    expect(api.contents.get(pdf)).toBe("file:s.pdf");
  });

  it("retires a folder it made that no item uses, under a name with no title, and brings it back", async () => {
    const { api, documentation, store, run } = setup();
    await run(drivePlan());
    const folder = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "item:item-2",
    )!;
    const without = source();
    without.items = without.items.filter((item) => item.id !== "item-2");
    const result = await run(drivePlan(without));
    expect(result.operations).toContainEqual({
      kind: "folder_retire",
      slot: "item:item-2",
      name: RETIRED_ITEM_FOLDER_NAME,
    });
    expect(result.summary.foldersRetired).toBe(1);
    expect(api.files.get(folder.id)!.name).toBe(RETIRED_ITEM_FOLDER_NAME);
    const retired = api.files.get(api.files.get(folder.id)!.parents[0]!)!;
    expect(retired).toMatchObject({
      name: RETIRED_FOLDER_NAME,
      parents: [documentation.id],
    });
    expect(store.bindings.has("item:item-2")).toBe(false);
    expect((await run(drivePlan(without))).summary.foldersRetired).toBe(0);

    const back = await run(drivePlan());
    expect(back.operations).toEqual(
      expect.arrayContaining([
        {
          kind: "folder_rename",
          slot: "item:item-2",
          name: "2. Ruegos y preguntas.",
        },
        {
          kind: "folder_move",
          slot: "item:item-2",
          name: "2. Ruegos y preguntas.",
        },
      ]),
    );
    expect(api.files.get(folder.id)!.parents).toEqual([documentation.id]);
  });

  it("lets an item made again find the person's folder another had taken", async () => {
    const { api, documentation, store, run } = setup();
    const theirs = api.folder("2. Ruegos y preguntas", documentation.id);
    await run(drivePlan());
    expect(store.bindings.get("item:item-2")?.folderId).toBe(theirs.id);
    const remade = source();
    remade.items[2] = { ...remade.items[2]!, id: "item-2b" };
    const result = await run(drivePlan(remade));
    expect(result.operations).toContainEqual({
      kind: "folder_adopt",
      slot: "item:item-2b",
      name: "2. Ruegos y preguntas.",
      folderName: "2. Ruegos y preguntas",
    });
    expect(store.bindings.has("item:item-2")).toBe(false);
  });

  it("bound to another folder, leaves the old one's folders where they are", async () => {
    const { api, store, run } = setup();
    await run(drivePlan());
    const oldItem = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "item:item-1",
    )!;
    const oldParents = [...oldItem.parents];
    // Rebound: the bindings are forgotten (bindAssemblyDrive).
    store.bindings.clear();
    const root = api.folder("80.ª AGO (buena)", "drive-root");
    const convocation = api.folder("01. Convocatorias", root.id);
    const documentation = api.folder("02. Documentación", root.id);
    const theirs = api.folder(
      "1. Aprobación de Resoluciones",
      documentation.id,
    );
    const result = await run(drivePlan(), {
      convocationFolderId: convocation.id,
      documentationFolderId: documentation.id,
    });
    expect(result.operations).toContainEqual({
      kind: "folder_adopt",
      slot: "item:item-1",
      name: "1. Aprobación de Resoluciones.",
      folderName: "1. Aprobación de Resoluciones",
    });
    expect(api.files.get(oldItem.id)!.parents).toEqual(oldParents);
    expect(
      result.operations.filter((op) => op.kind.startsWith("folder_retire")),
    ).toEqual([]);
    // The files the slots still need are moved in, not uploaded twice.
    expect(result.summary.created).toBe(0);
    expect(api.tree(theirs.id)).toContain(
      "  80AGO_RES_4_Resolución_sobre_becas.pdf",
    );
  });

  it("lets a person's file of the same name stand for a slot the platform has a copy of elsewhere", async () => {
    const { api, store, run } = setup();
    await run(drivePlan());
    const oldPdf = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
    )!;
    const oldParents = [...oldPdf.parents];
    store.bindings.clear();
    const root = api.folder("80.ª AGO (buena)", "drive-root");
    const convocation = api.folder("01. Convocatorias", root.id);
    const documentation = api.folder("02. Documentación", root.id);
    const item = api.folder("1. Aprobación de Resoluciones", documentation.id);
    const sub = api.folder("1. Resolución sobre becas", item.id);
    const theirs = api.add({
      name: "80AGO_RES_4_Resolución_sobre_becas.pdf",
      parents: [sub.id],
    });
    const result = await run(drivePlan(), {
      convocationFolderId: convocation.id,
      documentationFolderId: documentation.id,
    });
    expect(result.operations).toContainEqual({
      kind: "covered",
      slot: "document:doc1:base:pdf",
      name: "80AGO_RES_4_Resolución_sobre_becas.pdf",
    });
    expect(
      result.operations.filter((op) => op.slot === "document:doc1:base:pdf"),
    ).toHaveLength(1);
    expect(api.files.get(oldPdf.id)!.parents).toEqual(oldParents);
    expect(api.files.get(theirs.id)!.parents).toEqual([sub.id]);
  });

  it("retires what it put in a person's folder once its item leaves, and leaves the folder", async () => {
    const { api, documentation, run } = setup();
    const theirs = api.folder("2. Ruegos y preguntas", documentation.id);
    const extra = source();
    extra.items[2] = { ...extra.items[2]!, automaticFor: "doc2" };
    extra.documents = [
      document(),
      document({
        id: "doc2",
        agendaItemId: "item-2",
        title: "Moción",
        reference: "MOC 1",
        amendments: [amendment({ id: "am9", number: 9, code: "UCO1" })],
      }),
    ];
    await run(drivePlan(extra));
    const inside = () =>
      [...api.files.values()].filter((file) =>
        file.parents.includes(theirs.id),
      );
    expect(
      inside()
        .map((file) => file.name)
        .sort(),
    ).toEqual([
      "80AGO_MOC_1_Moción.docx",
      "80AGO_MOC_1_Moción.pdf",
      "Enmiendas",
    ]);
    // The item leaves the agenda with its document.
    const result = await run(drivePlan());
    expect(result.summary).toMatchObject({ retired: 2, foldersRetired: 1 });
    expect(inside().map((file) => file.name)).toEqual([RETIRED_FOLDER_NAME]);
    expect(api.files.get(theirs.id)).toMatchObject({
      name: "2. Ruegos y preguntas",
      parents: [documentation.id],
    });
    expect((await run(drivePlan())).operations).toEqual([]);
  });

  it("retires the whole copy with an empty plan (back in draft), and brings the same files back", async () => {
    const { api, root, convocation, documentation, store, run } = setup();
    const theirs = api.folder(
      "1. Aprobacion de resoluciones",
      documentation.id,
    );
    await run(drivePlan());
    const ours = () =>
      new Map(
        [...api.files.values()]
          .filter((file) => file.appProperties[PROPERTY_SLOT])
          .filter(
            (file) =>
              !file.appProperties[PROPERTY_SLOT]!.startsWith("retired:"),
          )
          .map((file) => [file.id, file.appProperties[PROPERTY_SLOT]!]),
      );
    const before = ours();
    const placed = api.tree(root.id);

    const retired = await run({ folders: [], files: [] });
    // The only folders made are the three «Retirados».
    expect(retired.summary).toMatchObject({
      created: 0,
      foldersCreated: 3,
      retired: 2,
      foldersRetired: 2,
    });
    expect(api.tree(root.id)).toEqual([
      "01. Convocatorias/",
      `  ${RETIRED_FOLDER_NAME}/`,
      "    80AGO_Convocatoria_202611.pdf",
      "    80AGO_ODD_202611.pdf",
      "02. Documentación/",
      // A person's folder stays where it is, with what the platform put in
      // it in a «Retirados» of its own.
      "  1. Aprobacion de resoluciones/",
      `    ${RETIRED_FOLDER_NAME}/`,
      `      ${RETIRED_ITEM_FOLDER_NAME}/`,
      "        80AGO_RES_4_Resolución_sobre_becas.docx",
      "        80AGO_RES_4_Resolución_sobre_becas.pdf",
      "        Enmiendas/",
      "          1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
      `  ${RETIRED_FOLDER_NAME}/`,
      `    ${RETIRED_ITEM_FOLDER_NAME}/`,
    ]);
    // «01» and «02» are the bind's: never moved.
    expect(api.files.get(convocation.id)!.parents).toEqual([root.id]);
    expect(api.files.get(documentation.id)!.parents).toEqual([root.id]);
    expect(api.files.get(theirs.id)!.parents).toEqual([documentation.id]);
    expect(store.bindings.size).toBe(0);
    expect((await run({ folders: [], files: [] })).operations).toEqual([]);

    // Convened again: the same files and folders, back in place.
    api.calls = [];
    const back = await run(drivePlan());
    expect(back.summary).toMatchObject({ created: 0, foldersCreated: 0 });
    expect(api.calls.filter((call) => /^(upload|mkdir):/.test(call))).toEqual(
      [],
    );
    expect(ours()).toEqual(before);
    expect(
      api
        .tree(root.id)
        .filter((line) => !line.trim().startsWith(RETIRED_FOLDER_NAME)),
    ).toEqual(placed);
  });

  it("retires the whole copy with an empty plan after its folders' bindings were lost (the same folder bound again)", async () => {
    const { api, root, documentation, store, run } = setup();
    const theirs = api.folder(
      "1. Aprobacion de resoluciones",
      documentation.id,
    );
    // A sub-item's folder a person made inside it, adopted too.
    api.folder("1.1. Resolución sobre becas", theirs.id);
    await run(drivePlan());
    expect(
      [...store.bindings.values()].filter((binding) => binding.adopted),
    ).toHaveLength(2);
    // «Dejar de copiar» deletes drive_folders; the folder is bound again.
    store.bindings.clear();
    api.calls = [];

    const retired = await run({ folders: [], files: [] });
    expect(retired.summary).toMatchObject({ created: 0, retired: 4 });
    // Every file the platform made is in a «Retirados», the person's
    // folders where they were.
    expect(api.tree(root.id)).toEqual([
      "01. Convocatorias/",
      `  ${RETIRED_FOLDER_NAME}/`,
      "    80AGO_Convocatoria_202611.pdf",
      "    80AGO_ODD_202611.pdf",
      "02. Documentación/",
      "  1. Aprobacion de resoluciones/",
      "    1.1. Resolución sobre becas/",
      `      ${RETIRED_FOLDER_NAME}/`,
      "        80AGO_RES_4_Resolución_sobre_becas.docx",
      "        80AGO_RES_4_Resolución_sobre_becas.pdf",
      `        ${RETIRED_ITEM_FOLDER_NAME}/`,
      "          1. 80AGO_Enmienda_RES_4_UGR_1.pdf",
      `  ${RETIRED_FOLDER_NAME}/`,
      `    ${RETIRED_ITEM_FOLDER_NAME}/`,
    ]);
    const loose = [...api.files.values()].filter(
      (file) =>
        file.appProperties[PROPERTY_SLOT] &&
        file.mimeType !== DRIVE_FOLDER_MIME &&
        !file.parents.some(
          (parent) =>
            api.files.get(parent)?.name === RETIRED_FOLDER_NAME ||
            api.files.get(parent)?.name === RETIRED_ITEM_FOLDER_NAME ||
            api.files.get(parent)?.name === "Enmiendas",
        ),
    );
    expect(loose.map((file) => file.name)).toEqual([]);
    // The person's folders, unknown to the database now, were read by id.
    expect(api.calls).toContain(`get:${theirs.id}`);
    expect((await run({ folders: [], files: [] })).operations).toEqual([]);
  });

  it("records the folder written to once per run, before its first write, and never in a dry run", async () => {
    const { store, run } = setup();
    await run(drivePlan(), { dryRun: true });
    expect(store.markedWritten).toBe(0);
    await run(drivePlan());
    expect(store.markedWritten).toBe(1);
    // Nothing to write: nothing recorded.
    await run(drivePlan());
    expect(store.markedWritten).toBe(1);
    // A retraction moves files: it writes to the folder too.
    await run({ folders: [], files: [] });
    expect(store.markedWritten).toBe(2);
  });

  it("writes nothing when the folder written to cannot be recorded", async () => {
    const { api, store, run } = setup();
    store.markWritten = async () => {
      throw new DriveSyncAborted();
    };
    await expect(run(drivePlan())).rejects.toBeInstanceOf(DriveSyncAborted);
    expect(
      api.calls.filter((call) => /^(upload|mkdir|meta|update):/.test(call)),
    ).toEqual([]);
  });

  it("shows in a dry run the files it would move into a folder still to make", async () => {
    const { api, run } = setup();
    await run(drivePlan());
    const before = api.files.size;
    const moved = source();
    moved.items.push({
      id: "item-3",
      parentId: null,
      numbering: "3",
      title: "Otro punto",
      depth: 0,
      automaticFor: null,
      documents: [],
    });
    moved.documents = [document({ agendaItemId: "item-3" })];
    const preview = await run(drivePlan(moved), { dryRun: true });
    expect(preview.operations).toContainEqual({
      kind: "move",
      slot: "document:doc1:base:pdf",
      name: "80AGO_RES_4_Resolución_sobre_becas.pdf",
    });
    // Nothing written: only reads.
    expect(api.files.size).toBe(before);
  });

  it("keeps every mark within Drive's limit with real-length ids", async () => {
    const { api, run } = setup();
    const id = (n: number) => `c${String(n).padStart(24, "0")}`;
    const long = source({
      documents: [
        document({
          id: id(1),
          agendaItemId: "item-1-1",
          consolidatedVersionId: "v-cons",
          finalVote: {
            inFavor: 30,
            against: 2,
            abstentions: 1,
            blank: 0,
            invalid: 0,
            majority: "simple",
            result: "approved",
            method: "show_of_hands",
            unanimous: false,
            rejectionBase: null,
            recordedAt: new Date("2026-11-21T12:00:00Z"),
          },
          amendments: [
            amendment({ id: id(2), kind: "transactional", code: "T1" }),
          ],
        }),
      ],
    });
    long.assembly = { ...long.assembly, id: id(3) };
    const result = await syncDrive({
      assemblyId: id(3),
      sharedDriveId: DRIVE,
      convocationFolderId: [...api.files.values()][1]!.id,
      documentationFolderId: [...api.files.values()][2]!.id,
      plan: drivePlan(long),
      api,
      store: new MemoryStore(),
      readPiece: async () => Buffer.from("x"),
    });
    expect(result.summary.created).toBeGreaterThan(0);
    // A withdrawn amendment needs a «Retirados» marked with a folder's id.
    await run(drivePlan());
    expect(
      (
        await run(
          drivePlan(
            source({
              documents: [
                document({
                  amendments: [
                    amendment(),
                    amendment({ id: "am2", number: 2, code: "UGR2" }),
                  ],
                }),
              ],
            }),
          ),
        )
      ).summary.created,
    ).toBe(1);
    expect((await run(drivePlan())).summary.retired).toBe(1);
  });

  it("retires the copy left in a folder in use when a person's file covers the slot elsewhere", async () => {
    const { api, documentation, run } = setup();
    await run(drivePlan());
    const pdf = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
    )!;
    const theirs = api.folder("3. Otro punto", documentation.id);
    api.add({ name: pdf.name, parents: [theirs.id] });
    const moved = source();
    moved.items.push({
      id: "item-3",
      parentId: null,
      numbering: "3",
      title: "Otro punto",
      depth: 0,
      automaticFor: null,
      documents: [],
    });
    moved.documents = [document({ agendaItemId: "item-3" })];
    const result = await run(drivePlan(moved));
    expect(result.operations).toEqual(
      expect.arrayContaining([
        { kind: "covered", slot: "document:doc1:base:pdf", name: pdf.name },
        { kind: "retire", slot: "document:doc1:base:pdf", name: pdf.name },
      ]),
    );
    expect(api.files.get(pdf.parents[0]!)!.name).toBe(RETIRED_FOLDER_NAME);
    // Afterwards only the person's file is read as covering it: no writes.
    expect(
      (await run(drivePlan(moved))).operations.map((op) => op.kind),
    ).toEqual(["covered"]);
  });

  it("writes nothing twice when Drive's search has not caught up with the sync before", async () => {
    const { api, run } = setup();
    // Search never shows what the first sync made.
    api.freezeSearch();
    const first = await run(drivePlan());
    expect(first.summary.created).toBeGreaterThan(0);
    expect(first.summary.foldersCreated).toBeGreaterThan(0);
    const writes = () =>
      api.calls.filter((call) => /^(upload|mkdir|update|meta):/.test(call));
    const before = writes().length;
    const second = await run(drivePlan());
    expect(second.operations).toEqual([]);
    expect(writes()).toHaveLength(before);
  });

  it("goes by where it put a file, not where a lagging search still shows it", async () => {
    const { api, store, run } = setup();
    await run(drivePlan());
    store.settle();
    api.freezeSearch();
    const moved = source();
    moved.items.push({
      id: "item-3",
      parentId: null,
      numbering: "3",
      title: "Otro punto",
      depth: 0,
      automaticFor: null,
      documents: [],
    });
    moved.documents = [document({ agendaItemId: "item-3" })];
    const result = await run(drivePlan(moved));
    expect(result.operations).toContainEqual({
      kind: "move",
      slot: "document:doc1:base:pdf",
      name: "80AGO_RES_4_Resolución_sobre_becas.pdf",
    });
    expect((await run(drivePlan(moved))).operations).toEqual([]);
  });

  it("uploads again a file trashed since it wrote it, and forgets it", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    await run(drivePlan());
    const pdf = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
    )!;
    expect(store.items.has(pdf.id)).toBe(true);
    api.files.get(pdf.id)!.trashed = true;
    const result = await run(drivePlan());
    expect(result.operations).toEqual([
      { kind: "upload", slot: "document:doc1:base:pdf", name: pdf.name },
    ]);
    expect(store.items.has(pdf.id)).toBe(false);
  });

  it("keeps what it wrote only until search shows it, and a dry run keeps nothing", async () => {
    const { api, store, run } = setup();
    await run(drivePlan(), { dryRun: true });
    expect(store.items.size).toBe(0);
    await run(drivePlan());
    expect(store.items.size).toBeGreaterThan(0);
    // Written lately: read by id even though search shows it.
    const reads = () => api.calls.filter((call) => call.startsWith("get:"));
    await run(drivePlan());
    expect(reads().length).toBe(store.items.size);
    store.settle();
    await run(drivePlan());
    expect(store.items.size).toBe(0);
  });

  it("retires a file once, and makes one «Retirados», while search lags", async () => {
    const { api, documentation, store, run } = setup();
    const two = () =>
      source({
        documents: [
          document({
            amendments: [
              amendment(),
              amendment({ id: "am2", number: 2, code: "UGR2" }),
            ],
          }),
        ],
      });
    await run(drivePlan(two()));
    store.settle();
    api.freezeSearch();
    const withdrawn = await run(drivePlan());
    expect(withdrawn.summary.retired).toBe(1);
    expect((await run(drivePlan())).operations).toEqual([]);
    const retired = [...api.files.values()].filter(
      (file) => file.name === RETIRED_FOLDER_NAME,
    );
    expect(retired).toHaveLength(1);
    expect(api.tree(documentation.id).join("\n")).toContain(
      RETIRED_FOLDER_NAME,
    );
  });

  it("retires a folder once while search lags", async () => {
    const { api, store, run } = setup();
    const extra = source();
    extra.documents = [
      document(),
      document({
        id: "doc2",
        agendaItemId: "item-2",
        title: "Moción",
        reference: "MOC 1",
      }),
    ];
    await run(drivePlan(extra));
    store.settle();
    api.freezeSearch();
    const dropped = source();
    dropped.items = dropped.items.filter((item) => item.id !== "item-2");
    const first = await run(drivePlan(dropped));
    expect(first.summary.foldersRetired).toBeGreaterThan(0);
    expect((await run(drivePlan(dropped))).operations).toEqual([]);
  });

  it("reads by id what it wrote even after a while, as long as search has not shown it", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    await run(drivePlan());
    // A first sync of 16 minutes: its first writes are no longer recent.
    store.settle();
    expect((await run(drivePlan())).operations).toEqual([]);
  });

  it("writes a new revision once while search shows the old content", async () => {
    const { api, store, run } = setup();
    await run(drivePlan());
    store.settle();
    api.freezeSearch();
    const changed = source({
      documents: [document({ baseVersionId: "v-2" })],
    });
    const plan = drivePlan(changed);
    const first = await run(plan);
    expect(first.summary.updated).toBeGreaterThan(0);
    expect((await run(plan)).operations).toEqual([]);
  });

  it("forgets nothing in a dry run", async () => {
    const { store, run } = setup();
    await run(drivePlan());
    const before = new Map(store.items);
    store.settle();
    await run(drivePlan(), { dryRun: true });
    expect([...store.items.keys()]).toEqual([...before.keys()]);
  });

  it("forgets a file someone moved to another shared drive, and uploads it again", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    await run(drivePlan());
    const pdf = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === "document:doc1:base:pdf",
    )!;
    const elsewhere = api.files.get(pdf.id)!;
    elsewhere.driveId = "other-drive";
    elsewhere.parents = ["other-folder"];
    const result = await run(drivePlan());
    expect(result.operations).toEqual([
      { kind: "upload", slot: "document:doc1:base:pdf", name: pdf.name },
    ]);
    expect(store.items.has(pdf.id)).toBe(false);
    expect(api.files.get(pdf.id)!.parents).toEqual(["other-folder"]);
  });

  it("waits for search when a folder was made without an answer, instead of making it twice", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    api.loseNextFolderAnswer = true;
    await expect(run(drivePlan())).rejects.toThrow(DriveError);
    const folders = () =>
      [...api.files.values()].filter(
        (file) => file.mimeType === DRIVE_FOLDER_MIME,
      ).length;
    const made = folders();
    // The job's next try, while search still lags: nothing made twice.
    const second = await run(drivePlan());
    expect(second.deferred.length).toBeGreaterThan(0);
    expect(folders()).toBeGreaterThanOrEqual(made);
    const names = [...api.files.values()]
      .filter((file) => file.mimeType === DRIVE_FOLDER_MIME)
      .map((file) => `${file.parents[0]}/${file.name}`);
    expect(new Set(names).size).toBe(names.length);
    // Later, search shows it: the copy completes, still without duplicates.
    api.thawSearch();
    store.settle();
    const third = await run(drivePlan());
    expect(third.deferred).toEqual([]);
    const after = [...api.files.values()].map(
      (file) => `${file.parents[0]}/${file.name}`,
    );
    expect(new Set(after).size).toBe(after.length);
    expect((await run(drivePlan())).operations).toEqual([]);
  });

  it("waits for search when a file was uploaded without an answer, instead of uploading it twice", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    api.loseNextUploadAnswer = true;
    await expect(run(drivePlan())).rejects.toThrow(DriveError);
    const second = await run(drivePlan());
    expect(second.deferred).toHaveLength(1);
    const files = () =>
      [...api.files.values()].map((file) => `${file.parents[0]}/${file.name}`);
    expect(new Set(files()).size).toBe(files().length);
    api.thawSearch();
    store.settle();
    const third = await run(drivePlan());
    expect(third.deferred).toEqual([]);
    expect(new Set(files()).size).toBe(files().length);
    expect(
      [...store.items.keys()].some((key) => key.startsWith("intent:file:")),
    ).toBe(false);
  });

  it("retires nothing a folder still waiting for search will hold", async () => {
    const { api, run } = setup();
    await run(drivePlan());
    api.freezeSearch();
    const moved = source();
    moved.items = [
      ...moved.items.map((item) =>
        item.id === "item-1-1"
          ? { ...item, automaticFor: null, documents: [] }
          : item,
      ),
      {
        id: "item-3",
        parentId: null,
        numbering: "3",
        title: "Resolución sobre becas",
        depth: 0,
        automaticFor: "doc1",
        documents: [{ title: "Resolución sobre becas", reference: "RES 4" }],
      },
    ];
    moved.documents = [document({ agendaItemId: "item-3" })];
    api.loseNextFolderAnswer = true;
    await expect(run(drivePlan(moved))).rejects.toThrow(DriveError);
    const waiting = await run(drivePlan(moved));
    expect(waiting.deferred).toContain("item:item-3");
    expect(
      waiting.operations.filter(
        (op) => op.kind === "retire" || op.kind === "folder_retire",
      ),
    ).toEqual([]);
  });

  it("keeps a waiting intent while another folder holds a copy of its slot", async () => {
    const { api, store, run } = setup();
    await run(drivePlan());
    store.bindings.clear();
    const root = api.folder("80.ª AGO (buena)", "drive-root");
    const convocation = api.folder("01. Convocatorias", root.id);
    const documentation = api.folder("02. Documentación", root.id);
    const options = {
      convocationFolderId: convocation.id,
      documentationFolderId: documentation.id,
    };
    api.freezeSearch();
    api.loseNextFolderAnswer = true;
    await expect(run(drivePlan(), options)).rejects.toThrow(DriveError);
    const second = await run(drivePlan(), options);
    expect(second.deferred.length).toBeGreaterThan(0);
    expect(
      [...store.items.keys()].some((key) => key.startsWith("intent:folder:")),
    ).toBe(true);
    const third = await run(drivePlan(), options);
    expect(third.deferred.length).toBeGreaterThan(0);
    const names = [...api.files.values()]
      .filter((file) => file.mimeType === DRIVE_FOLDER_MIME)
      .map((file) => `${file.parents[0]}/${file.name}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it("forgets the intent of a folder Drive refused, and makes it on the next try", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    api.refuseNextFolder = true;
    await expect(run(drivePlan())).rejects.toThrow(DriveError);
    expect(
      [...store.items.keys()].some((key) => key.startsWith("intent:")),
    ).toBe(false);
    const next = await run(drivePlan());
    expect(next.deferred).toEqual([]);
    expect(next.summary.foldersCreated).toBeGreaterThan(0);
  });

  it("forgets the intent of an upload Drive refused, and uploads it on the next try", async () => {
    const { api, store, run } = setup();
    api.freezeSearch();
    api.refuseNextUpload = true;
    await expect(run(drivePlan())).rejects.toThrow(DriveError);
    expect(
      [...store.items.keys()].some((key) => key.startsWith("intent:")),
    ).toBe(false);
    const next = await run(drivePlan());
    expect(next.deferred).toEqual([]);
    expect(next.summary.created).toBeGreaterThan(0);
  });

  it("tells the convocatoria's PDF from the «01» folder bound with the same slot", async () => {
    const api = new FakeDrive();
    const root = api.folder("80.ª AGO", "drive-root");
    const marks = (slot: string) => ({
      [PROPERTY_ASSEMBLY]: "assembly1",
      [PROPERTY_SLOT]: slot,
    });
    const convocation = api.folder(
      "01. Convocatorias",
      root.id,
      marks("convocation"),
    );
    const documentation = api.folder(
      "02. Documentación",
      root.id,
      marks("documentation"),
    );
    const store = new MemoryStore();
    const run = () =>
      syncDrive({
        assemblyId: "assembly1",
        sharedDriveId: DRIVE,
        convocationFolderId: convocation.id,
        documentationFolderId: documentation.id,
        plan: drivePlan(),
        api,
        store,
        readPiece: async (spec: DriveFileSpec) => Buffer.from(spec.key),
      });
    expect(drivePlan().files.some((spec) => spec.slot === "convocation")).toBe(
      true,
    );
    api.freezeSearch();
    api.loseUploadOfSlot = "convocation";
    await expect(run()).rejects.toThrow(DriveError);
    const second = await run();
    expect(second.deferred).toContain("convocation");
    await run();
    const pdfs = [...api.files.values()].filter(
      (file) =>
        file.mimeType !== DRIVE_FOLDER_MIME &&
        file.appProperties[PROPERTY_SLOT] === "convocation",
    );
    expect(pdfs).toHaveLength(1);
  });

  it("never makes a second folder when the answer to the first was lost", async () => {
    const { api, documentation, run } = setup();
    api.loseNextFolderAnswer = true;
    await run(drivePlan());
    const made = [...api.files.values()].filter(
      (file) => file.appProperties[PROPERTY_SLOT] === "item:item-1",
    );
    expect(made).toHaveLength(1);
    expect(made[0]!.parents).toEqual([documentation.id]);
  });

  it("stops before writing once the assembly is no longer bound", async () => {
    const { api, run } = setup();
    const before = api.files.size;
    await expect(
      run(drivePlan(), {
        guard: async () => {
          throw new DriveSyncAborted();
        },
      }),
    ).rejects.toBeInstanceOf(DriveSyncAborted);
    expect(api.files.size).toBe(before);
  });

  it("reports a piece missing on disk and uploads nothing for it", async () => {
    const { api, run } = setup();
    const result = await run(drivePlan(), { missing: ["agenda"] });
    expect(result.operations).toContainEqual({
      kind: "missing",
      slot: "agenda",
      name: "80AGO_ODD_202611.pdf",
    });
    expect(api.calls).not.toContain("upload:80AGO_ODD_202611.pdf");
  });

  it("leaves a file already in Drive as it is while its new piece is missing, never retired", async () => {
    const { api, documentation, run } = setup();
    await run(drivePlan());
    const slot = "document:doc1:base:pdf";
    const before = [...api.files.values()].find(
      (file) => file.appProperties[PROPERTY_SLOT] === slot,
    )!;
    const place = [...before.parents];
    const content = api.contents.get(before.id);
    const mark = before.appProperties[PROPERTY_KEY];
    // A new version whose PDF the package failed to render.
    const changed = drivePlan(
      source({ documents: [document({ baseVersionId: "v-2" })] }),
    );
    api.calls = [];
    const result = await run(changed, { missing: [slot] });
    expect(result.operations).toContainEqual({
      kind: "missing",
      slot,
      name: before.name,
    });
    expect(
      result.operations.filter(
        (op) => op.slot === slot && op.kind !== "missing",
      ),
    ).toEqual([]);
    // The pieces that did render (the DOCX) are copied meanwhile.
    expect(result.summary).toMatchObject({ retired: 0, foldersRetired: 0 });
    const after = api.files.get(before.id)!;
    expect(after.trashed).toBeFalsy();
    expect(after.parents).toEqual(place);
    expect(api.contents.get(before.id)).toBe(content);
    expect(after.appProperties[PROPERTY_KEY]).toBe(mark);
    expect(api.tree(documentation.id).join("\n")).not.toContain(
      RETIRED_FOLDER_NAME,
    );
    expect(api.calls.filter((call) => call.includes(before.name))).toEqual([]);
  });

  it("only reads in a dry run, and answers what it would do", async () => {
    const { api, store, run } = setup();
    const before = api.files.size;
    const result = await run(drivePlan(), { dryRun: true });
    expect(api.files.size).toBe(before);
    expect(store.bindings.size).toBe(0);
    expect(api.calls.filter((call) => !call.startsWith("list:"))).toEqual([]);
    expect(result.summary).toMatchObject({ created: 5, foldersCreated: 4 });
    expect(result.operations.filter((op) => op.kind === "upload")).toHaveLength(
      5,
    );
  });
});

describe("assertBoundFolders", () => {
  it("refuses a folder gone or outside the configured shared drive", async () => {
    const api = new FakeDrive();
    const inside = api.folder("a", "x");
    const outside = api.add({
      name: "b",
      parents: ["y"],
      mimeType: DRIVE_FOLDER_MIME,
      driveId: "other",
    });
    const gone = api.folder("c", "x");
    gone.trashed = true;
    await expect(
      assertBoundFolders(api, DRIVE, [inside.id]),
    ).resolves.toBeUndefined();
    await expect(
      assertBoundFolders(api, DRIVE, [outside.id]),
    ).rejects.toMatchObject({
      code: "outside_drive",
    });
    await expect(
      assertBoundFolders(api, DRIVE, [gone.id]),
    ).rejects.toMatchObject({
      code: "folder_missing",
    });
    await expect(
      assertBoundFolders(api, DRIVE, ["nope"]),
    ).rejects.toBeInstanceOf(DriveError);
  });
});

// Client ----------------------------------------------------------------------------

const config = {
  clientId: "client",
  clientSecret: "secret",
  refreshToken: "refresh",
  sharedDriveId: DRIVE,
};

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function fakeFetch(handler: (url: URL, init: RequestInit) => Response) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("DriveRestClient", () => {
  const sleep = async () => {};

  it("asks for a token once and lists the shared drive, page by page", async () => {
    const { fetch, calls } = fakeFetch((url) => {
      if (url.hostname === "oauth2.googleapis.com") {
        return json({ access_token: "tok", expires_in: 3600 });
      }
      return url.searchParams.get("pageToken")
        ? json({ files: [{ id: "b", name: "B", parents: ["p"] }] })
        : json({
            files: [{ id: "a", name: "A", parents: ["p"] }],
            nextPageToken: "n",
          });
    });
    const client = new DriveRestClient(config, { fetch, sleep });
    const files = await client.listChildren("p'1");
    expect(files.map((file) => file.id)).toEqual(["a", "b"]);
    await client.listChildren("p");
    const tokenCalls = calls.filter(
      (c) => c.url.hostname === "oauth2.googleapis.com",
    );
    expect(tokenCalls).toHaveLength(1);
    const list = calls.find((c) => c.url.pathname.endsWith("/files"))!;
    expect(list.url.searchParams.get("q")).toBe(
      `${driveQueryString("p'1")} in parents and trashed = false`,
    );
    expect(list.url.searchParams.get("q")).toContain("'p\\'1'");
    expect(list.url.searchParams.get("supportsAllDrives")).toBe("true");
    expect(list.url.searchParams.get("corpora")).toBe("drive");
    expect(list.url.searchParams.get("driveId")).toBe(DRIVE);
    expect((list.init.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok",
    );
  });

  it("retries Google's limits and outages, and gives up with a code", async () => {
    let attempts = 0;
    const { fetch } = fakeFetch((url) => {
      if (url.hostname === "oauth2.googleapis.com")
        return json({ access_token: "tok" });
      attempts += 1;
      if (attempts === 1) return json({}, 503);
      if (attempts === 2) {
        return json(
          { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
          403,
        );
      }
      return json({
        id: "f",
        name: "F",
        mimeType: DRIVE_FOLDER_MIME,
        driveId: DRIVE,
      });
    });
    const client = new DriveRestClient(config, { fetch, sleep });
    expect((await client.getFile("f"))?.driveId).toBe(DRIVE);
    expect(attempts).toBe(3);

    const down = new DriveRestClient(config, {
      fetch: fakeFetch((url) =>
        url.hostname === "oauth2.googleapis.com"
          ? json({ access_token: "tok" })
          : json({}, 500),
      ).fetch,
      sleep,
    });
    await expect(down.getFile("f")).rejects.toMatchObject({
      code: "unavailable",
      transient: true,
    });
  });

  it("does not retry a refusal, and reads a missing file as null", async () => {
    let attempts = 0;
    const { fetch } = fakeFetch((url) => {
      if (url.hostname === "oauth2.googleapis.com")
        return json({ access_token: "tok" });
      attempts += 1;
      return url.pathname.endsWith("/gone")
        ? json({}, 404)
        : json(
            { error: { errors: [{ reason: "insufficientFilePermissions" }] } },
            403,
          );
    });
    const client = new DriveRestClient(config, { fetch, sleep });
    expect(await client.getFile("gone")).toBeNull();
    await expect(
      client.updateMetadata("x", { name: "y" }),
    ).rejects.toMatchObject({ code: "forbidden", transient: false });
    expect(attempts).toBe(2);
  });

  it("never sends a folder's creation twice, and asks by the client's own marks", async () => {
    let posts = 0;
    const { fetch, calls } = fakeFetch((url, init) => {
      if (url.hostname === "oauth2.googleapis.com") {
        return json({ access_token: "tok" });
      }
      if (init.method === "POST") {
        posts += 1;
        return json({}, 503);
      }
      return json({ files: [] });
    });
    const client = new DriveRestClient(config, { fetch, sleep });
    await expect(
      client.createFolder({ name: "x", parentId: "p", appProperties: {} }),
    ).rejects.toMatchObject({ code: "unavailable", transient: true });
    expect(posts).toBe(1);
    await client.listByAppProperty("creupAssembly", "a1");
    const list = calls.at(-1)!;
    expect(list.url.searchParams.get("q")).toBe(
      "appProperties has { key='creupAssembly' and value='a1' } and trashed = false",
    );
    expect(list.url.searchParams.get("fields")).toContain("appProperties");
  });

  it("reads a revoked refresh token as unauthorized", async () => {
    const { fetch } = fakeFetch(() => json({ error: "invalid_grant" }, 400));
    const client = new DriveRestClient(config, { fetch, sleep });
    await expect(client.getFile("f")).rejects.toMatchObject({
      code: "unauthorized",
    });
  });

  it("uploads in two steps, sending the bytes only to Google's upload address", async () => {
    const session =
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=xyz";
    const { fetch, calls } = fakeFetch((url, init) => {
      if (url.hostname === "oauth2.googleapis.com")
        return json({ access_token: "tok" });
      if (init.method === "POST")
        return new Response(null, {
          status: 200,
          headers: { location: session },
        });
      return json({
        id: "new",
        name: "a.pdf",
        parents: ["p"],
        appProperties: { k: "v" },
      });
    });
    const client = new DriveRestClient(config, { fetch, sleep });
    const file = await client.uploadFile({
      name: "a.pdf",
      parentId: "p",
      mimeType: PDF_MIME,
      appProperties: { k: "v" },
      body: Buffer.from("%PDF"),
    });
    expect(file.id).toBe("new");
    const [start, put] = calls.filter(
      (c) => c.url.hostname !== "oauth2.googleapis.com",
    );
    expect(start!.url.searchParams.get("uploadType")).toBe("resumable");
    expect(JSON.parse(String(start!.init.body))).toEqual({
      name: "a.pdf",
      parents: ["p"],
      mimeType: PDF_MIME,
      appProperties: { k: "v" },
    });
    expect(put!.init.method).toBe("PUT");
    expect(put!.url.searchParams.get("upload_id")).toBe("xyz");

    const evil = new DriveRestClient(config, {
      fetch: fakeFetch((url, init) =>
        url.hostname === "oauth2.googleapis.com"
          ? json({ access_token: "tok" })
          : init.method === "POST"
            ? new Response(null, {
                headers: { location: "https://evil.example/upload" },
              })
            : json({}),
      ).fetch,
      sleep,
    });
    await expect(
      evil.uploadFile({
        name: "a.pdf",
        parentId: "p",
        mimeType: PDF_MIME,
        appProperties: {},
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });
});

// The assembly's own folder («Crear la carpeta») -----------------------------------

/** drive_items in memory: what was made, and whether an intent is fresh. */
function rootStore() {
  const store = {
    made: [] as string[],
    intent: null as "fresh" | null,
  };
  const api: DriveRootStore = {
    madeIds: async () => [...store.made],
    claim: async () => {
      if (store.intent === "fresh") return false;
      store.intent = "fresh";
      return true;
    },
    made: async (folderId) => {
      store.made.push(folderId);
    },
    settle: async () => {
      store.intent = null;
    },
  };
  return { store, api };
}

describe("findOrMakeAssemblyFolder", () => {
  const ago80 = { number: 80, type: "AGO" };
  const name = "20261119 80 AGO ULE";

  function drive() {
    const fake = new FakeDrive();
    const ago = fake.folder("01. AGO", DRIVE);
    fake.folder("02. AGE", DRIVE);
    fake.folder("03. AGET", DRIVE);
    fake.folder("04. Grupos de trabajo y sesiones abiertas", DRIVE);
    fake.folder("20260416 79 AGO UJI", ago.id);
    return { fake, ago };
  }

  it("makes the folder inside the type's folder, without the copy's marks", async () => {
    const { fake, ago } = drive();
    const { store, api } = rootStore();
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result.kind).toBe("made");
    const made = fake.files.get((result as { folderId: string }).folderId)!;
    expect(made.name).toBe(name);
    expect(made.parents).toEqual([ago.id]);
    expect(made.mimeType).toBe(DRIVE_FOLDER_MIME);
    expect(made.appProperties).toEqual({});
    expect(store.made).toEqual([made.id]);
    expect(store.intent).toBe(null);
  });

  it("uses the assembly's folder a person made, whatever its day or acronym", async () => {
    const { fake, ago } = drive();
    const theirs = fake.folder("20261118 80 AGO León", ago.id);
    const { api } = rootStore();
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result).toEqual({
      kind: "found",
      folderId: theirs.id,
      name: "20261118 80 AGO León",
    });
    expect(fake.calls.some((call) => call.startsWith("mkdir:"))).toBe(false);
  });

  it("refuses when two folders are the assembly's", async () => {
    const { fake, ago } = drive();
    fake.folder("20261119 80 AGO ULE", ago.id);
    fake.folder("20261119 80 AGO ULE - copia", ago.id);
    const { api } = rootStore();
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result.kind).toBe("ambiguous");
    expect((result as { names: string[] }).names).toHaveLength(2);
  });

  it("makes no type folder: without «01. AGO» it says so", async () => {
    const fake = new FakeDrive();
    fake.folder("02. AGE", DRIVE);
    const { api } = rootStore();
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result).toEqual({ kind: "no_type_folder" });
    expect(fake.calls.some((call) => call.startsWith("mkdir:"))).toBe(false);
  });

  it("never takes «03. AGET» for the AGE's folder", async () => {
    const fake = new FakeDrive();
    const aget = fake.folder("03. AGET", DRIVE);
    const age = fake.folder("02. AGE", DRIVE);
    const { api } = rootStore();
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: { number: 34, type: "AGE" },
      name: "20261119 34 AGE UAH",
      store: api,
    });
    expect(result.kind).toBe("made");
    const made = fake.files.get((result as { folderId: string }).folderId)!;
    expect(made.parents).toEqual([age.id]);
    expect(made.parents).not.toContain(aget.id);
  });

  it("finds by its id the folder it made a moment ago, which search does not show yet", async () => {
    const { fake } = drive();
    const { store, api } = rootStore();
    // Search lags: listings show the drive as it was before the make.
    fake.freezeSearch();
    const first = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(first.kind).toBe("made");
    const madeId = (first as { folderId: string }).folderId;
    // The bind failed after the make (say, on «01»): asked again.
    fake.calls = [];
    const again = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(again).toMatchObject({ kind: "found", folderId: madeId });
    expect(fake.calls).toContain(`get:${madeId}`);
    expect(fake.calls.some((call) => call.startsWith("mkdir:"))).toBe(false);
    expect(store.made).toEqual([madeId]);
  });

  it("asks to try again while a make with no answer may still show up", async () => {
    const { fake } = drive();
    const { store, api } = rootStore();
    fake.freezeSearch();
    fake.loseNextFolderAnswer = true;
    await expect(
      findOrMakeAssemblyFolder({
        api: fake,
        sharedDriveId: DRIVE,
        assembly: ago80,
        name,
        store: api,
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    // The intent stays: the folder may be there, search cannot tell yet.
    expect(store.intent).toBe("fresh");
    fake.calls = [];
    expect(
      await findOrMakeAssemblyFolder({
        api: fake,
        sharedDriveId: DRIVE,
        assembly: ago80,
        name,
        store: api,
      }),
    ).toEqual({ kind: "pending" });
    expect(fake.calls.some((call) => call.startsWith("mkdir:"))).toBe(false);
    // Once search shows it, it is found, never made twice.
    fake.thawSearch();
    const found = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(found.kind).toBe("found");
    expect(
      [...fake.files.values()].filter((file) => file.name === name),
    ).toHaveLength(1);
  });

  it("forgets the intent when Drive refuses the make", async () => {
    const { fake } = drive();
    const { store, api } = rootStore();
    fake.refuseNextFolder = true;
    await expect(
      findOrMakeAssemblyFolder({
        api: fake,
        sharedDriveId: DRIVE,
        assembly: ago80,
        name,
        store: api,
      }),
    ).rejects.toBeInstanceOf(DriveError);
    expect(store.intent).toBe(null);
    expect(store.made).toEqual([]);
  });

  it("makes nothing while another request holds the claim", async () => {
    const { fake } = drive();
    const { store, api } = rootStore();
    store.intent = "fresh";
    expect(
      await findOrMakeAssemblyFolder({
        api: fake,
        sharedDriveId: DRIVE,
        assembly: ago80,
        name,
        store: api,
      }),
    ).toEqual({ kind: "pending" });
    expect(fake.calls.some((call) => call.startsWith("mkdir:"))).toBe(false);
  });

  it("never takes a folder it made lately whose name is another assembly's", async () => {
    const { fake, ago } = drive();
    const { store, api } = rootStore();
    // Made for this assembly as the 80.ª, then renumbered the 81.ª.
    const old = fake.folder("20261119 80 AGO ULE", ago.id);
    store.made.push(old.id);
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: { number: 81, type: "AGO" },
      name: "20261119 81 AGO ULE",
      store: api,
    });
    expect(result.kind).toBe("made");
    expect(
      fake.files.get((result as { folderId: string }).folderId)!.name,
    ).toBe("20261119 81 AGO ULE");
  });

  it("counts a folder it made lately and a person's together: two are refused", async () => {
    const { fake, ago } = drive();
    const { store, api } = rootStore();
    fake.freezeSearch();
    const made = fake.folder("20261119 80 AGO ULE", ago.id);
    store.made.push(made.id);
    fake.thawSearch();
    fake.folder("20261118 80 AGO León", ago.id);
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result.kind).toBe("ambiguous");
  });

  it("counts once a folder search shows and it made lately", async () => {
    const { fake, ago } = drive();
    const { store, api } = rootStore();
    const made = fake.folder(name, ago.id);
    store.made.push(made.id);
    const result = await findOrMakeAssemblyFolder({
      api: fake,
      sharedDriveId: DRIVE,
      assembly: ago80,
      name,
      store: api,
    });
    expect(result).toEqual({ kind: "found", folderId: made.id, name });
  });
});

describe("assemblyFolderRefusal", () => {
  const ago80 = { number: 80, type: "AGO" };
  const folder = (
    name: string,
    parents: string[] = ["ago"],
    appProperties: Record<string, string> = {},
    id = "pasted",
  ): DriveFile => ({
    id,
    name,
    mimeType: DRIVE_FOLDER_MIME,
    parents,
    trashed: false,
    driveId: DRIVE,
    appProperties,
  });
  const refusal = (file: DriveFile) =>
    assemblyFolderRefusal(file, DRIVE, ago80);

  it("refuses the drive's root, by its id or with no parent", () => {
    expect(refusal(folder("Asamblea General", [], {}, DRIVE))).toBe(
      "drive_root",
    );
    expect(refusal(folder("Asamblea General", []))).toBe("drive_root");
  });

  it("refuses any folder at the drive's top, not only the type folders", () => {
    expect(refusal(folder("01. AGO", [DRIVE]))).toBe("top_level");
    expect(refusal(folder("02. AGE", [DRIVE]))).toBe("top_level");
    expect(refusal(folder("Plantillas", [DRIVE]))).toBe("top_level");
    // Even one named for the assembly: its folder is never at the top.
    expect(refusal(folder("20261119 80 AGO ULE", [DRIVE]))).toBe("top_level");
  });

  it("refuses a folder the platform made, for any assembly", () => {
    expect(
      refusal(
        folder("02. Documentación", ["root"], { [PROPERTY_ASSEMBLY]: "other" }),
      ),
    ).toBe("platform_folder");
    expect(
      refusal(
        folder("1. Aprobación del orden del día", ["documentation"], {
          [PROPERTY_ASSEMBLY]: "a1",
          [PROPERTY_SLOT]: "item:i1",
        }),
      ),
    ).toBe("platform_folder");
  });

  it("refuses a person's «01»/«02»/«Retirados»: a link one level too deep", () => {
    expect(refusal(folder("02. Documentación", ["root"]))).toBe("inner_folder");
    expect(refusal(folder("01. Convocatoria", ["root"]))).toBe("inner_folder");
    expect(refusal(folder(RETIRED_FOLDER_NAME, ["root"]))).toBe("inner_folder");
  });

  it("refuses another assembly's folder by its name", () => {
    expect(refusal(folder("20251120 79 AGO UVA"))).toBe("other_assembly");
    expect(refusal(folder("20261119 80 AGET"))).toBe("other_assembly");
  });

  it("takes the assembly's folder, and a free name anywhere below the top", () => {
    expect(refusal(folder("20261119 80 AGO ULE"))).toBe(null);
    expect(refusal(folder("20261118 80 ago León - SIN ACTA"))).toBe(null);
    expect(refusal(folder("Pruebas plataforma"))).toBe(null);
    expect(refusal(folder("Pruebas plataforma", ["tests"]))).toBe(null);
    // A day and a number, but no assembly's type after them: a free name.
    expect(refusal(folder("20261119 80 Ordinaria ULE"))).toBe(null);
    expect(refusal(folder("20261119 80 Asamblea General"))).toBe(null);
  });
});

describe("syncDrive and a bind's «01»/«02» intents", () => {
  it("never settles them, even when a folder of the slot is its own: they age out", async () => {
    const api = new FakeDrive();
    const root = api.folder("80.ª AGO", "drive-root");
    // «01» the platform made under the folder bound now…
    const convocation = api.folder("01. Convocatorias", root.id, {
      [PROPERTY_ASSEMBLY]: "assembly1",
      [PROPERTY_SLOT]: "convocation",
    });
    const documentation = api.folder("02. Documentación", root.id);
    const store = new MemoryStore();
    // …and a bind to another folder asking for its «01», with no answer.
    await store.touchItem("intent:folder:convocation", "convocation");
    await syncDrive({
      assemblyId: "assembly1",
      sharedDriveId: DRIVE,
      convocationFolderId: convocation.id,
      documentationFolderId: documentation.id,
      plan: { folders: [], files: [] },
      api,
      store,
      readPiece: async () => Buffer.from("x"),
    });
    expect(store.items.has("intent:folder:convocation")).toBe(true);
    // Old, it goes like any other intent.
    store.settle();
    await syncDrive({
      assemblyId: "assembly1",
      sharedDriveId: DRIVE,
      convocationFolderId: convocation.id,
      documentationFolderId: documentation.id,
      plan: { folders: [], files: [] },
      api,
      store,
      readPiece: async () => Buffer.from("x"),
    });
    expect(store.items.has("intent:folder:convocation")).toBe(false);
  });
});
