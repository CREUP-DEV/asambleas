import { describe, expect, it } from "vitest";
import { latestSender } from "./latestSender";

/** A fake POST that stays in flight until `finish` is called. */
function fakePost() {
  const sent: string[] = [];
  const pending: (() => void)[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const send = (value: string) => {
    sent.push(value);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<void>((resolve) =>
      pending.push(() => {
        inFlight -= 1;
        resolve();
      }),
    );
  };
  const finish = async () => {
    pending.shift()?.();
    // Let the sender's loop pick up what waits.
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { sent, send, finish, maxInFlight: () => maxInFlight };
}

describe("latestSender", () => {
  it("sends once, at once, when nothing is in flight", async () => {
    const post = fakePost();
    const push = latestSender(post.send);
    push("a");
    expect(post.sent).toEqual(["a"]);
    await post.finish();
    expect(post.sent).toEqual(["a"]);
  });

  it("collapses the pushes made during a send to the latest", async () => {
    const post = fakePost();
    const push = latestSender(post.send);
    push("a");
    push("b");
    push("c");
    push("d");
    expect(post.sent).toEqual(["a"]);
    await post.finish();
    expect(post.sent).toEqual(["a", "d"]);
    await post.finish();
    expect(post.sent).toEqual(["a", "d"]);
  });

  it("keeps the order and has one send in flight at a time", async () => {
    const post = fakePost();
    const push = latestSender(post.send);
    push("a");
    push("b");
    await post.finish();
    push("c");
    await post.finish();
    await post.finish();
    expect(post.sent).toEqual(["a", "b", "c"]);
    expect(post.maxInFlight()).toBe(1);
  });

  it("goes on after a failed send", async () => {
    const sent: string[] = [];
    let fail = true;
    const push = latestSender(async (value: string) => {
      sent.push(value);
      if (fail) throw new Error("offline");
    });
    push("a");
    await Promise.resolve();
    await Promise.resolve();
    fail = false;
    push("b");
    await Promise.resolve();
    expect(sent).toEqual(["a", "b"]);
  });
});
