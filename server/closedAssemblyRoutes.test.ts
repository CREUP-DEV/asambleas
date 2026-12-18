/**
 * A closed assembly is read-only (owner's decision of 2026-12-16, after
 * SEG-9; server/utils/domain/closedAssembly.ts): every write under
 * /api/assemblies/[assembly] either calls assertAssemblyWritable (409
 * `assembly_closed` unless the actor is an Admin), is one of the writes
 * still allowed once closed, or calls a server function that already
 * refuses a closed assembly to everyone, Admin included. A new route file
 * that is none of the three fails here, so no write slips past the lock.
 * docs/assemblies-and-agenda.md («Una asamblea cerrada») keeps the same
 * lists in words.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const routesDir = join(root, "server/api/assemblies/[assembly]");
const toRoute = (path: string) =>
  relative(routesDir, path).split(sep).join("/");

const LOCK_CALL = "assertAssemblyWritable(";

/** Still written once closed, by whoever holds the usual permission. */
const ALLOWED_AFTER_CLOSE: Record<string, string> = {
  // Personal things: the account's own.
  "read-marks.put.ts": "one's own read marks",
  "documents/[document]/reading.post.ts": "reading statistics",
  "documents/[document]/presence.post.ts": "who is editing (in memory)",
  "documents/[document]/export.post.ts": "a PDF export job",
  "package/index.post.ts": "a build of the documentation package",
  "documents/[document]/notes/index.post.ts": "one's own private note",
  "documents/[document]/notes/[note].put.ts": "one's own private note",
  "documents/[document]/notes/[note].delete.ts": "one's own private note",
  "documents/[document]/amendments/[amendment]/notes/index.post.ts":
    "one's own private note",
  "documents/[document]/amendments/[amendment]/notes/[note].put.ts":
    "one's own private note",
  "documents/[document]/amendments/[amendment]/notes/[note].delete.ts":
    "one's own private note",
  // The acta de acuerdos: an AGET's is created after the close.
  "agreements-record/index.post.ts": "creating the acta de acuerdos",
  "agreements-record/texts.put.ts": "the acta's texts",
  "agreements-record/regenerate.post.ts": "regenerating the acta",
  "agreements-record/signing/index.post.ts": "signing the acta",
  "agreements-record/signing/signed.post.ts": "the acta's signed PDF",
  "agreements-record/signing/signed.delete.ts": "the acta's signed PDF",
  // Signing the approved texts.
  "documents/[document]/signing/index.post.ts": "signing an approved text",
  "documents/[document]/signing/signed.post.ts":
    "an approved text's signed PDF",
  "documents/[document]/signing/signed.delete.ts":
    "an approved text's signed PDF",
  // Corrections of form and conciliations.
  "documents/[document]/form-corrections/index.post.ts":
    "proposing a correction of form",
  "documents/[document]/form-corrections/[correction]/decision.post.ts":
    "deciding a correction of form",
  "documents/[document]/form-corrections/[correction]/index.delete.ts":
    "withdrawing a correction of form",
  "documents/[document]/conciliations/index.post.ts": "a conciliation",
  // The copy in Google Drive.
  "drive/index.put.ts": "binding the Drive folder",
  "drive/index.delete.ts": "unbinding the Drive folder",
  "drive/folder.post.ts": "creating the Drive folder",
  "drive/sync.post.ts": "asking for a Drive sync",
  // What a console left open still sends; none of it changes a record.
  "live-state.put.ts":
    "when not in session, only clearing the screen, the message and the limit (liveStateClearsOnly)",
  "live-tally.post.ts": "ending a count (tally null); a count is ignored",
  "live-pointer.post.ts": "ignored with a 204 outside the session",
  "live-scroll.post.ts": "ignored with a 204 outside the session",
  "projection-control.post.ts": "a console's beat, take or leave (in memory)",
  // Reopening, which ASSEMBLY_STATUS_TRANSITIONS rules.
  "status.put.ts": "reopening (closed -> in_session, assembly:manage)",
};

/**
 * Already refused to everyone once closed, Admin included, by the server
 * function named (its own check stays as it is): the route calls it, and
 * its body refuses through one of REFUSAL_PATTERNS.
 */
