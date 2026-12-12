import { describe, expect, it } from "vitest";
import { amendmentDto } from "~~/shared/testing/dtos";
import type {
  AcceptanceDto,
  AmendmentDto,
  MemberRef,
} from "~~/shared/types/api";
import type { AmendmentOp, Block } from "~~/shared/types/content";
import { diffPassage } from "~~/shared/utils/content/diff";
import { blocksToEditor, editorToBlocks } from "~~/shared/utils/content/editor";
import { validateOps } from "~~/shared/utils/content/ops";
import {
  proponentReviewBacklog,
  transactionalAfterSecretaria,
  transactionalAnswerOf,
  transactionalAnswerNotNeeded,
  transactionalAuthorTurn,
  transactionalClosure,
  transactionalAuthorsToAsk,
  transactionalComposerSeed,
  transactionalGroupSources,
  transactionalLinksOf,
  transactionalMemberList,
  transactionalNextSteps,
  proposedByPresenter,
  proposerAcceptanceShown,
  transactionalPartySources,
  transactionalProgressMessage,
  transactionalProgressOf,
  type TransactionalProgressView,
  transactionalRejectedBy,
  transactionalRejectedByAuthors,
  transactionalSameBlocks,
  transactionalSameIds,
  transactionalSourceBlockers,
  transactionalSourceCandidates,
  transactionalSourceEligible,
  transactionalStandIn,
  widenedEdit,
  narrowedEdit,
  presentsOriginal,
  transactionalSourceLimit,
  transactionalSourcesInOrder,
  transactionalSourcesReplaced,
  transactionalsOverSource,
} from "./transactional";

const p = (id: string, text: string): Block => ({
  id,
  type: "paragraph",
  text,
  marks: [],
});

const base: Block[] = [
  p("b1", "Primer párrafo del texto."),
  p("b2", "El Consejo financiará la totalidad de las becas."),
  p("b3", "Tercer párrafo con más contenido."),
  p("b4", "Cuarto párrafo final."),
];

let counter = 0;
const newId = () => `new${(counter += 1).toString().padStart(4, "0")}`;

const member = (id: string): MemberRef => ({
  id,
  acronym: id.toUpperCase(),
  name: `Consejo ${id}`,
  kind: "asociado",
});

const party = (
  id: string,
  role: AcceptanceDto["role"],
  decision: AcceptanceDto["decision"] = "pending",
): AcceptanceDto => ({
  member: member(id),
  role,
  decision,
  decidedAt: decision === "pending" ? null : "2026-11-02T10:00:00.000Z",
  recordedBy: "party",
});

const amendment = amendmentDto;

const replace = (
  blockId: string,
  from: number,
  to: number,
  text: string,
): AmendmentOp => {
  const block = base.find((candidate) => candidate.id === blockId)!;
  return {
    op: "replace",
    blockId,
    from,
    to,
    text,
    baseText: block.text.slice(from, to),
  };
};

const vote: NonNullable<AmendmentDto["outcomeVote"]> = {
  id: "v",
  subjectType: "amendment",
  subjectId: "t",
  method: "show_of_hands",
  inFavor: 1,
  against: 9,
  abstentions: 0,
  blank: 0,
  invalid: 0,
  notCast: 0,
  present: null,
  majority: "simple",
  result: "rejected",
  note: null,
  question: null,
  unanimous: false,
  options: null,
  winningOption: null,
  tieResolution: null,
  winnerOutcome: null,
  ballots: null,
  blocAmendmentIds: null,
  election: null,
  recordedAt: "2026-11-03T10:00:00.000Z",
  updatedAt: "2026-11-03T10:00:00.000Z",
  voidedAt: null,
};

