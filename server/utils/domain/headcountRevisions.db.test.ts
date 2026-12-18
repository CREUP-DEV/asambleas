import { beforeAll, expect, it, vi } from "vitest";
import { describeDb, useScratchData } from "../../testing/db";
import type { HeadcountBody, HeadcountDto } from "~~/shared/types/api";
import type { AssemblyRow } from "./assemblies";
import type { Actor } from "./actor";

/**
 * Check of the versions a headcount correction keeps, against a real
 * database, end to end through the domain (recordHeadcount, updateHeadcount
 * and loadHeadcountHistory), in `pnpm test:db` (DB_TEST,
 * server/testing/db.ts). It makes its own fixtures: an account (the Mesa),
 * three asociados and a sectorial, and an AGO in session, where it takes a
 * count. It corrects that count (its note changed, then put back, once with
 * no change, then who was there), reads its history, and checks the
 * optimistic lock. At the end it deletes the assembly with everything it
 * held, its events and audit rows included, the members and the account.
 */
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));

describeDb("headcount revisions on the database", () => {
  const data = useScratchData();
  let actor: Actor;
  let assembly: AssemblyRow;
  /** Three asociados (they vote) and a sectorial (it only attends). */
  let a1 = "";
  let a2 = "";
  let a3 = "";
  let sectorial = "";

  beforeAll(async () => {
    const user = await data.user({ name: "Prueba de recuentos" });
    actor = {
      user: { id: user.id, name: user.name, role: null },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [],
      can: () => true,
    } as unknown as Actor;
    [a1, a2, a3, sectorial] = (await data.members([
      { kind: "asociado", name: "Consejo de prueba 1" },
      { kind: "asociado", name: "Consejo de prueba 2" },
      { kind: "asociado", name: "Consejo de prueba 3" },
      { kind: "sectorial", name: "Sectorial de prueba" },
    ])) as [string, string, string, string];
    assembly = await data.assembly({ status: "in_session" });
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
