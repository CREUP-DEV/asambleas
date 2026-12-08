import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fail } from "../core/http";
import { eq, sql } from "drizzle-orm";
import {
  SIGNING_PREPARED_MISMATCH_REASON,
  SIGNING_UNSIGNED_REASON,
} from "~~/shared/constants/errorReasons";
import type {
  AgreementsRecordDto,
  AgreementsRecordSigningDto,
} from "~~/shared/types/api";
import { db } from "../../db";
import { agreementRecordSignings, votes } from "../../db/schema";
import { logWarn } from "../core/logger";
import { loadSharp } from "../core/sharp";
import { getUploadDir } from "../core/uploadPaths";
import { buildDocumentExportData } from "../export/buildData";
import type { ExportImage } from "../export/content";
import { loadExportLabels } from "../export/labels";
import { renderPdf } from "../export/pdfRender";
import {
  INTRANET_TIMEOUT_MS,
  getIntranetApiBaseUrl,
  intranetAuthHeaders,
  intranetUrl,
} from "../members/intranet";
import { isTooLarge, readCapped } from "../seating/intranet";
import { sniffImageFormat } from "../seating/images";
import { assertOptimisticLock, STALE_WRITE_DATA } from "../optimisticLock";
import type { Actor } from "./actor";
import {
  findAgreementsRecord,
  isApproved,
  isFrozen,
  loadAgreementsRecordDto,
  requireRecordManager,
} from "./agreementsRecord";
import { signingChange } from "~~/shared/utils/signingChange";
import {
  AGREEMENTS_URL_PREFIX,
  checkSignedPdf,
  hasDigitalSignature,
  hasSigning,
  preparedFileName,
  readPreparedFile,
  removeStoredSigningFile as removeStored,
  signedRecordStoredName,
  signedTextVersionId,
  toSigningDto,
} from "./agreementsSignedFile";
import type { AssemblyRow } from "./assemblies";
import {
  lockDocument,
  STORED_PDF_NAME,
  storePdf,
  type DocumentRow,
  type UploadedFile,
} from "./documents";
import { recordEvent, type Executor } from "./events";

/**
 * Signing the acta de acuerdos (user's decisions of 2026-11-23), as the
 * Intranet signs its attendance certificates:
 *
 * 1. Once its own final vote approved it (and froze it), the Secretaría
 *    prepares it: the platform renders the clean consolidated text, Spanish
 *    and justified, with the visible signature of whoever certifies above
 *    their name. The image is read from the Intranet then
 *    (`GET {base}/firma-secretaria`, the account its administration marks as
 *    the Secretaría Ejecutiva's) and kept nowhere but in that PDF: it is
 *    that person's data, and it goes in the Intranet with the rest of it.
 *    Without it (none uploaded, no Intranet), the space stays blank.
 * 2. The Secretaría signs that PDF with AutoFirma from the page (PAdES, an
 *    incremental revision) or outside the platform, and uploads it. It must
 *    be the PDF prepared, byte for byte, with a digital signature appended
 *    after it as a new revision (user's decision of 2026-12-06,
 *    `checkSignedPdf`): an older download, or a PDF signed for a text
 *    since corrected, is refused (422 `signing_prepared_mismatch`), and one
 *    with no signature after the prepared bytes too (422
 *    `signing_unsigned`). Its SHA-256 goes in the event.
 * 3. The signed PDF is published: it leads the document's page and stands
 *    for the generated PDF in the documentation package.
 *
 * A record regenerated with a correction (regenerateApprovedRecord) loses
 * both PDFs through voidSigning, which leaves `document_signature_voided`
 * (`record_regenerated`) for «Avisos»: it is prepared and signed again. The
 * PDF prepared downloads with the moment it was prepared in its name
 * (preparedFileName). Files live in the upload
 * directory under random names; the prepared one is served only to the
 * Secretaría, the signed one by /api/uploads/agreements/[filename].
 */

/** The Secretaría Ejecutiva's signature: the account the Intranet marks. */
const SECRETARY_SIGNATURE_PATH = "firma-secretaria";
/** Any individual account's signature, by its Intranet id (2026-11-28). */
const signaturePathOf = (intranetId: number) => `firma/${intranetId}`;
/** The largest image read from the Intranet. */
const SIGNATURE_MAX_BYTES = 3_000_000;
const SIGNATURE_MAX_INPUT_PIXELS = 25_000_000;
/** The signature is drawn at most 200 × 72 pt: twice that is plenty. */
const SIGNATURE_BOX = { width: 800, height: 320 };
const STALE_MESSAGE =
  "El documento ha cambiado mientras tanto. Recarga e inténtalo de nuevo";

