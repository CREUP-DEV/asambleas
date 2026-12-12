import type { SpeakingTurnStatus } from "~~/shared/constants/domain";
import type { EventType } from "~~/shared/constants/activity";

/**
 * Pure rules of the speaking turns the Mesa writes down (docs/api.md,
 * "Speaking turns"). No database access here.
 */

/**
 * Status changes the Mesa can make:
 * - a waiting turn gets the floor (speaking) or is cancelled (the person no
 *   longer wants to speak);
 * - a speaking turn ends (done), is cancelled, or goes back to the queue
 *   (waiting: the floor was given by mistake; «Devolver a la lista», in one
 *   write, so it is never left cancelled halfway, SAL-3);
 * - a cancelled turn goes back to the end of the queue (undo).
 * A finished turn stays finished: a person who asks again gets a new turn.
 * The one exception is undoing the end of a turn (resumableTurn): it takes
 * the floor back while nobody else has it and only shortly after.
 */
export const SPEAKING_TURN_TRANSITIONS: Record<
  SpeakingTurnStatus,
  readonly SpeakingTurnStatus[]
> = {
  waiting: ["speaking", "cancelled"],
  speaking: ["done", "cancelled", "waiting"],
  done: [],
  cancelled: ["waiting"],
};

export function canChangeTurnStatus(
  from: SpeakingTurnStatus,
  to: SpeakingTurnStatus,
): boolean {
  return from === to || SPEAKING_TURN_TRANSITIONS[from].includes(to);
}

export interface QueueTurn {
  id: string;
  status: SpeakingTurnStatus;
  position: number;
  createdAt: Date;
}

function byQueueOrder(a: QueueTurn, b: QueueTurn): number {
  return (
    a.position - b.position ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.id.localeCompare(b.id)
  );
}

/** Waiting turns in speaking order: position, then arrival, then id. */
export function waitingQueue<T extends QueueTurn>(turns: T[]): T[] {
  return turns.filter((turn) => turn.status === "waiting").sort(byQueueOrder);
}

/** `orderedIds` with `movedId` placed at `toIndex` (clamped to the queue). */
export function moveInQueue(
  orderedIds: string[],
  movedId: string,
  toIndex: number,
): string[] {
  const rest = orderedIds.filter((id) => id !== movedId);
  const index = Math.max(0, Math.min(Math.trunc(toIndex), rest.length));
  return [...rest.slice(0, index), movedId, ...rest.slice(index)];
}

/**
 * How long after a turn ends the Mesa may still undo it (user's decision
 * of 2026-11-21: «Deshacer» in the notice that says it ended).
 */
export const TURN_RESUME_WINDOW_MS = 10 * 60_000;

/**
 * Whether ending a turn may still be undone: it ended (done, given the
 * floor rather than noted by hand), not long ago, and nobody has the floor
 * since. Undoing gives it the floor back with its clock where it stopped.
 */
export function resumableTurn(input: {
  turn: {
    id: string;
    status: SpeakingTurnStatus;
    noted: boolean;
    endedAt: Date | null;
  };
  speakingIds: readonly string[];
  now: Date;
}): boolean {
  const { turn } = input;
  return (
    turn.status === "done" &&
    !turn.noted &&
    turn.endedAt !== null &&
    input.now.getTime() - turn.endedAt.getTime() <= TURN_RESUME_WINDOW_MS &&
    input.speakingIds.every((id) => id === turn.id)
  );
}

export interface TurnUpdatePlan {
  status: SpeakingTurnStatus;
  /**
   * Ending the turn is undone (resumableTurn): it speaks again, its clock
   * moved on by the time it was off the floor, `endedAt` cleared.
   */
  resume: boolean;
  /** The turn gets the floor now: set `startedAt`. */
  start: boolean;
  /** The turn leaves the floor or the queue now: set `endedAt`. */
  end: boolean;
  /** Back in the queue: clear `startedAt` and `endedAt`. */
  reset: boolean;
  /** Turns that were speaking and end now (done) because this one starts. */
  finishIds: string[];
  /** The waiting queue after the change, in speaking order (positions 0..n-1). */
  queue: string[];
}

