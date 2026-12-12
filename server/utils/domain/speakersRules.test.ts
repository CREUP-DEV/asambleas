import { describe, expect, it } from "vitest";
import type { SpeakingTurnStatus } from "~~/shared/constants/domain";
import {
  canChangeTurnStatus,
  moveInQueue,
  planTurnUpdate,
  resumableTurn,
  sortTurns,
  TURN_RESUME_WINDOW_MS,
  speakerHistory,
  SPEAKER_SUGGESTIONS_MAX,
  turnEventType,
  turnsForActor,
  turnUpdateExpectationsHold,
  waitingQueue,
  type ListedTurn,
} from "./speakersRules";

describe("turnUpdateExpectationsHold", () => {
  it("accepts «Siguiente» on the list the console saw", () => {
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["x", "z"],
        speakingIds: ["w"],
        expectHead: true,
        expectedSpeakingId: "w",
      }),
    ).toBe(true);
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["x"],
        speakingIds: [],
        expectHead: true,
        expectedSpeakingId: null,
      }),
    ).toBe(true);
  });

  it("refuses the old head once a priority turn went ahead of it", () => {
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["priority", "x"],
        speakingIds: ["w"],
        expectHead: true,
        expectedSpeakingId: "w",
      }),
    ).toBe(false);
  });

  it("refuses to end someone the console did not see speaking", () => {
    // Another console gave the floor to y: x is still the head here.
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["x"],
        speakingIds: ["y"],
        expectHead: true,
        expectedSpeakingId: "w",
      }),
    ).toBe(false);
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["x"],
        speakingIds: ["y"],
        expectedSpeakingId: null,
      }),
    ).toBe(false);
  });

  it("refuses a head that already has the floor", () => {
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["z"],
        speakingIds: ["x"],
        expectHead: true,
        expectedSpeakingId: "w",
      }),
    ).toBe(false);
  });

  it("checks nothing for a change that names neither", () => {
    // Giving the floor to a chosen turn, or moving it, as before.
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["priority", "x"],
        speakingIds: ["y"],
      }),
    ).toBe(true);
    expect(
      turnUpdateExpectationsHold({
        turnId: "x",
        queue: ["priority", "x"],
        speakingIds: ["y"],
        expectHead: false,
      }),
    ).toBe(true);
  });
});

const minute = (n: number) => new Date(Date.UTC(2026, 10, 5, 10, n));

function turn(
  id: string,
  status: SpeakingTurnStatus,
  overrides: Partial<ListedTurn> = {},
): ListedTurn {
  return {
    id,
    status,
    position: 0,
    createdAt: minute(0),
    agendaItemId: "item1",
    startedAt: null,
    endedAt: null,
    ...overrides,
  };
}

describe("canChangeTurnStatus", () => {
  it("gives and ends the floor, and cancels", () => {
    expect(canChangeTurnStatus("waiting", "speaking")).toBe(true);
    expect(canChangeTurnStatus("waiting", "cancelled")).toBe(true);
    expect(canChangeTurnStatus("speaking", "done")).toBe(true);
    expect(canChangeTurnStatus("speaking", "cancelled")).toBe(true);
  });

  it("lets a cancelled turn go back to the queue", () => {
    expect(canChangeTurnStatus("cancelled", "waiting")).toBe(true);
  });

  it("lets a turn given the floor by mistake go back to the queue (SAL-3)", () => {
    expect(canChangeTurnStatus("speaking", "waiting")).toBe(true);
  });

  it("keeps a finished turn finished", () => {
    for (const to of ["waiting", "speaking", "cancelled"] as const) {
      expect(canChangeTurnStatus("done", to)).toBe(false);
    }
    expect(canChangeTurnStatus("waiting", "done")).toBe(false);
    expect(canChangeTurnStatus("done", "done")).toBe(true);
  });
});

