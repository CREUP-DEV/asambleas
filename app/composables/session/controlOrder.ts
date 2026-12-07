import type { ProjectionControlDto } from "~~/shared/types/api";

/**
 * Which answers of `POST .../projection-control` the console applies
 * (useProjectionControl): one sent earlier never replaces one sent later,
 * so a beat that was slow on the way back cannot take back what a newer
 * answer said. Each POST takes a number when it leaves (`issue`); a beat's
 * answer applies only when no answer to a later request has applied yet
 * (`acceptBeat`).
 *
 * The order the console sent them in is not enough on its own for
 * «Tomar el control»: a beat that leaves while the take is in flight (the
 * 15 s beat, the tab coming back into view, a `poll` or `projection` event)
 * can reach the server first, since the server handles requests at once
 * and awaits in each, and answer "another console holds it" with a higher
 * number than the take's. So a take the server granted supersedes every
 * request issued until its answer arrives (`acceptTake`): earlier beats
 * and beats sent while it was in flight alike.
 *
 * A beat sent while the take was in flight may carry a real change
 * (another console took control just then), and the `projection` event
 * that announces it may arrive before the take's answer, so its beat is
 * superseded too. So when one was (`acceptTake` answers true), the console
 * beats once more after applying the take: that beat leaves after the
 * server granted it, takes a higher number and says who holds control
 * now. Nothing on the server numbers the answers, so a restart changes
 * nothing here.
 */
export interface ControlAnswerOrder {
  /** The number of a POST about to leave (a beat or a take). */
  issue(): number;
  /** Whether a beat's answer applies; it then becomes the newest applied. */
  acceptBeat(seq: number): boolean;
  /**
   * A take the server granted (its answer holds control): it always
   * applies, and no answer to a request issued before it arrived applies
   * after it. True when a request left while the take was in flight (its
   * answer superseded): the console then beats once more.
   */
  acceptTake(seq: number): boolean;
}

export function controlAnswerOrder(): ControlAnswerOrder {
  let issued = 0;
  let applied = 0;
  return {
    issue() {
      issued += 1;
      return issued;
    },
    acceptBeat(seq) {
      if (seq <= applied) return false;
      applied = seq;
      return true;
    },
    acceptTake(seq) {
      const superseded = issued > seq;
      applied = Math.max(applied, issued, seq);
      return superseded;
    },
  };
}

/**
 * The toast an answer raises, if any: "gained" when this tab now holds
 * control and did not, "lost" when it held it and no longer does. None on
 * the first answer, nor for the tab's own «Tomar el control» (`ownTake`),
 * nor when control passes between two other consoles.
 */
export function controlChange(
  before: ProjectionControlDto | null,
  answer: ProjectionControlDto,
  ownTake: boolean,
): "gained" | "lost" | null {
  if (!before || ownTake) return null;
  const had = before.holder?.you === true;
  const has = answer.holder?.you === true;
  if (!had && has) return "gained";
  if (had && !has) return "lost";
  return null;
}
