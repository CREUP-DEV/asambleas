import { describe, expect, it } from "vitest";
import type { Block } from "~~/shared/types/content";
import {
  checkSignedPdf,
  endsWithClosing,
  hasDigitalSignature,
  hasSigning,
  isSignedDocument,
  preparedFileName,
  startsWithPrepared,
  toSigningDto,
  canSignDocument,
  signedTextVersionId,
} from "./agreementsSignedFile";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { testActor } from "../../testing/actor";

const p = (id: string, text: string): Block =>
  ({ id, type: "paragraph", text, marks: [] }) as Block;

describe("which documents are signed", () => {
  it("signs a structured text marked so the platform did not write", () => {
    const report = {
      generated: null,
      format: "structured",
      signed: true,
    } as const;
    expect(isSignedDocument(report)).toBe(true);
    expect(hasSigning(report)).toBe(true);
  });

  it("leaves the acta de acuerdos to its own page, though it is signed", () => {
    const record = {
      generated: "agreements_record",
      format: "structured",
      signed: false,
    } as const;
    expect(isSignedDocument(record)).toBe(false);
    expect(hasSigning(record)).toBe(true);
  });

  it("signs no PDF nor any text not marked so", () => {
    expect(
      isSignedDocument({ generated: null, format: "file", signed: true }),
    ).toBe(false);
    expect(
      hasSigning({ generated: null, format: "structured", signed: false }),
    ).toBe(false);
  });
});

describe("signedTextVersionId", () => {
  it("signs the approved text of a voted document, the published one else", () => {
    expect(
      signedTextVersionId({
        consolidatedVersionId: "c",
        baseVersionId: "b",
        voted: true,
      }),
    ).toBe("c");
    expect(
      signedTextVersionId({
        consolidatedVersionId: null,
        baseVersionId: "b",
        voted: true,
      }),
    ).toBeNull();
    expect(
      signedTextVersionId({
        consolidatedVersionId: null,
        baseVersionId: "b",
        voted: false,
      }),
    ).toBe("b");
    expect(
      signedTextVersionId({
        consolidatedVersionId: null,
        baseVersionId: null,
        voted: false,
      }),
    ).toBeNull();
  });
});

describe("canSignDocument", () => {
  const manager = testActor({
    permissions: [PERMISSION_KEYS.DOCUMENT_MANAGE],
  });
  const treasurer = testActor({ memberId: "m-t" });
  it("leaves an acta to the document managers", () => {
    const acta = { kind: "minutes", proponentMemberId: "m-t" } as const;
    expect(canSignDocument(manager, acta)).toBe(true);
    expect(canSignDocument(treasurer, acta)).toBe(false);
  });
  it("leaves anything else to its main presenter", () => {
    const budget = { kind: "budget", proponentMemberId: "m-t" } as const;
    expect(canSignDocument(treasurer, budget)).toBe(true);
    expect(canSignDocument(manager, budget)).toBe(false);
    expect(canSignDocument(testActor({ memberId: "other" }), budget)).toBe(
      false,
    );
  });
});

describe("endsWithClosing", () => {
  it("finds the formula of an acta written with its own signature", () => {
    const blocks = [
      p("a", "Se levanta la sesión."),
      p(
        "b",
        "Para que conste a los efectos oportunos, se firma en fecha de la firma digital,",
      ),
      p("c", ""),
      p("d", "Nombre Apellido"),
      p("e", "Secretaría Ejecutiva de la Coordinadora"),
    ];
    expect(endsWithClosing(blocks)).toBe(true);
  });

  it("reads the text before an unmarked «Anexo» heading and its table", () => {
    const blocks = [
      p("a", "Texto."),
      p("b", "Y por tanto firmo, a fecha de la firma digital."),
      p("c", "Nombre Apellido"),
      { ...p("h", "Anexo - Resumen"), type: "heading", level: 1 } as Block,
      ...Array.from({ length: 14 }, (_, i) => ({
        ...p(`t${i}`, "Celda"),
        cell: { table: "t", row: `r${i}`, cell: `c${i}` },
      })),
    ];
    expect(endsWithClosing(blocks)).toBe(true);
  });

  it("reads only the end of the text", () => {
    const blocks = [
      p("a", "Para que conste lo dicho en el punto anterior."),
      ...Array.from({ length: 20 }, (_, i) => p(`x${i}`, "Texto.")),
    ];
    expect(endsWithClosing(blocks)).toBe(false);
  });
});

describe("toSigningDto", () => {
  const row = {
    documentId: "doc",
    versionId: "v2",
    preparedFile: "a.pdf",
    preparedAt: new Date("2026-11-26T10:00:00Z"),
    preparedByUserId: "u",
    preparedWithImage: true,
    signedFileUrl: "/api/uploads/agreements/b.pdf",
    signedFileName: "Acta.pdf",
    signedVersionId: "v1",
    signedAt: new Date("2026-11-26T11:00:00Z"),
    signedByUserId: "u",
    updatedAt: new Date("2026-11-26T11:00:00Z"),
  };

  it("marks each PDF current only for the text in force", () => {
    const dto = toSigningDto(row, "v2");
    expect(dto.prepared).toMatchObject({ current: true, withImage: true });
    expect(dto.signed).toMatchObject({ current: false, name: "Acta.pdf" });
  });

  it("marks none current without a text in force", () => {
    const dto = toSigningDto(row, null);
    expect(dto.prepared?.current).toBe(false);
    expect(dto.signed?.current).toBe(false);
  });
});

