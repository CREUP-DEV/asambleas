/**
 * The item votes an item vote dialog reads when it opens before the
 * console has them (its first read still out, or failed), so the vote it
 * records says which vote of the item it saw (`expectedLatestVoteId`,
 * CON-8) instead of checking nothing.
 */
export interface SeenVoteReader {
  /** On each opening: reads the item votes if the console has none yet. */
  opened(): void;
  /** Resolves once the read the last opening asked for is done (at once without one). */
  settled(): Promise<void>;
}

export function seenVoteReader(input: {
  /** The console holds the item votes. */
  ready: () => boolean;
  /** Reads them again. */
  refresh: () => Promise<void>;
  /** The dialog is open. */
  isOpen: () => boolean;
  /**
   * The read is done, for the opening that asked for it, with the dialog
   * still open: the dialog takes the item's newest vote then, if it still
   * has none and the votes came. A failed read calls it too, and the votes
   * did not come: the dialog then checks nothing, as before.
   */
  onRead: () => void;
}): SeenVoteReader {
  let token = 0;
  let pending: Promise<void> | null = null;
  return {
    opened() {
      const mine = ++token;
      pending = null;
      if (input.ready()) return;
      const read: Promise<void> = input
        .refresh()
        .catch(() => {})
        .then(() => {
          if (mine === token && input.isOpen()) input.onRead();
        })
        .finally(() => {
          if (pending === read) pending = null;
        });
      pending = read;
    },
    settled() {
      return pending ?? Promise.resolve();
    },
  };
}
