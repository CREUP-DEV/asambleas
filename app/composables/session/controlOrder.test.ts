import { describe, expect, it } from "vitest";
import type { ProjectionControlDto } from "~~/shared/types/api";
import { controlAnswerOrder, controlChange } from "./controlOrder";

const mine: ProjectionControlDto = {
  holder: { name: "Mesa", you: true, sameAccount: true },
  consoles: 2,
};
const other = (name: string): ProjectionControlDto => ({
  holder: { name, you: false, sameAccount: false },
  consoles: 2,
});
const nobody: ProjectionControlDto = { holder: null, consoles: 0 };

describe("controlAnswerOrder", () => {
  it("refuses a beat sent before a take that answers after it", () => {
    const order = controlAnswerOrder();
    const beat = order.issue();
    const take = order.issue();
    // Nothing left while the take was in flight: no beat again.
    expect(order.acceptTake(take)).toBe(false);
    expect(order.acceptBeat(beat)).toBe(false);
  });

  it("refuses a beat sent while the take was in flight, and asks again", () => {
    // Another console takes control just after this one: the `projection`
    // event's beat leaves while the take is in flight and is superseded,
    // so the take answers true and the console beats once more.
    const order = controlAnswerOrder();
    const take = order.issue();
    const beat = order.issue();
    expect(order.acceptTake(take)).toBe(true);
    expect(order.acceptBeat(beat)).toBe(false);
    const again = order.issue();
    expect(order.acceptBeat(again)).toBe(true);
  });

  it("applies a beat sent after the take's answer", () => {
    const order = controlAnswerOrder();
    const take = order.issue();
    expect(order.acceptTake(take)).toBe(false);
    const beat = order.issue();
    expect(order.acceptBeat(beat)).toBe(true);
  });

  it("applies beats in order and refuses an older one arriving late", () => {
    const order = controlAnswerOrder();
    const first = order.issue();
    const second = order.issue();
    const third = order.issue();
    expect(order.acceptBeat(first)).toBe(true);
    expect(order.acceptBeat(third)).toBe(true);
    expect(order.acceptBeat(second)).toBe(false);
  });

  it("keeps a loss once a newer beat said so", () => {
    // Holding control, a beat leaves; a `projection` event's refresh sends
    // another, which answers first that someone else took it. The first
    // beat's late answer (still holding) must not bring control back.
    const order = controlAnswerOrder();
    const slow = order.issue();
    const refresh = order.issue();
    expect(order.acceptBeat(refresh)).toBe(true);
    expect(order.acceptBeat(slow)).toBe(false);
  });

  it("applies a take even after a later beat applied", () => {
    const order = controlAnswerOrder();
    const take = order.issue();
    const beat = order.issue();
    expect(order.acceptBeat(beat)).toBe(true);
    // The beat that applied first is overridden too: ask again.
    expect(order.acceptTake(take)).toBe(true);
    expect(order.acceptBeat(beat)).toBe(false);
  });
});

describe("controlChange", () => {
  it("says nothing on the first answer", () => {
    expect(controlChange(null, mine, false)).toBeNull();
  });

  it("says nothing for the tab's own take", () => {
    expect(controlChange(other("Otra"), mine, true)).toBeNull();
  });

  it("tells when control comes and goes", () => {
    expect(controlChange(other("Otra"), mine, false)).toBe("gained");
    expect(controlChange(nobody, mine, false)).toBe("gained");
    expect(controlChange(mine, other("Otra"), false)).toBe("lost");
    expect(controlChange(mine, nobody, false)).toBe("lost");
  });

  it("says nothing while control passes between other consoles", () => {
    expect(controlChange(other("Una"), other("Otra"), false)).toBeNull();
    expect(controlChange(mine, mine, false)).toBeNull();
  });
});
