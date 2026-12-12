import type { MaybeRefOrGetter } from "vue";
import type {
  LiveEventDto,
  SpeakersDto,
  SpeakingTurnBody,
  SpeakingTurnDto,
  SpeakingTurnUpdateBody,
} from "~~/shared/types/api";
import { useApi } from "../api/useApi";
import { keepLastGoodData } from "../fetch/lastGoodData";
import {
  isSessionSpeakersEvent,
  sessionSpeakers,
  sessionTurnMoveIndex,
  sessionTurnWho,
} from "./sessionModel";
import { sessionRestorePlace } from "./removedTurns";

/**
 * A notice that offers «Deshacer» stays at least this long (WCAG 2.2.1),
 * not the toaster's 5 seconds: the speakers' and the console's.
 */
export const UNDO_TOAST_DURATION_MS = 10_000;

export interface SessionSpeakersOptions {
  /** The assembly's API base, e.g. `/api/assemblies/{id}`. */
  baseUrl: MaybeRefOrGetter<string>;
  /** Fetch key of the assembly (its route param). */
  key: MaybeRefOrGetter<string>;
  /** Only the Mesa writes turns down; nothing is fetched for anyone else. */
  enabled: MaybeRefOrGetter<boolean>;
  /** The console's in-flight tracker (busy keys). */
  track: <T>(key: string, run: () => Promise<T>) => Promise<T>;
}

type TurnChange = Omit<SpeakingTurnUpdateBody, "updatedAt">;

/**
 * Speaking turns the Mesa writes down during the session: who asked for the
 * floor, who has it and who already spoke. Every change returns the whole
 * list, which replaces the one on screen; a conflict (another Mesa member
 * changed the same turn) reloads it. Live events from other devices reload
 * it too. A failed background reload keeps the list on screen and says so
 * quietly, without a toast per event.
 *
 * Busy keys: `speaker-add` while a turn is being added and `speaker-{id}`
 * while one turn changes. The server answers every change with the whole
 * list (`SpeakersDto`); `position` is the 0-based place among the waiting
 * turns, and it records `speakers` live events.
 */