describe("transactional sources", () => {
  const change = [replace("b2", 3, 10, "Comité")];

  it("combines published, undecided amendments with text, late ones awaiting admission too", () => {
    expect(transactionalSourceEligible(amendment("a", change))).toBe(true);
    // Recorded before validation existed: public.
    expect(
      transactionalSourceEligible(
        amendment("a", change, { reviewState: null }),
      ),
    ).toBe(true);
    const no = (extra: Partial<AmendmentDto>) =>
      transactionalSourceEligible(amendment("a", change, extra));
    expect(no({ status: "draft", reviewState: null })).toBe(false);
    expect(no({ reviewState: "pending_validation" })).toBe(false);
    expect(no({ reviewState: "validated" })).toBe(false);
    expect(no({ reviewState: "pending_authors" })).toBe(false);
    // Late and still waiting for the assembly's decision: a parent too,
    // replaced only once admitted (user's decision of 2026-11-19).
    expect(no({ late: true, admission: "pending" })).toBe(true);
    expect(no({ late: true, admission: "inadmissible" })).toBe(false);
    expect(no({ status: "approved", decidedAt: "2026-11-02" })).toBe(false);
    expect(no({ status: "withdrawn" })).toBe(false);
    expect(no({ status: "transacted" })).toBe(false);
  });

  it("leaves out a transactional its main authors have not all accepted", () => {
    // The Mesa's live one: validated and published at once, authors pending.
    const live = (acceptances: AcceptanceDto[]) =>
      transactionalSourceEligible(
        amendment("t", change, {
          kind: "transactional",
          reviewState: "published",
          acceptances,
        }),
      );
    expect(
      live([party("ceum", "author", "accepted"), party("caub", "author")]),
    ).toBe(false);
    expect(live([party("ceum", "author", "rejected")])).toBe(false);
    expect(
      live([
        party("ceum", "author", "accepted"),
        party("caub", "author", "accepted"),
      ]),
    ).toBe(true);
    // A row left by the removed presenter approval does not hold it back.
    expect(
      live([party("ceum", "author", "accepted"), party("cea", "proponent")]),
    ).toBe(true);
    expect(live([])).toBe(true);
    // Accepted by every main author, but still with the Secretaría (not
    // published): it has not replaced what it groups yet.
    expect(
      transactionalSourceEligible(
        amendment("t", change, {
          kind: "transactional",
          reviewState: "pending_validation",
          admission: "pending",
          acceptances: [party("ceum", "author", "accepted")],
        }),
      ),
    ).toBe(false);
    // Closed by a main author's rejection.
    expect(
      transactionalSourceEligible(
        amendment("t", change, {
          kind: "transactional",
          status: "withdrawn",
          acceptances: [party("ceum", "author", "rejected")],
        }),
      ),
    ).toBe(false);
    // Offered nowhere: not in the candidates, the groups or the composer.
    const pendingLive = amendment("live", change, {
      kind: "transactional",
      acceptances: [party("ceum", "author")],
    });
    const open = amendment("open", change);
    expect(
      transactionalSourceCandidates([pendingLive, open]).map((a) => a.id),
    ).toEqual(["open"]);
    expect(transactionalGroupSources([pendingLive, open])).toEqual(["open"]);
    expect(
      transactionalSourceBlockers(
        ["live", "open"],
        new Map([pendingLive, open].map((item) => [item.id, item])),
      ),
    ).toEqual(["live"]);
  });

  it("lists candidates in text order and picks them from a group", () => {
    const late = amendment("late", change, {
      positionKey: 1,
      late: true,
      admission: "pending",
    });
    const second = amendment("second", change, { positionKey: 3 });
    const first = amendment("first", change, { positionKey: 2 });
    const decided = amendment("decided", change, {
      status: "rejected",
      decidedAt: "2026-11-02",
    });
    // A late one awaiting the assembly is a candidate too.
    expect(
      transactionalSourceCandidates([second, late, decided, first]).map(
        (item) => item.id,
      ),
    ).toEqual(["late", "first", "second"]);
    expect(transactionalGroupSources([late, first, decided, second])).toEqual([
      "late",
      "first",
      "second",
    ]);
  });

  it("orders sources by presentation for the starting text", () => {
    const list = [
      { id: "c", number: null, positionKey: 1 },
      { id: "b", number: 7, positionKey: 5 },
      { id: "a", number: 3, positionKey: 9 },
      { id: "d", number: 7, positionKey: 2 },
    ];
    expect(transactionalSourcesInOrder(list).map((item) => item.id)).toEqual([
      "a",
      "d",
      "b",
      "c",
    ]);
  });

  it("flags chosen sources that can no longer be combined", () => {
    const byId = new Map(
      [
        amendment("open", change),
        amendment("gone", change, {
          status: "approved",
          decidedAt: "2026-11-02",
        }),
      ].map((item) => [item.id, item]),
    );
    expect(
      transactionalSourceBlockers(["open", "gone", "missing"], byId),
    ).toEqual(["gone", "missing"]);
  });

  it("stops adding sources at the server's limit", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`);
    expect(transactionalSourceLimit(ids(2), 3)).toEqual({
      max: 3,
      full: false,
      over: false,
    });
    // Full: the remaining choices are disabled, but it can still be sent.
    expect(transactionalSourceLimit(ids(3), 3)).toMatchObject({
      full: true,
      over: false,
    });
    // Over: reached without the list (a group, a link); it cannot be sent.
    expect(transactionalSourceLimit(ids(4), 3)).toMatchObject({
      full: true,
      over: true,
    });
    // Repeats count once.
    expect(transactionalSourceLimit(["a", "a", "b"], 2).over).toBe(false);
    // The default is the API's MAX_TRANSACTIONAL_SOURCES (20).
    expect(transactionalSourceLimit(ids(20))).toMatchObject({
      max: 20,
      full: true,
      over: false,
    });
    expect(transactionalSourceLimit(ids(21)).over).toBe(true);
  });

  it("compares id sets and block contents", () => {
    expect(transactionalSameIds(["a", "b"], ["b", "a", "a"])).toBe(true);
    expect(transactionalSameIds(["a"], ["a", "b"])).toBe(false);
    expect(transactionalSameBlocks([p("x", "Hola")], [p("y", "Hola")])).toBe(
      true,
    );
    expect(transactionalSameBlocks([p("x", "Hola")], [p("x", "Adiós")])).toBe(
      false,
    );
    // A cell shaded before the palette comes back from the editor as beige.
    const at = { table: "t", row: "r", cell: "c" };
    expect(
      transactionalSameBlocks(
        [{ ...p("x", "Hola"), cell: { ...at, shade: true } }],
        [{ ...p("x", "Hola"), cell: { ...at, fill: "beige" } }],
      ),
    ).toBe(true);
    expect(
      transactionalSameBlocks(
        [{ ...p("x", "Hola"), cell: { ...at, fill: "blue" } }],
        [{ ...p("x", "Hola"), cell: { ...at, fill: "beige" } }],
      ),
    ).toBe(false);
  });
});

describe("transactional seed", () => {
  it("starts from the passage with the sources applied in order", () => {
    const first = amendment("first", [replace("b2", 3, 10, "Comité")]);
    const second = amendment("second", [replace("b3", 0, 6, "Último")]);
    const seed = transactionalComposerSeed(
      base,
      [first, second].map(({ id, ops }) => ({ id, ops })),
      newId,
    );
    expect(seed.passage.map((block) => block.id)).toEqual(["b2", "b3"]);
    expect(seed.anchorBefore).toBe("b1");
    expect(seed.seed.map((block) => block.text)).toEqual([
      "El Comité financiará la totalidad de las becas.",
      "Último párrafo con más contenido.",
    ]);
    expect(seed.skipped).toEqual([]);
    // Editing nothing more yields the combined change, valid over the base.
    const ops = diffPassage(seed.passage, seed.seed, seed.anchorBefore, newId);
    expect(ops.length).toBeGreaterThan(0);
    expect(validateOps(base, ops)).toEqual([]);
  });

  it("keeps the first source when two collide and reports the other", () => {
    const first = amendment("first", [replace("b2", 3, 10, "Comité")]);
    const clash = amendment("clash", [replace("b2", 3, 10, "Pleno")]);
    const seed = transactionalComposerSeed(
      base,
      [first, clash].map(({ id, ops }) => ({ id, ops })),
      newId,
    );
    expect(seed.seed.map((block) => block.text)).toEqual([
      "El Comité financiará la totalidad de las becas.",
    ]);
    expect(seed.skipped).toEqual(["clash"]);
  });

  it("gives inserted blocks fresh ids and handles an empty choice", () => {
    const insert = amendment("insert", [
      { op: "insert", afterBlockId: "b4", blocks: [p("own", "Nuevo final.")] },
    ]);
    const seed = transactionalComposerSeed(
      base,
      [{ id: insert.id, ops: insert.ops }],
      newId,
    );
    expect(seed.passage.map((block) => block.id)).toEqual(["b4"]);
    expect(seed.seed.map((block) => block.text)).toEqual([
      "Cuarto párrafo final.",
      "Nuevo final.",
    ]);
    expect(seed.seed[1]!.id).not.toBe("own");
    expect(transactionalComposerSeed(base, [], newId)).toEqual({
      passage: [],
      anchorBefore: null,
      before: [],
      seed: [],
      skipped: [],
    });
  });

  describe("list numbers", () => {
    const li = (id: string, text: string, extra: Partial<Block> = {}) =>
      ({
        id,
        type: "list_item",
        level: 0,
        list: "ordered",
        marker: "a)",
        text,
        marks: [],
        ...extra,
      }) as Block;
    // Art. 15.1: a) to m), with "1.º" and "2.º" under c).
    const letters = "abcdefghijklm".split("");
    const article: Block[] = [
      p("intro", "Son funciones de la Asamblea:"),
      ...letters.flatMap((letter) => [
        li(`l${letter}`, `Apartado ${letter}.`),
        ...(letter === "c"
          ? [
              li("c1", "Primero.", { level: 1, marker: "1." }),
              li("c2", "Segundo.", { level: 1, marker: "1." }),
            ]
          : []),
      ]),
    ];
    const at = (blockId: string, from: number, to: number, text: string) => {
      const block = article.find((candidate) => candidate.id === blockId)!;
      return {
        op: "replace" as const,
        blockId,
        from,
        to,
        text,
        baseText: block.text.slice(from, to),
      };
    };
    // The editor reads the seed as the author finds it.
    const throughEditor = (blocks: Block[]) =>
      editorToBlocks(blocksToEditor(blocks), newId);
    const formatOps = (ops: AmendmentOp[]) =>
      ops.filter((op) => op.op === "replace" && op.block !== undefined);

    it("starts the passage at its real letter", () => {
      const source = amendment("s", [at("lk", 9, 10, "k bis")]);
      const seed = transactionalComposerSeed(
        article,
        [{ id: source.id, ops: source.ops }],
        newId,
      );
      expect(seed.seed.map((block) => [block.id, block.start])).toEqual([
        ["lk", 11],
      ]);
      expect(blocksToEditor(seed.seed).content![0]!.attrs).toEqual({
        start: 11,
        marker: "a)",
      });
      // Untouched in the editor, the numbers are no change of format.
      const edited = throughEditor(seed.seed);
      const ops = diffPassage(
        seed.passage,
        edited,
        seed.anchorBefore,
        newId,
        seed.before,
      );
      expect(formatOps(ops)).toEqual([]);
      expect(validateOps(article, ops)).toEqual([]);
      // Without `before` the start would read as the author's change.
      expect(
        formatOps(diffPassage(seed.passage, edited, seed.anchorBefore, newId)),
      ).toHaveLength(1);
    });

    it("reads no change when the author deletes the item that starts it", () => {
      const source = amendment("s", [
        at("lk", 9, 10, "k bis"),
        at("ll", 9, 10, "l bis"),
      ]);
      const seed = transactionalComposerSeed(
        article,
        [{ id: source.id, ops: source.ops }],
        newId,
      );
      // Deleting "k)" in the editor leaves its list's start to "l)".
      const doc = blocksToEditor(seed.seed);
      doc.content![0]!.content!.shift();
      const edited = editorToBlocks(doc, newId);
      expect(edited.map((block) => [block.id, block.start])).toEqual([
        ["ll", 11],
      ]);
      const ops = diffPassage(
        seed.passage,
        edited,
        seed.anchorBefore,
        newId,
        seed.before,
      );
      expect(formatOps(ops)).toEqual([]);
      expect(ops.some((op) => op.op === "delete")).toBe(true);
    });

    it("reads no change when the deleted first item stores the start", () => {
      // A list that carries on after a paragraph: "k)" stores its start.
      const carried: Block[] = [
        li("lj", "Apartado j."),
        p("mid", "Intermedio."),
        li("lk", "Apartado k.", { start: 11 }),
        li("ll", "Apartado l."),
      ];
      const source = amendment("s", [
        {
          op: "replace",
          blockId: "lk",
          from: 9,
          to: 10,
          text: "k bis",
          baseText: "k",
        },
        {
          op: "replace",
          blockId: "ll",
          from: 9,
          to: 10,
          text: "l bis",
          baseText: "l",
        },
      ]);
      const seed = transactionalComposerSeed(
        carried,
        [{ id: source.id, ops: source.ops }],
        newId,
      );
      expect(seed.seed.map((block) => [block.id, block.start])).toEqual([
        ["lk", 11],
        ["ll", undefined],
      ]);
      const doc = blocksToEditor(seed.seed);
      doc.content![0]!.content!.shift();
      const edited = editorToBlocks(doc, newId);
      expect(edited.map((block) => [block.id, block.start])).toEqual([
        ["ll", 11],
      ]);
      const ops = diffPassage(
        seed.passage,
        edited,
        seed.anchorBefore,
        newId,
        seed.before,
      );
      // "l)" reads "k)" without a start of its own: consolidate hands on
      // the deleted item's.
      expect(formatOps(ops)).toEqual([]);
      expect(ops).toContainEqual({ op: "delete", blockIds: ["lk"] });
    });

    it("reads no change on a passage that starts inside a nested list", () => {
      const source = amendment("s", [at("c2", 0, 7, "Otro")]);
      const seed = transactionalComposerSeed(
        article,
        [{ id: source.id, ops: source.ops }],
        newId,
      );
      expect(seed.seed.map((block) => block.start)).toEqual([2]);
      const ops = diffPassage(
        seed.passage,
        throughEditor(seed.seed),
        seed.anchorBefore,
        newId,
        seed.before,
      );
      expect(formatOps(ops)).toEqual([]);
    });

    it("keeps a start the author changes", () => {
      const source = amendment("s", [at("lk", 9, 10, "k bis")]);
      const seed = transactionalComposerSeed(
        article,
        [{ id: source.id, ops: source.ops }],
        newId,
      );
      const edited = throughEditor(seed.seed).map((block) => ({
        ...block,
        start: 20,
      }));
      const ops = diffPassage(
        seed.passage,
        edited,
        seed.anchorBefore,
        newId,
        seed.before,
      );
      expect(formatOps(ops)).toMatchObject([
        { blockId: "lk", block: { start: 20 } },
      ]);
    });
  });
});

describe("transactional progress", () => {
  const transactional = (extra: Partial<AmendmentDto>) =>
    amendment("t", [replace("b2", 3, 10, "Comité")], {
      kind: "transactional",
      code: "T1",
      sourceIds: ["s1", "s2"],
      ...extra,
    });
  const statusOf =
    (status: AmendmentDto["status"]) =>
    (id: string): AmendmentDto["status"] | undefined =>
      id === "s1" || id === "s2" ? status : undefined;

  it("waits for the assembly's admission of a late amendment it groups", () => {
    const view = transactionalProgressOf(
      transactional({
        acceptances: [party("ceum", "author", "accepted")],
      }),
      null,
      statusOf("submitted"),
      (id) => id === "s2",
    );
    expect(view?.stage).toBe("sourcesAdmission");
    expect(view?.waitingSourceIds).toEqual(["s2"]);
    expect(
      view &&
        transactionalProgressMessage(view, "short", {
          sources: ["UM3", "ULL1"],
        }),
    ).toEqual({
      key: "transactional.progress.short.sourcesAdmission",
      params: { list: "ULL1" },
    });
    // Nothing waiting: as before.
    expect(
      transactionalProgressOf(
        transactional({ acceptances: [party("ceum", "author", "accepted")] }),
        null,
        statusOf("transacted"),
        () => false,
      )?.stage,
    ).toBe("replaced");
  });

  it("says nothing for drafts, decided ones and ordinary amendments", () => {
    expect(
      transactionalProgressOf(
        transactional({ status: "draft", reviewState: null }),
        null,
      ),
    ).toBeNull();
    expect(
      transactionalProgressOf(
        transactional({
          status: "approved",
          acceptances: [party("ceum", "author", "accepted")],
        }),
        null,
      ),
    ).toBeNull();
    expect(transactionalProgressOf(amendment("a", []), null)).toBeNull();
  });

  it("waits first for the main authors, who see it is their turn", () => {
    const pending = transactional({
      reviewState: "pending_authors",
      acceptances: [
        party("ceum", "author", "accepted"),
        party("caub", "author"),
        party("ceuca", "author"),
      ],
    });
    const view = transactionalProgressOf(pending, null);
    expect(view).toMatchObject({ stage: "authors", actorTurn: false });
    expect(transactionalMemberList(view!.missing)).toBe("CAUB, CEUCA");
    expect(transactionalProgressOf(pending, "caub")?.actorTurn).toBe(true);
    // A main author who already answered does not have to again.
    expect(transactionalProgressOf(pending, "ceum")?.actorTurn).toBe(false);
  });

  it("waits for the main authors also when the Mesa published it live", () => {
    const live = transactional({
      reviewState: "published",
      acceptances: [party("ceum", "author"), party("caub", "author")],
    });
    expect(transactionalProgressOf(live, "ceum")).toMatchObject({
      stage: "authors",
      actorTurn: true,
    });
  });

  it("is closed as soon as a main author rejects it", () => {
    const acceptances = [
      party("ceum", "author", "rejected"),
      party("caub", "author"),
    ];
    // Kept "submitted" or closed by the server: the rejection is the news.
    for (const status of ["submitted", "rejected", "withdrawn"] as const) {
      const view = transactionalProgressOf(
        transactional({ status, reviewState: "pending_authors", acceptances }),
        "caub",
      );
      expect(view).toMatchObject({ stage: "rejected", actorTurn: false });
      expect(transactionalMemberList(view!.rejected)).toBe("CEUM");
    }
    expect(
      transactionalRejectedByAuthors(
        transactional({ status: "rejected", acceptances }),
      ),
    ).toBe(true);
    // Who closed it, from its acceptances (its outcome note may be empty).
    expect(
      transactionalRejectedBy(
        transactional({ status: "withdrawn", outcomeNote: null, acceptances }),
      ).map((m) => m.acronym),
    ).toEqual(["CEUM"]);
  });

  it("names nobody when no main author rejected it", () => {
    // Still open, closed on its own, or voted down.
    expect(
      transactionalRejectedBy(
        transactional({ acceptances: [party("ceum", "author")] }),
      ),
    ).toEqual([]);
    expect(
      transactionalRejectedBy(
        transactional({
          status: "withdrawn",
          acceptances: [party("ceum", "author")],
        }),
      ),
    ).toEqual([]);
    expect(
      transactionalRejectedBy(
        transactional({
          status: "rejected",
          outcomeVote: vote,
          acceptances: [party("ceum", "author", "rejected")],
        }),
      ),
    ).toEqual([]);
  });

  it("says why it closed on its own", () => {
    // The server stamps the settled amendment and the transactionals it
    // closes with the same instant.
    const at = "2026-11-03T10:00:00.000Z";
    const closed = (status: AmendmentDto["status"], decidedAt = at) =>
      transactional({
        status,
        decidedAt,
        acceptances: [party("ceum", "author")],
      });
    const lookup =
      (
        rows: Record<
          string,
          AmendmentDto["status"] | Pick<AmendmentDto, "status" | "decidedAt">
        >,
      ) =>
      (id: string): Pick<AmendmentDto, "status" | "decidedAt"> | undefined => {
        const row = rows[id];
        if (row === undefined) return undefined;
        if (typeof row !== "string") return row;
        return { status: row, decidedAt: row === "submitted" ? null : at };
      };
    // Another transactional replaced one of its amendments.
    expect(
      transactionalClosure(
        closed("lapsed"),
        lookup({ s1: "submitted", s2: "transacted" }),
      ),
    ).toEqual({ reason: "source_replaced", sourceId: "s2" });
    // One was settled otherwise: the first settled one in its order.
    for (const status of [
      "approved",
      "rejected",
      "withdrawn",
      "lapsed",
      "inadmissible",
    ] as const) {
      expect(
        transactionalClosure(
          closed("withdrawn"),
          lookup({ s1: status, s2: "transacted" }),
        ),
      ).toEqual({ reason: "source_decided", sourceId: "s1" });
    }
    // The same instant written another way still matches.
    expect(
      transactionalClosure(
        closed("withdrawn"),
        lookup({
          s1: { status: "approved", decidedAt: "2026-11-03T11:00:00+01:00" },
        }),
      ),
    ).toEqual({ reason: "source_decided", sourceId: "s1" });
    // Nothing settled in sight (withdrawn by its authors, or hidden).
    expect(
      transactionalClosure(closed("withdrawn"), lookup({ s1: "submitted" })),
    ).toEqual({ reason: "closed", sourceId: null });
    expect(transactionalClosure(closed("withdrawn"))).toEqual({
      reason: "closed",
      sourceId: null,
    });
    // No date on the transactional: nothing can be matched.
    expect(
      transactionalClosure(
        transactional({
          status: "withdrawn",
          decidedAt: null,
          acceptances: [party("ceum", "author")],
        }),
        lookup({ s1: "approved" }),
      ),
    ).toEqual({ reason: "closed", sourceId: null });
    // Open, rejected by a main author, voted, or not a transactional.
    expect(transactionalClosure(closed("submitted"))).toBeNull();
    expect(
      transactionalClosure(
        transactional({
          status: "withdrawn",
          acceptances: [party("ceum", "author", "rejected")],
        }),
      ),
    ).toBeNull();
    expect(
      transactionalClosure(
        transactional({ status: "rejected", outcomeVote: vote }),
      ),
    ).toBeNull();
    expect(
      transactionalClosure(
        amendment("a", [], { status: "withdrawn", sourceIds: ["s1"] }),
        lookup({ s1: "approved" }),
      ),
    ).toBeNull();
  });

  it("does not blame sources settled at another moment", () => {
    const replacedAt = "2026-11-03T10:00:00.000Z";
    const closedAt = "2026-11-03T12:30:00.000Z";
    const lookup =
      (rows: Record<string, Pick<AmendmentDto, "status" | "decidedAt">>) =>
      (id: string) =>
        rows[id];
    // It replaced its own sources (they are "transacted" because of it), and
    // the Mesa withdrew or lapsed it later with no note: nothing replaced it.
    for (const status of ["withdrawn", "lapsed"] as const) {
      expect(
        transactionalClosure(
          transactional({
            status,
            decidedAt: closedAt,
            reviewState: "published",
            acceptances: [party("ceum", "author", "accepted")],
          }),
          lookup({
            s1: { status: "transacted", decidedAt: replacedAt },
            s2: { status: "transacted", decidedAt: replacedAt },
          }),
        ),
      ).toEqual({ reason: "closed", sourceId: null });
    }
    // Its author withdrew it while every source was open; one was voted
    // afterwards, which did not close it.
    expect(
      transactionalClosure(
        transactional({
          status: "withdrawn",
          decidedAt: replacedAt,
          acceptances: [party("ceum", "author")],
        }),
        lookup({
          s1: { status: "approved", decidedAt: closedAt },
          s2: { status: "submitted", decidedAt: null },
        }),
      ),
    ).toEqual({ reason: "closed", sourceId: null });
    // Of two settled sources, the one settled when it closed is named, even
    // if another one comes first in its order.
    expect(
      transactionalClosure(
        transactional({
          status: "withdrawn",
          decidedAt: closedAt,
          acceptances: [party("ceum", "author")],
        }),
        lookup({
          s1: { status: "rejected", decidedAt: "2026-11-04T09:00:00.000Z" },
          s2: { status: "withdrawn", decidedAt: closedAt },
        }),
      ),
    ).toEqual({ reason: "source_decided", sourceId: "s2" });
  });

  it("leaves a transactional voted down to its outcome", () => {
    const voted = transactional({
      status: "rejected",
      decidedAt: "2026-11-03T10:00:00.000Z",
      outcomeVote: {
        id: "v",
        subjectType: "amendment",
        subjectId: "t",
        method: "show_of_hands",
        inFavor: 1,
        against: 9,
        abstentions: 0,
        blank: 0,
        invalid: 0,
        notCast: 0,
        present: null,
        majority: "simple",
        result: "rejected",
        note: null,
        question: null,
        unanimous: false,
        options: null,
        winningOption: null,
        tieResolution: null,
        winnerOutcome: null,
        ballots: null,
        blocAmendmentIds: null,
        election: null,
        recordedAt: "2026-11-03T10:00:00.000Z",
        updatedAt: "2026-11-03T10:00:00.000Z",
        voidedAt: null,
      },
      acceptances: [party("ceum", "author", "rejected")],
    });
    expect(transactionalRejectedByAuthors(voted)).toBe(false);
    expect(transactionalProgressOf(voted, null)).toBeNull();
    expect(
      transactionalProgressOf(
        transactional({ status: "approved", acceptances: [] }),
        null,
      ),
    ).toBeNull();
  });

  it("then waits for the Secretaría to check and publish it", () => {
    const accepted = [party("ceum", "author", "accepted")];
    expect(
      transactionalProgressOf(
        transactional({
          reviewState: "pending_validation",
          acceptances: accepted,
        }),
        null,
      )?.stage,
    ).toBe("validation");
    // Every main author accepted, the state has not moved on yet.
    expect(
      transactionalProgressOf(
        transactional({
          reviewState: "pending_authors",
          acceptances: accepted,
        }),
        null,
      )?.stage,
    ).toBe("validation");
    expect(
      transactionalProgressOf(
        transactional({ reviewState: "validated", acceptances: accepted }),
        null,
      )?.stage,
    ).toBe("publication");
  });

  it("replaces the originals once validated and accepted", () => {
    const done = transactional({
      acceptances: [party("ceum", "author", "accepted")],
    });
    expect(
      transactionalProgressOf(done, null, statusOf("transacted")),
    ).toMatchObject({
      stage: "replaced",
      color: "success",
      sourceIds: ["s1", "s2"],
    });
    // The list does not show them replaced: no claim is made about them.
    expect(
      transactionalProgressOf(done, null, statusOf("submitted"))?.stage,
    ).toBe("accepted");
    expect(transactionalProgressOf(done, null)?.stage).toBe("accepted");
    // A source the viewer does not see.
    expect(
      transactionalProgressOf(done, null, (id) =>
        id === "s1" ? "transacted" : undefined,
      )?.stage,
    ).toBe("accepted");
    // Late: the assembly decides whether to treat it first.
    expect(
      transactionalProgressOf(
        { ...done, admission: "pending" },
        null,
        statusOf("transacted"),
      )?.stage,
    ).toBe("admission");
  });

  it("tells whether the sources are recorded as replaced", () => {
    expect(transactionalSourcesReplaced(["s1"])).toBeNull();
    expect(transactionalSourcesReplaced([], statusOf("transacted"))).toBeNull();
    expect(
      transactionalSourcesReplaced(["s1", "s2"], statusOf("transacted")),
    ).toBe(true);
    expect(
      transactionalSourcesReplaced(["s1", "s2"], statusOf("submitted")),
    ).toBe(false);
  });
});

describe("transactional progress sentences", () => {
  const view = (
    extra: Partial<TransactionalProgressView>,
  ): TransactionalProgressView => ({
    stage: "authors",
    color: "warning",
    icon: "i-lucide-users",
    missing: [],
    rejected: [],
    sourceIds: ["s1", "s2"],
    waitingSourceIds: [],
    actorTurn: false,
    ...extra,
  });
  const message = (
    extra: Partial<TransactionalProgressView>,
    form: "short" | "long",
    words?: Parameters<typeof transactionalProgressMessage>[2],
  ) => transactionalProgressMessage(view(extra), form, words);
  const and = (items: string[]) => items.join(" y ");

  it("names the main authors missing, or tells one it is their turn", () => {
    const missing = [member("ceum"), member("ceuca")];
    expect(message({ missing }, "short")).toEqual({
      key: "transactional.progress.short.authors",
      params: { members: "CEUM, CEUCA" },
    });
    expect(message({ missing }, "long", { join: and })).toEqual({
      key: "transactional.progress.long.authors",
      params: { members: "CEUM y CEUCA" },
    });
    expect(message({ missing, actorTurn: true }, "short")).toEqual({
      key: "transactional.progress.short.yourAnswer",
      params: {},
    });
    expect(message({ missing, actorTurn: true }, "long")).toEqual({
      key: "transactional.progress.long.yourAnswer",
      params: { members: "CEUM, CEUCA" },
    });
  });

  it("names who rejected it, not who is still missing", () => {
    expect(
      message(
        {
          stage: "rejected",
          rejected: [member("ceune")],
          missing: [member("ceum")],
        },
        "long",
      ),
    ).toEqual({
      key: "transactional.progress.long.rejected",
      params: { members: "CEUNE" },
    });
  });

  it("names the amendments it replaced", () => {
    expect(
      message({ stage: "replaced" }, "short", {
        sources: ["CEUM 1", "CAUB 1"],
        join: and,
      }),
    ).toEqual({
      key: "transactional.progress.short.replaced",
      params: { list: "CEUM 1 y CAUB 1" },
    });
    // Without their labels, it says it was accepted.
    expect(message({ stage: "replaced" }, "long")?.key).toBe(
      "transactional.progress.long.accepted",
    );
    expect(message({ stage: "accepted" }, "long")?.key).toBe(
      "transactional.progress.long.accepted",
    );
    expect(message({ stage: "admission" }, "short")?.key).toBe(
      "transactional.progress.short.admission",
    );
  });

  it("leaves the detail to the Secretaría's sentence while it has it", () => {
    for (const stage of ["validation", "publication"] as const) {
      expect(message({ stage }, "long")).toBeNull();
      expect(message({ stage }, "short")?.key).toBe(
        `transactional.progress.short.${stage}`,
      );
    }
  });

  it("says what checking it will do: replace the originals", () => {
    const words = { sources: ["CEUM 1", "CAUB 1"], join: and };
    expect(
      transactionalAfterSecretaria(view({ stage: "validation" }), words),
    ).toEqual({
      key: "transactional.progress.afterSecretaria",
      params: { list: "CEUM 1 y CAUB 1" },
    });
    expect(
      transactionalAfterSecretaria(view({ stage: "publication" }), words, true),
    ).toEqual({
      key: "transactional.progress.alreadyReplaced",
      params: { list: "CEUM 1 y CAUB 1" },
    });
    expect(
      transactionalAfterSecretaria(view({ stage: "publication" }), words),
    ).toBeNull();
    expect(transactionalAfterSecretaria(view({ stage: "validation" }))).toBe(
      null,
    );
    expect(
      transactionalAfterSecretaria(view({ stage: "authors" }), words),
    ).toBeNull();
  });
});

describe("after sending a transactional", () => {
  it("goes to the main authors, the Secretaría, then replaces the originals", () => {
    const steps = transactionalNextSteps(
      {
        reviewState: "pending_authors",
        sourceIds: ["s1", "s2"],
        acceptances: [
          party("prop", "author", "accepted"),
          party("ceum", "author"),
        ],
      },
      "incorporate",
    );
    expect(steps).toEqual([
      { key: "authors", members: [member("ceum")] },
      { key: "secretaria" },
      { key: "replaces", sourceIds: ["s1", "s2"] },
      { key: "answer", rule: "incorporate" },
    ]);
  });

  it("goes straight to the Secretaría when the proposer is every main author", () => {
    expect(
      transactionalNextSteps({
        reviewState: "pending_validation",
        sourceIds: ["s1"],
        acceptances: [party("prop", "author", "accepted")],
      }).map((step) => step.key),
    ).toEqual(["secretaria", "replaces", "answer"]);
  });

  it("is public at once when the Mesa proposes it", () => {
    const steps = transactionalNextSteps({
      reviewState: "published",
      sourceIds: ["s1"],
      acceptances: [party("ceum", "author"), party("caub", "author")],
    });
    expect(steps.map((step) => step.key)).toEqual([
      "authors",
      "replaces",
      "answer",
    ]);
    expect(steps[0]).toEqual({
      key: "authors",
      members: [member("ceum"), member("caub")],
    });
    expect(steps[2]).toEqual({ key: "answer", rule: "vote" });
  });

  it("says the presenter accepts it when a presenter presented it", () => {
    const sent = {
      kind: "transactional" as const,
      reviewState: "pending_authors" as const,
      sourceIds: ["s1"],
      acceptances: [party("ceum", "author")],
      proposer: { member: member("vips"), at: null, presentsDocument: true },
    };
    expect(transactionalNextSteps(sent, "incorporate").at(-1)).toEqual({
      key: "answer",
      rule: "incorporate",
      proposed: true,
    });
    // An author of what it combines presented it: the presenter answers.
    const byAuthor = {
      ...sent,
      proposer: { member: member("ceum"), at: null, presentsDocument: false },
    };
    expect(transactionalNextSteps(byAuthor, "vote").at(-1)).toEqual({
      key: "answer",
      rule: "vote",
    });
    expect(proposedByPresenter({ ...sent, proposer: null })).toBe(false);
    expect(proposedByPresenter({ ...sent, kind: "partial" })).toBe(false);
  });

  it("trusts the server on who presents the document, not the ids", () => {
    // Two different offices both read as the generic "CEA": the server
    // says this one does not present the document.
    const cea = member("cea");
    const amendment = {
      kind: "transactional" as const,
      proposer: { member: cea, at: null, presentsDocument: false },
    };
    expect(proposedByPresenter(amendment)).toBe(false);
    expect(
      proposedByPresenter({
        ...amendment,
        proposer: { ...amendment.proposer, presentsDocument: true },
      }),
    ).toBe(true);
  });
});

describe("the presenter's acceptance in «Quién tiene que aceptarla»", () => {
  const proposed = {
    kind: "transactional" as const,
    proposer: { member: member("vips"), at: null, presentsDocument: true },
  };
  const answer = (position: "accept" | "reject" | "pending") => ({
    position,
    comment: null,
    recordedBy: "presenter" as const,
    updatedAt: "2026-11-21T10:00:00.000Z",
  });

  it("says it will happen while nobody can have answered yet", () => {
    expect(
      proposerAcceptanceShown({
        ...proposed,
        validatedAt: null,
        position: null,
      }),
    ).toBe(true);
  });

  it("follows the answer on record once validated", () => {
    const validatedAt = "2026-11-21T09:00:00.000Z";
    expect(
      proposerAcceptanceShown({
        ...proposed,
        validatedAt,
        position: answer("accept"),
      }),
    ).toBe(true);
    // Changed to a rejection, or set back to pending: not said.
    for (const position of ["reject", "pending"] as const) {
      expect(
        proposerAcceptanceShown({
          ...proposed,
          validatedAt,
          position: answer(position),
        }),
      ).toBe(false);
    }
    // Hidden from the viewer: nothing claimed.
    expect(
      proposerAcceptanceShown({ ...proposed, validatedAt, position: null }),
    ).toBe(false);
  });

  it("is never said when someone else presented it", () => {
    expect(
      proposerAcceptanceShown({
        ...proposed,
        proposer: { ...proposed.proposer, presentsDocument: false },
        validatedAt: null,
        position: null,
      }),
    ).toBe(false);
  });
});

describe("main authors of a transactional", () => {
  const source = (id: string, authors: string[], main: string | null = null) =>
    amendment(id, [], {
      authors: authors.map(member),
      mainAuthorId: main,
    });

  it("asks the main author of each amendment it combines, once", () => {
    const sources = [
      source("a", ["ceum", "caub"], "caub"),
      source("b", ["ceuca"]),
      source("c", ["caub"]),
    ];
    expect(transactionalAuthorsToAsk(sources, null).map((m) => m.id)).toEqual([
      "caub",
      "ceuca",
    ]);
    // The proposer's own answer is taken as given.
    expect(transactionalAuthorsToAsk(sources, "caub").map((m) => m.id)).toEqual(
      ["ceuca"],
    );
    // A co-author who is not the main one is never asked.
    expect(transactionalAuthorsToAsk(sources, "ceum").map((m) => m.id)).toEqual(
      ["caub", "ceuca"],
    );
  });

  it("asks the originals' main authors through a transactional (2026-11-20)", () => {
    // T12 (proposed by UCO) replaced UEX1; T13 over T12 asks UEX, not UCO.
    const uex1 = source("uex1", ["uex"], "uex");
    const t12 = amendment("t12", [], {
      kind: "transactional",
      sourceIds: ["uex1"],
      authors: [member("uco")],
      mainAuthorId: "uco",
    });
    const byId = new Map([
      ["uex1", uex1],
      ["t12", t12],
    ]);
    expect(
      transactionalAuthorsToAsk([t12], "ceuib", byId).map((m) => m.id),
    ).toEqual(["uex"]);
    // Without the document's amendments it reads the source itself.
    expect(transactionalAuthorsToAsk([t12], "ceuib").map((m) => m.id)).toEqual([
      "uco",
    ]);
  });

  it("finds a party's answer and the amendments it answers for", () => {
    const sources = [
      source("a", ["ceum", "caub"], "caub"),
      source("b", ["caub"]),
      source("c", ["ceuca"]),
    ];
    expect(
      transactionalPartySources(sources, "caub").map((item) => item.id),
    ).toEqual(["a", "b"]);
    expect(transactionalPartySources(sources, "ceum")).toEqual([]);
    const acceptances = [party("caub", "author", "accepted")];
    expect(transactionalAnswerOf(acceptances, "caub")?.decision).toBe(
      "accepted",
    );
    expect(transactionalAnswerOf(acceptances, "ceum")).toBeNull();
    expect(transactionalAnswerOf(acceptances, null)).toBeNull();
  });

  it("lets only the source's main author answer, while it waits", () => {
    const over = source("a", ["ceum", "caub"], "caub");
    const can = { ...amendment("x", []).can, accept: true };
    const transactional = (
      decision: AcceptanceDto["decision"],
      extra: Partial<AmendmentDto> = {},
    ) =>
      amendment("t", [], {
        kind: "transactional",
        reviewState: "pending_authors",
        acceptances: [party("caub", "author", decision)],
        can,
        ...extra,
      });
    expect(
      transactionalAuthorTurn(transactional("pending"), over, "caub"),
    ).toBe(true);
    // A co-author reads the answer; it does not give it.
    expect(
      transactionalAuthorTurn(transactional("pending"), over, "ceum"),
    ).toBe(false);
    expect(transactionalAuthorTurn(transactional("pending"), over, null)).toBe(
      false,
    );
    expect(
      transactionalAuthorTurn(transactional("accepted"), over, "caub"),
    ).toBe(false);
    expect(
      transactionalAuthorTurn(
        transactional("pending", { status: "withdrawn" }),
        over,
        "caub",
      ),
    ).toBe(false);
    expect(
      transactionalAuthorTurn(
        transactional("pending", { can: { ...can, accept: false } }),
        over,
        "caub",
      ),
    ).toBe(false);
  });

  it("keeps showing the main author's answer once given", () => {
    const over = {
      ...source("a", ["ceum", "caub"], "caub"),
      transactionalIds: [
        "open",
        "answered",
        "rejected",
        "silent",
        "voted",
        "hidden",
      ],
    };
    const transactional = (
      id: string,
      decision: AcceptanceDto["decision"],
      extra: Partial<AmendmentDto> = {},
    ) =>
      amendment(id, [], {
        kind: "transactional",
        acceptances: [party("caub", "author", decision)],
        ...extra,
      });
    const byId = new Map(
      [
        transactional("open", "pending"),
        // Answered, then voted: co-authors still see who accepted it.
        transactional("answered", "accepted", {
          status: "approved",
          decidedAt: "2026-11-03",
        }),
        // Closed by another main author's rejection.
        amendment("rejected", [], {
          kind: "transactional",
          status: "withdrawn",
          acceptances: [
            party("caub", "author"),
            party("ceuca", "author", "rejected"),
          ],
        }),
        // Closed on its own while waiting for its answer: it is told the
        // answer is no longer needed.
        transactional("silent", "pending", { status: "lapsed" }),
        // Voted without its answer: nothing to show.
        transactional("voted", "pending", {
          status: "rejected",
          outcomeVote: vote,
        }),
      ].map((item) => [item.id, item]),
    );
    expect(transactionalsOverSource(over, byId).map((t) => t.id)).toEqual([
      "open",
      "answered",
      "rejected",
      "silent",
    ]);
  });

  it("tells a main author its answer is no longer needed", () => {
    const closed = (
      status: AmendmentDto["status"],
      decision: AcceptanceDto["decision"] = "pending",
      extra: Partial<AmendmentDto> = {},
    ) =>
      amendment("t", [], {
        kind: "transactional",
        status,
        acceptances: [
          party("caub", "author", decision),
          party("ceuca", "author", "accepted"),
        ],
        ...extra,
      });
    // Closed because one of its amendments was settled or replaced.
    expect(transactionalAnswerNotNeeded(closed("withdrawn"), "caub")).toBe(
      true,
    );
    expect(transactionalAnswerNotNeeded(closed("lapsed"), "caub")).toBe(true);
    // Still open: the answer is needed.
    expect(transactionalAnswerNotNeeded(closed("submitted"), "caub")).toBe(
      false,
    );
    // Already answered, or never asked.
    expect(
      transactionalAnswerNotNeeded(closed("withdrawn", "accepted"), "caub"),
    ).toBe(false);
    expect(transactionalAnswerNotNeeded(closed("withdrawn"), "ceum")).toBe(
      false,
    );
    expect(transactionalAnswerNotNeeded(closed("withdrawn"), null)).toBe(false);
    // Closed by another main author's rejection: that is the news.
    expect(
      transactionalAnswerNotNeeded(
        closed("withdrawn", "pending", {
          acceptances: [
            party("caub", "author"),
            party("ceuca", "author", "rejected"),
          ],
        }),
        "caub",
      ),
    ).toBe(false);
    // Voted: its outcome is the news.
    expect(
      transactionalAnswerNotNeeded(
        closed("rejected", "pending", { outcomeVote: vote }),
        "caub",
      ),
    ).toBe(false);
  });
});

describe("the main presenter's review", () => {
  const can = { ...amendment("x", []).can, position: true };

  it("counts the amendments that reached it without an answer", () => {
    const list = [
      amendment("open", [], { can }),
      amendment("pendingPosition", [], {
        can,
        position: {
          position: "pending",
          comment: null,
          recordedBy: "presenter",
          updatedAt: "2026-11-01",
        },
      }),
      amendment("answered", [], {
        can,
        position: {
          position: "accept",
          comment: null,
          recordedBy: "presenter",
          updatedAt: "2026-11-01",
        },
      }),
      amendment("unchecked", [], { can, reviewState: "pending_validation" }),
      amendment("lateWaiting", [], {
        can,
        late: true,
        admission: "pending",
        reviewState: "pending_validation",
      }),
      amendment("decided", [], { can, status: "rejected" }),
      amendment("incorporated", [], {
        can,
        status: "approved",
        approvalMethod: "proponent",
        position: {
          position: "accept",
          comment: null,
          recordedBy: "presenter",
          updatedAt: "2026-11-01",
        },
      }),
      amendment("hidden", []),
      amendment("waitingAuthors", [], {
        can,
        kind: "transactional",
        reviewState: "pending_authors",
        acceptances: [party("ceum", "author")],
      }),
      amendment("replaced", [], {
        can,
        kind: "transactional",
        acceptances: [party("ceum", "author", "accepted")],
      }),
      // A row left by the removed presenter approval does not hold it back.
      amendment("olderRow", [], {
        can,
        kind: "transactional",
        acceptances: [
          party("ceum", "author", "accepted"),
          party("cea", "proponent"),
        ],
      }),
    ];
    for (const rule of ["vote", "incorporate"] as const) {
      expect(proponentReviewBacklog(list, rule)).toEqual({
        positions: 4,
        total: 4,
      });
    }
  });

  it("leaves out one the Secretaría keeps private, whatever the rule", () => {
    // Only published amendments are answered: delegates cannot read it yet.
    const list = [amendment("private", [], { can, reviewState: "validated" })];
    expect(proponentReviewBacklog(list, "vote").total).toBe(0);
    expect(proponentReviewBacklog(list, "incorporate").total).toBe(0);
  });

  it("counts nothing once the document was voted", () => {
    const list = [amendment("open", [], { can })];
    expect(proponentReviewBacklog(list, "vote").total).toBe(1);
    expect(
      proponentReviewBacklog(list, "vote", { finalVoted: true }).total,
    ).toBe(0);
    expect(
      proponentReviewBacklog(list, "incorporate", { finalVoted: true }).total,
    ).toBe(0);
  });
});

describe("transactional links of an amendment", () => {
  const source = (id: string, extra: Partial<AmendmentDto> = {}) =>
    amendment(id, [replace("b2", 3, 10, "x")], extra);
  const transactional = (id: string, extra: Partial<AmendmentDto> = {}) =>
    amendment(id, [replace("b2", 3, 10, "y")], {
      kind: "transactional",
      code: id.toUpperCase(),
      ...extra,
    });
  const byIdOf = (...items: AmendmentDto[]) =>
    new Map(items.map((item) => [item.id, item]));

  it("calls a pending transactional over a presented source a proposal", () => {
    const t2 = transactional("t2", {
      reviewState: "pending_authors",
      sourceIds: ["a", "b"],
      acceptances: [party("a", "author", "accepted"), party("b", "author")],
    });
    const a = source("a", { transactionalIds: ["t2"] });
    expect(transactionalLinksOf(a, byIdOf(a, t2))).toEqual({
      replacedBy: [],
      proposed: ["t2"],
    });
  });

  it("leaves out a transactional a main author rejected, still presented", () => {
    const t2 = transactional("t2", {
      sourceIds: ["a", "b"],
      acceptances: [
        party("a", "author", "accepted"),
        party("b", "author", "rejected"),
      ],
    });
    const a = source("a", { transactionalIds: ["t2"] });
    expect(transactionalLinksOf(a, byIdOf(a, t2)).proposed).toEqual([]);
  });

  it("leaves out drafts and transactionals the viewer does not see", () => {
    const draft = transactional("t3", { status: "draft", sourceIds: ["a"] });
    const a = source("a", { transactionalIds: ["t3", "hidden"] });
    expect(transactionalLinksOf(a, byIdOf(a, draft))).toEqual({
      replacedBy: [],
      proposed: [],
    });
  });

  it("names the one that replaced it, also once withdrawn, not a lapsed rival", () => {
    const t1 = transactional("t1", {
      status: "withdrawn",
      validatedAt: "2026-11-02T10:00:00.000Z",
      decidedAt: "2026-11-03T10:00:00.000Z",
      sourceIds: ["a"],
      acceptances: [party("a", "author", "accepted")],
    });
    const rival = transactional("t2", {
      status: "lapsed",
      decidedAt: "2026-11-02T10:00:00.000Z",
      sourceIds: ["a"],
      acceptances: [party("a", "author")],
    });
    const a = source("a", {
      status: "transacted",
      decidedAt: "2026-11-02T10:00:00.000Z",
      transactionalIds: ["t1", "t2"],
    });
    expect(transactionalLinksOf(a, byIdOf(a, t1, rival))).toEqual({
      replacedBy: ["t1"],
      proposed: [],
    });
  });

  it("follows a chain: a replaced transactional names the one over it", () => {
    const t1 = transactional("t1", {
      status: "transacted",
      validatedAt: "2026-11-02T10:00:00.000Z",
      sourceIds: ["a"],
      transactionalIds: ["t3"],
      acceptances: [party("a", "author", "accepted")],
    });
    const t3 = transactional("t3", {
      validatedAt: "2026-11-03T10:00:00.000Z",
      sourceIds: ["t1"],
      acceptances: [party("a", "author", "accepted")],
    });
    const a = source("a", { status: "transacted", transactionalIds: ["t1"] });
    const byId = byIdOf(a, t1, t3);
    expect(transactionalLinksOf(a, byId).replacedBy).toEqual(["t1"]);
    expect(transactionalLinksOf(t1, byId).replacedBy).toEqual(["t3"]);
  });

  it("drops a replacing transactional the viewer does not see", () => {
    const a = source("a", {
      status: "transacted",
      transactionalIds: ["hidden"],
    });
    expect(transactionalLinksOf(a, byIdOf(a)).replacedBy).toEqual([]);
  });

  it("has nothing for a decided or draft amendment", () => {
    const t2 = transactional("t2", { sourceIds: ["a"] });
    for (const status of ["approved", "draft", "withdrawn"] as const) {
      const a = source("a", { status, transactionalIds: ["t2"] });
      expect(transactionalLinksOf(a, byIdOf(a, t2))).toEqual({
        replacedBy: [],
        proposed: [],
      });
    }
  });
});

describe("transactionalStandIn (2026-11-20)", () => {
  it("offers the open transactional that replaced an amendment", () => {
    const original = amendment("uex1", [], { status: "transacted" });
    const t12 = amendment("t12", [replace("b2", 3, 10, "Comité")], {
      kind: "transactional",
      sourceIds: ["uex1"],
    });
    const byId = new Map([
      ["uex1", { ...original, transactionalIds: ["t12"] }],
      ["t12", t12],
    ]);
    expect(transactionalSourceEligible(t12)).toBe(true);
    expect(transactionalStandIn(byId.get("uex1")!, byId)?.id).toBe("t12");
    // Not replaced: nothing stands in.
    expect(transactionalStandIn(t12, byId)).toBeNull();
  });
});

describe("taking in text around the passage (2026-11-20)", () => {
  const source = {
    id: "s",
    ops: [replace("b2", 3, 10, "Comité")],
  };

  it("widens the passage by paragraphs, never past the text", () => {
    const narrow = transactionalComposerSeed(base, [source], newId);
    expect(narrow.passage.map((b) => b.id)).toEqual(["b2"]);
    const wide = transactionalComposerSeed(base, [source], newId, {
      before: 1,
      after: 5,
    });
    expect(wide.passage.map((b) => b.id)).toEqual(["b1", "b2", "b3", "b4"]);
    expect(wide.anchorBefore).toBeNull();
  });

  it("keeps what was written around the new paragraphs", () => {
    const narrow = transactionalComposerSeed(base, [source], newId);
    const written = [{ ...narrow.seed[0]!, text: "Texto reescrito." }];
    const wide = transactionalComposerSeed(base, [source], newId, {
      before: 1,
      after: 1,
    });
    expect(
      widenedEdit(narrow, wide, written)?.map((b) => [b.id, b.text]),
    ).toEqual([
      ["b1", "Primer párrafo del texto."],
      ["b2", "Texto reescrito."],
      ["b3", "Tercer párrafo con más contenido."],
    ]);
    // Nothing more to take in: nothing changes.
    expect(widenedEdit(wide, wide, written)).toBeNull();
  });

  it("gives back the outermost paragraph taken in, keeping the rest (E-162)", () => {
    const narrow = transactionalComposerSeed(base, [source], newId);
    const wide = transactionalComposerSeed(base, [source], newId, {
      before: 1,
      after: 1,
    });
    const before = transactionalComposerSeed(base, [source], newId, {
      before: 0,
      after: 1,
    });
    const written = [
      { ...wide.seed[0]!, text: "Primero, retocado." },
      { ...wide.seed[1]!, text: "Texto reescrito." },
      wide.seed[2]!,
    ];
    expect(
      narrowedEdit(wide, before, written)?.map((b) => [b.id, b.text]),
    ).toEqual([
      ["b2", "Texto reescrito."],
      ["b3", "Tercer párrafo con más contenido."],
    ]);
    const after = transactionalComposerSeed(base, [source], newId, {
      before: 1,
      after: 0,
    });
    expect(narrowedEdit(wide, after, written)?.map((b) => b.id)).toEqual([
      "b1",
      "b2",
    ]);
    // Merged into its neighbour: its id is no longer at the edge.
    expect(
      narrowedEdit(wide, before, [
        { ...wide.seed[1]!, text: "Todo en uno." },
        wide.seed[2]!,
      ]),
    ).toBeNull();
    // Dropping two at once, or everything, is refused.
    expect(narrowedEdit(wide, narrow, written)).toBeNull();
    expect(narrowedEdit(before, narrow, [before.seed[1]!])).toBeNull();
  });
});

describe("presentsOriginal (2026-11-20)", () => {
  it("finds the member among the originals' authors, through transactionals", () => {
    const uex1 = amendment("uex1", [], { authors: [member("uex")] });
    const t12 = amendment("t12", [], {
      kind: "transactional",
      sourceIds: ["uex1"],
      authors: [member("uco")],
    });
    const byId = new Map([
      ["uex1", uex1],
      ["t12", t12],
    ]);
    expect(presentsOriginal(uex1, "uex", byId)).toBe(true);
    expect(presentsOriginal(t12, "uex", byId)).toBe(true);
    // Who proposed the transactional is not an original's author.
    expect(presentsOriginal(t12, "uco", byId)).toBe(false);
    expect(presentsOriginal(uex1, null, byId)).toBe(false);
  });
});
