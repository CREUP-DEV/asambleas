import { afterAll, describe, expect, it } from "vitest";

/**
 * Opt-in check of the retention's SQL against a real database: every
 * statement of retentionStatements runs once, as the job would at this
 * moment, inside a transaction that is always rolled back, so it proves the
 * tables, columns, parameters and row counts without changing anything:
 *
 *   RETENTION_DB_TEST=1 pnpm exec vitest run server/utils/domain/dataRetention.db.test.ts
 *
 * Skipped otherwise, and nothing touching the database is imported then.
 */

const enabled = Boolean(process.env.RETENTION_DB_TEST);

class RolledBack extends Error {}

describe.skipIf(!enabled)("the retention's statements, on the database", () => {
  afterAll(async () => {
    if (!enabled) return;
    const { db } = await import("../../db");
    await db.$client.end();
  });

  it("runs each statement and rolls it back", { timeout: 60_000 }, async () => {
    const { db } = await import("../../db");
    const { retentionCutoffs, retentionStatements, RETENTION_BATCH_ROWS } =
      await import("./dataRetention");
    const statements = retentionStatements(retentionCutoffs(new Date()));
    for (const [step, statement] of Object.entries(statements)) {
      const seen: { count: number | null } = { count: null };
      await expect(
        db.transaction(async (tx) => {
          const result = await tx.execute(statement);
          seen.count = result.rowCount;
          throw new RolledBack(step);
        }),
      ).rejects.toBeInstanceOf(RolledBack);
      expect(typeof seen.count, step).toBe("number");
      expect(seen.count ?? Infinity, step).toBeLessThanOrEqual(
        RETENTION_BATCH_ROWS,
      );
    }
  });
});
