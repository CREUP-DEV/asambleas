import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DOCUMENT_SUMMARY_MAX_LENGTH,
  DOCUMENT_TITLE_MAX_LENGTH,
  FINAL_VOTE_ANNUL_NOTE_MAX_LENGTH,
} from "./document";
import {
  documentUpdateSchema,
  finalVoteAnnulSchema,
} from "../utils/schemas/document";

/**
 * A limit the server applies has one exported name in `shared/`, and the
 * client's fields read it (ARQ-18): the schemas cut where the name says, and
 * no input of the client writes its `maxlength` as a number.
 */
describe("named length limits (ARQ-18)", () => {
  const updatedAt = "2026-12-12T10:00:00.000Z";

  it("a document's title and summary stop at their named limits", () => {
    const title = (length: number) =>
      documentUpdateSchema.safeParse({ updatedAt, title: "a".repeat(length) })
        .success;
    expect(title(DOCUMENT_TITLE_MAX_LENGTH)).toBe(true);
    expect(title(DOCUMENT_TITLE_MAX_LENGTH + 1)).toBe(false);

    const summary = (length: number) =>
      documentUpdateSchema.safeParse({
        updatedAt,
        summary: "a".repeat(length),
      }).success;
    expect(summary(DOCUMENT_SUMMARY_MAX_LENGTH)).toBe(true);
    expect(summary(DOCUMENT_SUMMARY_MAX_LENGTH + 1)).toBe(false);
  });

  it("the note of an annulled final vote stops at its named limit", () => {
    const note = (length: number) =>
      finalVoteAnnulSchema.safeParse({ updatedAt, note: "a".repeat(length) })
        .success;
    expect(note(FINAL_VOTE_ANNUL_NOTE_MAX_LENGTH)).toBe(true);
    expect(note(FINAL_VOTE_ANNUL_NOTE_MAX_LENGTH + 1)).toBe(false);
  });

  it("no field of the client writes its maxlength as a number", () => {
    const root = join(process.cwd(), "app");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".vue")) files.push(path);
      }
    };
    walk(root);
    const offenders = files.flatMap((path) =>
      /\bmaxlength="\d|:maxlength="\s*\d/i.test(readFileSync(path, "utf8"))
        ? [relative(process.cwd(), path)]
        : [],
    );
    expect(offenders).toEqual([]);
  });
});
