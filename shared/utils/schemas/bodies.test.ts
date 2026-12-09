import { describe, expect, it } from "vitest";
import { signedRemoveQuerySchema } from "./agreementsRecord";
import {
  amendmentDraftBodySchema,
  amendmentUpdateBodySchema,
  positionBodySchema,
  transactionalBodySchema,
} from "./amendment";
import {
  amendmentCorrectionBodySchema,
  correctionBodySchema,
  documentCreateSchema,
  documentUpdateSchema,
} from "./document";
import { itemVoteBodySchema } from "./vote";

/**
 * z.object drops keys it does not know, so a field missing from a schema
 * vanishes silently. These parse tests keep the fields of the main presenter
 * and main author contract (shared/types/api.ts) in the schemas.
 */

const id = (n: number) => `m${String(n).padStart(23, "0")}`;
const at = "2026-11-05T10:00:00.000Z";

describe("document bodies", () => {
  const create = {
    agendaItemId: id(1),
    kind: "regulation",
    format: "structured",
    title: "Reglamento",
  };

  it("keeps the co-presenters and the accepted amendments rule", () => {
    const parsed = documentCreateSchema.parse({
      ...create,
      proponentMemberId: id(2),
      coProponentMemberIds: [id(3), id(4)],
      acceptedAmendments: "incorporate",
    });
    expect(parsed.coProponentMemberIds).toEqual([id(3), id(4)]);
    expect(parsed.acceptedAmendments).toBe("incorporate");

    const update = documentUpdateSchema.parse({
      coProponentMemberIds: [],
      acceptedAmendments: "vote",
      updatedAt: at,
    });
    expect(update.coProponentMemberIds).toEqual([]);
    expect(update.acceptedAmendments).toBe("vote");
  });

  it("keeps «Se firma»", () => {
    expect(documentCreateSchema.parse({ ...create, signed: true }).signed).toBe(
      true,
    );
    expect(
      documentUpdateSchema.parse({ signed: false, updatedAt: at }).signed,
    ).toBe(false);
  });

  it("refuses repeated co-presenters and unknown rules", () => {
    expect(
      documentCreateSchema.safeParse({
        ...create,
        coProponentMemberIds: [id(3), id(3)],
      }).success,
    ).toBe(false);
    expect(
      documentCreateSchema.safeParse({
        ...create,
        acceptedAmendments: "assent",
      }).success,
    ).toBe(false);
  });
});

describe("amendment bodies", () => {
  it("keeps the main author", () => {
    const draft = amendmentDraftBodySchema.parse({
      kind: "partial",
      ops: [{ op: "delete", blockIds: ["block1"] }],
      justification: "",
      authorMemberIds: [id(2)],
      mainAuthorMemberId: id(2),
    });
    expect(draft.mainAuthorMemberId).toBe(id(2));

    const update = amendmentUpdateBodySchema.parse({
      mainAuthorMemberId: id(3),
      updatedAt: at,
    });
    expect(update.mainAuthorMemberId).toBe(id(3));

    const transactional = transactionalBodySchema.parse({
      sourceIds: [id(5)],
      ops: [{ op: "delete", blockIds: ["block1"] }],
      justification: "",
      mainAuthorMemberId: null,
    });
    expect(transactional.mainAuthorMemberId).toBeNull();
  });

  it("keeps the position the client saw", () => {
    expect(
      positionBodySchema.parse({ position: "accept", positionUpdatedAt: at })
        .positionUpdatedAt,
    ).toBe(at);
    expect(
      positionBodySchema.parse({ position: "reject", positionUpdatedAt: null })
        .positionUpdatedAt,
    ).toBeNull();
    expect(
      positionBodySchema.safeParse({
        position: "accept",
        positionUpdatedAt: "yesterday",
      }).success,
    ).toBe(false);
  });
});

describe("amendment correction body", () => {
  it("keeps whether the amendment can be corrected", () => {
    expect(
      amendmentCorrectionBodySchema.parse({
        note: " No cabe en este punto. ",
        updatedAt: at,
        correctable: false,
      }),
    ).toEqual({
      note: "No cabe en este punto.",
      updatedAt: at,
      correctable: false,
    });
    // Absent, it can be corrected (as before).
    expect(
      amendmentCorrectionBodySchema.parse({ note: "Corrige", updatedAt: at })
        .correctable,
    ).toBeUndefined();
    // A document's correction knows nothing about it.
    expect(
      correctionBodySchema.parse({
        note: "Corrige",
        updatedAt: at,
        correctable: false,
      }),
    ).toEqual({ note: "Corrige", updatedAt: at });
  });

  it("needs a note only when it goes back to be corrected (2026-11-20)", () => {
    expect(
      amendmentCorrectionBodySchema.safeParse({
        note: "  ",
        updatedAt: at,
        correctable: false,
      }).success,
    ).toBe(true);
    expect(
      amendmentCorrectionBodySchema.safeParse({ note: "", updatedAt: at })
        .success,
    ).toBe(false);
    expect(
      amendmentCorrectionBodySchema.safeParse({
        note: "",
        updatedAt: at,
        correctable: true,
      }).success,
    ).toBe(false);
  });
});

describe("item vote body", () => {
  const recorded = {
    question: "Ratificación de la Mesa",
    vote: { method: "assent" },
  };

  it("keeps the vote its form saw, null for none, and lets it out (CON-8)", () => {
    expect(
      itemVoteBodySchema.parse({ ...recorded, expectedLatestVoteId: id(1) })
        .expectedLatestVoteId,
    ).toBe(id(1));
    expect(
      itemVoteBodySchema.parse({ ...recorded, expectedLatestVoteId: null })
        .expectedLatestVoteId,
    ).toBeNull();
    expect(itemVoteBodySchema.parse(recorded)).not.toHaveProperty(
      "expectedLatestVoteId",
    );
    expect(
      itemVoteBodySchema.safeParse({
        ...recorded,
        expectedLatestVoteId: "not an id",
      }).success,
    ).toBe(false);
  });

  // User's decision of 2026-12-09: a single venue is chosen by assent; the
  // server checks that the item is a venue point.
  const election = (candidates: string[]) => ({
    candidates,
    posts: 1,
    maxChoices: 1,
    rule: "absolute_runoff",
    counts: candidates.map(() => 0),
    ballots: 0,
  });

  it("takes an election by assent only with a single candidate", () => {
    expect(
      itemVoteBodySchema.safeParse({
        ...recorded,
        election: election(["Universidad de León"]),
      }).success,
    ).toBe(true);
    expect(
      itemVoteBodySchema.safeParse({
        ...recorded,
        election: election(["Universidad de León", "Universidad de Cádiz"]),
      }).success,
    ).toBe(false);
  });

  it("never takes a registered election", () => {
    expect(
      itemVoteBodySchema.safeParse({
        question: "Elección de la sede",
        vote: { method: "roll_call", inFavor: 0, against: 0, abstentions: 0 },
        election: election(["Universidad de León"]),
      }).success,
    ).toBe(false);
  });
});

describe("removing a signed PDF", () => {
  it("requires the lock", () => {
    expect(signedRemoveQuerySchema.parse({ updatedAt: at }).updatedAt).toBe(at);
    expect(signedRemoveQuerySchema.safeParse({}).success).toBe(false);
    expect(signedRemoveQuerySchema.safeParse({ updatedAt: "" }).success).toBe(
      false,
    );
    expect(
      signedRemoveQuerySchema.safeParse({ updatedAt: "yesterday" }).success,
    ).toBe(false);
  });
});