type SigningRow = typeof agreementRecordSignings.$inferSelect;

/**
 * Whose visible signature a signing's PDF carries: the Secretaría
 * Ejecutiva's (the acta de acuerdos, an acta), an individual Intranet
 * account's (a CEA office's holder), or none (a council, a sectorial).
 */
export type SignatureSource = "secretary" | number | null;

function fetchSignatureOf(
  source: SignatureSource,
): Promise<ExportImage | null> {
  if (source === null) return Promise.resolve(null);
  return fetchSignature(
    source === "secretary" ? SECRETARY_SIGNATURE_PATH : signaturePathOf(source),
  );
}

/**
 * A visible signature from the Intranet, as a PNG for the PDF (pdfmake
 * draws PNG and JPEG only), or null when there is none or it cannot be
 * read: the PDF then keeps the space blank. Never follows a redirect, never
 * logs the image.
 */
async function fetchSignature(path: string): Promise<ExportImage | null> {
  const base = getIntranetApiBaseUrl();
  if (!base) return null;
  let response: Response;
  try {
    response = await fetch(intranetUrl(base, path), {
      headers: { Accept: "image/*", ...intranetAuthHeaders() },
      redirect: "manual",
      signal: AbortSignal.timeout(INTRANET_TIMEOUT_MS),
    });
  } catch (error) {
    logWarn("agreementsSigning.signature", {
      reason: error instanceof Error ? error.name : "network",
    });
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    // 404: no account marked or no signature uploaded; anything else, an
    // Intranet without the route (deployed before it) or failing.
    if (response.status !== 404) {
      logWarn("agreementsSigning.signature", {
        reason: `status ${response.status}`,
      });
    }
    return null;
  }
  let data: Awaited<ReturnType<typeof readCapped>>;
  try {
    data = await readCapped(response, SIGNATURE_MAX_BYTES);
  } catch (error) {
    logWarn("agreementsSigning.signature", {
      reason: error instanceof Error ? error.name : "network",
    });
    return null;
  }
  if (isTooLarge(data)) {
    logWarn("agreementsSigning.signature", { reason: "too large" });
    return null;
  }
  const format = sniffImageFormat(data);
  if (format !== "png" && format !== "jpeg" && format !== "webp") {
    logWarn("agreementsSigning.signature", { reason: "not an image" });
    return null;
  }
  // Outside the try: sharp failing to load fails the preparation (logged
  // as sharp.load), never a PDF prepared without its signature (ARR-2).
  const sharp = await loadSharp();
  try {
    const { data: png, info } = await sharp(data, {
      limitInputPixels: SIGNATURE_MAX_INPUT_PIXELS,
      failOn: "error",
      animated: false,
    })
      .rotate()
      .resize(SIGNATURE_BOX.width, SIGNATURE_BOX.height, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    return {
      dataUrl: `data:image/png;base64,${png.toString("base64")}`,
      width: info.width,
      height: info.height,
    };
  } catch (error) {
    logWarn("agreementsSigning.signature", {
      reason: error instanceof Error ? error.name : "decode",
    });
    return null;
  }
}

async function loadSigningRow(
  documentId: string,
  executor: Executor = db,
): Promise<SigningRow | null> {
  const [row] = await executor
    .select()
    .from(agreementRecordSignings)
    .where(eq(agreementRecordSignings.documentId, documentId));
  return row ?? null;
}

/** The signing as the Secretaría's panel reads it. */
export async function loadSigningDto(
  document: DocumentRow,
): Promise<AgreementsRecordSigningDto | null> {
  const row = await loadSigningRow(document.id);
  return row ? toSigningDto(row, document.consolidatedVersionId) : null;
}

/** The approved, frozen record of the assembly, or a refusal. */
async function signableRecord(assembly: AssemblyRow): Promise<DocumentRow> {
  const document = await findAgreementsRecord(assembly.id);
  if (!document) fail(404, "La asamblea no tiene acta de acuerdos");
  if (
    !(await isApproved(db, document)) ||
    !(await isFrozen(db, document)) ||
    !document.consolidatedVersionId
  ) {
    fail(409, "El acta se firma una vez aprobada en su votación final");
  }
  return document;
}

/**
 * What a signing is about: the acta de acuerdos, whose text ends with its
 * own closing, or a signed document (documentSigning.ts), whose PDF gets
 * that closing for whoever signs it (user's decisions of 2026-11-26 and
 * 2026-11-28). Whose visible signature it carries, and the events each one
 * records.
 */
export interface SigningSubject {
  /** The document, already checked as signable by the caller. */
  document: DocumentRow;
  /** The closing the PDF adds after the text; null when it has its own. */
  closing: { name: string; office: string | null; formula: string } | null;
  signature: SignatureSource;
  events: { prepared: string; signed: string; removed: string };
}

const RECORD_EVENTS: SigningSubject["events"] = {
  prepared: "agreements_record_prepared",
  signed: "agreements_record_signed",
  removed: "agreements_record_signature_removed",
};

/** What decides who signs a document, as signingChange compares it. */
function signingFieldsOf(document: DocumentRow) {
  return {
    kind: document.kind,
    proponentMemberId: document.proponentMemberId,
    signed: hasSigning(document),
  };
}

/**
 * Makes the PDF to sign from the text in force, with the visible signature
 * when the Intranet has one, and keeps it for the Secretaría to download.
 * The one prepared before goes.
 */
export async function prepareForSigning(
  actor: Actor,
  assembly: AssemblyRow,
  subject: SigningSubject,
): Promise<void> {
  const { document } = subject;
  const versionId = signedTextVersionId(document)!;
  // The PDF words its approval from the final vote (by assent, unanimous):
  // a change to it while this renders makes the PDF stale.
  const voteStamp = await finalVoteStamp(db, document.finalVoteId);
  // The PDF builder, its fonts (fontkit) and MathJax load with the first
  // signed PDF, not at boot: this module is reached from a boot plugin.
  const [{ loadBrand, loadPdfFonts }, { buildDocumentPdf }] = await Promise.all(
    [import("../export/assets"), import("../export/pdfBuilder")],
  );
  const [data, signature, brand, fonts] = await Promise.all([
    buildDocumentExportData({
      assemblyId: assembly.id,
      documentId: document.id,
      requestedBy: actor.user.id,
      impersonationId: actor.impersonation?.id ?? null,
      locale: "es",
      justified: true,
      variant: "clean",
    }),
    fetchSignatureOf(subject.signature),
    loadBrand(),
    loadPdfFonts(),
    loadExportLabels("es"),
  ]);
  const { pdf } = await renderPdf(
    buildDocumentPdf(
      { ...data, signature, signingClosing: subject.closing },
      "es",
      brand,
      { justified: true },
    ),
    fonts,
  );
  const name = `${randomUUID()}.pdf`;
  await mkdir(getUploadDir(), { recursive: true });
  await writeFile(join(getUploadDir(), name), pdf);

  let previous: string | null;
  try {
    previous = await db.transaction(async (tx) => {
      const current = await lockDocument(tx, document.id);
      // Who signs it, its kind or «Se firma» changed while this rendered
      // (updateDocument voided the signing, signingChange): the PDF names
      // the signer and the kind read before, with that signer's image, and
      // must never land after the void, for the new signer to sign.
      if (
        !hasSigning(current) ||
        signingChange(signingFieldsOf(document), signingFieldsOf(current))
      ) {
        fail(409, STALE_MESSAGE, STALE_WRITE_DATA);
      }
      if (
        signedTextVersionId(current) !== versionId ||
        current.finalVoteId !== document.finalVoteId ||
        (await finalVoteStamp(tx, current.finalVoteId, true)) !== voteStamp
      ) {
        fail(409, STALE_MESSAGE, STALE_WRITE_DATA);
      }
      const row = await loadSigningRow(document.id, tx);
      const values = {
        versionId,
        preparedFile: name,
        preparedAt: new Date(),
        preparedByUserId: actor.user.id,
        preparedWithImage: signature !== null,
      };
      if (row) {
        await tx
          .update(agreementRecordSignings)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(agreementRecordSignings.documentId, document.id));
      } else {
        await tx
          .insert(agreementRecordSignings)
          .values({ documentId: document.id, ...values });
      }
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: document.id,
        documentId: document.id,
        type: subject.events.prepared,
        payload: { withImage: signature !== null },
        actor,
      });
      return row?.preparedFile ?? null;
    });
  } catch (error) {
    await removeStored(name);
    throw error;
  }
  if (previous && previous !== name) await removeStored(previous);
}

