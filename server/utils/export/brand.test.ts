import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BRAND_RED,
  CONTENT_WIDTH,
  PAGE_WIDTH,
  QUOTE_GREY,
  TEMPLATE_MARGINS,
} from "./brand";
import { EMAIL_COLORS } from "../notifications/template";

/**
 * The identity is named once (ARQ-35): the exports' colours are the app's
 * tokens, and the email's primary is the same burgundy.
 */
describe("brand", () => {
  const css = readFileSync(
    resolve(process.cwd(), "app/assets/css/main.css"),
    "utf8",
  );
  const token = (name: string) =>
    new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})\\s*;`, "i")
      .exec(css)?.[1]
      ?.toLowerCase();

  it("takes its colours from the app's tokens", () => {
    expect(token("creup-red-900")).toBe(BRAND_RED);
    expect(token("creup-dark-gray-900")).toBe(QUOTE_GREY);
  });

  it("gives the email the same burgundy", () => {
    expect(EMAIL_COLORS.primary).toBe(BRAND_RED);
  });

  it("measures the text column between the margins", () => {
    expect(CONTENT_WIDTH).toBe(
      PAGE_WIDTH - TEMPLATE_MARGINS[0] - TEMPLATE_MARGINS[2],
    );
  });
});
