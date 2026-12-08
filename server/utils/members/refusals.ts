import type { H3Event } from "h3";
import { fail } from "../core/http";
import { throwMutationError, violatedUniqueConstraint } from "../errors";
import { MEMBER_ACRONYM_TAKEN_REASON } from "~~/shared/constants/errorReasons";

/** The message of MEMBER_ACRONYM_TAKEN_REASON. */
export const MEMBER_ACRONYM_TAKEN_MESSAGE =
  "Ya existe un miembro con esas siglas";

/**
 * The 409 of a member created or renamed to another's acronym (ERR-3): the
 * form words it on the acronym field and stays open.
 */
export function memberAcronymTaken(): never {
  fail(409, MEMBER_ACRONYM_TAKEN_MESSAGE, {
    reason: MEMBER_ACRONYM_TAKEN_REASON,
  });
}

/**
 * Like throwMutationError, but a write that raced another to the same
 * acronym (`members_acronym_unique`) is `member_acronym_taken`, as the
 * check before it answers.
 */
export function throwMemberMutationError(
  scope: string,
  error: unknown,
  event: H3Event,
): never {
  if (
    !(error && typeof error === "object" && "statusCode" in error) &&
    violatedUniqueConstraint(error) === "members_acronym_unique"
  ) {
    memberAcronymTaken();
  }
  throwMutationError(scope, error, event);
}
