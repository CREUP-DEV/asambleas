import { mkdtempSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Block } from "~~/shared/types/content";
import type { Actor } from "./actor";

/**
 * Opt-in check of signing a document against a real database, end to end
 * through the domain (FIR-2 to FIR-7):
 *
 *   SIGNING_DB_TEST=1 DATABASE_URL=postgres://drive_scratch:drive_scratch@localhost:5433/drive_scratch \
 *     pnpm exec vitest run server/utils/domain/signing.db.test.ts --maxWorkers=1
 *
 * Only on a scratch or test database: it refuses to run (beforeAll throws)
 * unless a segment of the database's name in DATABASE_URL is `scratch` or
 * `test` (`drive_scratch`), with every migration applied. It makes its
 * own fixtures: a user, two members (the main presenter, a CEA office with
 * a holder and no Intranet account, so no signature image is fetched; and
 * another one), an AGO numbered from
 * 90000 up with an agenda item, a budget approved by its final vote and a
 * published report nothing votes, both signed («Se firma»). Its files go to
 * a temporary upload directory (UPLOAD_STORAGE_DIR), never private/, and
 * the Intranet is off (no NUXT_INTRANET_API_URL); the PDF's fonts and logos
 * are read from server/assets (Nitro's `useStorage`, stubbed), and each
 * PDF is rendered for real. At the end it deletes
 * everything it made: the assembly with what it held, its audit rows, the
 * members, the user and the directory.
 *
 * Checked: only the PDF prepared with a signature appended is published
 * (FIR-2); a correction of form, another main presenter and «Se firma»
 * turned off void it, and a signing left from before is discarded on
 * turning it on (FIR-5); a removal with the lock of a page read before
 * answers 409 and keeps the PDF (FIR-4); deleting a signed report leaves
 * none of its PDFs on disk (FIR-6). The acta de acuerdos' regeneration
 * (FIR-3) is not: it needs the roster's Secretaría Ejecutiva, a unique
 * office a scratch database may already hold. Skipped otherwise, and
 * nothing touching the database is imported then.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const enabled = Boolean(process.env.SIGNING_DB_TEST);

/** A fake signature appended to a PDF as a new revision. */
const REVISION = Buffer.from(
  "\n9999 0 obj\n<< /Type /Sig /ByteRange [0 0 0 0] >>\nendobj\n%%EOF\n",
);

/** Nitro's `assets:server` (server/assets), where the PDF's fonts and logos are. */
const SERVER_ASSETS = fileURLToPath(new URL("../../assets", import.meta.url));

