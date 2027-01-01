import { beforeAll, expect, it } from "vitest";
import { describeDb, useScratchData } from "../../testing/db";
import type { Actor } from "./actor";
import type { AssemblyRow } from "./assemblies";
import {
  ROLL_CALL_HEADCOUNT_REQUIRED_REASON,
  ROLL_CALL_INCOMPLETE_REASON,
} from "~~/shared/constants/errorReasons";

/**
 * Check of a registered vote's ballots against a real database
 * (resolveRollCallBallots: the latest headcount's voters, their delegates,
 * the roll call's order and the counts), in `pnpm test:db` (DB_TEST,
 * server/testing/db.ts). It seeds an AGO in session with three asociados and
 * takes a count there (one present, one delegating to it, one away), then
 * another where the receiver of the delegation is away; it deletes them at
 * the end.
 */
describeDb("registered vote ballots on the database", () => {
  const data = useScratchData();
  let assembly: AssemblyRow;
  let actor: Actor;
  let ids: string[] = [];

  beforeAll(async () => {
    const { recordHeadcount } = await import("./headcounts");
    assembly = await data.assembly({ status: "in_session" });
    // The third is not in the room.
    ids = await data.members([
      { kind: "asociado" },
      { kind: "asociado" },
      { kind: "asociado" },
    ]);
    const [a1, a2] = ids;
    const user = await data.user();
    actor = {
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
    const { latestHeadcount, loadRollCallVoters, resolveRollCallBallots } =
      await import("./headcounts");
    const count = await latestHeadcount(db, assembly.id);
    const voters = await loadRollCallVoters(db, count!.id);
    // The two voters of the count, the delegated one included.
    expect(voters).toHaveLength(2);
    expect(voters).toHaveLength(count!.present);
    const [first, second] = voters;
    const resolved = await resolveRollCallBallots(db, assembly.id, [
      { memberId: first!.memberId, choice: "in_favor" },
      { memberId: second!.memberId, choice: "against" },
    ]);
    expect(resolved.counts).toMatchObject({
      inFavor: 1,
      against: 1,
      notCast: 0,
      present: 2,
    });
    expect(resolved.headcountId).toBe(count!.id);
    expect(resolved.ballots.map((ballot) => ballot.memberId)).toEqual(
      voters.map((voter) => voter.memberId),
    );
    // A delegated voter names who votes for it.
    const delegated = resolved.ballots.filter((ballot) => ballot.delegate);
    expect(delegated).toHaveLength(1);
    expect(delegated[0]!.delegate!.acronym).not.toBe("");
    await expect(
      resolveRollCallBallots(db, assembly.id, [
        { memberId: "not-a-member", choice: "in_favor" },
      ]),
    ).rejects.toMatchObject({ statusCode: 422 });
    // Called from another headcount than the latest: 409.
    await expect(
      resolveRollCallBallots(db, assembly.id, [], 0, "an-older-count"),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("refuses a roll call that leaves a delegation out", async () => {
    const { db } = await import("../../db");
    const { resolveRollCallBallots } = await import("./headcounts");
    await expect(
      resolveRollCallBallots(db, assembly.id, [
        { memberId: ids[0]!, choice: "in_favor" },
      ]),
    ).rejects.toMatchObject({
      statusCode: 422,
      data: { reason: ROLL_CALL_INCOMPLETE_REASON, members: [ids[1]] },
    });
  });

  it("never calls a delegation whose receiver is not in the room", async () => {
    const { db } = await import("../../db");
    const {
      latestHeadcount,
      loadRollCallVoters,
      recordHeadcount,
      resolveRollCallBallots,
    } = await import("./headcounts");
    const [a1, a2, a3] = ids;
    await recordHeadcount(actor, assembly, {
      entries: [
        { memberId: a3!, mark: "present" },
        { memberId: a2!, mark: "delegated", delegateId: a1! },
      ],
      guests: [],
      note: null,
    });
    const count = await latestHeadcount(db, assembly.id);
    expect(count!.present).toBe(1);
    const voters = await loadRollCallVoters(db, count!.id);
    expect(voters.map((voter) => voter.memberId)).toEqual([a3]);
    await expect(
      resolveRollCallBallots(db, assembly.id, [
        { memberId: a3!, choice: "against" },
        { memberId: a2!, choice: "in_favor" },
      ]),
    ).rejects.toMatchObject({ statusCode: 422 });
    const resolved = await resolveRollCallBallots(db, assembly.id, [
      { memberId: a3!, choice: "against" },
    ]);
    expect(resolved.counts).toMatchObject({
      inFavor: 0,
      against: 1,
      present: 1,
    });

    // Nobody in the room votes: there is no roll to call.
    await recordHeadcount(actor, assembly, {
      entries: [{ memberId: a2!, mark: "delegated", delegateId: a1! }],
      guests: [],
      note: null,
    });
    await expect(
      resolveRollCallBallots(db, assembly.id, []),
    ).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: ROLL_CALL_HEADCOUNT_REQUIRED_REASON },
    });
  });
});
