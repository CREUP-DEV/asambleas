import { describe, expect, it } from "vitest";
import { hasDigitalSignature } from "./agreementsRules";

const pdf = (body: string) => new Uint8Array(Buffer.from(body, "latin1"));

describe("hasDigitalSignature (ARQ-29)", () => {
  it("finds no signature in a PDF without a signature dictionary", () => {
    expect(
      hasDigitalSignature(pdf("%PDF-1.7\n1 0 obj << /Type /Catalog >>\n%%EOF")),
    ).toBe(false);
  });

  it("finds the signature dictionary's byte range", () => {
    expect(
      hasDigitalSignature(
        pdf(
          "%PDF-1.7\n5 0 obj << /Type /Sig /ByteRange [0 120 840 200] /Contents <00> >>\n%%EOF",
        ),
      ),
    ).toBe(true);
    // With no space before the bracket, too.
    expect(hasDigitalSignature(pdf("<< /ByteRange[0 1 2 3] >>"))).toBe(true);
  });

  it("reads the bytes, not the PDF's structure: a stream that writes the words counts", () => {
    // The known false positive: a text stream that happens to hold
    // «/ByteRange [». The check is a quick filter beside the revision
    // check (checkSignedPdf), never a signature validation.
    expect(
      hasDigitalSignature(
        pdf("4 0 obj << /Length 20 >> stream\n(/ByteRange [) Tj\nendstream"),
      ),
    ).toBe(true);
  });

  it("reads a view into a larger buffer by its own bounds", () => {
    const whole = Buffer.from("/ByteRange [ %PDF-1.7 unsigned", "latin1");
    expect(hasDigitalSignature(whole.subarray(13))).toBe(false);
  });
});
