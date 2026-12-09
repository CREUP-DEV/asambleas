import { describe, expect, it, vi } from "vitest";

/**
 * Finishing an in-person assembly waits for its acta de acuerdos to be
 * voted (RFAG art. 29.2, user's decision of 2026-12-09): the 409 the status
 * change gets, and `AssemblyDto.closeBlock`, which the dialog that closes it
 * reads before anyone confirms.
 */
vi.mock("../../db", () => ({ db: {} }));
vi.mock("../core/logger", () => ({ logError: vi.fn() }));
vi.mock("../auth/requireAuth", () => ({
  getAuthUserWithRole: vi.fn(),
  requireAuth: vi.fn(),
}));
vi.mock("./actor", async (original) => ({
  ...(await original<typeof import("./actor")>()),
  canManageAssemblies: (actor: { manages?: boolean }) => Boolean(actor.manages),
}));

const { assertAgreementsRecordVoted, loadCloseBlock } =
  await import("./assemblies");
const { ASSEMBLY_CLOSE_AGREEMENTS_UNVOTED_REASON } =
  await import("~~/shared/constants/errorReasons");

type RecordRow = { slug: string; finalVoteId: string | null };

/** An executor whose one select answers the acta's row (or none). */
function executor(record: RecordRow | null) {
  const reads = { count: 0 };
  const chain = {
    from: () => chain,
    where: () => Promise.resolve(record ? [record] : []),
  };
  return {
    reads,
    tx: {
      select: () => {
        reads.count++;
        return chain;
      },
    } as never,
  };
}

async function refusal(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error as { statusCode?: number; data?: unknown };
  }
  return null;
}

const ago = { id: "a1", type: "AGO" as const };
const aget = { id: "a2", type: "AGET" as const };
const manager = { manages: true } as never;
const reader = { manages: false } as never;

describe("finishing the assembly without its acta voted", () => {
  it("is refused while the acta is missing", async () => {
    const { tx } = executor(null);
    expect(
      await refusal(() => assertAgreementsRecordVoted(tx, ago)),
    ).toMatchObject({
      statusCode: 409,
      data: {
        reason: ASSEMBLY_CLOSE_AGREEMENTS_UNVOTED_REASON,
        state: "missing",
      },
    });
  });

  it("is refused while the acta has no final vote", async () => {
    const { tx } = executor({ slug: "acta", finalVoteId: null });
    expect(
      await refusal(() => assertAgreementsRecordVoted(tx, ago)),
    ).toMatchObject({
      statusCode: 409,
      data: {
        reason: ASSEMBLY_CLOSE_AGREEMENTS_UNVOTED_REASON,
        state: "unvoted",
      },
    });
  });

  it("goes through once the acta is voted, whatever the result", async () => {
    const { tx } = executor({ slug: "acta", finalVoteId: "v1" });
    expect(
      await refusal(() => assertAgreementsRecordVoted(tx, ago)),
    ).toBeNull();
  });

  it("never asks an AGET, held online", async () => {
    const { tx, reads } = executor(null);
    expect(
      await refusal(() => assertAgreementsRecordVoted(tx, aget)),
    ).toBeNull();
    expect(reads.count).toBe(0);
  });
});

describe("AssemblyDto.closeBlock", () => {
  it("names the state and the acta's slug for a manager in session", async () => {
    const { tx } = executor({ slug: "acta-de-acuerdos", finalVoteId: null });
    expect(
      await loadCloseBlock(manager, { ...ago, status: "in_session" }, tx),
    ).toEqual({ state: "unvoted", documentSlug: "acta-de-acuerdos" });
  });

  it("has no slug while the acta is missing", async () => {
    const { tx } = executor(null);
    expect(
      await loadCloseBlock(manager, { ...ago, status: "in_session" }, tx),
    ).toEqual({ state: "missing", documentSlug: null });
  });

  it("is null once voted, outside the session, for others and in an AGET", async () => {
    const voted = executor({ slug: "acta", finalVoteId: "v1" });
    expect(
      await loadCloseBlock(manager, { ...ago, status: "in_session" }, voted.tx),
    ).toBeNull();
    for (const [actor, row] of [
      [manager, { ...ago, status: "convened" as const }],
      [reader, { ...ago, status: "in_session" as const }],
      [manager, { ...aget, status: "in_session" as const }],
    ] as const) {
      const { tx, reads } = executor(null);
      expect(await loadCloseBlock(actor, row, tx)).toBeNull();
      expect(reads.count).toBe(0);
    }
  });
});