/**
 * When the final vote was last written (null without one), read FOR SHARE
 * inside a transaction so a change to it waits for this one.
 */
async function finalVoteStamp(
  executor: Executor,
  voteId: string | null,
  lock = false,
): Promise<number | null> {
  if (!voteId) return null;
  const query = executor
    .select({ updatedAt: votes.updatedAt })
    .from(votes)
    .where(eq(votes.id, voteId));
  const [row] = await (lock ? query.for("share") : query);
  return row?.updatedAt.getTime() ?? null;
}

export async function prepareRecordForSigning(
  actor: Actor,
  assembly: AssemblyRow,
): Promise<AgreementsRecordDto> {
  requireRecordManager(actor);
  const document = await signableRecord(assembly);
  await prepareForSigning(actor, assembly, {
    document,
    closing: null,
    signature: "secretary",
    events: RECORD_EVENTS,
  });
  return loadAgreementsRecordDto(assembly);
}

/**
 * The PDF prepared to sign a document, for whoever signs it to download or
 * sign; a refusal when there is none for its text in force.
 */
export async function preparedSigningFile(
  document: DocumentRow | null,
  /** «para firmar», in the language of whoever downloads it. */
  suffix: string,
): Promise<{ path: string; filename: string }> {
  const row = document ? await loadSigningRow(document.id) : null;
  if (
    !document ||
    !row?.preparedFile ||
    !STORED_PDF_NAME.test(row.preparedFile) ||
    row.versionId !== signedTextVersionId(document)
  ) {
    fail(404, "No hay nada preparado para firmar");
  }
  return {
    path: join(getUploadDir(), row.preparedFile),
    filename: preparedFileName(document.title, suffix, row.preparedAt),
  };
}