export function useSessionSpeakers(options: SessionSpeakersOptions) {
  const api = useApi();
  const toast = useToast();
  const { t } = useI18n();

  const url = computed(() => `${toValue(options.baseUrl)}/speakers`);

  const speakersFetch = useAsyncData(
    () => `session-speakers-${toValue(options.key)}`,
    () =>
      toValue(options.enabled)
        ? api.get<SpeakersDto>(url.value)
        : Promise.resolve(null),
    { server: false, watch: [() => toValue(options.enabled)] },
  );
  const { data, stale, failed } = keepLastGoodData(speakersFetch, {
    resetOn: () => toValue(options.key),
  });

  const turns = computed<SpeakingTurnDto[]>(() => data.value?.turns ?? []);
  /** Each member's turns in the whole assembly (the Mesa only). */
  const history = computed(
    () =>
      new Map(
        (data.value?.history ?? []).map((entry) => [entry.memberId, entry]),
      ),
  );
  const view = computed(() => sessionSpeakers(turns.value));
  const byId = computed(
    () => new Map(turns.value.map((turn) => [turn.id, turn])),
  );
  const loading = computed(
    () =>
      !data.value &&
      (speakersFetch.status.value === "pending" ||
        speakersFetch.status.value === "idle"),
  );
  /** Nothing could be loaded at all (the panel offers to retry). */
  const unavailable = computed(
    () => !data.value && speakersFetch.status.value === "error",
  );

  function refresh(): Promise<void> {
    return speakersFetch.refresh();
  }

  function store(result: SpeakersDto | SpeakingTurnDto | null): void {
    if (result && Array.isArray((result as SpeakersDto).turns)) {
      data.value = result as SpeakersDto;
    } else {
      void refresh();
    }
  }

  /** Writes a turn down at the end of the queue. */
  async function add(body: SpeakingTurnBody): Promise<boolean> {
    try {
      const result = await options.track("speaker-add", () =>
        api.send<SpeakersDto | SpeakingTurnDto>(url.value, { body }),
      );
      store(result);
      return true;
    } catch (error) {
      api.notifyError(error, "session.speakers.errors.add");
      return false;
    }
  }

  /**
   * Sends one change of a turn. A conflict means another Mesa device changed
   * the list first (two people pressed "Siguiente" at once, or «Siguiente»
   * on a head or a speaker that changed elsewhere: next): nothing went
   * wrong, so the list is reloaded and a calm notice says so.
   */
  async function update(
    turn: SpeakingTurnDto,
    change: TurnChange,
  ): Promise<boolean> {
    const fresh = byId.value.get(turn.id) ?? turn;
    const body: SpeakingTurnUpdateBody = {
      ...change,
      updatedAt: fresh.updatedAt,
    };
    try {
      const result = await options.track(`speaker-${turn.id}`, () =>
        api.send<SpeakersDto>(`${url.value}/${encodeURIComponent(turn.id)}`, {
          method: "PUT",
          body,
        }),
      );
      store(result);
      return true;
    } catch (error) {
      if (api.isConflict(error)) {
        void refresh();
        toast.add({
          id: "session-speakers-changed",
          title: t("session.speakers.changedElsewhere"),
          color: "info",
          icon: "i-lucide-refresh-ccw",
        });
      } else {
        api.notifyError(error, "session.speakers.errors.update");
      }
      return false;
    }
  }

  /** Gives the floor to a turn; whoever was speaking is done. */
  function giveFloor(turn: SpeakingTurnDto): Promise<boolean> {
    return update(turn, { status: "speaking" });
  }

  /**
   * Ends a turn. A mistake is undone from the notice (user's decision of
   * 2026-11-21): the turn takes the floor back with its clock where it
   * stopped, while nobody else has it and only shortly after
   * (TURN_RESUME_WINDOW_MS on the server, which says so otherwise).
   */
  async function finish(turn: SpeakingTurnDto): Promise<boolean> {
    const before = byId.value.get(turn.id) ?? turn;
    const ok = await update(turn, { status: "done" });
    if (!ok) return false;
    const who = sessionTurnWho(before) ?? t("session.speakers.unnamed");
    toast.add({
      id: `session-speaker-finished-${turn.id}`,
      title: t("session.speakers.finished", { who }),
      color: "neutral",
      icon: "i-lucide-mic-off",
      duration: UNDO_TOAST_DURATION_MS,
      actions: [
        {
          label: t("session.actions.undo"),
          color: "neutral",
          variant: "outline",
          onClick: () => {
            void resume(before);
          },
        },
      ],
    });
    return true;
  }

  /**
   * Undoes the end of a turn: it has the floor again. When it no longer
   * can (someone else took the floor, or too long went by), the server's
   * reason is what the Mesa reads, and the list is read again.
   */
  async function resume(turn: SpeakingTurnDto): Promise<boolean> {
    const fresh = byId.value.get(turn.id) ?? turn;
    const body: SpeakingTurnUpdateBody = {
      status: "speaking",
      updatedAt: fresh.updatedAt,
    };
    try {
      const result = await options.track(`speaker-${turn.id}`, () =>
        api.send<SpeakersDto>(`${url.value}/${encodeURIComponent(turn.id)}`, {
          method: "PUT",
          body,
        }),
      );
      store(result);
    } catch (error) {
      void refresh();
      api.notifyError(error, "session.speakers.errors.update");
      return false;
    }
    toast.add({
      id: `session-speaker-finished-${turn.id}`,
      title: t("session.speakers.resumed", {
        who: sessionTurnWho(turn) ?? t("session.speakers.unnamed"),
      }),
      color: "success",
      icon: "i-lucide-mic",
    });
    return true;
  }

  /** Fixes the person's name of a turn; blank clears it. */
  function rename(turn: SpeakingTurnDto, speaker: string): Promise<boolean> {
    return update(turn, { speaker: speaker.trim() || null });
  }

  /** Gives a turn a time limit in seconds, or takes it away (null). */
  function setLimit(
    turn: SpeakingTurnDto,
    limitSeconds: number | null,
  ): Promise<boolean> {
    return update(turn, { limitSeconds });
  }

  /**
   * Writes a turn down again at `place` of the waiting list: the same
   * member, person and agenda item, as a new turn. True once it is back on
   * the list, even if it could not be moved up to its place.
   */
  async function writeAgain(
    turn: SpeakingTurnDto,
    place: number,
  ): Promise<boolean> {
    const before = new Set(turns.value.map((other) => other.id));
    const ok = await add({
      memberId: turn.member?.id ?? null,
      speaker: turn.speaker,
      ...(turn.agendaItemId ? { agendaItemId: turn.agendaItemId } : {}),
    });
    if (!ok) return false;
    const waiting = view.value.waiting;
    const created = waiting.find((other) => !before.has(other.id));
    if (created && waiting.indexOf(created) > place) {
      await update(created, { position: place });
    }
    return true;
  }

  /**
   * Puts a cancelled turn back in the waiting list at `place` (0 speaks
   * next). The Mesa's list keeps a cancelled turn only while it belongs to
   * the agenda item in debate (open turns carry over between items): one
   * written down for an earlier item is gone from it, and its `updatedAt`
   * with it, so it is written down again in the same place instead. A turn
   * still listed but no longer cancelled is already back (the toast's
   * «Deshacer» after «Quitados», or pressed twice): nothing is written, so
   * it is never on the list twice.
   */
  async function restore(
    turn: SpeakingTurnDto,
    place: number,
  ): Promise<boolean> {
    const listed = byId.value.get(turn.id);
    if (listed?.status === "cancelled") {
      return update(listed, { status: "waiting", position: place });
    }
    if (listed) return true;
    return writeAgain(turn, place);
  }

  /**
   * Takes a turn off the list (the person no longer wants to speak), at
   * once: the Mesa does it often, mid-debate. A mistake is undone from the
   * toast or, once it is gone, from «Quitados» (bringBack): the turn goes
   * back to its place.
   */
  async function remove(turn: SpeakingTurnDto): Promise<boolean> {
    const before = byId.value.get(turn.id) ?? turn;
    const place = Math.max(
      0,
      view.value.waiting.findIndex((other) => other.id === turn.id),
    );
    const ok = await update(turn, { status: "cancelled" });
    if (!ok) return false;
    toast.add({
      id: `session-speaker-removed-${turn.id}`,
      title: t("session.speakers.removed", {
        who: sessionTurnWho(before) ?? t("session.speakers.unnamed"),
      }),
      color: "neutral",
      icon: "i-lucide-x",
      duration: UNDO_TOAST_DURATION_MS,
      actions: [
        {
          label: t("session.actions.undo"),
          color: "neutral",
          variant: "outline",
          onClick: () => {
            void restore(before, place);
          },
        },
      ],
    });
    return true;
  }

  /**
   * Puts a turn the Mesa took off the list back in it, from «Quitados»: at
   * the place it had then (sessionRestorePlace), the end at most. Its
   * notice, if still up, goes: its «Deshacer» has nothing left to undo.
   */
  async function bringBack(turn: SpeakingTurnDto): Promise<boolean> {
    const ok = await restore(
      turn,
      sessionRestorePlace(turn, view.value.waiting.length),
    );
    if (ok) toast.remove(`session-speaker-removed-${turn.id}`);
    return ok;
  }

  /**
   * Takes the floor back from a turn given by mistake: it goes back to the
   * head of the waiting list, as if it had not spoken yet. One write
   * (speaking to waiting, SAL-3), under the turn's optimistic lock, so it is
   * never left cancelled halfway.
   */
  function returnToQueue(turn: SpeakingTurnDto): Promise<boolean> {
    return update(turn, { status: "waiting", position: 0 });
  }

  /**
   * Where each turn being moved goes, and the move under way (SAL-2):
   * clicks made while its PUT goes add up to one target instead of being
   * dropped, and the next PUT takes the turn there in one go.
   */
  const moveTargets = new Map<string, number>();
  const moveRuns = new Map<string, Promise<boolean>>();

  /**
   * Moves a waiting turn one place up (-1) or down (1), from where a move
   * under way already takes it. One PUT at a time per turn, each with the
   * latest target; resolves when the turn is there or a PUT failed.
   */
  function move(turn: SpeakingTurnDto, step: 1 | -1): Promise<boolean> {
    const position = sessionTurnMoveIndex(
      view.value.waiting,
      turn.id,
      step,
      moveTargets.get(turn.id),
    );
    if (position === null) {
      return moveRuns.get(turn.id) ?? Promise.resolve(false);
    }
    moveTargets.set(turn.id, position);
    const running = moveRuns.get(turn.id);
    if (running) return running;
    const run = (async () => {
      let sent: number | null = null;
      let ok = true;
      try {
        for (;;) {
          const target = moveTargets.get(turn.id);
          if (target === undefined || target === sent) break;
          sent = target;
          ok = await update(turn, { position: target });
          if (!ok) break;
        }
      } finally {
        moveTargets.delete(turn.id);
        moveRuns.delete(turn.id);
      }
      return ok;
    })();
    moveRuns.set(turn.id, run);
    return run;
  }

  /** Takes a waiting turn to the head of the queue in one PUT (SAL-2). */
  function moveToTop(turn: SpeakingTurnDto): Promise<boolean> {
    return update(turn, { position: 0 });
  }

  /**
   * The next step of the floor: the first waiting turn speaks (which ends
   * the current one), or, with nobody waiting, the current turn ends. The
   * server checks that the head and the speaker are still the ones on this
   * screen: a list another console changed meanwhile (a priority turn, the
   * floor given there) answers 409, reloads and says so, instead of giving
   * the floor to the wrong person or ending whoever speaks now.
   */
  function next(): Promise<boolean> {
    const first = view.value.waiting[0];
    if (first) {
      return update(first, {
        status: "speaking",
        expectHead: true,
        expectedSpeakingId: view.value.speaking?.id ?? null,
      });
    }
    const current = view.value.speaking;
    return current ? finish(current) : Promise.resolve(false);
  }

  function onLive(events: LiveEventDto[]): void {
    if (events.some(isSessionSpeakersEvent)) void refresh();
  }

  return {
    turns,
    history,
    view,
    loading,
    unavailable,
    stale,
    failed,
    /** The read's status, for useRetryFailed. */
    status: speakersFetch.status,
    refresh,
    add,
    giveFloor,
    finish,
    rename,
    setLimit,
    remove,
    bringBack,
    returnToQueue,
    move,
    moveToTop,
    next,
    onLive,
  };
}

export type SessionSpeakersState = ReturnType<typeof useSessionSpeakers>;
