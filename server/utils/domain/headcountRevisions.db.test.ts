import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HeadcountBody, HeadcountDto } from "~~/shared/types/api";
import type { AssemblyRow } from "./assemblies";
import type { Actor } from "./actor";

/**
 * Opt-in check of the versions a headcount correction keeps, against a real
 * database, end to end through the domain (recordHeadcount, updateHeadcount
 * and loadHeadcountHistory):
 *
 *   HEADCOUNT_DB_TEST=1 DATABASE_URL=postgres://drive_scratch:drive_scratch@localhost:5433/headcount_scratch \
 *     pnpm exec vitest run server/utils/domain/headcountRevisions.db.test.ts --maxWorkers=1
 *
 * Only on a scratch or test database: it refuses to run (beforeAll throws)
 * unless a segment of the database's name in DATABASE_URL is `scratch` or
 * `test` (`headcount_scratch`), with every migration applied. A new count
 * lists every active asociado and sectorial of the database, so give it a
 * database of its own, one no other test fills with members. It makes its
 * own fixtures: an account (the Mesa), three asociados and a sectorial with
 * made-up acronyms, and an AGO in session numbered from 91000 up, where it
 * takes a count. It corrects that count (its note changed, then put back,
 * once with no change, then who was there), reads its history, and checks
 * the optimistic lock. At the end it deletes the assembly with everything it
 * held, its events and audit rows included, the members and the account.
 * Skipped otherwise, and nothing touching the database is imported then.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const enabled = Boolean(process.env.HEADCOUNT_DB_TEST);

/** The database's name in DATABASE_URL, or null when it has none. */
function databaseName(): string | null {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

function isScratch(name: string | null): name is string {
  // A whole segment of the name (`headcount_scratch`, `creup_test`), never
  // a word that only contains it (`creup_latest`).
  return name !== null && /(^|[_-])(scratch|test)([_-]|$)/i.test(name);
}

describe.skipIf(!enabled)("headcount revisions on the database", () => {
  const stamp = Date.now().toString(36).toUpperCase();
  let userId = "";
  let actor: Actor;
  let assembly: AssemblyRow;
  const memberIds: string[] = [];
  /** Three asociados (they vote) and a sectorial (it only attends). */
  let a1 = "";
  let a2 = "";
  let a3 = "";
  let sectorial = "";

  beforeAll(async () => {
    const name = databaseName();
    if (!isScratch(name)) {
      throw new Error(
        `headcountRevisions.db.test.ts runs only on a scratch or test database (DATABASE_URL names ${name ?? "none"})`,
      );
    }
    const { db } = await import("../../db");
    const { assemblies, members, users } = await import("../../db/schema");
    const { sql } = await import("drizzle-orm");

    userId = `headcount-db-test-${stamp.toLowerCase()}`;
    await db.insert(users).values({
      id: userId,
      name: "Prueba de recuentos",
      email: `${userId}@example.test`,
    });
    actor = {
      user: { id: userId, name: "Prueba de recuentos", role: null },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [],
      can: () => true,
    } as unknown as Actor;

    // Made-up acronyms, never a real member's (MEMBER_ACRONYM_MAX_LENGTH 20).
    const created = await db
      .insert(members)
      .values([
        {
          kind: "asociado",
          acronym: `HC${stamp}A1`,
          name: "Consejo de prueba 1",
        },
        {
          kind: "asociado",
          acronym: `HC${stamp}A2`,
          name: "Consejo de prueba 2",
        },
        {
          kind: "asociado",
          acronym: `HC${stamp}A3`,
          name: "Consejo de prueba 3",
        },
        {
          kind: "sectorial",
          acronym: `HC${stamp}S1`,
          name: "Sectorial de prueba",
        },
      ])
      .returning({ id: members.id });
    memberIds.push(...created.map((row) => row.id));
    [a1, a2, a3, sectorial] = memberIds as [string, string, string, string];

    const [row] = (
      await db.execute<{ max: number | null }>(
        sql`select max(number) as max from assemblies where type = 'AGO' and number >= 91000`,
      )
    ).rows;
    const number = row?.max ? Number(row.max) + 1 : 91000;
    const [inserted] = await db
      .insert(assemblies)
      .values({
        number,
        type: "AGO",
        status: "in_session",
        startDate: new Date("2026-11-18T09:00:00Z"),
        endDate: new Date("2026-11-22T14:00:00Z"),
        location: "Universidad de prueba",
      })
      .returning();
    assembly = inserted!;
  });

  afterAll(async () => {
    if (!enabled || !isScratch(databaseName())) return;
    const { db } = await import("../../db");
    const { assemblies, auditLog, events, members, users } =
      await import("../../db/schema");
    const { eq, inArray } = await import("drizzle-orm");
    if (assembly) {
      await db.delete(auditLog).where(eq(auditLog.assemblyId, assembly.id));
      await db.delete(events).where(eq(events.assemblyId, assembly.id));
      // Its headcounts, their entries, guests and revisions go with it.
      await db.delete(assemblies).where(eq(assemblies.id, assembly.id));
    }
    if (memberIds.length > 0) {
      await db.delete(members).where(inArray(members.id, memberIds));
    }
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await db.$client.end();
  });

  const bodyOf = (count: HeadcountDto, note: string | null): HeadcountBody => ({
    entries: count.entries.map((entry) => ({
      memberId: entry.member.id,
      mark: entry.mark,
      delegateId: entry.delegate?.id ?? null,
    })),
    guests: count.guests.flatMap((guest) =>
      guest.userId ? [guest.userId] : [],
    ),
    note,
  });

  async function correct(
    count: HeadcountDto,
    body: HeadcountBody,
  ): Promise<HeadcountDto> {
    const { updateHeadcount } = await import("./headcounts");
    return (
      await updateHeadcount(actor, assembly, count.id, {
        ...body,
        updatedAt: count.updatedAt,
      })
    ).headcounts.find((item) => item.id === count.id)!;
  }

  it("keeps each version a correction replaces, and none for no change", async () => {
    const { loadHeadcountHistory, recordHeadcount } =
      await import("./headcounts");
    const taken = await recordHeadcount(actor, assembly, {
      entries: [
        { memberId: a1, mark: "present" },
        { memberId: a2, mark: "delegated", delegateId: a1 },
        { memberId: sectorial, mark: "present" },
      ],
      guests: [],
      note: "Primer recuento",
    });
    const latest = taken.latest!;
    expect(latest).not.toBeNull();
    expect(latest.present).toBe(2);
    expect(latest.correctedAt).toBeNull();
    const before = await loadHeadcountHistory(actor, assembly, latest.id);
    expect(before.versions).toHaveLength(1);
    expect(before.untracked).toBe(false);

    const original = latest.note;
    const changed = await correct(
      latest,
      bodyOf(latest, `${original} (prueba)`),
    );
    expect(changed.correctedAt).not.toBeNull();
    const restored = await correct(changed, bodyOf(changed, original));
    const unchanged = await correct(restored, bodyOf(restored, original));
    // A correction that changes nothing leaves correctedAt as it was.
    expect(unchanged.correctedAt).toBe(restored.correctedAt);

    const after = await loadHeadcountHistory(actor, assembly, latest.id);
    expect(after.versions).toHaveLength(3);
    const [first, second, current] = after.versions;
    // The windows chain: each version starts when the previous one ends.
    expect(first!.until).toBe(second!.from);
    expect(second!.until).toBe(current!.from);
    expect(current!.until).toBeNull();
    expect(current!.from).toBe(restored.correctedAt);
    expect(first!.note).toBe(original);
    expect(second!.note).toBe(`${original} (prueba)`);
    expect(current!.note).toBe(original);
    expect(first!.byName).toBe("Prueba de recuentos");
    // Who was there stays the same in every version.
    const ids = (version: (typeof after.versions)[number]) =>
      version.entries.map((entry) => entry.member.id).sort();
    expect(ids(first!)).toEqual(ids(current!));
    expect(ids(second!)).toEqual(ids(current!));

    // A correction of who was there keeps the count before it.
    const arrived = await correct(unchanged, {
      ...bodyOf(unchanged, original),
      entries: [
        ...bodyOf(unchanged, original).entries,
        { memberId: a3, mark: "present" },
      ],
    });
    expect(arrived.present).toBe(3);
    const last = await loadHeadcountHistory(actor, assembly, latest.id);
    expect(last.versions).toHaveLength(4);
    const [, , previous, now] = last.versions;
    expect(previous!.present).toBe(2);
    expect(previous!.entries.map((entry) => entry.member.id)).not.toContain(a3);
    expect(now!.present).toBe(3);
    expect(now!.entries.map((entry) => entry.member.id)).toContain(a3);
    // The sectorial is listed without a vote in every version.
    for (const version of last.versions) {
      const listed = version.entries.find(
        (entry) => entry.member.id === sectorial,
      );
      expect(listed?.member.kind).toBe("sectorial");
    }
  });

  it("refuses a correction over a count someone changed since", async () => {
    const { loadHeadcounts } = await import("./headcounts");
    const latest = (await loadHeadcounts(actor, assembly)).latest!;
    const fresh = await correct(latest, bodyOf(latest, "Otra nota"));
    // The count as the form read it, before that correction.
    await expect(
      correct(latest, bodyOf(latest, "Una nota tardía")),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(fresh.note).toBe("Otra nota");
  });
});
