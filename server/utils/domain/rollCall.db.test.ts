import { beforeAll, expect, it } from "vitest";
import { describeDb, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";

/**
 * Check of a registered vote's ballots against a real database
 * (resolveRollCallBallots: the latest headcount's voters, their delegates,
 * the roll call's order and the counts), in `pnpm test:db` (DB_TEST,
 * server/testing/db.ts). It seeds an AGO in session with three asociados and
 * takes a count there (one present, one delegating to it, one away); it
 * deletes them at the end.
 */
describeDb("registered vote ballots on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;

  beforeAll(async () => {
    const { recordHeadcount } = await import("./headcounts");
    assembly = await data.assembly({ status: "in_session" });
    // The third is not in the room.
    const [a1, a2] = await data.members([
      { kind: "asociado" },
      { kind: "asociado" },
      { kind: "asociado" },
    ]);
    const user = await data.user();
    const actor = {
      user: { id: user.id, name: user.name, role: null },
      memberId: null,
      memberKind: null,
      isAdmin: true,
      impersonation: null,
      permissions: [],
      can: () => true,
    } as unknown as Actor;
    await recordHeadcount(actor, assembly, {
      entries: [
        { memberId: a1!, mark: "present" },
        { memberId: a2!, mark: "delegated", delegateId: a1! },
      ],
      guests: [],
      note: null,
    });
  });

  it("calls the latest headcount's voters and counts their ballots", async () => {
    const { db } = await import("../../db");
    const { resolveRollCallBallots } = await import("./headcounts");
    const latest = { assemblyId: assembly.id };
    const empty = await resolveRollCallBallots(db, latest!.assemblyId, []);
    // Every voter called, none marked: nobody votes.
    // The two voters of the count, the delegated one included.
    expect(empty.ballots).toHaveLength(2);
    expect(empty.counts.notCast).toBe(empty.ballots.length);
    expect(empty.counts.present).toBe(empty.ballots.length);
    const [first, second] = empty.ballots;
    const resolved = await resolveRollCallBallots(db, latest!.assemblyId, [
      { memberId: first!.memberId, choice: "in_favor" },
      ...(second
        ? [{ memberId: second.memberId, choice: "against" as const }]
        : []),
    ]);
    expect(resolved.counts.inFavor).toBe(1);
    expect(resolved.counts.against).toBe(second ? 1 : 0);
    expect(resolved.ballots.map((ballot) => ballot.memberId)).toEqual(
      empty.ballots.map((ballot) => ballot.memberId),
    );
    // A delegated voter names who votes for it.
    for (const ballot of resolved.ballots) {
      if (ballot.delegate) expect(ballot.delegate.acronym).not.toBe("");
    }
    expect(resolved.ballots.some((ballot) => ballot.delegate)).toBe(true);
    await expect(
      resolveRollCallBallots(db, latest!.assemblyId, [
        { memberId: "not-a-member", choice: "in_favor" },
      ]),
    ).rejects.toMatchObject({ statusCode: 422 });
    // Called from another headcount than the latest: 409.
    await expect(
      resolveRollCallBallots(db, latest!.assemblyId, [], 0, "an-older-count"),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(
      (
        await resolveRollCallBallots(
          db,
          latest!.assemblyId,
          [],
          0,
          empty.headcountId,
        )
      ).headcountId,
    ).toBe(empty.headcountId);
  });
});
