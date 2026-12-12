import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeAllLiveStreams,
  openLiveStreamCount,
  trackLiveStream,
} from "./streams";

afterEach(() => {
  closeAllLiveStreams();
});

describe("live streams on shutdown (OPS-5)", () => {
  it("closes every open stream once", () => {
    const a = vi.fn();
    const b = vi.fn();
    trackLiveStream(a);
    trackLiveStream(b);
    expect(closeAllLiveStreams()).toBe(2);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(closeAllLiveStreams()).toBe(0);
  });

  it("forgets a stream that closed by itself", () => {
    const close = vi.fn();
    const untrack = trackLiveStream(close);
    untrack();
    expect(openLiveStreamCount()).toBe(0);
    closeAllLiveStreams();
    expect(close).not.toHaveBeenCalled();
  });

  it("one stream that fails never keeps the others open", () => {
    const after = vi.fn();
    trackLiveStream(() => {
      throw new Error("gone");
    });
    trackLiveStream(after);
    expect(closeAllLiveStreams()).toBe(2);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("a cleanup that unregisters itself while closing is safe", () => {
    let untrack: () => void = () => {};
    const close = vi.fn(() => untrack());
    untrack = trackLiveStream(close);
    expect(closeAllLiveStreams()).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(openLiveStreamCount()).toBe(0);
  });
});