/** The record's PDF prepared to sign (preparedSigningFile). */
export async function preparedRecordFile(
  actor: Actor,
  assembly: AssemblyRow,
  suffix: string,
): Promise<{ path: string; filename: string }> {
  requireRecordManager(actor);
  return preparedSigningFile(await findAgreementsRecord(assembly.id), suffix);
}

function readUpdatedAt(value: string | undefined): string | null {
  const updatedAt = value?.trim() || null;
  if (updatedAt && Number.isNaN(new Date(updatedAt).getTime())) {
    fail(400, "Datos no válidos");
  }
  return updatedAt;
}

const UNSIGNED_MESSAGE = "El PDF no lleva ninguna firma digital";

/**
 * Publishes the signed PDF: the PDF prepared with a digital signature
 * appended (checkSignedPdf), uploaded for the version prepared (it
 * must still be the one in force). Replaces the signed one before, whose
 * file goes once this commits. `updatedAt` is the signing's lock.
 */
export async function attachSigned(
  actor: Actor,
  assembly: AssemblyRow,
  subject: SigningSubject,
  file: UploadedFile,
): Promise<void> {
  const { document } = subject;
  const updatedAt = readUpdatedAt(file.fields.updatedAt);
  // A PDF without a signature is refused before it is stored; anything that
  // is not a PDF, by storePdf.
  const isPdf = file.data.subarray(0, 5).toString("ascii") === "%PDF-";
  if (isPdf && !hasDigitalSignature(file.data)) {
    fail(422, UNSIGNED_MESSAGE, { reason: SIGNING_UNSIGNED_REASON });
  }
  const sha256 = createHash("sha256").update(file.data).digest("hex");
  const stored = await storePdf(file);
  const storedName = stored.fileUrl.split("/").pop()!;
  const fileUrl = `${AGREEMENTS_URL_PREFIX}${storedName}`;
  let previous: string | null;
  try {
    previous = await db.transaction(async (tx) => {
      const current = await lockDocument(tx, document.id);
      const [row] = await tx
        .select()
        .from(agreementRecordSignings)
        .where(eq(agreementRecordSignings.documentId, document.id))
        .for("update");
      if (!row?.preparedFile) {
        fail(409, "Prepara primero el documento para firmar");
      }
      const inForce = signedTextVersionId(current);
      if (!inForce || row.versionId !== inForce) {
        fail(409, STALE_MESSAGE, STALE_WRITE_DATA);
      }
      // The multipart `updatedAt` field may come empty: the page sends ""
      // while it read no signing.
      assertOptimisticLock(updatedAt, row.updatedAt, STALE_MESSAGE, {
        optional: true,
      });
      // The PDF prepared, read under the row's lock: a re-preparation by
      // someone else answered the 409 above first.
      const prepared = await readPreparedFile(row.preparedFile);
      if (!prepared) {
        fail(
          409,
          "Prepara de nuevo el documento para firmar",
          STALE_WRITE_DATA,
        );
      }
      const verdict = checkSignedPdf(file.data, prepared);
      if (verdict === "mismatch") {
        fail(422, "El PDF no es el preparado para firmar", {
          reason: SIGNING_PREPARED_MISMATCH_REASON,
        });
      }
      if (verdict === "unsigned") {
        fail(422, UNSIGNED_MESSAGE, { reason: SIGNING_UNSIGNED_REASON });
      }
      await tx
        .update(agreementRecordSignings)
        .set({
          signedFileUrl: fileUrl,
          signedFileName: stored.fileName,
          signedVersionId: inForce,
          signedAt: sql`now()`,
          signedByUserId: actor.user.id,
          updatedAt: sql`now()`,
        })
        .where(eq(agreementRecordSignings.documentId, document.id));
      await recordEvent(tx, {
        assemblyId: assembly.id,
        entityType: "document",
        entityId: document.id,
        documentId: document.id,
        type: subject.events.signed,
        payload: {
          fileName: stored.fileName,
          replaced: row.signedFileUrl !== null,
          // For audit: which bytes were published.
          sha256,
        },
        actor,
      });
      return signedRecordStoredName(row.signedFileUrl);
    });
  } catch (error) {
    await removeStored(storedName);
    throw error;
  }
  if (previous && previous !== storedName) await removeStored(previous);
}

