import { readdir } from "node:fs/promises";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "./actor";

/**
 * Opt-in check of signing a document against a real database, end to end
 * through the domain (FIR-2, FIR-3, FIR-5):
 *
 *   SIGNING_DB_TEST=1 SIGNING_ASSEMBLY=80-ago SIGNING_DOCUMENT=<slug> \
 *     [SIGNING_RECORD_KEY=<a key of the acta de acuerdos>] \
 *     pnpm exec vitest run server/utils/domain/signing.db.test.ts
 *
 * The document must be signed (`signed`), structured, with its text in
 * force (an approved budget, or a published report) and a main presenter
 * whose member is in the roster. With SIGNING_RECORD_KEY the assembly's
 * acta de acuerdos, approved and frozen, is also prepared, signed and
 * regenerated after a correction written under that key (taken back at
 * the end). Without an Intranet base URL the PDF carries no image, which
 * is fine.
 *
 * IT WRITES signings, events, versions, corrections and files in the
 * upload directory, and it changes the document's main presenter and «Se
 * firma» (put back at the end, best effort). Dump the development database
 * first and restore it after, and copy the upload directory aside with it:
 * the suite deletes the PDFs it replaces or voids, which no database dump
 * brings back. It refuses to start on a document (or, with
 * SIGNING_RECORD_KEY, an acta de acuerdos) that already has a PDF prepared
 * or signed, unless SIGNING_ALLOW_SIGNED=1 says those files are backed up.
 * Skipped otherwise, and nothing touching the database is imported then.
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

describe.skipIf(!enabled)("signing a document, on the database", () => {
  afterAll(async () => {
    if (!enabled) return;
    const { db } = await import("../../db");
    await db.$client.end();
  });

  async function setup() {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { and, desc, eq, ne } = await import("drizzle-orm");
    const { ALL_PERMISSION_KEYS } =
      await import("~~/shared/constants/permissions");
    const { getUploadDir } = await import("../core/uploadPaths");
    const { readPreparedFile } = await import("./agreementsSignedFile");
    const [user] = await db
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .limit(1);
    const admin = {
      user: { id: user!.id, name: user!.name, role: { name: "Admin" } },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      permissions: [...ALL_PERMISSION_KEYS],
      can: () => true,
    } as unknown as Actor;
    const { resolveAssembly, resolveDocument } = await import("./resolvers");
    const assembly = await resolveAssembly(admin, process.env.SIGNING_ASSEMBLY);
    const found = await resolveDocument(
      admin,
      assembly.id,
      process.env.SIGNING_DOCUMENT,
    );
    /** Whoever signs it: an acta, a manager; else its main presenter's account. */
    const signerFor = (memberId: string | null): Actor =>
      found.kind === "minutes"
        ? admin
        : ({
            user: {
              id: user!.id,
              name: "Presenter",
              role: { name: "Delegado" },
            },
            memberId,
            memberKind: null,
            isAdmin: false,
            permissions: [],
            can: () => false,
          } as unknown as Actor);
    const row = async () => {
      const [document] = await db
        .select()
        .from(schema.documents)
        .where(eq(schema.documents.id, found.id));
      return document!;
    };
    const ctxOf = async (actor: Actor) => ({
      actor,
      assembly,
      document: { ...(await row()), coProponentMemberIds: [] },
    });
    const signingRow = async (documentId = found.id) => {
      const [signing] = await db
        .select()
        .from(schema.agreementRecordSignings)
        .where(eq(schema.agreementRecordSignings.documentId, documentId));
      return signing ?? null;
    };
    const lastEvent = async (type: string, documentId = found.id) => {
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
    const otherMember = async (memberId: string | null) => {
      const [member] = await db
        .select({ id: schema.members.id })
        .from(schema.members)
        .where(
          and(
            eq(schema.members.kind, "asociado"),
            ne(schema.members.id, memberId ?? ""),
          ),
        )
        .limit(1);
      return member!.id;
    };
    const version = async (id: string) => {
      const [versionRow] = await db
        .select()
        .from(schema.documentVersions)
        .where(eq(schema.documentVersions.id, id));
      return versionRow ?? null;
    };
    // A real signed or prepared PDF would be deleted by the steps below,
    // and a database dump does not bring files back.
    if (!process.env.SIGNING_ALLOW_SIGNED) {
      const { findAgreementsRecord } = await import("./agreementsRecord");
      const record = process.env.SIGNING_RECORD_KEY
        ? await findAgreementsRecord(assembly.id)
        : null;
      for (const documentId of [found.id, record?.id]) {
        if (!documentId) continue;
        const existing = await signingRow(documentId);
        if (existing?.signedFileUrl || existing?.preparedFile) {
          throw new Error(
            `Document ${documentId} already has a PDF prepared or signed: ` +
              "back up the upload directory and set SIGNING_ALLOW_SIGNED=1",
          );
        }
      }
    }
    /**
     * «Se firma» written straight to the row, without updateDocument and
     * its void: the state a signing turned off before 2026-12-06 left.
     */
    const setSignedDirectly = async (signed: boolean) => {
      await db
        .update(schema.documents)
        .set({ signed })
        .where(eq(schema.documents.id, found.id));
    };
    const listing = async () => (await readdir(getUploadDir())).sort();
    const upload = (data: Buffer, updatedAt: string) => ({
      data,
      filename: "firmado.pdf",
      type: "application/pdf",
      fields: { updatedAt },
    });
    return {
      admin,
      assembly,
      found,
      signerFor,
      row,
      ctxOf,
      signingRow,
      lastEvent,
      otherMember,
      version,
      setSignedDirectly,
      listing,
      upload,
      readPreparedFile,
      signing: await import("./documentSigning"),
      records: await import("./agreementsSigning"),
      record: await import("./agreementsRecord"),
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

  it(
    "accepts only the PDF prepared, voids on corrections and data changes",
    { timeout: 300_000 },
    async () => {
      const s = await setup();
      const original = await s.row();
      const signer = () => s.signerFor(original.proponentMemberId);

      /** Prepares it and signs the bytes prepared; answers the lock before. */
      const signNow = async (actor: Actor) => {
        await s.signing.prepareDocumentForSigning(await s.ctxOf(actor));
        const prepared = await s.signingRow();
        const bytes = await s.readPreparedFile(prepared!.preparedFile);
        expect(bytes).not.toBeNull();
        await s.signing.attachSignedDocument(
          await s.ctxOf(actor),
          s.upload(
            Buffer.concat([bytes!, REVISION]),
            prepared!.updatedAt.toISOString(),
          ),
        );
        return prepared!.updatedAt.toISOString();
      };

      try {
        // 1. Prepared: the row and its file.
        await s.signing.prepareDocumentForSigning(await s.ctxOf(signer()));
        const prepared = await s.signingRow();
        expect(prepared?.preparedFile).toBeTruthy();
        const preparedBytes = await s.readPreparedFile(prepared!.preparedFile);
        expect(preparedBytes).not.toBeNull();
        const lock = prepared!.updatedAt.toISOString();

        // 2. A PDF with no signature: refused, nothing left behind.
        const before = await s.listing();
        expect(
          await refusal(
            s.signing.attachSignedDocument(
              await s.ctxOf(signer()),
              s.upload(Buffer.from("%PDF-1.4\n%%EOF\n"), lock),
            ),
          ),
        ).toEqual({ status: 422, reason: "signing_unsigned" });
        expect(await s.listing()).toEqual(before);

        // 3. An unrelated signed PDF: not the one prepared.
        expect(
          await refusal(
            s.signing.attachSignedDocument(
              await s.ctxOf(signer()),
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
          await s.ctxOf(signer()),
          s.upload(Buffer.concat([preparedBytes!, REVISION]), lock),
        );
        expect(dto.signedFile).not.toBeNull();
        const signed = await s.lastEvent("document_signed");
        expect((signed?.payload as { sha256?: string } | null)?.sha256).toMatch(
          /^[a-f0-9]{64}$/,
        );

        // 5. The lock read before it was published is stale.
        expect(
          (
            await refusal(
              s.signing.attachSignedDocument(
                await s.ctxOf(signer()),
                s.upload(Buffer.concat([preparedBytes!, REVISION]), lock),
              ),
            )
          )?.status,
        ).toBe(409);

        // 6. A correction of form voids it (an approved text only).
        if (original.voted && original.consolidatedVersionId) {
          const files = await s.listing();
          const ctx = await s.ctxOf(s.admin);
          const version = await s.version(ctx.document.consolidatedVersionId!);
          const index = version!.blocks.findIndex(
            (block) => block.type === "paragraph",
          );
          await s.corrections.createFormCorrection(ctx, {
            fromVersionId: version!.id,
            blocks: version!.blocks.map((block, at) =>
              at === index
                ? { ...block, text: `${block.text} [firma]` }
                : block,
            ),
            reason: "Prueba de firma",
          });
          const voided = await s.lastEvent("document_signature_voided");
          expect((voided?.payload as { reason?: string }).reason).toBe(
            "form_correction",
          );
          const cleared = await s.signingRow();
          expect(cleared?.preparedFile ?? null).toBeNull();
          expect(cleared?.signedFileUrl ?? null).toBeNull();
          expect((await s.listing()).length).toBeLessThan(files.length);
        }

        // 7. Another main presenter voids it (not an acta, whose signer is
        //    the Secretaría Ejecutiva).
        if (original.kind !== "minutes") {
          await signNow(signer());
          const other = await s.otherMember(original.proponentMemberId);
          await s.documents.updateDocument(await s.ctxOf(s.admin), {
            updatedAt: (await s.row()).updatedAt.toISOString(),
            proponentMemberId: other,
          });
          const voided = await s.lastEvent("document_signature_voided");
          expect((voided?.payload as { reason?: string }).reason).toBe(
            "signer_changed",
          );
          expect((await s.signingRow())?.signedFileUrl ?? null).toBeNull();
          await s.documents.updateDocument(await s.ctxOf(s.admin), {
            updatedAt: (await s.row()).updatedAt.toISOString(),
            proponentMemberId: original.proponentMemberId,
          });
        }

        // «Se firma» turned off: voided, and its PDF no longer served.
        await signNow(signer());
        const url = (await s.signingRow())!.signedFileUrl!;
        await s.documents.updateDocument(await s.ctxOf(s.admin), {
          updatedAt: (await s.row()).updatedAt.toISOString(),
          signed: false,
        });
        const disabled = await s.lastEvent("document_signature_voided");
        expect((disabled?.payload as { reason?: string }).reason).toBe(
          "signing_disabled",
        );
        const gone = await s.signingRow();
        expect(gone?.signedFileUrl ?? null).toBeNull();
        expect(await s.listing()).not.toContain(url.split("/").pop());

        // Turned on again: nothing comes back.
        await s.documents.updateDocument(await s.ctxOf(s.admin), {
          updatedAt: (await s.row()).updatedAt.toISOString(),
          signed: true,
        });
        const dtoAfter = await s.documents.loadDocumentDto(
          s.assembly,
          s.found.id,
          s.admin,
        );
        expect(dtoAfter.signedFile).toBeNull();

        // A signing left by «Se firma» turned off before 2026-12-06 (the
        // row kept, no void): turning it on discards it, with no event.
        await signNow(signer());
        const leftover = (await s.signingRow())!;
        const leftoverFiles = [
          leftover.preparedFile!,
          leftover.signedFileUrl!.split("/").pop()!,
        ];
        const voidedBefore = await s.lastEvent("document_signature_voided");
        await s.setSignedDirectly(false);
        await s.documents.updateDocument(await s.ctxOf(s.admin), {
          updatedAt: (await s.row()).updatedAt.toISOString(),
          signed: true,
        });
        const discarded = await s.signingRow();
        expect(discarded?.preparedFile ?? null).toBeNull();
        expect(discarded?.signedFileUrl ?? null).toBeNull();
        const afterDiscard = await s.listing();
        for (const name of leftoverFiles) {
          expect(afterDiscard).not.toContain(name);
        }
        expect((await s.lastEvent("document_signature_voided"))?.id).toBe(
          voidedBefore?.id,
        );

        // 8. The acta de acuerdos regenerated after a correction.
        const key = process.env.SIGNING_RECORD_KEY;
        if (key) {
          await s.records.prepareRecordForSigning(s.admin, s.assembly);
          const recordDoc = await s.record.findAgreementsRecord(s.assembly.id);
          const recordSigning = await s.signingRow(recordDoc!.id);
          const recordBytes = await s.readPreparedFile(
            recordSigning!.preparedFile,
          );
          await s.records.attachSignedRecord(
            s.admin,
            s.assembly,
            s.upload(
              Buffer.concat([recordBytes!, REVISION]),
              recordSigning!.updatedAt.toISOString(),
            ),
          );
          const written = await s.record.saveAgreementRecordText(
            s.admin,
            s.assembly,
            {
              key,
              text: "Texto de prueba de la firma.",
              omitted: false,
              updatedAt: null,
            },
          );
          await s.record.regenerateApprovedRecord(s.admin, s.assembly);
          const voided = await s.lastEvent(
            "document_signature_voided",
            recordDoc!.id,
          );
          expect((voided?.payload as { reason?: string }).reason).toBe(
            "record_regenerated",
          );
          const cleared = await s.signingRow(recordDoc!.id);
          expect(cleared?.signedFileUrl ?? null).toBeNull();
          expect(cleared?.preparedFile ?? null).toBeNull();
          // Take the correction back (the record stays regenerated).
          await s.record.saveAgreementRecordText(s.admin, s.assembly, {
            key,
            text: null,
            omitted: false,
            updatedAt: written.locks[key] ?? null,
          });
        }
      } finally {
        // Best effort: the dump is the real restore.
        const now = await s.row();
        await s.documents
          .updateDocument(await s.ctxOf(s.admin), {
            updatedAt: now.updatedAt.toISOString(),
            ...(now.proponentMemberId !== original.proponentMemberId
              ? { proponentMemberId: original.proponentMemberId }
              : {}),
            ...(now.signed !== original.signed
              ? { signed: original.signed }
              : {}),
          })
          .catch(() => undefined);
      }
    },
  );
});
