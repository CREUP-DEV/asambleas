import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { ASSEMBLY_TIME_ZONE } from "~~/shared/utils/calendar";
import type {
  AgreementsRecordSignedFileDto,
  AgreementsRecordSigningDto,
  DocumentSigningDto,
} from "~~/shared/types/api";
import type { Block } from "~~/shared/types/content";
import { awaitsFinalText } from "~~/shared/utils/content/pendingPassages";
import {
  annexStart,
  isClosingFormula,
} from "~~/shared/utils/content/writtenClosing";
import { db } from "../../db";
import {
  agreementRecordSignings,
  type documentVersions,
  members,
} from "../../db/schema";
import {
  ACTA_CLOSING_FORMULA,
  DEFAULT_SECRETARY_TITLE,
  SIGNED_CLOSING_FORMULA,
} from "~~/shared/utils/agreementsRecord";
import type { DocumentRow } from "./documents";
import { logError } from "../core/logger";
import { getUploadDir, STORED_PDF_NAME } from "../core/uploadPaths";
import { actsFor, canManageDocuments, type Actor } from "./actor";
import { hasDigitalSignature } from "./agreementsRules";
import { recordEvent, type Executor } from "./events";
import { signedTextVersionId } from "./signedText";
import { AGREEMENTS_RECORD } from "~~/shared/constants/domain";

type VersionRow = typeof documentVersions.$inferSelect;

/**
 * The signed acta de acuerdos as everyone who sees the document reads it
 * (agreementsSigning.ts): served by /api/uploads/agreements/[filename], and
 * only while it signs the text in force (`consolidatedVersionId`).
 */
export const AGREEMENTS_URL_PREFIX = "/api/uploads/agreements/";

/** The stored name of a signed record's URL, or null if it is not one. */
export function signedRecordStoredName(
  fileUrl: string | null | undefined,
): string | null {
  if (!fileUrl?.startsWith(AGREEMENTS_URL_PREFIX)) return null;
  const name = fileUrl.slice(AGREEMENTS_URL_PREFIX.length);
  return STORED_PDF_NAME.test(name) ? name : null;
}

export { signedTextVersionId };

/** The signed PDF of a document for its text in force, or null. */
export async function loadSignedRecordFile(
  executor: Executor,
  document: Pick<
    DocumentRow,
    "id" | "consolidatedVersionId" | "baseVersionId" | "voted"
  >,
): Promise<AgreementsRecordSignedFileDto | null> {
  const inForce = signedTextVersionId(document);
  if (!inForce) return null;
  const [row] = await executor
    .select({
      url: agreementRecordSignings.signedFileUrl,
      name: agreementRecordSignings.signedFileName,
      versionId: agreementRecordSignings.signedVersionId,
      signedAt: agreementRecordSignings.signedAt,
    })
    .from(agreementRecordSignings)
    .where(eq(agreementRecordSignings.documentId, document.id));
  if (!row?.url || !row.signedAt || row.versionId !== inForce) {
    return null;
  }
  return {
    url: row.url,
    name: row.name ?? "documento-firmado.pdf",
    signedAt: row.signedAt.toISOString(),
  };
}

/**
 * A document signed in the platform (documentSigning.ts; user's decisions
 * of 2026-11-26 and 2026-11-28): one marked so (`signed`, by default the
 * actas, budgets and reports), as text, the platform did not write. The
 * acta de acuerdos signs on its own page.
 */
export function isSignedDocument(
  document: Pick<DocumentRow, "generated" | "format" | "signed">,
): boolean {
  return (
    document.signed === true &&
    document.generated === null &&
    document.format === "structured"
  );
}

/**
 * Whether the actor signs this document (documentSigning.ts): an acta, its
 * managers; anything else, its main presenter's accounts.
 */
export function canSignDocument(
  actor: Actor,
  document: Pick<DocumentRow, "kind" | "proponentMemberId">,
): boolean {
  return document.kind === "minutes"
    ? canManageDocuments(actor)
    : actsFor(actor, [document.proponentMemberId]);
}

/** Whether a document may carry a signed PDF that leads it. */
export function hasSigning(
  document: Pick<DocumentRow, "generated" | "format" | "signed">,
): boolean {
  return document.generated === AGREEMENTS_RECORD || isSignedDocument(document);
}

type SigningRow = typeof agreementRecordSignings.$inferSelect;

