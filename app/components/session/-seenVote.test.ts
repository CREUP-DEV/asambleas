import { describe, expect, it, vi } from "vitest";
import { seenVoteReader } from "./-seenVote";

/** A read that resolves (or rejects) when told. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("seenVoteReader (CON-8, ItemVoteDialog)", () => {
  it("reads nothing when the console already holds the item votes", async () => {
    const refresh = vi.fn(() => Promise.resolve());
    const onRead = vi.fn();
    const reader = seenVoteReader({
      ready: () => true,
      refresh,
      isOpen: () => true,
      onRead,
    });
    reader.opened();
    await reader.settled();
    expect(refresh).not.toHaveBeenCalled();
    expect(onRead).not.toHaveBeenCalled();
  });

  it("reads them on opening without them, and settles once read", async () => {
    const read = deferred();
    const onRead = vi.fn();
    const reader = seenVoteReader({
      ready: () => false,
      refresh: () => read.promise,
      isOpen: () => true,
      onRead,
    });
    reader.opened();
    const settled = reader.settled();
    expect(onRead).not.toHaveBeenCalled();
    read.resolve();
    await settled;
    expect(onRead).toHaveBeenCalledTimes(1);
  });

  it("settles on a failed read too", async () => {
    const read = deferred();
    const onRead = vi.fn();
    const reader = seenVoteReader({
      ready: () => false,
      refresh: () => read.promise,
      isOpen: () => true,
      onRead,
    });
    reader.opened();
    const settled = reader.settled();
    read.reject(new Error("offline"));
    await expect(settled).resolves.toBeUndefined();
    expect(onRead).toHaveBeenCalledTimes(1);
  });

  it("lets a read go once the dialog closed or opened again", async () => {
    const first = deferred();
    const second = deferred();
    const reads = [first, second];
    let open = true;
    const onRead = vi.fn();
    const reader = seenVoteReader({
      ready: () => false,
      refresh: () => reads.shift()!.promise,
      isOpen: () => open,
      onRead,
    });
    reader.opened();
    const stale = reader.settled();
    reader.opened();
    first.resolve();
    await stale;
    expect(onRead).not.toHaveBeenCalled();
    open = false;
    second.resolve();
    await reader.settled();
    expect(onRead).not.toHaveBeenCalled();
  });
});
