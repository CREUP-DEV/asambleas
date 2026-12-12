import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AGREEMENTS_RECORD,
  DOCUMENT_VERSION_KINDS,
  FORM_CORRECTION_AUTHORS,
  GENERATED_DOCUMENT_KINDS,
  OPEN_REVISION_STATUSES,
  TRANSACTIONAL_REVISION_STATUSES,
} from "./domain";

/**
 * Closed sets declared once (ARQ-28). The values are the database's: a
 * pgEnum's order and values must stay as its migrations wrote them, or the
 * next `pnpm db:generate` emits a migration.
 */
describe("closed sets of the schema", () => {
  it("keeps the enums' values and order", () => {
    expect(TRANSACTIONAL_REVISION_STATUSES).toEqual([
      "pending_parties",
      "pending_validation",
      "applied",
      "rejected",
      "cancelled",
    ]);
    expect(DOCUMENT_VERSION_KINDS).toEqual(["draft", "base", "consolidated"]);
    expect(FORM_CORRECTION_AUTHORS).toEqual([
      "secretaria",
      "mesa",
      "authorized",
      "presenter",
    ]);
    expect(GENERATED_DOCUMENT_KINDS).toEqual([AGREEMENTS_RECORD]);
    expect(AGREEMENTS_RECORD).toBe("agreements_record");
  });

  it("lists the open inclusions as the partial unique index does", () => {
    const schema = readFileSync(
      resolve(process.cwd(), "server/db/schema/amendment.ts"),
      "utf8",
    );
    const index =
      /transactional_revisions_open_unique[\s\S]*?status in \(([^)]*)\)/.exec(
        schema,
      );
    const listed = index?.[1]
      ?.split(",")
      .map((value) => value.trim().replace(/^'|'$/g, ""));
    expect(listed).toEqual([...OPEN_REVISION_STATUSES]);
    for (const status of OPEN_REVISION_STATUSES) {
      expect(TRANSACTIONAL_REVISION_STATUSES).toContain(status);
    }
  });
});