describe("waitingQueue and moveInQueue", () => {
  it("orders by position, then arrival", () => {
    const queue = waitingQueue([
      turn("c", "waiting", { position: 1, createdAt: minute(3) }),
      turn("a", "waiting", { position: 0 }),
      turn("s", "speaking"),
      turn("b", "waiting", { position: 1, createdAt: minute(2) }),
    ]);
    expect(queue.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("moves a turn and clamps the place to the queue", () => {
    expect(moveInQueue(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveInQueue(["a", "b", "c"], "a", 99)).toEqual(["b", "c", "a"]);
    expect(moveInQueue(["a", "b"], "x", -3)).toEqual(["x", "a", "b"]);
  });
});

describe("undoing the end of a turn", () => {
  const ended = new Date("2026-11-21T17:00:00.000Z");
  const turn = {
    id: "t",
    status: "done" as const,
    noted: false,
    endedAt: ended,
  };
  const at = (ms: number) => new Date(ended.getTime() + ms);

  it("is possible shortly after, while nobody else has the floor", () => {
    expect(resumableTurn({ turn, speakingIds: [], now: at(5_000) })).toBe(true);
    expect(resumableTurn({ turn, speakingIds: ["x"], now: at(5_000) })).toBe(
      false,
    );
    expect(
      resumableTurn({
        turn,
        speakingIds: [],
        now: at(TURN_RESUME_WINDOW_MS + 1),
      }),
    ).toBe(false);
    expect(
      resumableTurn({
        turn: { ...turn, noted: true },
        speakingIds: [],
        now: at(5_000),
      }),
    ).toBe(false);
  });

  it("gives the floor back without a new start, and only when allowed", () => {
    expect(
      planTurnUpdate({
        turn: { id: "t", status: "done" },
        queue: ["a"],
        speakingIds: [],
        status: "speaking",
        resumable: true,
      }),
    ).toEqual({
      status: "speaking",
      resume: true,
      start: false,
      end: false,
      reset: false,
      finishIds: [],
      queue: ["a"],
    });
    expect(
      planTurnUpdate({
        turn: { id: "t", status: "done" },
        queue: [],
        speakingIds: [],
        status: "speaking",
      }),
    ).toBe("transition");
    expect(turnEventType({ from: "done", to: "speaking", moved: false })).toBe(
      "speaking_turn_resumed",
    );
  });
});

describe("planTurnUpdate", () => {
  const queue = ["a", "b", "c"];

  it("gives the floor and ends the turn that was speaking", () => {
    const plan = planTurnUpdate({
      turn: { id: "b", status: "waiting" },
      queue,
      speakingIds: ["s"],
      status: "speaking",
    });
    expect(plan).toEqual({
      status: "speaking",
      resume: false,
      start: true,
      end: false,
      reset: false,
      finishIds: ["s"],
      queue: ["a", "c"],
    });
  });

  it("reorders a waiting turn", () => {
    const plan = planTurnUpdate({
      turn: { id: "c", status: "waiting" },
      queue,
      speakingIds: [],
      position: 0,
    });
    expect(plan).toMatchObject({ status: "waiting", queue: ["c", "a", "b"] });
  });

  it("keeps the place of a waiting turn when only its name changes", () => {
    const plan = planTurnUpdate({
      turn: { id: "b", status: "waiting" },
      queue,
      speakingIds: [],
    });
    expect(plan).toMatchObject({ queue, start: false, end: false });
  });

  it("puts a restored turn at the end of the queue", () => {
    const plan = planTurnUpdate({
      turn: { id: "x", status: "cancelled" },
      queue,
      speakingIds: [],
      status: "waiting",
    });
    expect(plan).toMatchObject({ reset: true, queue: ["a", "b", "c", "x"] });
  });

  it("returns a speaking turn to the head of the queue in one change", () => {
    expect(
      planTurnUpdate({
        turn: { id: "s", status: "speaking" },
        queue,
        speakingIds: ["s"],
        status: "waiting",
        position: 0,
      }),
    ).toEqual({
      status: "waiting",
      resume: false,
      start: false,
      end: false,
      reset: true,
      finishIds: [],
      queue: ["s", "a", "b", "c"],
    });
    expect(
      turnEventType({ from: "speaking", to: "waiting", moved: true }),
    ).toBe("speaking_turn_restored");
  });

  it("ends the floor and takes a cancelled turn out of the queue", () => {
    expect(
      planTurnUpdate({
        turn: { id: "s", status: "speaking" },
        queue,
        speakingIds: ["s"],
        status: "done",
      }),
    ).toMatchObject({ end: true, finishIds: [], queue });
    expect(
      planTurnUpdate({
        turn: { id: "a", status: "waiting" },
        queue,
        speakingIds: [],
        status: "cancelled",
      }),
    ).toMatchObject({ end: true, queue: ["b", "c"] });
  });

  it("refuses impossible changes and moving a turn that is not waiting", () => {
    expect(
      planTurnUpdate({
        turn: { id: "d", status: "done" },
        queue,
        speakingIds: [],
        status: "speaking",
      }),
    ).toBe("transition");
    expect(
      planTurnUpdate({
        turn: { id: "s", status: "speaking" },
        queue,
        speakingIds: ["s"],
        position: 0,
      }),
    ).toBe("not_waiting");
  });
});

describe("turnsForActor", () => {
  const turns = [
    turn("s", "speaking"),
    turn("w", "waiting", { agendaItemId: "item2" }),
    turn("d1", "done"),
    turn("d2", "done", { agendaItemId: "item2" }),
    turn("c", "cancelled", { agendaItemId: null }),
  ];

  it("gives the Mesa the open turns and every turn of the item in debate", () => {
    const ids = (agendaItemId: string | null) =>
      turnsForActor(turns, {
        moderate: true,
        visible: false,
        agendaItemId,
      }).map((item) => item.id);
    expect(ids("item1")).toEqual(["s", "w", "d1"]);
    expect(ids(null)).toEqual(["s", "w", "c"]);
  });

  it("gives the Mesa back the turn it just changed, whatever its item", () => {
    expect(
      turnsForActor(turns, {
        moderate: true,
        visible: false,
        agendaItemId: "item1",
        include: ["c"],
      }).map((item) => item.id),
    ).toEqual(["s", "w", "d1", "c"]);
    expect(
      turnsForActor(turns, {
        moderate: false,
        visible: true,
        agendaItemId: "item1",
        include: ["c"],
      }).map((item) => item.id),
    ).toEqual(["s", "w"]);
  });

  it("shows attendees the floor and the queue only while visible", () => {
    expect(
      turnsForActor(turns, {
        moderate: false,
        visible: true,
        agendaItemId: "item1",
      }).map((item) => item.id),
    ).toEqual(["s", "w"]);
    expect(
      turnsForActor(turns, {
        moderate: false,
        visible: false,
        agendaItemId: "item1",
      }),
    ).toEqual([]);
  });
});

describe("sortTurns", () => {
  it("lists who speaks, the queue, then what already happened", () => {
    const sorted = sortTurns([
      turn("d2", "done", { startedAt: minute(5) }),
      turn("w2", "waiting", { position: 1 }),
      turn("c", "cancelled", { endedAt: minute(2) }),
      turn("s", "speaking", { startedAt: minute(9) }),
      turn("w1", "waiting", { position: 0 }),
      turn("d1", "done", { startedAt: minute(1) }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual([
      "s",
      "w1",
      "w2",
      "d1",
      "c",
      "d2",
    ]);
  });
});

describe("turnEventType", () => {
  it("names the change", () => {
    expect(
      turnEventType({ from: "waiting", to: "speaking", moved: true }),
    ).toBe("speaking_turn_started");
    expect(turnEventType({ from: "speaking", to: "done", moved: false })).toBe(
      "speaking_turn_finished",
    );
    expect(
      turnEventType({ from: "cancelled", to: "waiting", moved: true }),
    ).toBe("speaking_turn_restored");
    expect(turnEventType({ from: "waiting", to: "waiting", moved: true })).toBe(
      "speaking_turn_moved",
    );
    expect(
      turnEventType({ from: "waiting", to: "waiting", moved: false }),
    ).toBe("speaking_turn_updated");
  });
});

describe("speakerHistory", () => {
  const row = (
    memberId: string | null,
    status: SpeakingTurnStatus,
    speaker: string | null,
    at: number,
  ) => ({ memberId, status, speaker, createdAt: minute(at) });

  it("counts the turns a member spoke in, and its names latest first", () => {
    expect(
      speakerHistory([
        row("a", "done", "Ana López", 1),
        row("a", "done", "Luis Pérez", 2),
        row("a", "speaking", "ana lópez", 3),
        row("a", "cancelled", "Marta", 4),
        row("a", "waiting", null, 5),
        row("b", "waiting", "Pau", 6),
        row(null, "done", "Sin miembro", 7),
      ]),
    ).toEqual([
      // "b" was written down last: members in the order they first appear,
      // latest first.
      { memberId: "b", spoken: 0, speakers: ["Pau"] },
      {
        memberId: "a",
        spoken: 3,
        speakers: ["Marta", "ana lópez", "Luis Pérez"],
      },
    ]);
  });

  it("suggests a bounded number of names", () => {
    const many = Array.from({ length: SPEAKER_SUGGESTIONS_MAX + 5 }, (_, n) =>
      row("a", "done", `Persona ${n}`, n),
    );
    const [entry] = speakerHistory(many);
    expect(entry?.speakers).toHaveLength(SPEAKER_SUGGESTIONS_MAX);
    expect(entry?.speakers[0]).toBe(`Persona ${SPEAKER_SUGGESTIONS_MAX + 4}`);
  });
});