/** A signing as its signers' panel reads it, against the text in force. */
export function toSigningDto(
  row: SigningRow,
  inForce: string | null,
): AgreementsRecordSigningDto {
  return {
    prepared:
      row.preparedFile && row.preparedAt
        ? {
            at: row.preparedAt.toISOString(),
            withImage: row.preparedWithImage,
            current: inForce !== null && row.versionId === inForce,
          }
        : null,
    signed:
      row.signedFileUrl && row.signedAt
        ? {
            url: row.signedFileUrl,
            name: row.signedFileName ?? "documento-firmado.pdf",
            signedAt: row.signedAt.toISOString(),
            current: inForce !== null && row.signedVersionId === inForce,
          }
        : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A document's signing row, if it was ever prepared or signed. */
export async function loadSigningRow(
  executor: Executor,
  documentId: string,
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
  const row = await loadSigningRow(db, document.id);
  return row ? toSigningDto(row, document.consolidatedVersionId) : null;
}

/**
 * Who signs a document and how its PDF closes (user's decisions of
 * 2026-11-28): an acta, the Secretaría Ejecutiva of the roster; any other,
 * its main presenter. A CEA office signs as whoever holds it, under the
 * office's name as the roster has it («Tesorería de la Coordinadora…»);
 * a council or a sectorial, whose Intranet account is no person's, under
 * its own name and with no office line. `intranetId` is the Intranet
 * account whose signature image goes above the name, when it has one.
 * Null when nobody can sign: an acta with nobody in the Secretaría, a
 * document with no presenter.
 */
export interface SigningCloser {
  name: string;
  office: string | null;
  formula: string;
  intranetId: number | null;
  /** The acta's: the Secretaría Ejecutiva's signature, as before. */
  secretary: boolean;
}

export async function loadSigningCloser(
  executor: Executor,
  document: Pick<DocumentRow, "kind" | "proponentMemberId">,
): Promise<SigningCloser | null> {
  const columns = {
    kind: members.kind,
    name: members.name,
    holderName: members.holderName,
    intranetId: members.intranetId,
  };
  if (document.kind === "minutes") {
    const [office] = await executor
      .select(columns)
      .from(members)
      .where(and(eq(members.kind, "executive"), eq(members.acronym, "SE")));
    const name = office?.holderName?.trim();
    if (!name) return null;
    return {
      name,
      office: DEFAULT_SECRETARY_TITLE,
      formula: ACTA_CLOSING_FORMULA,
      intranetId: office!.intranetId ?? null,
      secretary: true,
    };
  }
  if (!document.proponentMemberId) return null;
  const [member] = await executor
    .select(columns)
    .from(members)
    .where(eq(members.id, document.proponentMemberId));
  if (!member) return null;
  const holder =
    member.kind === "executive" ? member.holderName?.trim() || null : null;
  return {
    name: holder ?? member.name,
    office: holder ? member.name : null,
    formula: SIGNED_CLOSING_FORMULA,
    // Only a person signs with an image: a CEA office's holder.
    intranetId: holder ? (member.intranetId ?? null) : null,
    secretary: false,
  };
}

/** How far from its end a text is read for a closing of its own. */
const CLOSING_TAIL = 12;

/**
 * Whether a text already ends with a signing formula of its own (the ones
 * a Word import takes out, isClosingFormula): one written before the
 * platform signed it (an acta of 2026-11-26, say), which a correction of
 * form takes out, as the PDF made to be signed adds it.
 */
export function endsWithClosing(blocks: readonly Block[]): boolean {
  // The annexes come after the signature: the text ends before them.
  return blocks
    .slice(0, annexStart(blocks))
    .slice(-CLOSING_TAIL)
    .some((block) => !block.cell && isClosingFormula(block.text));
}

/**
 * A document's signing for whoever may sign it: whether it can be prepared
 * (its text in force exists: approved by its final vote, or published when
 * nothing votes it; no passage pending conciliation; somebody to sign it),
 * who signs, whether its text has a closing of its own, and the signing so
 * far.
 */
export async function loadDocumentSigning(
  executor: Executor,
  document: Pick<
    DocumentRow,
    | "id"
    | "kind"
    | "status"
    | "voted"
    | "proponentMemberId"
    | "consolidatedVersionId"
    | "baseVersionId"
  >,
  text: Pick<
    VersionRow,
    "blocks" | "pendingPassages" | "unappliedAmendments"
  > | null,
  finalVote: { result: string | null; voidedAt?: Date | null } | null,
): Promise<DocumentSigningDto> {
  const [rows, closer] = await Promise.all([
    executor
      .select()
      .from(agreementRecordSignings)
      .where(eq(agreementRecordSignings.documentId, document.id)),
    loadSigningCloser(executor, document),
  ]);
  const inForce = signedTextVersionId(document);
  const textReady = document.voted
    ? inForce !== null &&
      finalVote?.result === "approved" &&
      !finalVote.voidedAt
    : inForce !== null;
  return {
    // What preparing it checks (documentSigning.ts), so the panel never
    // offers a step that is refused.
    ready:
      textReady &&
      text !== null &&
      document.status === "published" &&
      closer !== null &&
      !awaitsFinalText(text),
    closingInText: text ? endsWithClosing(text.blocks) : false,
    signer: closer?.name ?? null,
    image: closer ? closer.secretary || closer.intranetId !== null : false,
    state: rows[0] ? toSigningDto(rows[0], inForce) : null,
  };
}

// The signed PDF uploaded ----------------------------------------------------

// Whether a PDF carries a digital signature: a pure rule, in
// agreementsRules.ts (ARQ-29); re-exported for this module's callers.
export { hasDigitalSignature };

/**
 * Whether a signed PDF is the one prepared plus at least one revision
 * appended to it (user's decision of 2026-12-06): a PAdES signature, as
 * AutoFirma makes it (`alwaysCreateRevision`) and any signer that keeps the
 * file, leaves the prepared bytes untouched at its start. Read only
 * through checkSignedPdf, with the signature it wants in what was appended.
 */
export function startsWithPrepared(
  uploaded: Uint8Array,
  prepared: Uint8Array,
): boolean {
  return (
    prepared.byteLength > 0 &&
    uploaded.byteLength > prepared.byteLength &&
    Buffer.from(
      uploaded.buffer,
      uploaded.byteOffset,
      prepared.byteLength,
    ).equals(
      Buffer.from(prepared.buffer, prepared.byteOffset, prepared.byteLength),
    )
  );
}

/**
 * How a PDF uploaded as signed stands against the one prepared (user's
 * decision of 2026-12-06): "ok" when it is the prepared PDF with a
 * revision appended that carries a digital signature (startsWithPrepared,
 * then the signature dictionary in the appended bytes, never in the
 * prepared ones: a text may hold "/ByteRange ["), "mismatch" when it is
 * not that PDF, "unsigned" when nothing appended signs it. The one place
 * the rule lives, both halves together, so relaxing it (a signer that
 * rewrites the file) means changing this function alone; attachSigned
 * (agreementsSigning.ts) answers its 422s from it.
 */
export function checkSignedPdf(
  uploaded: Uint8Array,
  prepared: Uint8Array,
): "ok" | "mismatch" | "unsigned" {
  if (!startsWithPrepared(uploaded, prepared)) return "mismatch";
  return hasDigitalSignature(uploaded.subarray(prepared.byteLength))
    ? "ok"
    : "unsigned";
}

const PREPARED_AT_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: ASSEMBLY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * The name the PDF prepared to sign downloads with (user's decision of
 * 2026-12-06): the title, «para firmar» in the reader's language and when
 * it was prepared, in Madrid time and with "." for ":" (a Windows file
 * name), «Presupuesto 2027 (para firmar, 2026-12-06 10.42).pdf», so an old
 * download never passes for the current one. Without that moment, the
 * title and the suffix alone.
 */
export function preparedFileName(
  title: string,
  suffix: string,
  preparedAt: Date | null,
): string {
  if (!preparedAt || Number.isNaN(preparedAt.getTime())) {
    return `${title} (${suffix}).pdf`;
  }
  const part = Object.fromEntries(
    PREPARED_AT_FORMAT.formatToParts(preparedAt).map((p) => [p.type, p.value]),
  );
  const at = `${part.year}-${part.month}-${part.day} ${part.hour}.${part.minute}`;
  return `${title} (${suffix}, ${at}).pdf`;
}

/** The bytes of a stored prepared PDF, or null when it is gone. */
export async function readPreparedFile(
  name: string | null,
): Promise<Buffer | null> {
  if (!name || !STORED_PDF_NAME.test(name)) return null;
  try {
    return await readFile(join(getUploadDir(), name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

// Clearing a signing ------------------------------------------------------

/** Files a cleared signing leaves behind, removed once that commits. */
export interface SigningFiles {
  prepared: string | null;
  signed: string | null;
}

/**
 * Takes both PDFs away from a signing (a new version of the text, or of
 * its approval), inside the caller's transaction. Answers the files to
 * remove once that commits. Called only from this file (voidSigning,
 * discardSigning; signingWrites.test.ts): a path that takes a signature
 * away goes through voidSigning, which tells whoever signs it.
 */
export async function clearSigning(
  tx: Executor,
  documentId: string,
): Promise<SigningFiles> {
  const [row] = await tx
    .select()
    .from(agreementRecordSignings)
    .where(eq(agreementRecordSignings.documentId, documentId));
  if (!row) return { prepared: null, signed: null };
  await tx
    .update(agreementRecordSignings)
    .set({
      versionId: null,
      preparedFile: null,
      preparedAt: null,
      preparedByUserId: null,
      preparedWithImage: false,
      signedFileUrl: null,
      signedFileName: null,
      signedVersionId: null,
      signedAt: null,
      signedByUserId: null,
      updatedAt: sql`now()`,
    })
    .where(eq(agreementRecordSignings.documentId, documentId));
  return {
    prepared: row.preparedFile,
    signed: signedRecordStoredName(row.signedFileUrl),
  };
}

/** Removes one stored signing PDF, best effort. */
export async function removeStoredSigningFile(
  name: string | null,
): Promise<void> {
  if (!name || !STORED_PDF_NAME.test(name)) return;
  try {
    await unlink(join(getUploadDir(), name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      logError("agreementsSigning.remove", error);
    }
  }
}

/** Best-effort removal of the files a cleared signing left. */
export async function removeSigningFiles(files: SigningFiles): Promise<void> {
  await removeStoredSigningFile(files.prepared);
  await removeStoredSigningFile(files.signed);
}

/**
 * Takes away the leftovers of a signing nobody can see, with no event: a
 * document whose «Se firma» was turned off before 2026-12-06 kept its
 * signing row, and turning it on again must not bring that old signed PDF
 * (or a PDF prepared for another signer) back (updateDocument); and a
 * document being deleted (removeDocument), whose row goes by cascade but
 * whose PDFs would stay on disk (FIR-6). Answers the files to remove once
 * the transaction commits.
 */
export function discardSigning(
  tx: Executor,
  documentId: string,
): Promise<SigningFiles> {
  return clearSigning(tx, documentId);
}

/** The event that tells whoever signs a document to sign it again. */
export const SIGNATURE_VOIDED_EVENT = "document_signature_voided";

/**
 * Why a signed text lost its signature (SIGNATURE_VOIDED_EVENT): its text
 * or its approval changed (a correction of form, the final vote annulled,
 * its unanimity), the acta de acuerdos was regenerated, or the data that
 * decide who signs it changed (`signingChange` in
 * shared/utils/signingChange.ts: another signer, another kind, «Se firma»
 * turned off).
 */
export type SignatureVoidReason =
  | "form_correction"
  | "final_vote_annulled"
  | "unanimity_changed"
  | "record_regenerated"
  | "signer_changed"
  | "kind_changed"
  | "signing_disabled";

/**
 * Takes both PDFs away from a document's signing, inside the caller's
 * transaction, when what they were made of changed: its text in force or
 * its approval, the acta de acuerdos regenerated, or who signs it, its kind
 * or whether it is signed (SignatureVoidReason). A published signature
 * leaves an event (SIGNATURE_VOIDED_EVENT) whoever signs it reads in
 * «Avisos» (signedByMember; nobody, once it is no longer signed). Answers
 * the files to remove once that commits (removeAllSigningFiles), or null
 * when the document had nothing prepared nor signed.
 */
export async function voidSigning(
  tx: Executor,
  target: { assemblyId: string; documentId: string },
  actor: Actor,
  reason: SignatureVoidReason,
): Promise<SigningFiles | null> {
  const [row] = await tx
    .select({
      prepared: agreementRecordSignings.preparedFile,
      signed: agreementRecordSignings.signedFileUrl,
      signedName: agreementRecordSignings.signedFileName,
    })
    .from(agreementRecordSignings)
    .where(eq(agreementRecordSignings.documentId, target.documentId))
    .for("update");
  if (!row || (!row.prepared && !row.signed)) return null;
  const files = await clearSigning(tx, target.documentId);
  if (row.signed) {
    await recordEvent(tx, {
      assemblyId: target.assemblyId,
      entityType: "document",
      entityId: target.documentId,
      documentId: target.documentId,
      type: SIGNATURE_VOIDED_EVENT,
      payload: { reason, fileName: row.signedName },
      actor,
    });
  }
  return files;
}

/** Removes the files voidSigning left, once the transaction committed. */
export async function removeAllSigningFiles(
  list: readonly (SigningFiles | null)[],
): Promise<void> {
  for (const files of list) if (files) await removeSigningFiles(files);
}