/** The database's name in DATABASE_URL, or null when it has none. */
function databaseName(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

function isScratch(name: string | null): name is string {
  // A whole segment of the name (`drive_scratch`, `creup_test`), never
  // a word that only contains it (`creup_latest`).
  return name !== null && /(^|[_-])(scratch|test)([_-]|$)/i.test(name);
}

const blocks = (prefix: string): Block[] => [
  {
    id: `${prefix}-h`,
    type: "heading",
    level: 1,
    text: "Texto de prueba",
    marks: [],
  },
  {
    id: `${prefix}-p1`,
    type: "paragraph",
    text: "Primer párrafo del texto que se firma.",
    marks: [],
  },
  {
    id: `${prefix}-p2`,
    type: "paragraph",
    text: "Segundo párrafo del texto que se firma.",
    marks: [],
  },
];

describe.skipIf(!enabled)("signing a document, on the database", () => {
  const stamp = Date.now().toString(36);
  let uploadDir = "";
  let userId = "";
  let assemblyId = "";
  const memberIds: string[] = [];
  let presenterId = "";
  let otherId = "";
  let budgetId = "";
  let reportId = "";

  beforeAll(async () => {
    const name = databaseName();
    if (!isScratch(name)) {
      throw new Error(
        `signing.db.test.ts runs only on a scratch or test database (DATABASE_URL names ${name ?? "none"})`,
      );
    }
    uploadDir = mkdtempSync(join(tmpdir(), "signing-db-test-"));
    vi.stubEnv("UPLOAD_STORAGE_DIR", uploadDir);
    // No signature image is ever fetched: the presenter has no Intranet
    // account either.
    vi.stubEnv("NUXT_INTRANET_API_URL", "");
    // Nitro's storage, which exists only in a build: the PDF's fonts and
    // logos straight from server/assets (export/assets.ts).
    vi.stubGlobal("useStorage", (base: string) => {
      if (base !== "assets:server") throw new Error(`no storage ${base}`);
      return {
        getItemRaw: (path: string) =>
          readFile(join(SERVER_ASSETS, path)).catch(() => null),
      };
    });
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const { hashBlocks } = await import("./documents");

    const members = await db
      .insert(schema.members)
      .values([
        {
          kind: "executive",
          acronym: `ZT${stamp}`.toUpperCase(),
          name: "Tesorería de prueba de la firma",
          holderName: "Persona de prueba",
          intranetId: null,
        },
        {
          kind: "asociado",
          acronym: `ZA${stamp}`.toUpperCase(),
          name: "Asociado de prueba de la firma",
        },
      ])
      .returning({ id: schema.members.id });
    memberIds.push(...members.map((member) => member.id));
    [presenterId, otherId] = memberIds as [string, string];

    userId = `signing-db-test-${stamp}`;
    await db.insert(schema.users).values({
      id: userId,
      name: "Prueba de la firma",
      email: `${userId}@example.test`,
      // The presenter's account: the PDF is built as it would see it.
      memberId: presenterId,
    });

    const [row] = (
      await db.execute<{ max: number | null }>(
        sql`select max(number) as max from assemblies where type = 'AGO' and number >= 90000`,
      )
    ).rows;
    const [assembly] = await db
      .insert(schema.assemblies)
      .values({
        number: row?.max ? Number(row.max) + 1 : 90000,
        type: "AGO",
        status: "convened",
        startDate: new Date("2026-11-18T09:00:00Z"),
        endDate: new Date("2026-11-22T14:00:00Z"),
        location: "Universidad de León",
      })
      .returning({ id: schema.assemblies.id });
    assemblyId = assembly!.id;
    const [item] = await db
      .insert(schema.agendaItems)
      .values({ assemblyId, title: "Punto de prueba de la firma" })
      .returning({ id: schema.agendaItems.id });

    /** A published structured document, signed, with its text. */
    const makeDocument = async (input: {
      slug: string;
      kind: "budget" | "report";
      title: string;
      voted: boolean;
    }): Promise<string> => {
      const [document] = await db
        .insert(schema.documents)
        .values({
          assemblyId,
          agendaItemId: item!.id,
          slug: input.slug,
          kind: input.kind,
          format: "structured",
          title: input.title,
          status: "published",
          proponentMemberId: presenterId,
          submittedByUserId: userId,
          voted: input.voted,
          signed: true,
          publishedAt: new Date(),
        })
        .returning({ id: schema.documents.id });
      const id = document!.id;
      const text = blocks(input.slug);
      const contentHash = await hashBlocks(text);
      const [base] = await db
        .insert(schema.documentVersions)
        .values({
          documentId: id,
          number: 1,
          kind: "base",
          blocks: text,
          contentHash,
        })
        .returning({ id: schema.documentVersions.id });
      let consolidatedVersionId: string | null = null;
      let finalVoteId: string | null = null;
      if (input.voted) {
        const [consolidated] = await db
          .insert(schema.documentVersions)
          .values({
            documentId: id,
            number: 2,
            kind: "consolidated",
            blocks: text,
            contentHash,
          })
          .returning({ id: schema.documentVersions.id });
        consolidatedVersionId = consolidated!.id;
        const [vote] = await db
          .insert(schema.votes)
          .values({
            assemblyId,
            subjectType: "document",
            subjectId: id,
            method: "assent",
            majority: "simple",
            result: "approved",
          })
          .returning({ id: schema.votes.id });
        finalVoteId = vote!.id;
      }
      await db
        .update(schema.documents)
        .set({
          baseVersionId: base!.id,
          consolidatedVersionId,
          finalVoteId,
        })
        .where(eq(schema.documents.id, id));
      return id;
    };
    budgetId = await makeDocument({
      slug: `presupuesto-firma-${stamp}`,
      kind: "budget",
      title: "Presupuesto de prueba de la firma",
      voted: true,
    });
    reportId = await makeDocument({
      slug: `informe-firma-${stamp}`,
      kind: "report",
      title: "Informe de prueba de la firma",
      voted: false,
    });
  });

  afterAll(async () => {
    if (!enabled) return;
    if (!isScratch(databaseName())) return;
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { eq, inArray } = await import("drizzle-orm");
    if (assemblyId) {
      await db
        .delete(schema.auditLog)
        .where(eq(schema.auditLog.assemblyId, assemblyId));
      await db
        .delete(schema.assemblies)
        .where(eq(schema.assemblies.id, assemblyId));
    }
    if (userId) {
      await db.delete(schema.users).where(eq(schema.users.id, userId));
    }
    if (memberIds.length > 0) {
      await db
        .delete(schema.members)
        .where(inArray(schema.members.id, memberIds));
    }
    if (uploadDir) rmSync(uploadDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await db.$client.end();
  });

  async function setup() {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { and, desc, eq } = await import("drizzle-orm");
    const { SYSTEM_ROLES } = await import("~~/shared/constants/roles");
    const { testActor } = await import("../../testing/actor");
    const { readPreparedFile } = await import("./agreementsSignedFile");
    const { getUploadDir } = await import("../core/uploadPaths");
    // Never the real directory.
    expect(getUploadDir()).toBe(uploadDir);
    const [assembly] = await db
      .select()
      .from(schema.assemblies)
      .where(eq(schema.assemblies.id, assemblyId));
    const admin = testActor({ id: userId, role: SYSTEM_ROLES.ADMIN });
    /** The main presenter's account, which signs a budget or a report. */
    const signer = testActor({
      id: userId,
      memberId: presenterId,
      memberKind: "executive",
    });
    const row = async (documentId: string) => {
      const [document] = await db
        .select()
        .from(schema.documents)
        .where(eq(schema.documents.id, documentId));
      return document!;
    };
    const ctxOf = async (actor: Actor, documentId: string) => ({
      actor,
      assembly: assembly!,
      document: { ...(await row(documentId)), coProponentMemberIds: [] },
    });
    const signingRow = async (documentId: string) => {
      const [signing] = await db
        .select()
        .from(schema.agreementRecordSignings)
        .where(eq(schema.agreementRecordSignings.documentId, documentId));
      return signing ?? null;
    };
    const lastEvent = async (type: string, documentId: string) => {
      const [event] = await db
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.entityType, "document"),
            eq(schema.events.entityId, documentId),
            eq(schema.events.type, type),
          ),
        )
        .orderBy(desc(schema.events.createdAt))
        .limit(1);
      return event ?? null;
    };
    const version = async (id: string) => {
      const [versionRow] = await db
        .select()
        .from(schema.documentVersions)
        .where(eq(schema.documentVersions.id, id));
      return versionRow ?? null;
    };
    /**
     * «Se firma» written straight to the row, without updateDocument and
     * its void: the state a signing turned off before 2026-12-06 left.
     */
    const setSignedDirectly = async (documentId: string, signed: boolean) => {
      await db
        .update(schema.documents)
        .set({ signed })
        .where(eq(schema.documents.id, documentId));
    };
    const listing = async () => (await readdir(uploadDir)).sort();
    const upload = (data: Buffer, updatedAt: string) => ({
      data,
      filename: "firmado.pdf",
      type: "application/pdf",
      fields: { updatedAt },
    });
    return {
      admin,
      assembly: assembly!,
      signer,
      row,
      ctxOf,
      signingRow,
      lastEvent,
      version,
      setSignedDirectly,
      listing,
      upload,
      readPreparedFile,
      signing: await import("./documentSigning"),
      documents: await import("./documents"),
      corrections: await import("./formCorrections"),
    };
  }

  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: { statusCode?: number; data?: { reason?: string } }) => ({
        status: error.statusCode ?? -1,
        reason: error.data?.reason ?? null,
      }),
    );

  type Setup = Awaited<ReturnType<typeof setup>>;

  /** Prepares it and signs the bytes prepared, as the presenter. */
  async function signNow(s: Setup, documentId: string): Promise<void> {
    await s.signing.prepareDocumentForSigning(
      await s.ctxOf(s.signer, documentId),
    );
    const prepared = await s.signingRow(documentId);
    const bytes = await s.readPreparedFile(prepared!.preparedFile);
    expect(bytes).not.toBeNull();
    await s.signing.attachSignedDocument(
      await s.ctxOf(s.signer, documentId),
      s.upload(
        Buffer.concat([bytes!, REVISION]),
        prepared!.updatedAt.toISOString(),
      ),
    );
    expect((await s.signingRow(documentId))?.signedFileUrl).toBeTruthy();
  }

  /** The stored names of a signing's two PDFs. */
  const filesOf = (signing: {
    preparedFile: string | null;
    signedFileUrl: string | null;
  }) =>
    [signing.preparedFile, signing.signedFileUrl?.split("/").pop() ?? null]
      .filter((name): name is string => Boolean(name))
      .sort();

  it(
    "accepts only the PDF prepared, voids on corrections and data changes",
    { timeout: 300_000 },
    async () => {
      const s = await setup();
      const id = budgetId;
      const original = await s.row(id);

      // 1. Prepared: the row and its file.
      await s.signing.prepareDocumentForSigning(await s.ctxOf(s.signer, id));
      const prepared = await s.signingRow(id);
      expect(prepared?.preparedFile).toBeTruthy();
      expect(await s.listing()).toEqual([prepared!.preparedFile]);
      const preparedBytes = await s.readPreparedFile(prepared!.preparedFile);
      expect(preparedBytes).not.toBeNull();
      const lock = prepared!.updatedAt.toISOString();

      // 2. A PDF with no signature: refused, nothing left behind.
      const before = await s.listing();
      expect(
        await refusal(
          s.signing.attachSignedDocument(
            await s.ctxOf(s.signer, id),
            s.upload(Buffer.from("%PDF-1.4\n%%EOF\n"), lock),
          ),
        ),
      ).toEqual({ status: 422, reason: "signing_unsigned" });
      expect(await s.listing()).toEqual(before);

      // 3. An unrelated signed PDF: not the one prepared.
      expect(
        await refusal(
          s.signing.attachSignedDocument(
            await s.ctxOf(s.signer, id),
            s.upload(
              Buffer.concat([Buffer.from("%PDF-1.4\n%%EOF\n"), REVISION]),
              lock,
            ),
          ),
        ),
      ).toEqual({ status: 422, reason: "signing_prepared_mismatch" });
      expect(await s.listing()).toEqual(before);

      // 4. The PDF prepared with a revision appended: published.
      const dto = await s.signing.attachSignedDocument(
        await s.ctxOf(s.signer, id),
        s.upload(Buffer.concat([preparedBytes!, REVISION]), lock),
      );
      expect(dto.signedFile).not.toBeNull();
      const signed = await s.lastEvent("document_signed", id);
      expect((signed?.payload as { sha256?: string } | null)?.sha256).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(await s.listing()).toEqual(filesOf((await s.signingRow(id))!));

      // 5. The lock read before it was published is stale.
      expect(
        (
          await refusal(
            s.signing.attachSignedDocument(
              await s.ctxOf(s.signer, id),
              s.upload(Buffer.concat([preparedBytes!, REVISION]), lock),
            ),
          )
        )?.status,
      ).toBe(409);

      // 6. A correction of form voids it, and both PDFs go.
      {
        const ctx = await s.ctxOf(s.admin, id);
        const from = await s.version(ctx.document.consolidatedVersionId!);
        const index = from!.blocks.findIndex(
          (block) => block.type === "paragraph",
        );
        await s.corrections.createFormCorrection(ctx, {
          fromVersionId: from!.id,
          blocks: from!.blocks.map((block, at) =>
            at === index ? { ...block, text: `${block.text} [firma]` } : block,
          ),
          reason: "Prueba de firma",
        });
        const voided = await s.lastEvent("document_signature_voided", id);
        expect((voided?.payload as { reason?: string }).reason).toBe(
          "form_correction",
        );
        const cleared = await s.signingRow(id);
        expect(cleared?.preparedFile ?? null).toBeNull();
        expect(cleared?.signedFileUrl ?? null).toBeNull();
        expect(await s.listing()).toEqual([]);
      }

      // 7. Another main presenter voids it.
      await signNow(s, id);
      await s.documents.updateDocument(await s.ctxOf(s.admin, id), {
        updatedAt: (await s.row(id)).updatedAt.toISOString(),
        proponentMemberId: otherId,
      });
      const changed = await s.lastEvent("document_signature_voided", id);
      expect((changed?.payload as { reason?: string }).reason).toBe(
        "signer_changed",
      );
      expect((await s.signingRow(id))?.signedFileUrl ?? null).toBeNull();
      expect(await s.listing()).toEqual([]);
      await s.documents.updateDocument(await s.ctxOf(s.admin, id), {
        updatedAt: (await s.row(id)).updatedAt.toISOString(),
        proponentMemberId: original.proponentMemberId,
      });

      // 8. «Se firma» turned off: voided, and its PDF no longer served.
      await signNow(s, id);
      await s.documents.updateDocument(await s.ctxOf(s.admin, id), {
        updatedAt: (await s.row(id)).updatedAt.toISOString(),
        signed: false,
      });
      const disabled = await s.lastEvent("document_signature_voided", id);
      expect((disabled?.payload as { reason?: string }).reason).toBe(
        "signing_disabled",
      );
      expect((await s.signingRow(id))?.signedFileUrl ?? null).toBeNull();
      expect(await s.listing()).toEqual([]);

      // Turned on again: nothing comes back.
      await s.documents.updateDocument(await s.ctxOf(s.admin, id), {
        updatedAt: (await s.row(id)).updatedAt.toISOString(),
        signed: true,
      });
      const dtoAfter = await s.documents.loadDocumentDto(
        s.assembly,
        id,
        s.admin,
      );
      expect(dtoAfter.signedFile).toBeNull();

      // 9. A signing left by «Se firma» turned off before 2026-12-06 (the
      //    row kept, no void): turning it on discards it, with no event.
      await signNow(s, id);
      const voidedBefore = await s.lastEvent("document_signature_voided", id);
      await s.setSignedDirectly(id, false);
      await s.documents.updateDocument(await s.ctxOf(s.admin, id), {
        updatedAt: (await s.row(id)).updatedAt.toISOString(),
        signed: true,
      });
      const discarded = await s.signingRow(id);
      expect(discarded?.preparedFile ?? null).toBeNull();
      expect(discarded?.signedFileUrl ?? null).toBeNull();
      expect(await s.listing()).toEqual([]);
      expect((await s.lastEvent("document_signature_voided", id))?.id).toBe(
        voidedBefore?.id,
      );

      // 10. FIR-4: a removal with the lock of a page read before the PDF
      //     was signed again answers 409 and keeps it; with the current
      //     lock it goes, with its file.
      await signNow(s, id);
      const readBefore = (await s.signingRow(id))!;
      const stalePage = readBefore.updatedAt.toISOString();
      await signNow(s, id);
      const current = (await s.signingRow(id))!;
      expect(current.updatedAt.getTime()).not.toBe(
        readBefore.updatedAt.getTime(),
      );
      expect(
        await refusal(
          s.signing.removeSignedDocument(await s.ctxOf(s.admin, id), stalePage),
        ),
      ).toEqual({ status: 409, reason: "stale_write" });
      expect((await s.signingRow(id))?.signedFileUrl).toBe(
        current.signedFileUrl,
      );
      expect(await s.listing()).toEqual(filesOf(current));
      await s.signing.removeSignedDocument(
        await s.ctxOf(s.admin, id),
        current.updatedAt.toISOString(),
      );
      const removed = (await s.signingRow(id))!;
      expect(removed.signedFileUrl).toBeNull();
      expect(removed.preparedFile).toBe(current.preparedFile);
      expect(await s.listing()).toEqual([current.preparedFile!]);
      expect(
        (await s.lastEvent("document_signature_removed", id))?.payload,
      ).toMatchObject({ fileName: current.signedFileName });
    },
  );

  it(
    "leaves no PDF of a signed report on disk once it is deleted (FIR-6)",
    { timeout: 300_000 },
    async () => {
      const s = await setup();
      const id = reportId;
      const before = await s.listing();
      await signNow(s, id);
      const signing = (await s.signingRow(id))!;
      const files = filesOf(signing);
      expect(files).toHaveLength(2);
      expect(await s.listing()).toEqual([...before, ...files].sort());

      await s.documents.deleteDocument(await s.ctxOf(s.admin, id));
      expect(await s.signingRow(id)).toBeNull();
      expect(await s.listing()).toEqual(before);
      expect(await s.lastEvent("document_deleted", id)).not.toBeNull();
      // Nobody is told to sign a document that is gone.
      expect(await s.lastEvent("document_signature_voided", id)).toBeNull();
    },
  );
});
