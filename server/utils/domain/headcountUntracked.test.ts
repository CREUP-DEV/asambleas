import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

// The boot backfill with the database stubbed: the statement Postgres gets,
// and what it logs.
const execute = vi.fn(
  async (_query: SQL): Promise<{ rowCount: number | null }> => ({
    rowCount: 0,
  }),
);
const logInfo = vi.fn();

vi.mock("../../db", () => ({ db: { execute } }));
vi.mock("../core/logger", () => ({
  logError: vi.fn(),
  logInfo,
  logWarn: vi.fn(),
}));

const { backfillUntrackedCorrections, correctionWithoutVersions } =
  await import("./headcountUntracked");

/** A raw statement as Postgres gets it, its whitespace folded. */
function rendered(query: SQL): string {
  return new PgDialect().sqlToQuery(query).sql.replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  execute.mockClear();
  logInfo.mockReset();
});

describe("correctionWithoutVersions", () => {
  it("matches an event without the revisionId key, never one with it null", () => {
    // `->` gives the jsonb null for a present null key, which is not SQL
    // NULL: only an absent key reads as SQL NULL.
    expect(rendered(correctionWithoutVersions)).toBe(
      `("events"."payload" -> 'revisionId') is null`,
    );
  });
});

describe("backfillUntrackedCorrections", () => {
  it("marks the counts the previous release corrected, without kept versions", async () => {
    await backfillUntrackedCorrections();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(rendered(execute.mock.calls[0]![0])).toBe(
      [
        `update "headcounts" as h`,
        `set corrected_at = e.at, corrected_untracked = true`,
        `from ( select entity_id, max(created_at) as at from "events"`,
        `where entity_type = 'headcount' and type = 'headcount_corrected'`,
        `and ("events"."payload" -> 'revisionId') is null`,
        `group by entity_id ) as e`,
        `where e.entity_id = h.id`,
        `and (h.corrected_at is null or h.corrected_at < e.at)`,
        `and not exists ( select 1 from "headcount_revisions" as r where r.headcount_id = h.id )`,
      ].join(" "),
    );
  });

  it("leaves updated_at, the corrections' lock, alone", async () => {
    await backfillUntrackedCorrections();
    expect(rendered(execute.mock.calls[0]![0])).not.toContain("updated_at");
  });

  it("returns how many it marked and logs only when there were some", async () => {
    execute.mockResolvedValueOnce({ rowCount: 2 });
    expect(await backfillUntrackedCorrections()).toBe(2);
    expect(logInfo).toHaveBeenCalledWith("headcounts.untracked_backfill", {
      counts: 2,
    });

    logInfo.mockReset();
    expect(await backfillUntrackedCorrections()).toBe(0);
    execute.mockResolvedValueOnce({ rowCount: null });
    expect(await backfillUntrackedCorrections()).toBe(0);
    expect(logInfo).not.toHaveBeenCalled();
  });
});
