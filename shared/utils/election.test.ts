import { describe, expect, it } from "vitest";
import {
  assentElectionRecord,
  computeElectionOutcome,
  defaultElectionMethod,
  electionLeftToMesa,
  electionMethodAllowed,
  electionRunoffRule,
  electionWithPosts,
  isElectionEntry,
  isVenueElectionPoint,
  twoFifthsThreshold,
} from "./election";

describe("a venue point's method (user's decision of 2026-12-09)", () => {
  const venue = { kind: "venue", status: "published", voted: false };
  const candidacy = { kind: "candidacy", status: "published", voted: false };
  const pointOf = (
    own: (typeof venue)[],
    children: Record<string, (typeof venue)[]> = {},
  ) => {
    const items = [
      { id: "p", parentId: null },
      ...Object.keys(children).map((id) => ({ id, parentId: "p" })),
    ];
    const documents: Record<string, (typeof venue)[]> = { p: own, ...children };
    return isVenueElectionPoint("p", items, (id) => documents[id] ?? []);
  };

  it("reads a published entry not voted by itself", () => {
    expect(isElectionEntry(venue)).toBe(true);
    expect(isElectionEntry(candidacy)).toBe(true);
    expect(isElectionEntry({ ...venue, voted: true })).toBe(false);
    expect(isElectionEntry({ ...venue, status: "withdrawn" })).toBe(false);
    expect(isElectionEntry({ ...venue, kind: "report" })).toBe(false);
  });

  it("knows a point among venues, held by sub-items or by itself", () => {
    expect(pointOf([], { a: [venue], b: [venue] })).toBe(true);
    expect(pointOf([venue])).toBe(true);
    expect(pointOf([], { a: [venue], b: [candidacy] })).toBe(false);
    expect(pointOf([candidacy])).toBe(false);
    expect(pointOf([])).toBe(false);
    // Sub-items holding entries win over the item's own documents.
    expect(pointOf([candidacy], { a: [venue] })).toBe(true);
    // A venue voted by itself (stored before) is no entry.
    expect(pointOf([], { a: [{ ...venue, voted: true }] })).toBe(false);
  });

  const one = { venue: true, candidates: 1 };
  const two = { venue: true, candidates: 2 };
  const person = { venue: false, candidates: 1 };

  it("takes assent only for a single venue, and never a roll call", () => {
    expect(electionMethodAllowed("assent", one)).toBe(true);
    expect(electionMethodAllowed("assent", two)).toBe(false);
    expect(electionMethodAllowed("assent", person)).toBe(false);
    expect(electionMethodAllowed("roll_call", one)).toBe(false);
    expect(electionMethodAllowed("secret", one)).toBe(true);
    expect(electionMethodAllowed("show_of_hands", one)).toBe(true);
    expect(electionMethodAllowed("portal", one)).toBe(true);
  });

  it("starts a single venue by assent, anything else by secret ballot", () => {
    expect(defaultElectionMethod(one)).toBe("assent");
    expect(defaultElectionMethod(two)).toBe("secret");
    expect(defaultElectionMethod(person)).toBe("secret");
  });

  it("records an election by assent with its venue chosen and no count", () => {
    expect(
      assentElectionRecord({
        candidates: ["Universidad de León"],
        posts: 1,
        maxChoices: 1,
        rule: "absolute_runoff",
        counts: [7],
        ballots: 7,
      }),
    ).toEqual({
      candidates: ["Universidad de León"],
      posts: 1,
      maxChoices: 1,
      rule: "absolute_runoff",
      counts: [0],
      ballots: 0,
      elected: [0],
      runoff: null,
      tie: false,
    });
  });
});

const valid = { denominator: "valid_votes" } as const;
const none = { blank: 0, invalid: 0, present: null };

