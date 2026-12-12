import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_ASSEMBLY_SETTINGS } from "~~/shared/constants/domain";
import type { VoteInput } from "~~/shared/types/api";
import { computeVoteOutcome } from "~~/shared/utils/votes";
import { computeAlternativesOutcome } from "~~/shared/utils/alternativesVote";
import { withHeadcountPresent } from "~~/shared/utils/headcount";
import {
  sessionAlternativesBase,
  sessionFillPresent,
  sessionRollCallPresent,
  sessionVoteOutcome,
} from "./sessionModel";

/**
 * The server's rule, as fillPresent applies it after its CON-3 check
 * (server/utils/domain/headcounts.ts; its own tests cover the check): the
 * shared rule, so this suite needs no server module (ARQ-29).
 */
function fillPresent(
  vote: VoteInput,
  latest: { present: number } | null,
  settings: Parameters<typeof withHeadcountPresent>[2],
): { vote: VoteInput } {
  return { vote: withHeadcountPresent(vote, latest, settings) };
}

/**
 * The wrapper above stands for the server only while the server's
 * fillPresent really returns the shared rule and fills `present` nowhere
 * else: read without importing the module, which touches the database.
 */
describe("the server's fillPresent uses the shared rule", () => {
  const source = readFileSync(
    fileURLToPath(
      new URL("../../../server/utils/domain/headcounts.ts", import.meta.url),
    ),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const start = source.indexOf("export function fillPresent(");
  const body = source.slice(start, source.indexOf("\n}\n", start));

  it("returns withHeadcountPresent on the latest count", () => {
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain(
      "vote: withHeadcountPresent(input, latest, settings)",
    );
  });

  it("writes `present` only through the shared rule", () => {
    expect(body).not.toMatch(/\bpresent\s*:/);
    expect(body).not.toMatch(/\.present\s*=[^=]/);
  });
});

/**
 * The console's preview and confirmation must give the result the server
 * stores: with majorities on the members present and the field left empty,
 * the server counts on the latest headcount (fillPresent in withHeadcount),
 * and so must sessionVoteOutcome.
 */
describe("the vote preview against the server's rule", () => {
  const latest = { id: "count-1", present: 30 };
  const settings = {
    ...DEFAULT_ASSEMBLY_SETTINGS,
    tieRule: "rejected" as const,
  };

  function serverOutcome(vote: VoteInput) {
    const filled = fillPresent(vote, latest, settings).vote;
    return computeVoteOutcome(
      {
        inFavor: filled.inFavor ?? 0,
        against: filled.against ?? 0,
        abstentions: filled.abstentions ?? 0,
        blank: filled.blank ?? 0,
        invalid: filled.invalid ?? 0,
        present: filled.present ?? null,
      },
      filled.majority ?? "simple",
      settings,
    );
  }

  it("counts an empty field on the headcount, as the server does", () => {
    // 19 of 25 valid votes would pass two thirds (17); of the 30 present it
    // takes 20.
    for (const present of [null, undefined]) {
      const vote: VoteInput = {
        method: "show_of_hands",
        inFavor: 19,
        against: 4,
        abstentions: 2,
        present,
        majority: "two_thirds",
      };
      const client = sessionVoteOutcome(vote, settings, latest);
      expect(client).toEqual(serverOutcome(vote));
      expect(client).toMatchObject({
        result: "rejected",
        threshold: 20,
        denominator: 30,
      });
      expect(sessionFillPresent(vote, latest, settings)).toEqual(
        fillPresent(vote, latest, settings).vote,
      );
    }
  });

  it("keeps a typed figure, zero included, as the server does", () => {
    for (const present of [32, 0]) {
      const vote: VoteInput = {
        method: "show_of_hands",
        inFavor: 19,
        against: 4,
        abstentions: 2,
        present,
        majority: "absolute",
      };
      expect(sessionVoteOutcome(vote, settings, latest)).toEqual(
        serverOutcome(vote),
      );
    }
  });

  it("fills nothing on the valid votes, for assent or without a count", () => {
    const vote: VoteInput = {
      method: "show_of_hands",
      inFavor: 10,
      against: 5,
      majority: "absolute",
    };
    const valid = {
      denominator: "valid_votes" as const,
      tieRule: "rejected" as const,
    };
    expect(sessionFillPresent(vote, latest, valid)).toEqual(
      fillPresent(vote, latest, valid).vote,
    );
    const assent: VoteInput = { method: "assent" };
    expect(sessionFillPresent(assent, latest, settings)).toEqual(assent);
    expect(sessionFillPresent(vote, null, settings)).toEqual(
      fillPresent(vote, null, settings).vote,
    );
    // Not loaded yet: the preview counts on the valid votes.
    expect(sessionFillPresent(vote, undefined, settings)).toEqual(vote);
  });
});

/**
 * The vote between alternatives takes the members present as every vote
 * form does (M-118): never typed, the latest count's figure or a roll
 * call's voters, and the preview counts on what the server stores.
 */
describe("the members present of a vote between alternatives", () => {
  const headcount = { id: "count-1", present: 40 };
  const onPresent = { denominator: "present" as const };
  const onValid = { denominator: "valid_votes" as const };

  /** What the server stores: no `present` sent, filled by fillPresent. */
  function serverPresent(
    settings: { denominator: "present" | "valid_votes" },
    latest: typeof headcount | null,
  ): number | null {
    return (
      fillPresent({ method: "show_of_hands", present: null }, latest, settings)
        .vote.present ?? null
    );
  }

  it("shows and counts the count's figure with majorities on the present", () => {
    const base = sessionAlternativesBase({
      method: "show_of_hands",
      rollCallPresent: null,
      headcount,
      settings: onPresent,
    });
    expect(base).toEqual({ shown: 40, counted: 40 });
    expect(base.counted).toBe(serverPresent(onPresent, headcount));
  });

  it("shows the figure but counts on the valid votes otherwise", () => {
    const base = sessionAlternativesBase({
      method: "secret",
      rollCallPresent: null,
      headcount,
      settings: onValid,
    });
    expect(base).toEqual({ shown: 40, counted: null });
    expect(base.counted).toBe(serverPresent(onValid, headcount));
    // So the preview never calls «impossible» a vote the server accepts:
    // 45 votes over a count of 40, on the valid votes.
    const counts = { options: [30, 10], abstentions: 5 };
    const client = computeAlternativesOutcome(
      { ...counts, present: base.counted },
      "absolute",
      onValid,
    );
    const server = computeAlternativesOutcome(
      { ...counts, present: serverPresent(onValid, headcount) },
      "absolute",
      onValid,
    );
    expect(client).toEqual(server);
    expect(client.inconsistent).toBe(false);
  });

  it("has nothing without a count, or before it loads", () => {
    for (const latest of [null, undefined]) {
      expect(
        sessionAlternativesBase({
          method: "show_of_hands",
          rollCallPresent: null,
          headcount: latest,
          settings: onPresent,
        }),
      ).toEqual({ shown: null, counted: null });
    }
    expect(serverPresent(onPresent, null)).toBeNull();
  });

  it("takes a roll call's voters whatever the denominator", () => {
    for (const settings of [onPresent, onValid]) {
      expect(
        sessionAlternativesBase({
          method: "roll_call",
          rollCallPresent: 37,
          headcount,
          settings,
        }),
      ).toEqual({ shown: 37, counted: 37 });
    }
  });

  it("goes back to the count's figure once the roll call is left", () => {
    // The dialog's base, as it computes it: the roll call's voters come from
    // the method and the headcount alone, so nothing the roll call showed
    // survives a change of method (the leak was a `present` the ballots
    // wrote and nothing cleared).
    const entry = (id: string, voting: boolean) => ({
      member: { id, acronym: id.toUpperCase(), name: id },
      mark: voting ? "present" : "absent",
      delegate: null,
      voting,
    });
    const counted = {
      ...headcount,
      entries: [entry("a", true), entry("b", true), entry("c", false)],
    };
    const dialogBase = (method: "roll_call" | "show_of_hands" | "secret") =>
      sessionAlternativesBase({
        method,
        rollCallPresent: sessionRollCallPresent(method, counted),
        headcount: counted,
        settings: onPresent,
      });
    expect(dialogBase("roll_call")).toEqual({ shown: 2, counted: 2 });
    expect(dialogBase("show_of_hands")).toEqual({ shown: 40, counted: 40 });
    expect(dialogBase("secret")).toEqual({ shown: 40, counted: 40 });
    // A roll call with nobody voting, or before the count loads, has none.
    expect(
      sessionRollCallPresent("roll_call", {
        entries: [entry("c", false)],
      }),
    ).toBeNull();
    expect(sessionRollCallPresent("roll_call", undefined)).toBeNull();
  });
});
