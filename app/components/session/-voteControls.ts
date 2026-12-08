/**
 * The keyboard and history rules shared by the session's vote controls:
 * the tiles of a count taken live (SessionLiveTallyTiles: VoteFields and the
 * vote between alternatives) and the radio groups of a roll call or of an
 * amendment's option (SessionChoiceRadios). Pure, so they are tested apart.
 */

/** The tiles a key reaches: the first nine (keys 1 to 9). */
export const KEYED_TILES = 9;

/**
 * The tile a key press adds a ballot to (index), or null: only the keys 1
 * to the last tile (at most 9), never with Ctrl, Cmd or Alt held, nor while
 * typing in a field (WCAG 2.1.4: single-key shortcuts can be turned off,
 * which the caller checks). A held key adds one ballot, not one per
 * auto-repeat, as the console's own shortcuts act once (sesion.vue).
 */
export function tallyKeyTile(
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat"
  >,
  inField: boolean,
  tileCount: number,
): number | null {
  if (event.repeat) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || inField) return null;
  if (!/^[1-9]$/.test(event.key)) return null;
  const index = Number(event.key) - 1;
  return index < Math.min(tileCount, KEYED_TILES) ? index : null;
}

/**
 * Whether a key press comes from a dialog other than the one holding the
 * tiles, such as the discard confirmation stacked over the vote: its digits
 * are not ballots. A press from no dialog (the page, the body) reaches them.
 */
export function tallyKeyInOtherDialog(
  target: EventTarget | null,
  tiles: Node | null,
): boolean {
  if (!tiles) return false;
  const closest = (target as Partial<Element> | null)?.closest;
  const dialog = closest?.call(
    target as Element,
    "[role='dialog'], [role='alertdialog']",
  );
  return Boolean(dialog && !dialog.contains(tiles));
}

/** The last key that reaches a tile, for the hint («Teclas 1 a n»). */
export function tallyLastKey(tileCount: number): number {
  return Math.min(tileCount, KEYED_TILES);
}

/**
 * The ballots added, in order, without the latest one of `key`: what «−» on
 * a tile leaves for «Deshacer el último», so undo never takes back a ballot
 * already taken back.
 */
export function withoutLastOf<K>(history: readonly K[], key: K): K[] {
  const index = history.lastIndexOf(key);
  return index === -1 ? [...history] : history.filter((_, at) => at !== index);
}

/** What the Mesa does on the tiles of a live count. */
export type LiveBallotAction<K> =
  | { type: "add"; key: K }
  /** «−» on a tile that holds `count` ballots. */
  | { type: "remove"; key: K; count: number }
  | { type: "undo" };

/**
 * One step of a live count (VoteFields and the vote between alternatives):
 * the tile whose count moves, by how much, and the history of ballots added
 * it leaves for «Deshacer el último»; null when nothing moves (−1 on an
 * empty tile, undo with nothing to take back). The caller clears the
 * history whenever the counts start again.
 */
export function liveBallotStep<K>(
  history: readonly K[],
  action: LiveBallotAction<K>,
): { key: K; step: 1 | -1; history: K[] } | null {
  switch (action.type) {
    case "add":
      return { key: action.key, step: 1, history: [...history, action.key] };
    case "remove":
      if (action.count <= 0) return null;
      return {
        key: action.key,
        step: -1,
        history: withoutLastOf(history, action.key),
      };
    case "undo": {
      if (history.length === 0) return null;
      return {
        key: history[history.length - 1]!,
        step: -1,
        history: history.slice(0, -1),
      };
    }
  }
}

/**
 * Where an arrow key moves in a radio group (WAI-ARIA radio group pattern):
 * the next or previous choice, wrapping; null for any other key. Moving
 * also checks the choice it lands on. Only the left and right arrows, as the
 * groups lie in a row: the up and down arrows, Home and End are left to
 * scroll the dialog, so a key meant to scroll a roll call of fifty rows
 * never changes the ballot of the row last clicked.
 */
export function radioKeyTarget(
  key: string,
  index: number,
  count: number,
): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    default:
      return null;
  }
}

/**
 * The one choice of a radio group the Tab key stops at: the checked one,
 * else the first, so a roll call of fifty delegations is fifty stops, not
 * two hundred.
 */
export function radioTabStop(checked: number): number {
  return checked >= 0 ? checked : 0;
}
