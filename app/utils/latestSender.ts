/**
 * Sends values one POST at a time, latest wins: a push made while one is in
 * flight replaces any other still waiting, so a slow network sends the
 * newest value next instead of every value it fell behind on, and a value
 * never overtakes one pushed before it. A failed send is dropped; the next
 * push sends again. Used for the live count (latestTallySender) and the
 * Mesa's scroll (SessionDocumentPreview).
 */
export function latestSender<T>(
  send: (value: T) => Promise<unknown>,
): (value: T) => void {
  let latest: T;
  /** A push not sent yet (the latest one). */
  let waiting = false;
  /** A POST is in flight, or about to be. */
  let running = false;

  async function drain(): Promise<void> {
    running = true;
    while (waiting) {
      waiting = false;
      try {
        await send(latest);
      } catch {
        // Dropped: the next push sends again.
      }
    }
    running = false;
  }

  return (value) => {
    latest = value;
    waiting = true;
    if (!running) void drain();
  };
}
