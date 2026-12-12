/**
 * Pure rules of the signed actas (ARQ-29), out of the modules that read the
 * database and the disk (agreementsSignedFile.ts, agreementsSigning.ts, which
 * re-export or import them): no runtime import, like speakersRules.ts, so
 * their tests need no stub of the database.
 */

/** What a PDF needs to carry a digital signature. */
const SIGNATURE_DICTIONARY = /\/ByteRange\s*\[/;

/** Whether a PDF carries a digital signature (a signature dictionary). */
export function hasDigitalSignature(pdf: Uint8Array): boolean {
  return SIGNATURE_DICTIONARY.test(
    Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString("latin1"),
  );
}
