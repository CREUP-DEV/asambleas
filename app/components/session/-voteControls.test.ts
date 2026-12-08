import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  KEYED_TILES,
  liveBallotStep,
  radioKeyTarget,
  type LiveBallotAction,
  radioTabStop,
  tallyKeyInOtherDialog,
  tallyKeyTile,
  tallyLastKey,
  withoutLastOf,
} from "./-voteControls";

const key = (value: string, held: Partial<KeyboardEvent> = {}) => ({
  key: value,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  ...held,
});

describe("tallyKeyInOtherDialog", () => {
  // Stand-ins for the DOM (the tests run in Node): a dialog holds nodes.
  const tiles = { id: "tiles" } as unknown as Node;
  const dialogOf = (...held: unknown[]) => ({
    contains: (node: unknown) => held.includes(node),
  });
  const inside = (dialog: ReturnType<typeof dialogOf> | null) =>
    ({ closest: () => dialog }) as unknown as EventTarget;

  it("lets a key from the tiles' own dialog through", () => {
    expect(tallyKeyInOtherDialog(inside(dialogOf(tiles)), tiles)).toBe(false);
  });
  it("stops a key from a dialog stacked over the tiles' own", () => {
    expect(tallyKeyInOtherDialog(inside(dialogOf()), tiles)).toBe(true);
  });
  it("lets a key from outside any dialog through", () => {
    expect(tallyKeyInOtherDialog(inside(null), tiles)).toBe(false);
    expect(tallyKeyInOtherDialog({} as EventTarget, tiles)).toBe(false);
    expect(tallyKeyInOtherDialog(null, tiles)).toBe(false);
  });
  it("lets keys through before the tiles are mounted", () => {
    expect(tallyKeyInOtherDialog(inside(dialogOf()), null)).toBe(false);
  });
});

describe("tallyKeyTile", () => {
  it("maps the keys 1 to n to the tiles", () => {
    expect(tallyKeyTile(key("1"), false, 4)).toBe(0);
    expect(tallyKeyTile(key("4"), false, 4)).toBe(3);
    expect(tallyKeyTile(key("5"), false, 4)).toBeNull();
  });

  it("ignores other keys, held modifiers and typing in a field", () => {
    expect(tallyKeyTile(key("0"), false, 4)).toBeNull();
    expect(tallyKeyTile(key("a"), false, 4)).toBeNull();
    expect(tallyKeyTile(key("10"), false, 12)).toBeNull();
    expect(tallyKeyTile(key("1", { ctrlKey: true }), false, 4)).toBeNull();
    expect(tallyKeyTile(key("1", { metaKey: true }), false, 4)).toBeNull();
    expect(tallyKeyTile(key("1", { altKey: true }), false, 4)).toBeNull();
    expect(tallyKeyTile(key("1"), true, 4)).toBeNull();
  });

  it("adds one ballot for a held key, not one per auto-repeat", () => {
    expect(tallyKeyTile(key("1", { repeat: true }), false, 4)).toBeNull();
  });

  it("reaches nine tiles at most", () => {
    expect(tallyKeyTile(key("9"), false, 12)).toBe(8);
    expect(tallyLastKey(12)).toBe(KEYED_TILES);
    expect(tallyLastKey(4)).toBe(4);
  });
});

describe("withoutLastOf", () => {
  it("takes back the latest ballot of that kind only", () => {
    expect(withoutLastOf([0, "blank", 0, 1], 0)).toEqual([0, "blank", 1]);
    expect(withoutLastOf(["inFavor"], "against")).toEqual(["inFavor"]);
    expect(withoutLastOf([], "inFavor")).toEqual([]);
  });
});

/**
 * Plays the Mesa's actions on the tiles as the vote forms do: each step
 * moves one tile's count, never below zero.
 */
function play<K extends string | number>(
  actions: (LiveBallotAction<K> | { type: "remove"; key: K })[],
) {
  const counts = new Map<K, number>();
  let history: K[] = [];
  for (const action of actions) {
    const step = liveBallotStep(
      history,
      action.type === "remove"
        ? { ...action, count: counts.get(action.key) ?? 0 }
        : action,
    );
    if (!step) continue;
    history = step.history;
    counts.set(step.key, Math.max(0, (counts.get(step.key) ?? 0) + step.step));
  }
  return { counts: Object.fromEntries(counts), history };
}

describe("liveBallotStep", () => {
  it("undoes the last ballot added", () => {
    expect(
      play<number | "blank">([
        { type: "add", key: 0 },
        { type: "add", key: "blank" },
        { type: "undo" },
      ]),
    ).toEqual({ counts: { 0: 1, blank: 0 }, history: [0] });
  });

  it("after a tile's minus, undo takes back the ballot before it", () => {
    expect(
      play<number | "blank">([
        { type: "add", key: "blank" },
        { type: "add", key: 0 },
        { type: "remove", key: 0 },
        { type: "undo" },
      ]),
    ).toEqual({ counts: { 0: 0, blank: 0 }, history: [] });
  });

  it("moves nothing on an empty tile's minus nor undo with no history", () => {
    expect(liveBallotStep([], { type: "remove", key: 0, count: 0 })).toBeNull();
    expect(liveBallotStep([], { type: "undo" })).toBeNull();
    expect(
      play<number>([{ type: "remove", key: 1 }, { type: "undo" }]),
    ).toEqual({ counts: {}, history: [] });
  });

  it("never takes back a ballot the minus already took back", () => {
    expect(
      play<string>([
        { type: "add", key: "inFavor" },
        { type: "remove", key: "inFavor" },
        { type: "undo" },
        { type: "undo" },
      ]),
    ).toEqual({ counts: { inFavor: 0 }, history: [] });
  });
});