describe("endsWithClosing and annexes", () => {
  it("reads the end of the text before its first annex", () => {
    const blocks = [
      p("a", "Se levanta la sesión."),
      p("b", "Para que conste a los efectos oportunos, se firma."),
      p("c", "Nombre Apellido"),
      {
        ...p("d", "Anexo - Cuotas"),
        type: "heading",
        level: 1,
        annex: true,
      } as Block,
      ...Array.from({ length: 20 }, (_, i) => p(`x${i}`, "Fila.")),
    ];
    expect(endsWithClosing(blocks)).toBe(true);
  });
});

describe("the signed PDF uploaded", () => {
  const prepared = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
  const revision = Buffer.from(
    "2 0 obj\n<< /Type /Sig /ByteRange [0 10 20 30] >>\nendobj\n%%EOF\n",
  );

  it("finds a signature dictionary anywhere in the bytes", () => {
    expect(hasDigitalSignature(Buffer.concat([prepared, revision]))).toBe(true);
    expect(hasDigitalSignature(prepared)).toBe(false);
    // A view into a larger buffer reads only its own bytes.
    const whole = Buffer.concat([revision, prepared]);
    expect(hasDigitalSignature(whole.subarray(revision.length))).toBe(false);
  });

  it("accepts the PDF prepared with a revision appended", () => {
    expect(
      startsWithPrepared(Buffer.concat([prepared, revision]), prepared),
    ).toBe(true);
    // The prepared bytes read through a view of a larger buffer too.
    const pool = Buffer.concat([Buffer.from("xx"), prepared]);
    expect(
      startsWithPrepared(Buffer.concat([prepared, revision]), pool.subarray(2)),
    ).toBe(true);
  });

  it("refuses anything else", () => {
    // Nothing appended.
    expect(startsWithPrepared(Buffer.from(prepared), prepared)).toBe(false);
    // One byte changed inside the prepared part.
    const changed = Buffer.concat([prepared, revision]);
    changed[3] = changed[3]! ^ 1;
    expect(startsWithPrepared(changed, prepared)).toBe(false);
    // Shorter than the prepared one.
    expect(startsWithPrepared(prepared.subarray(0, 5), prepared)).toBe(false);
    // Nothing prepared.
    expect(startsWithPrepared(revision, Buffer.alloc(0))).toBe(false);
    // An unrelated signed PDF.
    expect(
      startsWithPrepared(
        Buffer.concat([Buffer.from("%PDF-1.4\n"), revision]),
        prepared,
      ),
    ).toBe(false);
  });

  it("judges an upload by both halves of the rule in one place", () => {
    expect(checkSignedPdf(Buffer.concat([prepared, revision]), prepared)).toBe(
      "ok",
    );
    expect(
      checkSignedPdf(
        Buffer.concat([Buffer.from("%PDF-1.4\n"), revision]),
        prepared,
      ),
    ).toBe("mismatch");
    // The prepared bytes may hold the words; only what was appended counts.
    const tricky = Buffer.from("%PDF-1.7\n(/ByteRange [) Tj\n%%EOF\n");
    expect(
      checkSignedPdf(
        Buffer.concat([tricky, Buffer.from("3 0 obj\n<<>>\n%%EOF\n")]),
        tricky,
      ),
    ).toBe("unsigned");
  });

  it("names the PDF prepared with when it was prepared, in Madrid time", () => {
    // Winter: UTC+1.
    expect(
      preparedFileName(
        "Presupuesto 2027",
        "para firmar",
        new Date("2026-12-06T09:42:00Z"),
      ),
    ).toBe("Presupuesto 2027 (para firmar, 2026-12-06 10.42).pdf");
    // Summer: UTC+2, past midnight there.
    expect(
      preparedFileName("T", "to sign", new Date("2026-07-01T22:05:00Z")),
    ).toBe("T (to sign, 2026-07-02 00.05).pdf");
    // January, past midnight, never "24".
    const name = preparedFileName(
      "T",
      "para firmar",
      new Date("2026-01-15T23:30:00Z"),
    );
    expect(name).toBe("T (para firmar, 2026-01-16 00.30).pdf");
    expect(name).not.toContain(":");
  });

  it("keeps the old name without a moment", () => {
    expect(preparedFileName("T", "para firmar", null)).toBe(
      "T (para firmar).pdf",
    );
    expect(preparedFileName("T", "para firmar", new Date("x"))).toBe(
      "T (para firmar).pdf",
    );
  });
});
