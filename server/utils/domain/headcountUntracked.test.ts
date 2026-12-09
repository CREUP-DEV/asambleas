import { describe, expect, it } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { correctionWithoutVersions } from "./headcountUntracked";

/** A raw statement as Postgres gets it, its whitespace folded. */
function rendered(query: SQL): string {
  return new PgDialect().sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
}

describe("correctionWithoutVersions", () => {
  it("matches an event without the revisionId key, never one with it null", () => {
    // `->` gives the jsonb null for a present null key, which is not SQL
    // NULL: only an absent key reads as SQL NULL.
    expect(rendered(correctionWithoutVersions)).toBe(
      `("events"."payload" -> 'revisionId') is null`,
    );
  });
});
