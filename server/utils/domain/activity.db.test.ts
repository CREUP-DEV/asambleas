import { beforeAll, expect, it, vi } from "vitest";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { describeDb, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";

/**
 * Check of the activity SQL against a real database (the UNION ALL, the
 * keyset and every filter combination the unit tests only render), in
 * `pnpm test:db` (DB_TEST, server/testing/db.ts). It reads the seeded log
 * (the demo's events, the RBAC seed's audit rows) and makes an account with
 * two audit rows of its own, so its tabs have a second page, and one ended
 * impersonation with two audit rows; it deletes them again. The sweep GET
 * /api/admin/impersonations runs closes impersonations already past their
 * expiry.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("../auth/rbac", () => ({
  getEffectivePermissions: vi.fn(),
  isAdmin: (name: string | null | undefined) => name === "Admin",
}));

type UserRow = {
  id: string;
  name: string;
  email: string;
  memberId: string | null;
};

describeDb("activity SQL on the database", () => {
  const load = async () => {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const activity = await import("./activity");
    const { decodeActivityCursor } =
      await import("~~/shared/utils/schemas/activity");
    return { db, schema, activity, decodeActivityCursor };
  };

  const data = useScratchData();
  let user: UserRow;

  beforeAll(async () => {
    const { db, schema } = await load();
    const { eq } = await import("drizzle-orm");
    const { recordAudit } = await import("./audit");
    const { id } = await data.user({ name: "Prueba de la actividad" });
    [user] = (await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, id))) as unknown as [UserRow];
    // Two rows by the account (on itself, so cleanup takes them).
    for (const variant of ["base", "consolidated"]) {
      await recordAudit(db, {
        actor: { userId: id },
        action: "user.permissions_set",
        targetType: "user",
        targetId: id,
        after: { variant },
      });
    }
  });

  /** testActor, imported only when the suite runs (it loads the database). */
  async function actorOf(
    user: { id: string; name: string; email: string; memberId: string | null },
    isAdmin: boolean,
  ): Promise<Actor> {
    const { testActor } = await import("../../testing/actor");
    return testActor({
      id: user.id,
      user: { name: user.name, email: user.email },
      role: isAdmin ? SYSTEM_ROLES.ADMIN : null,
      memberId: user.memberId ?? "zzzzzzzzzzzzzzzzzzzzzzzz",
    });
  }

  it("runs every tab and pages without repeating rows", async () => {
    const { activity, decodeActivityCursor } = await load();
    for (const isAdmin of [false, true]) {
      const actor = await actorOf(user, isAdmin);
      for (const tab of ["by", "to", "access", "member"] as const) {
        const page = await activity.loadMeActivity(actor, {
          tab,
          limit: 50,
          category: tab === "by" ? ["document", "other", "access"] : undefined,
          from: "2000-01-01T00:00:00Z",
          to: "2100-01-01T00:00:00Z",
        });
        expect(Array.isArray(page.items)).toBe(true);
        expect(Array.isArray(page.recentImpersonations)).toBe(true);
      }

      const first = await activity.loadMeActivity(actor, {
        tab: "by",
        limit: 1,
      });
      expect(first.nextCursor).not.toBeNull();
      if (first.nextCursor) {
        const cursor = decodeActivityCursor(first.nextCursor)!;
        expect(cursor.at).toMatch(/\.\d{6}Z$/);
        const second = await activity.loadMeActivity(actor, {
          tab: "by",
          limit: 1,
          cursor,
        });
        expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
      }
    }
  });

  it("runs the Admin log with its filters", async () => {
    const { db, schema, activity, decodeActivityCursor } = await load();
    const [assembly] = await db
      .select({
        number: schema.assemblies.number,
        type: schema.assemblies.type,
      })
      .from(schema.assemblies)
      .limit(1);

    // Paging through the whole log reads every row once, newest first. Up to
    // a second ago only, so a development server writing meanwhile changes
    // neither the count nor the pages (`to` is exclusive, as the count).
    const { sql } = await import("drizzle-orm");
    const before = new Date(Date.now() - 1000).toISOString();
    const totals = await db.execute<{ total: string }>(
      sql`select (select count(*) from events where created_at < ${before}::timestamptz) + (select count(*) from audit_log where created_at < ${before}::timestamptz) + (select count(*) from impersonations where started_at < ${before}::timestamptz) as total`,
    );
    // Small pages for the keyset's boundaries (a few only: each page also
    // runs the lookups, so a clone of production, some 9 000 rows, took
    // minutes at three rows a page), then the whole log at the largest page
    // the route accepts.
    const { ADMIN_ACTIVITY_MAX_LIMIT } =
      await import("~~/shared/constants/activity");
    const walk = async (limit: number, maxPages: number) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await activity.loadAdminActivity({
          limit,
          to: before,
          ...(cursor ? { cursor: decodeActivityCursor(cursor)! } : {}),
        });
        expect(page.items.length).toBeLessThanOrEqual(limit);
        seen.push(...page.items.map((item) => `${item.kind}:${item.id}`));
        const times = page.items.map((item) => item.at);
        expect([...times].sort().reverse()).toEqual(times);
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < maxPages);
      expect(new Set(seen).size).toBe(seen.length);
      return seen;
    };
    const small = await walk(3, 4);
    const seen = await walk(ADMIN_ACTIVITY_MAX_LIMIT, Number.POSITIVE_INFINITY);
    expect(seen.slice(0, small.length)).toEqual(small);
    expect(seen.length).toBe(Number(totals.rows[0]!.total));

    const plans = [
      { actor: user.id },
      { target: user.id },
      { user: user.id, impersonated: false },
      { member: "zzzzzzzzzzzzzzzzzzzzzzzz" },
      { action: ["assembly_created", "role.assign", "impersonation.session"] },
      { category: ["document" as const, "other" as const] },
      { kind: ["audit" as const], source: ["user" as const, "auth" as const] },
      { impersonated: true, impersonation: "zzzzzzzzzzzzzzzzzzzzzzzz" },
      { q: "a_%" },
      { from: "2000-01-01T00:00:00Z", to: "2100-01-01T00:00:00Z" },
      ...(assembly
        ? [{ assembly: `${assembly.number}-${assembly.type.toLowerCase()}` }]
        : []),
    ];
    for (const plan of plans) {
      const page = await activity.loadAdminActivity({ limit: 20, ...plan });
      expect(Array.isArray(page.items)).toBe(true);
    }

    for (const active of [undefined, true, false]) {
      const page = await activity.loadAdminImpersonations({
        limit: 5,
        active,
        admin: active === false ? user.id : undefined,
      });
      expect(Array.isArray(page.items)).toBe(true);
    }

    // Lookups of rows whose document and amendment no longer exist.
    const lookups = await activity.loadActivityLookups([
      {
        kind: "event",
        id: "zzzzzzzzzzzzzzzzzzzzzzzz",
        at: "2026-01-01T00:00:00.000000Z",
        action: "amendment_deleted",
        source: "user",
        actorUserId: user.id,
        actorMemberId: null,
        impersonationId: null,
        assemblyId: null,
        targetType: "amendment",
        targetId: "yyyyyyyyyyyyyyyyyyyyyyyy",
        payload: {},
        ipAddress: null,
        userAgent: null,
        approximate: null,
      },
      {
        kind: "audit",
        id: "xxxxxxxxxxxxxxxxxxxxxxxx",
        at: "2026-01-01T00:00:00.000000Z",
        action: "export.request",
        source: "user",
        actorUserId: user.id,
        actorMemberId: null,
        impersonationId: null,
        assemblyId: null,
        targetType: "document",
        targetId: "wwwwwwwwwwwwwwwwwwwwwwww",
        payload: { before: null, after: null },
        ipAddress: null,
        userAgent: null,
        approximate: null,
      },
    ]);
    expect(lookups.amendments.size).toBe(0);
    expect(lookups.users.get(user.id)).toBeDefined();
    // The whole log plus every filter: on a clone of production that can
    // take longer than the 30 s given to a test that hangs.
  }, 180_000);

  it("lists an impersonation with what was done under it", async () => {
    const { db, schema, activity } = await load();
    const { eq } = await import("drizzle-orm");
    const { recordAudit } = await import("./audit");
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const [row] = await db
      .insert(schema.impersonations)
      .values({
        adminUserId: user.id,
        targetUserId: user.id,
        sessionId: "activity-db-test",
        reason: "activity.db.test",
        startedAt,
        expiresAt: new Date(startedAt.getTime() + 60 * 60 * 1000),
        endedAt: new Date(startedAt.getTime() + 30 * 60 * 1000),
        endReason: "stopped",
        ipAddress: "192.0.2.10",
      })
      .returning({ id: schema.impersonations.id });
    const id = row!.id;
    try {
      const actor = { userId: user.id, impersonationId: id };
      // Its own row (not counted) and one change done under it (counted).
      await recordAudit(db, {
        actor,
        action: "impersonation.start",
        targetType: "user",
        targetId: user.id,
        after: { reason: "activity.db.test" },
      });
      await recordAudit(db, {
        actor,
        action: "export.request",
        targetType: "document",
        targetId: "wwwwwwwwwwwwwwwwwwwwwwww",
        after: { variant: "base" },
      });

      const page = await activity.loadAdminImpersonations({
        limit: 50,
        target: user.id,
      });
      const item = page.items.find((entry) => entry.id === id);
      expect(item).toMatchObject({
        reason: "activity.db.test",
        endReason: "stopped",
        active: false,
        ipAddress: "192.0.2.10",
        actionCount: 1,
        admin: { id: user.id },
        target: { id: user.id },
      });
      expect(item!.target).toHaveProperty("member");
      expect(item!.target).toHaveProperty("role");

      const log = await activity.loadAdminActivity({
        limit: 50,
        impersonation: id,
      });
      expect(log.items.map((entry) => entry.action).sort()).toEqual([
        "export.request",
        "impersonation.session",
        "impersonation.start",
      ]);
    } finally {
      await db
        .delete(schema.auditLog)
        .where(eq(schema.auditLog.impersonationId, id));
      await db
        .delete(schema.impersonations)
        .where(eq(schema.impersonations.id, id));
    }
  });
});