export async function attachSignedRecord(
  actor: Actor,
  assembly: AssemblyRow,
  file: UploadedFile,
): Promise<AgreementsRecordDto> {
  requireRecordManager(actor);
  const document = await signableRecord(assembly);
  await attachSigned(
    actor,
    assembly,
    { document, closing: null, signature: "secretary", events: RECORD_EVENTS },
    file,
  );
  return loadAgreementsRecordDto(assembly);
}

/**
 * Takes a document's signed PDF away (the generated one stands again), and
 * removes its file once that commits. `updatedAt` is the signing's lock, as
 * the page read it (FIR-4): a PDF signed or prepared since answers 409
 * `stale_write` instead of being taken away unseen. `undefined` is a page of
 * the previous release, which sent no lock: for one release it removes
 * unchecked, and without a signed PDF does nothing, as before; an empty
 * token is still refused.
 */
export async function removeSigned(
  actor: Actor,
  assembly: AssemblyRow,
  document: DocumentRow,
  eventType: string,
  updatedAt: string | undefined,
): Promise<void> {
  const removed = await db.transaction(async (tx) => {
    // As attachSigned: the document, then the signing row.
    await lockDocument(tx, document.id);
    const [row] = await tx
      .select()
      .from(agreementRecordSignings)
      .where(eq(agreementRecordSignings.documentId, document.id))
      .for("update");
    assertOptimisticLock(updatedAt, row?.updatedAt, STALE_MESSAGE, {
      optional: updatedAt === undefined,
    });
    if (!row?.signedFileUrl) return null;
    await tx
      .update(agreementRecordSignings)
      .set({
        signedFileUrl: null,
        signedFileName: null,
        signedVersionId: null,
        signedAt: null,
        signedByUserId: null,
        updatedAt: sql`now()`,
      })
      .where(eq(agreementRecordSignings.documentId, document.id));
    await recordEvent(tx, {
      assemblyId: assembly.id,
      entityType: "document",
      entityId: document.id,
      documentId: document.id,
      type: eventType,
      payload: { fileName: row.signedFileName },
      actor,
    });
    return signedRecordStoredName(row.signedFileUrl);
  });
  await removeStored(removed);
}

export async function removeSignedRecord(
  actor: Actor,
  assembly: AssemblyRow,
  updatedAt: string | undefined,
): Promise<AgreementsRecordDto> {
  requireRecordManager(actor);
  const document = await findAgreementsRecord(assembly.id);
  if (!document) fail(404, "La asamblea no tiene acta de acuerdos");
  await removeSigned(
    actor,
    assembly,
    document,
    RECORD_EVENTS.removed,
    updatedAt,
  );
  return loadAgreementsRecordDto(assembly);
}