const REFUSED_BY_DOMAIN: Record<string, string> = {
  "index.delete.ts": "deleteAssembly",
  "agenda/copy.post.ts": "copyAgenda",
  "agenda/[item]/votes.post.ts": "recordItemVote",
  "votes/[vote].delete.ts": "voidItemVote",
  "votes/[vote]/unanimity.patch.ts": "setVoteUnanimity",
  "headcounts/index.post.ts": "recordHeadcount",
  "headcounts/[headcount].put.ts": "updateHeadcount",
  "speakers/index.post.ts": "addSpeakingTurn",
  "speakers/[turn].put.ts": "updateSpeakingTurn",
  "speakers/notes/index.post.ts": "noteSpeaker",
  "speakers/notes/[turn].delete.ts": "removeSpeakerNote",
  "documents/[document]/submit.post.ts": "submitDocument",
  "documents/[document]/withdraw.post.ts": "withdrawDocumentInRoom",
  "documents/[document]/final-vote.post.ts": "recordFinalVote",
  "documents/[document]/final-vote.delete.ts": "voidFinalVote",
  "documents/[document]/amendments/index.post.ts": "createAmendmentDraft",
  "documents/[document]/amendments/transactional.post.ts":
    "createTransactionalAmendment",
  "documents/[document]/amendments/alternatives.post.ts": "decideAlternatives",
  "documents/[document]/amendments/assent.post.ts": "applyBulkAssent",
  "documents/[document]/amendments/bloc-vote.post.ts": "decideBlocVote",
  "documents/[document]/amendments/lapse.post.ts": "applyBulkLapse",
  "documents/[document]/amendments/[amendment]/index.put.ts":
    "updateAmendmentDraft",
  "documents/[document]/amendments/[amendment]/submit.post.ts":
    "submitAmendment",
  "documents/[document]/amendments/[amendment]/unvalidate.post.ts":
    "undoAmendmentValidation",
  "documents/[document]/amendments/[amendment]/revisions/index.post.ts":
    "proposeTransactionalRevision",
};

/**
 * How those functions refuse a closed assembly: the shared gates
 * (assertAssemblyOpen, assertSessionOpen and the helpers built on them:
 * assertAmendable, lockOpenSession, the headcounts' and speakers' own) or a
 * status the closed one never meets.
 */
const REFUSAL_PATTERNS = [
  /\bassertAssemblyOpen\(/,
  /\bassertSessionOpen\(/,
  /\bassertAmendable\(/,
  /\blockOpenSession\(/,
  /\bassertCountable\(/,
  /\bassertOpen\(/,
  /\bassertNotable\(/,
  /\broomWithdrawalRefusal\(/,
  /status === "closed"/,
  /status !== "draft"/,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

const writeRoutes = files(routesDir)
  .filter((path) => !path.endsWith(".get.ts"))
  .map((path) => ({ route: toRoute(path), source: readFileSync(path, "utf8") }))
  .sort((a, b) => a.route.localeCompare(b.route));

const serverSources = files(join(root, "server/utils")).map((path) =>
  readFileSync(path, "utf8"),
);

/** The body of the top-level function `name`, from its declaration to its closing brace. */
function functionBody(name: string): string | null {
  const declaration = new RegExp(
    `^(?:export )?(?:async )?function ${name}\\b`,
    "m",
  );
  for (const source of serverSources) {
    const match = declaration.exec(source);
    if (!match) continue;
    const end = source.indexOf("\n}\n", match.index);
    return source.slice(match.index, end === -1 ? undefined : end);
  }
  return null;
}

describe("writes to a closed assembly (owner's decision of 2026-12-16)", () => {
  it("are all found", () => {
    // 109 on 2026-12-16: a wrong path must not pass with nothing checked.
    expect(writeRoutes.length).toBeGreaterThanOrEqual(109);
  });

  it("are each locked, allowed or refused by their server function", () => {
    const unclassified = writeRoutes
      .filter(
        ({ route, source }) =>
          !source.includes(LOCK_CALL) &&
          !(route in ALLOWED_AFTER_CLOSE) &&
          !(route in REFUSED_BY_DOMAIN),
      )
      .map(({ route }) => route);
    expect(unclassified).toEqual([]);
  });

  it("are on one side only", () => {
    const both = writeRoutes
      .filter(
        ({ route, source }) =>
          [
            source.includes(LOCK_CALL),
            route in ALLOWED_AFTER_CLOSE,
            route in REFUSED_BY_DOMAIN,
          ].filter(Boolean).length > 1,
      )
      .map(({ route }) => route);
    expect(both).toEqual([]);
  });

  it("name only routes that exist", () => {
    const known = new Set(writeRoutes.map(({ route }) => route));
    const stale = [
      ...Object.keys(ALLOWED_AFTER_CLOSE),
      ...Object.keys(REFUSED_BY_DOMAIN),
    ].filter((route) => !known.has(route));
    expect(stale).toEqual([]);
  });

  it("lock once the route has resolved the assembly", () => {
    // After the loader, so a hidden assembly still answers 404 and never
    // tells whether it is closed.
    const early = writeRoutes
      .filter(({ source }) => source.includes(LOCK_CALL))
      .filter(({ source }) => {
        const loader = source.search(
          /await (resolveAssemblyRoute|resolveDocumentRoute|loadAmendmentContext|loadAmendmentDocumentContext)\(event\)/,
        );
        return loader === -1 || source.indexOf(LOCK_CALL) < loader;
      })
      .map(({ route }) => route);
    expect(early).toEqual([]);
  });

  it.each(Object.entries(REFUSED_BY_DOMAIN))(
    "%s is refused by %s",
    (route, name) => {
      const entry = writeRoutes.find((candidate) => candidate.route === route);
      expect(entry?.source, "the route calls it").toMatch(
        new RegExp(`\\b${name}\\(`),
      );
      const body = functionBody(name);
      expect(body, `function ${name} in server/utils`).not.toBeNull();
      expect(
        REFUSAL_PATTERNS.some((pattern) => pattern.test(body!)),
        `${name} refuses a closed assembly`,
      ).toBe(true);
    },
  );
});
