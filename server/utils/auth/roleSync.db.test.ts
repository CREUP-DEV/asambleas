import { expect, it } from "vitest";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { describeDb } from "../../testing/db";

/**
 * Check of currentRoleGivenByHand against a real database, in
 * `pnpm test:db` (DB_TEST, server/testing/db.ts): the jsonb filter that
 * skips the rows leaving the role as it was, inside a relational findFirst,
 * and its order (created_at, id, descending), which the unit tests only
 * stub. It writes audit rows for an account id no user has, each in its own
 * statement so their created_at differ as they do between requests, and
 * deletes them again.
 */
describeDb("a role given by hand, on the database", () => {
  it(
    "finds the last role change past rows that left the role as it was",
    { timeout: 60_000 },
    async () => {
      const { db } = await import("../../db");
      const { auditLog } = await import("../../db/schema");
      const { and, eq } = await import("drizzle-orm");
      const { AUDIT_ACTIONS } = await import("~~/shared/constants/activity");
      const { recordAudit } = await import("../domain/audit");
      const { currentRoleGivenByHand } = await import("./roleSync");

      const userId = `rolesync-db-test-${Date.now().toString(36)}`;
      const write = (
        action: Parameters<typeof recordAudit>[1]["action"],
        before: Record<string, unknown> | null,
        after: Record<string, unknown> | null,
      ) =>
        recordAudit(db, {
          actor: null,
          action,
          targetType: "user",
          targetId: userId,
          before,
          after,
        });
      const given = (roleName: string) =>
        currentRoleGivenByHand(db, userId, roleName);

      try {
        // The sync made the account Otro, then the Secretaría gave Asociado.
        await write(
          AUDIT_ACTIONS.USER_ROLE_SYNC,
          { roleName: null, externalRole: null },
          { roleName: SYSTEM_ROLES.OTRO, externalRole: "Otros" },
        );
        expect(await given(SYSTEM_ROLES.OTRO)).toBe(false);
        await write(
          AUDIT_ACTIONS.ROLE_ASSIGN,
          { roleId: "r-otro", roleName: SYSTEM_ROLES.OTRO },
          { roleId: "r-asociado", roleName: SYSTEM_ROLES.ASOCIADO },
        );
        expect(await given(SYSTEM_ROLES.ASOCIADO)).toBe(true);

        // A sync that only moved the intranet data, and a user.created row
        // (it carries no roleName), come later and are skipped.
        await write(
          AUDIT_ACTIONS.USER_ROLE_SYNC,
          { roleName: SYSTEM_ROLES.ASOCIADO, externalName: "Antes" },
          { roleName: SYSTEM_ROLES.ASOCIADO, externalName: "Después" },
        );
        await write(AUDIT_ACTIONS.USER_CREATED, null, {
          name: "Representante",
        });
        expect(await given(SYSTEM_ROLES.ASOCIADO)).toBe(true);

        // A sync that moved the role is the last change now.
        await write(
          AUDIT_ACTIONS.USER_ROLE_SYNC,
          { roleName: SYSTEM_ROLES.ASOCIADO, externalRole: "Otros" },
          { roleName: SYSTEM_ROLES.CEA, externalRole: "CEA" },
        );
        expect(await given(SYSTEM_ROLES.CEA)).toBe(false);
        expect(await given(SYSTEM_ROLES.ASOCIADO)).toBe(false);

        // A Moderador returned to Otro by hand is handed back to the
        // intranet: not a hand fix.
        await write(
          AUDIT_ACTIONS.ROLE_ASSIGN,
          { roleId: "r-cea", roleName: SYSTEM_ROLES.CEA },
          { roleId: "r-moderador", roleName: SYSTEM_ROLES.MODERADOR },
        );
        await write(
          AUDIT_ACTIONS.ROLE_ASSIGN,
          { roleId: "r-moderador", roleName: SYSTEM_ROLES.MODERADOR },
          { roleId: "r-otro", roleName: SYSTEM_ROLES.OTRO },
        );
        expect(await given(SYSTEM_ROLES.OTRO)).toBe(false);
      } finally {
        await db
          .delete(auditLog)
          .where(
            and(eq(auditLog.targetType, "user"), eq(auditLog.targetId, userId)),
          );
      }
    },
  );
});
