import type { VoteInput } from "~~/shared/types/api";
import type { VoteBallotInput } from "~~/shared/utils/rollCall";
import {
  ROLL_CALL_HEADCOUNT_CHANGED_REASON,
  ROLL_CALL_MISMATCH_REASON,
  VOTE_HEADCOUNT_CHANGED_REASON,
} from "~~/shared/constants/errorReasons";
import { errorPayload } from "../api/useApi";
import {
  sessionVoteExpectedHeadcount,
  sessionWithExpectedHeadcount,
} from "./sessionModel";
import { useHeadcounts } from "./useSessionHeadcounts";
import { useSessionSpeakers } from "./useSessionSpeakers";
import type { ConsoleData } from "./useConsoleData";

/**
 * The room as the Mesa console keeps it (part of useSessionConsole,
 * ARQ-13): the speaking turns, the headcounts, and the count each vote form
 * takes as its base.
 */
export function useConsoleRoom(data: ConsoleData) {
  const { assemblyUrl, param, canModerate, track } = data;

  // Speaking turns ------------------------------------------------------------

  const speakers = useSessionSpeakers({
    baseUrl: assemblyUrl,
    key: param,
    enabled: canModerate,
    track,
  });

  // Headcounts: the latest one is the base of majorities on "present".
  const headcounts = useHeadcounts({
    baseUrl: assemblyUrl,
    key: param,
    enabled: canModerate,
    track,
  });
  /**
   * The latest headcount for the vote forms (undefined until loaded). They
   * open with "present" empty, so it is the base of majorities on "present"
   * (sessionFillPresent, as the server's fillPresent) until the Mesa types
   * another figure.
   */
  const voteHeadcount = computed(() =>
    headcounts.data.value ? headcounts.latest.value : undefined,
  );
  /**
   * A roll call the server refused because its ballots no longer match the
   * latest headcount (ROLL_CALL_MISMATCH_REASON: it changed meanwhile): the
   * headcounts load again, so the form offers the voters of the count in
   * force; `notifyError` words the refusal. So does one called from a
   * headcount that is no longer the latest
   * (ROLL_CALL_HEADCOUNT_CHANGED_REASON): the reload shows the form the new
   * count, which offers to call it. And a counted vote whose base changed
   * before this console heard of it (VOTE_HEADCOUNT_CHANGED_REASON, CON-3):
   * the form shows the new count, and recording again takes it.
   */
  function refreshOnRollCallMismatch(error: unknown): void {
    const { reason } = errorPayload(error);
    if (
      reason === ROLL_CALL_MISMATCH_REASON ||
      reason === ROLL_CALL_HEADCOUNT_CHANGED_REASON ||
      reason === VOTE_HEADCOUNT_CHANGED_REASON
    ) {
      void headcounts.refresh();
    }
  }
  /**
   * A counted vote with the headcount its form shows (CON-3,
   * sessionWithExpectedHeadcount): the server refuses it if another count
   * became the base meanwhile.
   */
  function withSeenHeadcount<T extends VoteInput>(vote: T): T {
    return sessionWithExpectedHeadcount(vote, voteHeadcount.value);
  }
  /** The same for a vote between alternatives, whose body is not a VoteInput. */
  function alternativesSeenHeadcount(input: {
    method: VoteInput["method"];
    ballots?: VoteBallotInput[];
  }): { expectedHeadcountId?: string | null } {
    const expected = sessionVoteExpectedHeadcount(input, voteHeadcount.value);
    return expected === undefined ? {} : { expectedHeadcountId: expected };
  }

  return {
    speakers,
    headcounts,
    voteHeadcount,
    refreshOnRollCallMismatch,
    withSeenHeadcount,
    alternativesSeenHeadcount,
  };
}

export type ConsoleRoom = ReturnType<typeof useConsoleRoom>;
