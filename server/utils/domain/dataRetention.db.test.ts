import { expect, it } from "vitest";
import { describeDb } from "../../testing/db";

/**
 * Check of the retention's SQL against a real database, in `pnpm test:db`
 * (DB_TEST, server/testing/db.ts): every statement of retentionStatements
 * runs once, as the job would at this moment, inside a transaction that is
 * always rolled back, so it proves the tables, columns, parameters and row
 * counts without changing anything.
 */

class RolledBack extends Error {}

describeDb("the retention's statements, on the database", () => {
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
