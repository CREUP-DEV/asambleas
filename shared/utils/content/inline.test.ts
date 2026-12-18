import { describe, expect, it } from "vitest";
import type { Mark } from "../../types/content";
import { inlineRuns, runHref } from "./inline";

const shape = (text: string, marks: Mark[], offset = 0) =>
  inlineRuns(text, marks, offset).map((run) => ({
    text: run.text,
    on: [
      run.bold && "b",
      run.italic && "i",
      run.underline && "u",
      run.strike && "s",
      run.links.length > 0 && "a",
      run.formula && (run.formula.whole ? "f" : "f…"),
    ]
      .filter(Boolean)
      .join(""),
  }));

describe("inlineRuns", () => {
  it("cuts the text where marks start and end", () => {
    expect(
      shape("negrita y enlace", [
        { type: "bold", from: 0, to: 9 },
        { type: "link", from: 8, to: 16, href: "https://creup.es" },
      ]),
    ).toEqual([
      { text: "negrita ", on: "b" },
      { text: "y", on: "ba" },
      { text: " enlace", on: "a" },
    ]);
  });

  it("keeps a formula in one run, and says when the range cuts it", () => {
    const marks: Mark[] = [{ type: "formula", from: 4, to: 9 }];
    expect(shape("sea x^2+1 ya", marks)).toEqual([
      { text: "sea ", on: "" },
      { text: "x^2+1", on: "f" },
      { text: " ya", on: "" },
    ]);
    // A segment that starts inside the formula (offset 6): its rest only.
    expect(shape("2+1 ya", marks, 6)).toEqual([
      { text: "2+1", on: "f…" },
      { text: " ya", on: "" },
    ]);
  });

  it("gives no run for an empty text", () => {
    expect(inlineRuns("", [{ type: "bold", from: 0, to: 0 }])).toEqual([]);
  });

  it("links only to a safe address", () => {
    const [safe] = inlineRuns("x", [
      { type: "link", from: 0, to: 1, href: " https://creup.es " },
    ]);
    const [unsafe] = inlineRuns("x", [
      { type: "link", from: 0, to: 1, href: "javascript:alert(1)" },
    ]);
    expect(runHref(safe!)).toBe("https://creup.es");
    expect(runHref(unsafe!)).toBeNull();
  });
});