export type TurnUpdateError = "transition" | "not_waiting";

/**
 * What a PUT .../speakers/[turn] does, before anything is written:
 * - giving the floor ends the turn that was speaking (done);
 * - `position` moves a waiting turn to that place of the queue (0 speaks
 *   next), and is refused for a turn that is not waiting;
 * - a cancelled or speaking turn that goes back to waiting joins the end of
 *   the queue, or `position` when given, its clock cleared (`reset`);
 * - the queue is renumbered 0..n-1, so gaps never build up.
 */
export function planTurnUpdate(input: {
  turn: { id: string; status: SpeakingTurnStatus };
  /** Waiting turn ids in speaking order (waitingQueue), this one included if waiting. */
  queue: string[];
  speakingIds: string[];
  status?: SpeakingTurnStatus;
  position?: number;
  /** The turn ended and may still take the floor back (resumableTurn). */
  resumable?: boolean;
}): TurnUpdatePlan | TurnUpdateError {
  const { turn } = input;
  const status = input.status ?? turn.status;
  if (turn.status === "done" && status === "speaking") {
    if (!input.resumable) return "transition";
    if (input.position !== undefined) return "not_waiting";
    return {
      status,
      resume: true,
      start: false,
      end: false,
      reset: false,
      finishIds: [],
      queue: input.queue.filter((id) => id !== turn.id),
    };
  }
  if (!canChangeTurnStatus(turn.status, status)) return "transition";
  const changes = status !== turn.status;

  let queue = input.queue.filter((id) => id !== turn.id);
  if (status === "waiting") {
    const current = input.queue.indexOf(turn.id);
    const index =
      input.position ?? (current >= 0 && !changes ? current : queue.length);
    queue = moveInQueue(queue, turn.id, index);
  } else if (input.position !== undefined) {
    return "not_waiting";
  }

  const start = changes && status === "speaking";
  return {
    status,
    resume: false,
    start,
    end: changes && (status === "done" || status === "cancelled"),
    reset: changes && status === "waiting",
    finishIds: start ? input.speakingIds.filter((id) => id !== turn.id) : [],
    queue,
  };
}

/**
 * Whether the list is still what the console saw when it sent the change
 * (SpeakingTurnUpdateBody `expectHead` and `expectedSpeakingId`, which
 * «Siguiente» sends). The turn's own `updatedAt` cannot tell: moving the
 * others never touches it (renumberQueue), so a console that missed a
 * priority turn, or a floor given from another console, would give the
 * floor to whoever it still had at the head and end whoever spoke.
 * - `expectHead`: the turn is still the first one waiting (`queue`).
 * - `expectedSpeakingId`: that turn still speaks (null: nobody other than
 *   this one does). Undefined checks nothing.
 * Without either it always holds, so giving the floor to a chosen turn
 * keeps working as before.
 */
export function turnUpdateExpectationsHold(input: {
  turnId: string;
  queue: readonly string[];
  speakingIds: readonly string[];
  expectHead?: boolean;
  expectedSpeakingId?: string | null;
}): boolean {
  if (input.expectHead && input.queue[0] !== input.turnId) return false;
  if (input.expectedSpeakingId === undefined) return true;
  const others = input.speakingIds.filter((id) => id !== input.turnId);
  return input.expectedSpeakingId === null
    ? others.length === 0
    : others.includes(input.expectedSpeakingId);
}

export interface ListedTurn extends QueueTurn {
  agendaItemId: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
}

const OPEN_TURN_STATUSES: readonly SpeakingTurnStatus[] = [
  "speaking",
  "waiting",
];

/**
 * The turns an actor gets from GET .../speakers. The Mesa sees the turns
 * that are speaking or waiting and every turn of the agenda item in debate
 * (`agendaItemId` of the live state; null matches turns without an item),
 * plus `include`: the turn a PUT just changed, which the Mesa gets back even
 * when it no longer fits (a cancelled turn of another item). Anyone else
 * sees the speaking and waiting turns only while the Mesa makes them
 * visible, and nothing otherwise.
 */
