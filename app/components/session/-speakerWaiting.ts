/**
 * Who of those being written down already waits for the floor (CON-8): a
 * turn the Mesa writes down from two devices, or twice from one, would
 * wait twice. The same member with another person's name is a turn of its
 * own (two people of one delegation), so the pair (member, person) is
 * compared, the name without case or surrounding blanks. Never a refusal:
 * the dialog says it in one discreet line and still writes the turn down.
 * Pure, so it is tested apart.
 */

/** A waiting turn, as the speakers list gives it. */
export interface WaitingTurnLike {
  member: { id: string } | null;
  speaker: string | null;
}

/** A turn about to be written down; `label` names it in the line. */
export interface SpeakerPick {
  memberId: string | null;
  speaker: string | null;
  label: string;
}

function pairKey(memberId: string | null, speaker: string | null): string {
  return `${memberId ?? ""}\u0000${(speaker ?? "").trim().toLowerCase()}`;
}

/** The picks whose (member, person) pair already waits, in pick order. */
export function picksAlreadyWaiting(
  waiting: readonly WaitingTurnLike[],
  picks: readonly SpeakerPick[],
): SpeakerPick[] {
  const held = new Set(
    waiting.map((turn) => pairKey(turn.member?.id ?? null, turn.speaker)),
  );
  return picks.filter(
    (pick) =>
      (pick.memberId !== null || (pick.speaker ?? "").trim() !== "") &&
      held.has(pairKey(pick.memberId, pick.speaker)),
  );
}
