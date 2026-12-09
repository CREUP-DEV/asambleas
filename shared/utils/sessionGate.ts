import { ASSEMBLY_TYPES, type AssemblyType } from "../constants/assemblyTypes";
import type { AssemblyStatus } from "../constants/domain";
import type {
  AssemblyCloseBlockState,
  LiveStateBody,
  SpeakingTurnUpdateBody,
} from "../types/api";

/**
 * Nothing is projected or recorded in the room until the Mesa opens the
 * session (user's decision of 2026-11-18): what the room debates, votes,
 * headcounts and speaking turns all wait for `in_session`. A suspended
 * session goes back to `convened`, and then only what clears the room is
 * allowed (liveStateClearsOnly, speakerUpdateClearsOnly), so a break never
 * leaves something on screen or someone with the floor.
 */
export function isSessionInProgress(
  status: AssemblyStatus | null | undefined,
): boolean {
  return status === "in_session";
}

/**
 * Whether finishing the assembly (in_session → closed) waits for its acta de
 * acuerdos to be voted: RFAG 2025 art. 29.2 has the General Assembly ratify
 * the acta before an in-person session closes (user's decision of
 * 2026-12-09: «que no se cierre la sesión sin el acta votada»). Every type
 * but the AGET, held online (the type is the only modality the platform
 * knows, as hasSeatingRoom and voteMethodsFor read it).
 */
export function closeNeedsVotedAgreementsRecord(type: AssemblyType): boolean {
  return type !== ASSEMBLY_TYPES.AGET;
}

/**
 * Why the assembly may not finish yet, or null when it may: its acta de
 * acuerdos (the `agreements_record` document, null when the Secretaría has
 * not created it) is `missing`, or has no final vote recorded (`unvoted`).
 * A final vote of any result counts: rejected, the acta was still put to
 * the vote. Going back to `convened` («Se retomará más adelante») never asks.
 */
export function agreementsRecordCloseBlock(
  type: AssemblyType,
  record: { finalVoteId: string | null } | null,
): AssemblyCloseBlockState | null {
  if (!closeNeedsVotedAgreementsRecord(type)) return null;
  if (!record) return "missing";
  return record.finalVoteId ? null : "unvoted";
}

/** The i18n key of the 409 a write gets while the session is not open. */
export const SESSION_NOT_OPEN_MESSAGE_KEY = "common.errors.sessionNotOpen";

/**
 * A change of the live state that only takes things off the screen: no
 * agenda item, document, amendment, bloc or vote is pointed at, the
 * speaking turns are not shown and no recess starts (ending one clears the
 * screen). The message to the room and the default limit of a turn may
 * change at any time.
 */
export function liveStateClearsOnly(body: LiveStateBody): boolean {
  return (
    (["agendaItemId", "documentId", "amendmentId", "voteId"] as const).every(
      (key) => body[key] === undefined || body[key] === null,
    ) &&
    (body.amendmentBloc ?? []).length === 0 &&
    body.speakersVisible !== true &&
    (body.recess === undefined || body.recess === null)
  );
}

/**
 * A change of the live state that moves what is on screen: it points at, or
 * takes off, the agenda item, document, amendment, bloc or vote in debate. Only
 * the console that controls the projection sends one (user's decision of
 * 2026-11-19); the message, the recess, the speakers' visibility and the
 * default limit of a turn any console of the Mesa may change.
 */
export function liveStateMovesScreen(body: LiveStateBody): boolean {
  return (
    [
      "agendaItemId",
      "documentId",
      "amendmentId",
      "amendmentBloc",
      "voteId",
    ] as const
  ).some((key) => body[key] !== undefined);
}

/** The i18n key of the 409 a console without control gets for one. */
export const PROJECTION_CONTROL_MESSAGE_KEY =
  "session.control.errors.notInControl";

/**
 * A change of a speaking turn that only clears the list: the floor ends or a
 * turn is taken off it, with nothing moved or renamed.
 */
export function speakerUpdateClearsOnly(body: SpeakingTurnUpdateBody): boolean {
  return (
    (body.status === "done" || body.status === "cancelled") &&
    body.position === undefined &&
    body.speaker === undefined &&
    body.limitSeconds === undefined
  );
}