describe("computeElectionOutcome", () => {
  it("elects whoever reaches the absolute majority in the first round", () => {
    expect(
      computeElectionOutcome(
        {
          counts: [12, 8],
          ballots: 20,
          posts: 1,
          rule: "absolute_runoff",
        },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [0], runoff: null, threshold: 11 });
  });

  it("sends the two most voted to a second round when nobody reaches it", () => {
    expect(
      computeElectionOutcome(
        {
          counts: [8, 7, 5],
          ballots: 20,
          posts: 1,
          rule: "absolute_runoff",
        },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [], runoff: [0, 1], tie: false });
  });

  it("counts blank ballots among the votes cast", () => {
    // 10 + 9 marked, 2 blank: 21 cast, 11 needed.
    expect(
      computeElectionOutcome(
        {
          counts: [10, 9],
          ballots: 19,
          posts: 1,
          rule: "absolute_runoff",
        },
        { blank: 2, invalid: 3, present: null },
        valid,
      ),
    ).toMatchObject({ elected: [], runoff: [0, 1], denominator: 21 });
  });

  it("elects the most voted under a simple majority, several posts", () => {
    expect(
      computeElectionOutcome(
        { counts: [3, 9, 6, 1], ballots: 10, posts: 2, rule: "simple" },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [1, 2], runoff: null, tie: false });
  });

  it("leaves a tie at the last post to the Mesa", () => {
    expect(
      computeElectionOutcome(
        { counts: [9, 6, 6], ballots: 10, posts: 2, rule: "simple" },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [0], tie: true });
  });

  it("flags more ballots than members present", () => {
    expect(
      computeElectionOutcome(
        { counts: [5, 5], ballots: 10, posts: 1, rule: "simple" },
        { blank: 1, invalid: 1, present: 11 },
        valid,
      ).inconsistent,
    ).toBe(true);
  });
});

describe("computeElectionOutcome with posts apart from the marks per ballot", () => {
  it("fills the posts, not the marks a ballot may make", () => {
    // Two posts, one mark per ballot: the two most voted.
    expect(
      computeElectionOutcome(
        { counts: [9, 6, 3], ballots: 18, posts: 2, rule: "simple" },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [0, 1], tie: false });
  });

  it("sends twice the posts left to a second round", () => {
    // 20 cast, 11 needed: one elected, the one post left goes to the two
    // next most voted.
    expect(
      computeElectionOutcome(
        {
          counts: [12, 5, 2, 1],
          ballots: 20,
          posts: 2,
          rule: "absolute_runoff",
        },
        none,
        valid,
      ),
    ).toMatchObject({ elected: [0], runoff: [1, 2] });
  });
});

describe("electionWithPosts", () => {
  const stored = {
    candidates: ["A", "B"],
    maxChoices: 2,
    rule: "simple" as const,
    counts: [3, 2],
    ballots: 4,
    elected: [0, 1],
    runoff: null,
    tie: false,
  };

  it("reads an election stored before posts as its marks per ballot", () => {
    expect(electionWithPosts(stored).posts).toBe(2);
  });

  it("keeps the posts of one that has them", () => {
    expect(electionWithPosts({ ...stored, posts: 1 }).posts).toBe(1);
  });
});

describe("absolute majority, then two fifths (the CEA)", () => {
  it("elects in the first round with the absolute majority", () => {
    // 20 cast (17 + 3 blank): 11 needed.
    expect(
      computeElectionOutcome(
        { counts: [17], ballots: 17, posts: 1, rule: "absolute_two_fifths" },
        { blank: 3, invalid: 0, present: null },
        valid,
      ),
    ).toMatchObject({ elected: [0], runoff: null, leftToMesa: false });
  });

  it("sends every candidate not elected to the second round", () => {
    expect(
      computeElectionOutcome(
        { counts: [9, 0], ballots: 9, posts: 1, rule: "absolute_two_fifths" },
        { blank: 11, invalid: 0, present: null },
        valid,
      ),
    ).toMatchObject({ elected: [], runoff: [0, 1], threshold: 11 });
    expect(electionRunoffRule("absolute_two_fifths")).toBe("two_fifths");
    expect(electionRunoffRule("absolute_runoff")).toBe("simple");
  });

  it("elects in the second round with two fifths of the votes cast", () => {
    // 20 cast: 8 needed.
    expect(twoFifthsThreshold(20)).toBe(8);
    expect(twoFifthsThreshold(21)).toBe(9);
    expect(
      computeElectionOutcome(
        { counts: [8], ballots: 8, posts: 1, rule: "two_fifths" },
        { blank: 12, invalid: 0, present: null },
        valid,
      ),
    ).toMatchObject({ elected: [0], runoff: null, leftToMesa: false });
  });

  it("leaves it to the Mesa when nobody reaches two fifths", () => {
    const outcome = computeElectionOutcome(
      { counts: [7], ballots: 7, posts: 1, rule: "two_fifths" },
      { blank: 13, invalid: 0, present: null },
      valid,
    );
    expect(outcome).toMatchObject({
      elected: [],
      runoff: null,
      leftToMesa: true,
    });
    expect(
      electionLeftToMesa({
        rule: "two_fifths",
        elected: [],
        tie: false,
        posts: 1,
        candidates: ["A"],
      }),
    ).toBe(true);
    expect(
      electionLeftToMesa({
        rule: "absolute_runoff",
        elected: [],
        tie: false,
        posts: 1,
        candidates: ["A"],
      }),
    ).toBe(false);
  });
});