export function turnsForActor<T extends ListedTurn>(
  turns: T[],
  input: {
    moderate: boolean;
    visible: boolean;
    agendaItemId: string | null;
    include?: readonly string[];
  },
): T[] {
  if (input.moderate) {
    return turns.filter(
      (turn) =>
        OPEN_TURN_STATUSES.includes(turn.status) ||
        turn.agendaItemId === input.agendaItemId ||
        Boolean(input.include?.includes(turn.id)),
    );
  }
  if (!input.visible) return [];
  return turns.filter((turn) => OPEN_TURN_STATUSES.includes(turn.status));
}

function statusRank(status: SpeakingTurnStatus): number {
  if (status === "speaking") return 0;
  if (status === "waiting") return 1;
  return 2;
}

function finishedAt(turn: ListedTurn): number {
  return (turn.startedAt ?? turn.endedAt ?? turn.createdAt).getTime();
}

/**
 * Display order: who has the floor, then the queue in speaking order, then
 * the finished and cancelled turns in the order they happened.
 */
export function sortTurns<T extends ListedTurn>(turns: T[]): T[] {
  return [...turns].sort((a, b) => {
    const rank = statusRank(a.status) - statusRank(b.status);
    if (rank !== 0) return rank;
    if (a.status === "waiting") return byQueueOrder(a, b);
    return finishedAt(a) - finishedAt(b) || a.id.localeCompare(b.id);
  });
}

/** Event type recorded for a turn change, from the plan and the fields that changed. */
/** The people suggested for a member: at most this many. */
export const SPEAKER_SUGGESTIONS_MAX = 10;

/**
 * What each member has done with the floor in the assembly: the turns it
 * spoke in (speaking or done; one cancelled or still waiting does not
 * count) and the names written down for it, the latest first, each once
 * whatever its case, at most SPEAKER_SUGGESTIONS_MAX. Turns without a member
 * are left out. Members in the order they first appear.
 */
export function speakerHistory(
  turns: readonly {
    memberId: string | null;
    speaker: string | null;
    status: SpeakingTurnStatus;
    createdAt: Date;
  }[],
): { memberId: string; spoken: number; speakers: string[] }[] {
  const latestFirst = [...turns].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  const byMember = new Map<
    string,
    { memberId: string; spoken: number; speakers: string[]; seen: Set<string> }
  >();
  for (const turn of latestFirst) {
    if (!turn.memberId) continue;
    let entry = byMember.get(turn.memberId);
    if (!entry) {
      entry = {
        memberId: turn.memberId,
        spoken: 0,
        speakers: [],
        seen: new Set(),
      };
      byMember.set(turn.memberId, entry);
    }
    if (turn.status === "speaking" || turn.status === "done") entry.spoken += 1;
    const name = turn.speaker?.trim();
    const key = name?.toLocaleLowerCase("es");
    if (
      name &&
      key &&
      !entry.seen.has(key) &&
      entry.speakers.length < SPEAKER_SUGGESTIONS_MAX
    ) {
      entry.seen.add(key);
      entry.speakers.push(name);
    }
  }
  return [...byMember.values()].map(({ memberId, spoken, speakers }) => ({
    memberId,
    spoken,
    speakers,
  }));
}

export function turnEventType(input: {
  from: SpeakingTurnStatus;
  to: SpeakingTurnStatus;
  moved: boolean;
}): EventType {
  if (input.from !== input.to) {
    switch (input.to) {
      case "speaking":
        return input.from === "done"
          ? "speaking_turn_resumed"
          : "speaking_turn_started";
      case "done":
        return "speaking_turn_finished";
      case "cancelled":
        return "speaking_turn_cancelled";
      case "waiting":
        return "speaking_turn_restored";
    }
  }
  return input.moved ? "speaking_turn_moved" : "speaking_turn_updated";
}
