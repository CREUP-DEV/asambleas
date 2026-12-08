/**
 * The matches of `pattern` that do not start right after a code point
 * `previous` matches: what a negative lookbehind in front of the pattern
 * finds, written without one. Safari before 16.4 cannot parse a lookbehind,
 * and a regex literal or `new RegExp` with one throws a SyntaxError that takes
 * the whole module down on those iPhones (`app/-noLookbehind.test.ts` keeps
 * it out of the client's code).
 *
 * `pattern` keeps its own lookahead; it is run global, so its other flags
 * (`u` above all) stay as given. `previous` is anchored at its end
 * (`/[\p{L}\p{N}]$/u`) and is tested on the code point before each match, a
 * surrogate pair whole; it must not be global. Matches never overlap, left to right, as `matchAll`
 * gives them.
 */
export function matchesNotAfter(
  text: string,
  pattern: RegExp,
  previous: RegExp,
): RegExpExecArray[] {
  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const scan = new RegExp(pattern.source, flags);
  const unicode = /[uv]/.test(flags);
  const out: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  while ((match = scan.exec(text)) !== null) {
    const at = match.index;
    const rejected =
      at > 0 && previous.test(text.slice(Math.max(0, at - 2), at));
    if (!rejected) out.push(match);
    // A rejected position, or an empty match, moves on by one character
    // (a whole code point in unicode mode), as the engine itself would.
    if (rejected || match[0] === "") {
      scan.lastIndex = at + step(text, at, unicode);
    }
  }
  return out;
}

function step(text: string, at: number, unicode: boolean): number {
  if (!unicode) return 1;
  const code = text.codePointAt(at);
  return code !== undefined && code > 0xffff ? 2 : 1;
}
