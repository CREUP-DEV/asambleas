import { afterAll, describe, expect, it, vi } from "vitest";
import type { HeadcountBody, HeadcountDto } from "~~/shared/types/api";
import type { Actor } from "./actor";

/**
 * Opt-in check of the versions a headcount correction keeps, against a real
 * database, end to end through the domain (updateHeadcount and
 * loadHeadcountHistory):
 *
 *   HEADCOUNT_DB_TEST=1 HEADCOUNT_ASSEMBLY=80-ago \
 *     pnpm exec vitest run server/utils/domain/headcountRevisions.db.test.ts
 *
 * The assembly must be in session, with a headcount. The test corrects its
 * latest count twice (its note changed, then put back) and once more with
 * no change, and reads the count's history.
 *
 * IT WRITES: two revisions, three `headcount_corrected` events and the
 * count's `corrected_at`. Dump the development database first and restore
 * it after. Skipped otherwise, and nothing touching the database is
 * imported then.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

const enabled = Boolean(process.env.HEADCOUNT_DB_TEST);

describe.skipIf(!enabled)("headcount revisions on the database", () => {
  afterAll(async () => {
    if (!enabled) return;
    const { db } = await import("../../db");
    await db.$client.end();
  });

  it("keeps each version a correction replaces, and none for no change", async () => {
    const { db } = await import("../../db");
    const schema = await import("../../db/schema");
    const { ALL_PERMISSION_KEYS } =
      await import("~~/shared/constants/permissions");
    const [user] = await db
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .limit(1);
    const admin = {
      user: { id: user!.id, name: user!.name, role: { name: "Admin" } },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [...ALL_PERMISSION_KEYS],
      can: () => true,
    } as unknown as Actor;
    const { resolveAssembly } = await import("./resolvers");
    const { loadHeadcounts, loadHeadcountHistory, updateHeadcount } =
      await import("./headcounts");
    const assembly = await resolveAssembly(
      admin,
      process.env.HEADCOUNT_ASSEMBLY,
    );
    const latest = (await loadHeadcounts(admin, assembly)).latest;
    expect(latest).not.toBeNull();
    const before = await loadHeadcountHistory(admin, assembly, latest!.id);

    const bodyOf = (
      count: HeadcountDto,
      note: string | null,
    ): HeadcountBody => ({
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
    const correct = async (count: HeadcountDto, note: string | null) =>
      (
        await updateHeadcount(admin, assembly, count.id, {
          ...bodyOf(count, note),
          updatedAt: count.updatedAt,
        })
      ).headcounts.find((item) => item.id === count.id)!;

    const original = latest!.note;
    const changed = await correct(latest!, `${original ?? ""} (prueba)`.trim());
    expect(changed.correctedAt).not.toBeNull();
    const restored = await correct(changed, original);
    const unchanged = await correct(restored, original);
    // A correction that changes nothing leaves correctedAt as it was.
    expect(unchanged.correctedAt).toBe(restored.correctedAt);

    const after = await loadHeadcountHistory(admin, assembly, latest!.id);
    expect(after.versions).toHaveLength(before.versions.length + 2);
    const [second, third, current] = after.versions.slice(-3);
    // The windows chain: each version starts when the previous one ends.
    expect(second!.until).toBe(third!.from);
    expect(third!.until).toBe(current!.from);
    expect(current!.until).toBeNull();
    expect(current!.from).toBe(restored.correctedAt);
    expect(second!.note).toBe(original);
    expect(third!.note).toBe(`${original ?? ""} (prueba)`.trim());
    expect(current!.note).toBe(original);
    // Who was there stays the same in every version.
    const ids = (version: (typeof after.versions)[number]) =>
      version.entries.map((entry) => entry.member.id).sort();
    expect(ids(second!)).toEqual(ids(current!));
    expect(ids(third!)).toEqual(ids(current!));
  });
});
