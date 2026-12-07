import type { DocumentKind } from "../constants/domain";

/**
 * Why a change to a signed document's data takes its signing away (user's
 * decision of 2026-12-06): «Se firma» turned off, another signer (the main
 * presenter of anything but an acta, or the kind turning a document into an
 * acta or out of one), or another kind with the same signer (the PDF prints
 * the kind on its band and cover). The server voids the signing with it
 * (`updateDocument`, `voidSigning`) and the metadata form warns before
 * saving, both from this one rule.
 */
export type SigningChange =
  | "signer_changed"
  | "kind_changed"
  | "signing_disabled";

/**
 * What decides who signs a document: its kind (an acta is certified by the
 * Secretaría Ejecutiva), its main presenter (who signs anything else) and
 * whether it is signed at all (`signed`, false for a PDF).
 */
export interface SigningFields {
  kind: DocumentKind;
  proponentMemberId: string | null;
  signed: boolean;
}

/** Who signs a document with those fields: an acta's office, or a member. */
function signerOf(fields: SigningFields): string {
  return fields.kind === "minutes"
    ? "minutes"
    : `member:${fields.proponentMemberId ?? ""}`;
}

/**
 * Why going from `before` to `after` takes a document's signing away, or
 * null when it keeps it. Compares the values it ends with, never which
 * fields were sent: a presenter's kind change rewrites «Se firma» to the
 * kind's default, which counts only when it differs. A document that was
 * not signed loses nothing. Co-presenters, the title and the rest never
 * count: they do not change who signs.
 */
export function signingChange(
  before: SigningFields,
  after: SigningFields,
): SigningChange | null {
  if (!before.signed) return null;
  if (!after.signed) return "signing_disabled";
  if (signerOf(before) !== signerOf(after)) return "signer_changed";
  if (before.kind !== after.kind) return "kind_changed";
  return null;
}
