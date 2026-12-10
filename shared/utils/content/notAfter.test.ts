import { describe, expect, it } from "vitest";
import { matchesNotAfter } from "./notAfter";
import { globalReplaceOps } from "./ops";

/**
 * matchesNotAfter finds what a lookbehind in front of the pattern found
 * before (Safari < 16.4 cannot parse one). The lookbehind regexes below run
 * here, in Node, only to compare: never in code the client loads
 * (`-noLookbehind.test.ts`).
 */

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function positions(matches: RegExpExecArray[] | RegExpMatchArray[]) {
  return matches.map((match) => [match.index, match[0]]);
}

/** The pattern globalReplaceOps used up to 2026-12 (ops.ts). */
function withLookbehind(find: string, word: string): RegExp {
  return new RegExp(`(?<!${word})${find}(?!${word})`, "gu");
}

function withoutLookbehind(find: string, word: string): RegExp {
  return new RegExp(`${find}(?!${word})`, "gu");
}

/** A small seeded PRNG (mulberry32), so a failure can be replayed. */
function prng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Letters (one astral), digits (one Arabic-Indic), `_` and punctuation.
const ALPHABET = ["a", "b", "Á", "1", "٣", "_", " ", ".", "(", ")", "-", "𝐀"];
const FINDS = ["a", "ab", ".", "(a)", "a.", "-", "𝐀", "1", "a a", "_a"];
const WORDS = ["[\\p{L}\\p{N}_]", "[\\p{L}\\p{N}]"];

describe("matchesNotAfter", () => {
  it("finds what the lookbehind found, on random texts", () => {
    const random = prng(20261207);
    for (let run = 0; run < 3000; run += 1) {
      const length = Math.floor(random() * 14);
      let text = "";
      for (let i = 0; i < length; i += 1) {
        text += ALPHABET[Math.floor(random() * ALPHABET.length)];
      }
      const find = escape(FINDS[Math.floor(random() * FINDS.length)]!);
      const word = WORDS[Math.floor(random() * WORDS.length)]!;
      const expected = positions([
        ...text.matchAll(withLookbehind(find, word)),
      ]);
      const actual = positions(
        matchesNotAfter(
          text,
          withoutLookbehind(find, word),
          new RegExp(`${word}$`, "u"),
        ),
      );
      expect(actual, JSON.stringify({ run, text, find, word })).toEqual(
        expected,
      );
    }
  });

  it("keeps touching matches that start with punctuation", () => {
    const pattern = /\.(?![\p{L}\p{N}_])/gu;
    expect(
      positions(matchesNotAfter("..", pattern, /[\p{L}\p{N}_]$/u)),
    ).toEqual([
      [0, "."],
      [1, "."],
    ]);
    expect(
      positions(
        matchesNotAfter("(x)(x)", /\(x\)(?![\p{L}\p{N}])/gu, /[\p{L}\p{N}]$/u),
      ),
    ).toEqual([
      [0, "(x)"],
      [3, "(x)"],
    ]);
  });

  it("reads an astral letter before a match as one letter", () => {
    expect(
      positions(matchesNotAfter("𝐀T1 T1", /T1(?![\p{L}\p{N}])/gu, /\p{L}$/u)),
    ).toEqual([[5, "T1"]]); // 𝐀 takes two code units
  });

  it("reads an astral letter in a class before a match, on V8 14.6 too", () => {
    // Node 26.14 answers false to /[\p{L}\p{N}]$/u.test("𝐀"): the class must
    // still reject the second 𝐀, as the lookbehind did (run 24 above).
    expect(
      positions(
        matchesNotAfter("1--𝐀𝐀)1", /𝐀(?![\p{L}\p{N}])/gu, /[\p{L}\p{N}]$/u),
      ),
    ).toEqual([]);
    expect(
      positions(
        matchesNotAfter("-𝐀 𝐀", /𝐀(?![\p{L}\p{N}])/gu, /[\p{L}\p{N}]$/u),
      ),
    ).toEqual([
      [1, "𝐀"],
      [4, "𝐀"],
    ]);
  });

  it("takes the longest label first, as LinkedText orders them", () => {
    const pattern = /(T12|T1)(?![\p{L}\p{N}])/gu;
    expect(
      positions(matchesNotAfter("T12, T1 y XT1", pattern, /[\p{L}\p{N}]$/u)),
    ).toEqual([
      [0, "T12"],
      [5, "T1"],
    ]);
  });

  it("leaves a pattern given without g as it is", () => {
    const pattern = /a(?!b)/u;
    expect(positions(matchesNotAfter("a ca a", pattern, /c$/u))).toEqual([
      [0, "a"],
      [5, "a"],
    ]);
    expect(pattern.lastIndex).toBe(0);
  });
});

describe("globalReplaceOps without a lookbehind", () => {
  it("replaces whole words only, in any case", () => {
    const ops = globalReplaceOps(
      [
        {
          id: "b1",
          type: "paragraph",
          text: "Junta, junta, Juntas y Junta_x Junta",
          marks: [],
        },
      ],
      "Junta",
      "Comisión",
    );
    expect(ops.map((op) => [op.from, op.baseText, op.text])).toEqual([
      [0, "Junta", "Comisión"],
      [7, "junta", "comisión"],
      [31, "Junta", "Comisión"],
    ]);
  });
});