describe("radio groups", () => {
  it("moves with the left and right arrows, wrapping", () => {
    expect(radioKeyTarget("ArrowRight", 0, 4)).toBe(1);
    expect(radioKeyTarget("ArrowRight", 3, 4)).toBe(0);
    expect(radioKeyTarget("ArrowLeft", 0, 4)).toBe(3);
    expect(radioKeyTarget("ArrowLeft", 2, 4)).toBe(1);
    expect(radioKeyTarget("Enter", 0, 4)).toBeNull();
    expect(radioKeyTarget("ArrowRight", 0, 0)).toBeNull();
  });

  it("leaves the keys that scroll the dialog alone", () => {
    for (const scroll of ["ArrowUp", "ArrowDown", "Home", "End", "PageDown"]) {
      expect(radioKeyTarget(scroll, 1, 4), scroll).toBeNull();
    }
  });

  it("stops Tab once per group, on the checked choice or the first", () => {
    expect(radioTabStop(2)).toBe(2);
    expect(radioTabStop(-1)).toBe(0);
  });
});

/**
 * What the vote dialogs render (M-118, M-119, E-128, E-129, ENM-12): read
 * from the source, since these tests run without a DOM.
 */
const sessionDir = fileURLToPath(new URL(".", import.meta.url));
const appDir = fileURLToPath(new URL("../..", import.meta.url));
const source = (name: string) => readFileSync(join(sessionDir, name), "utf8");

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return vueFiles(path);
    return entry.name.endsWith(".vue") ? [path] : [];
  });
}

/**
 * Each sessionEmptyVote(...) call of a source: its top-level arguments, and
 * whether it is only a ref's first value (`ref<VoteInput>(sessionEmptyVote(`).
 */
function emptyVoteCalls(text: string) {
  const name = "sessionEmptyVote(";
  const calls: { text: string; args: string[]; initialRef: boolean }[] = [];
  for (
    let at = text.indexOf(name);
    at !== -1;
    at = text.indexOf(name, at + 1)
  ) {
    let depth = 0;
    let start = at + name.length;
    const args: string[] = [];
    let end = start;
    for (let i = start; i < text.length; i++) {
      const char = text[i]!;
      if ("([{".includes(char)) depth++;
      else if (")]}".includes(char)) {
        if (depth === 0) {
          end = i;
          break;
        }
        depth--;
      } else if (char === "," && depth === 0) {
        args.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
    const last = text.slice(start, end).trim();
    if (last) args.push(last);
    calls.push({
      text: text.slice(at, end + 1),
      args,
      initialRef: text.slice(0, at).trimEnd().endsWith("ref<VoteInput>("),
    });
  }
  return calls;
}

describe("session vote controls", () => {
  it("call the roll with radio groups in the dialog's own scroll", () => {
    const rollCall = source("RollCallBallots.vue");
    expect(rollCall).toContain("<SessionChoiceRadios");
    expect(rollCall).not.toMatch(/max-h-\d+/);
    expect(rollCall).not.toContain("overflow-y-auto");
    expect(rollCall).not.toContain('size="xs"');
    expect(rollCall).not.toContain("aria-pressed");
    const radios = source("ChoiceRadios.vue");
    expect(radios).toContain('role="radiogroup"');
    expect(radios).toContain('role="radio"');
    expect(radios).toContain(":aria-checked=");
    expect(radios).toContain('size="sm"');
    expect(radios).toContain("max-sm:min-h-9");
  });

  it("count every live vote with the same tiles, keys and undo", () => {
    for (const name of ["VoteFields.vue", "AlternativesVoteDialog.vue"]) {
      const file = source(name);
      expect(file, name).toContain("<SessionLiveTallyTiles");
      expect(file, name).toContain('@undo="');
      // One rule for every step of the count (liveBallotStep, tested above).
      expect(file, name).toContain("liveBallotStep(history.value, action)");
    }
    // Counts started again (repeat, reopen) leave nothing to undo.
    expect(source("AlternativesVoteDialog.vue")).toMatch(
      /function resetCounts\(\): void \{\s*history\.value = \[\];/,
    );
    const tiles = source("LiveTallyTiles.vue");
    expect(tiles).toContain("<UKbd");
    expect(tiles).toContain(":aria-keyshortcuts=");
    expect(tiles).toContain("session.vote.undoBallot");
    expect(tiles).toContain("useSingleKeyShortcuts");
  });

  it("put each amendment's option in a radio group named by its code", () => {
    const alternatives = source("AlternativesVoteDialog.vue");
    expect(alternatives).toContain("<SessionChoiceRadios");
    expect(alternatives).not.toContain('<UFieldGroup size="xs"');
    expect(alternatives).not.toContain("session.vote.abstentions");
  });

  it("open every vote form on the assembly's usual method", () => {
    const callers = vueFiles(appDir).filter((path) =>
      readFileSync(path, "utf8").includes("sessionEmptyVote("),
    );
    expect(callers.length).toBeGreaterThanOrEqual(8);
    for (const path of callers) {
      // Every blank form but a ref's first value, which the form replaces
      // when it opens, passes the method: a bare sessionEmptyVote("simple")
      // on a reset would fall back to a show of hands.
      for (const call of emptyVoteCalls(readFileSync(path, "utf8"))) {
        if (call.initialRef) continue;
        expect(call.args, `${path}: ${call.text}`).toHaveLength(3);
        expect(call.args[2], path).toContain("defaultVoteMethod(");
      }
    }
    expect(source("AlternativesVoteDialog.vue")).toContain(
      "defaultVoteMethod(",
    );
  });
});
