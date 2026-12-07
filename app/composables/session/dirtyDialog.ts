import type { VoteInput } from "~~/shared/types/api";
import type { Block } from "~~/shared/types/content";
import type { ElectionInput } from "~~/shared/utils/election";
import type { VoteBallotInput } from "~~/shared/utils/rollCall";

/**
 * Whether a console dialog holds work a close would lose (E-127/M-117):
 * then it is not dismissed by Escape or a click outside, and its X and
 * «Cancelar» ask first (useDirtyDialog). Only what the Mesa entered
 * counts: the members present and the votes not cast are filled from the
 * latest headcount, so they never make a dialog dirty by themselves.
 */

/** A vote with some count entered, or a delegation's ballot marked. */
export function sessionVoteCounted(vote: VoteInput): boolean {
  return (
    (vote.inFavor ?? 0) > 0 ||
    (vote.against ?? 0) > 0 ||
    (vote.abstentions ?? 0) > 0 ||
    (vote.blank ?? 0) > 0 ||
    (vote.invalid ?? 0) > 0 ||
    (vote.ballots?.length ?? 0) > 0
  );
}

/** An election with some candidate's votes or ballots counted. */
export function sessionElectionCounted(
  election: Pick<ElectionInput, "counts" | "ballots">,
): boolean {
  return election.counts.some((value) => value > 0) || election.ballots > 0;
}

/** A vote between alternatives with some vote, ballot or abstention. */
export function sessionAlternativesCounted(input: {
  counts: readonly number[];
  abstentions: number;
  blank: number;
  invalid: number;
  ballots: readonly VoteBallotInput[];
}): boolean {
  return (
    input.counts.some((value) => value > 0) ||
    input.abstentions + input.blank + input.invalid > 0 ||
    input.ballots.length > 0
  );
}

/**
 * A passage's wording edited away from where the editor started. The editor
 * hands back blocks only after the Mesa types, and none equal to what it
 * last had, so an untouched editor still holds its seed as it was.
 */
export function sessionWordingEdited(
  seed: readonly Block[],
  edited: readonly Block[],
): boolean {
  return JSON.stringify(seed) !== JSON.stringify(edited);
}

/** The focused element, as far as committing what is typed in it goes. */
export interface FocusedField {
  tagName: string;
  isContentEditable?: boolean;
  blur(): void;
}

/**
 * Whether the focus is in a field someone types in (an input, a textarea, a
 * select or an editor): a notice that appears meanwhile is announced and
 * leaves the focus there, never moving it out of what is being typed.
 */
export function isTypingInField(
  focused: Pick<FocusedField, "tagName" | "isContentEditable"> | null,
): boolean {
  if (!focused) return false;
  const tag = focused.tagName.toUpperCase();
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    focused.isContentEditable === true
  );
}

/**
 * Commits what the Mesa is typing, before a dialog decides whether Escape
 * or a click outside may close it (useDirtyDialog's `onDismiss`): a number
 * field (UInputNumber, over Reka's NumberField) passes what was typed to
 * its model only on blur or Enter, so a first count typed and not yet left
 * leaves the dialog clean, and the dialog would close and lose it.
 * Blurring an input or a textarea commits it; anything else (a button, the
 * body, an editor) is left alone. Returns the field it blurred, so the
 * focus can go back to it when the dialog stays open.
 */
export function commitFocusedField<T extends FocusedField>(
  focused: T | null | undefined,
): T | null {
  if (!focused) return null;
  const tag = focused.tagName.toUpperCase();
  if (tag !== "INPUT" && tag !== "TEXTAREA") return null;
  focused.blur();
  return focused;
}
