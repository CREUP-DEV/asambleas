import { describe, expect, it } from "vitest";
import {
  DRIVE_FAILING_NOTICE_TYPE,
  DRIVE_SETTINGS_ANCHOR,
} from "~~/shared/constants/drive";
import type {
  DocumentSummaryDto,
  MeWorkAcceptanceDto,
  MeWorkAmendmentDto,
  MeWorkAssemblyRef,
  MeWorkDocumentDto,
  MeWorkDto,
  MeWorkNewsDto,
  MeWorkProponentDto,
  MeWorkReviewDto,
} from "~~/shared/types/api";
import {
  homeWorkAmendmentTask,
  homeWorkDocumentTask,
  homeWorkAmendmentQuery,
  homeNextDeadline,
  homeWorkForAssembly,
  homeWorkNews,
  homeWorkNewsItem,
  officeSubjectKey,
  homeWorkNewsLink,
  homeWorkNewsPath,
  homeTaskPath,
  homeWorkProponentCounts,
  homeWorkProponentDueAt,
  homeWorkReviewPending,
  homeWorkReviewTotal,
  homeWorkTasks,
  homeWorkUpdates,
  isHomeWorkTransactionalCode,
} from "./-work";
import { dedupeNews } from "~~/shared/utils/notices";

const ago: MeWorkAssemblyRef = {
  id: "s1",
  slug: "80-ago",
  label: "80.ª AGO",
  number: 80,
  type: "AGO",
};
const age: MeWorkAssemblyRef = {
  id: "s2",
  slug: "12-age",
  label: "12.ª AGE",
  number: 12,
  type: "AGE",
};
const NOW = new Date("2026-11-05T12:00:00Z").getTime();

const doc = (
  id: string,
  over: Partial<DocumentSummaryDto> = {},
  assembly = ago,
): MeWorkDocumentDto => ({
  assembly,
  document: {
    id,
    slug: id,
    agendaItemId: "i1",
    kind: "executive_report",
    format: "structured",
    title: id.toUpperCase(),
    reference: null,
    status: "draft",
    proponent: null,
    coProponents: [],
    positionsPublishedAt: null,
    positionsDebateStartedAt: null,
    amendable: false,
    acceptedAmendments: "vote",
    voted: false,
    majority: "simple",
    amendmentCount: 0,
    hasAmendments: null,
    window: { opensAt: null, closesAt: null, open: false },
    publishedAt: null,
    submittedAt: null,
    dueAt: null,
    late: false,
    hasContent: true,
    correctionNote: null,
    correctionRequestedAt: null,
    consolidated: false,
    pendingConciliation: 0,
    finalVoteResult: null,
    updatedAt: "2026-11-01T00:00:00Z",
    ...over,
  },
});

const amend = (
  id: string,
  over: Partial<MeWorkAmendmentDto["amendment"]> = {},
  assembly = ago,
): MeWorkAmendmentDto => ({
  assembly,
  document: { id: "d1", slug: "d1", title: "Resolución" },
  amendment: {
    id,
    code: id.toUpperCase(),
    status: "submitted",
    reviewState: "published",
    correctionNote: null,
    late: false,
    admission: "admitted",
    updatedAt: "2026-11-01T00:00:00Z",
    ...over,
  },
});

const upv = {
  id: "m-upv",
  acronym: "UPV",
  name: "UPV",
  kind: "asociado" as const,
};

/** Someone else's amendment unless a test says the member authored it. */
const news = (
  id: string,
  over: Partial<MeWorkNewsDto> = {},
): MeWorkNewsDto => ({
  id,
  assembly: ago,
  document: { id: "d1", slug: "d1", title: "Resolución" },
  amendment: { id: "e2", code: "CEUM 2", kind: "partial" },
  ownAmendment: false,
  type: "position_changed",
  by: upv,
  value: "accept",
  at: "2026-11-04T10:00:00Z",
  ...over,
});

const review = (over: Partial<MeWorkReviewDto> = {}): MeWorkReviewDto => ({
  assembly: ago,
  documentsToValidate: 0,
  amendmentsToValidate: 0,
  amendmentsToPublish: 0,
  documentsOverdue: 0,
  ...over,
});

const presents = (
  id: string,
  over: Partial<MeWorkProponentDto> = {},
  assembly = ago,
): MeWorkProponentDto => ({
  assembly,
  document: { id, slug: id, title: id.toUpperCase() },
  positionsPending: 0,
  answerBy: "2026-11-14T09:00:00Z",
  ...over,
});

const answer = (
  id: string,
  replaces: string[],
  assembly = ago,
): MeWorkAcceptanceDto => ({
  assembly,
  document: { id: "d1", slug: "d1", title: "Resolución" },
  transactional: { id, code: id.toUpperCase() },
  proposedBy: {
    id: "se",
    acronym: "SE",
    name: "Secretaría Ejecutiva",
    kind: "executive",
  },
  replaces: replaces.map((code) => ({ id: code.toLowerCase(), code })),
});

/** A work list with nothing in it but what a test adds. */
const empty = (over: Partial<MeWorkDto> = {}): MeWorkDto => ({
  documents: [],
  amendments: [],
  review: [],
  proponent: [],
  acceptances: [],
  signing: [],
  ...over,
});

/** A signed document waiting for the user's signature. */
const toSign = (
  id: string,
  place: "consolidated" | "document" | "agreements" = "consolidated",
  assembly = ago,
) => ({
  assembly,
  document: { id, slug: id, title: `Documento ${id}` },
  place,
});

describe("home work", () => {
  it("classifies documents", () => {
    expect(homeWorkDocumentTask(doc("a", { hasContent: false }))).toBe(
      "document_prepare",
    );
    expect(homeWorkDocumentTask(doc("a"))).toBe("document_send");
    expect(
      homeWorkDocumentTask(
        doc("a", {
          correctionNote: "Falta el anexo",
          correctionRequestedAt: "2026-11-02T00:00:00Z",
        }),
      ),
    ).toBe("document_correction");
    // A correction without a note still counts as one.
    expect(
      homeWorkDocumentTask(
        doc("a", { correctionRequestedAt: "2026-11-02T00:00:00Z" }),
      ),
    ).toBe("document_correction");
    expect(homeWorkDocumentTask(doc("a", { status: "submitted" }))).toBe(null);
    expect(homeWorkDocumentTask(doc("a", { status: "published" }))).toBe(null);
  });

  it("classifies amendments", () => {
    expect(
      homeWorkAmendmentTask(
        amend("e", { status: "draft", reviewState: null, code: null }),
      ),
    ).toBe("amendment_draft");
    expect(
      homeWorkAmendmentTask(
        amend("e", {
          status: "draft",
          reviewState: "correction_requested",
          correctionNote: "Revisa el apartado 2",
        }),
      ),
    ).toBe("amendment_correction");
    expect(homeWorkAmendmentTask(amend("e"))).toBe(null);
  });

  it("orders tasks by urgency", () => {
    const work: MeWorkDto = empty({
      documents: [
        doc("later", { hasContent: false, dueAt: "2026-11-20T00:00:00Z" }),
        doc("nodue", { hasContent: true }),
        doc("soon", { hasContent: false, dueAt: "2026-11-08T00:00:00Z" }),
        doc("late", { hasContent: true, dueAt: "2026-11-01T00:00:00Z" }),
        doc("fix", {
          correctionNote: "Falta el anexo",
          correctionRequestedAt: "2026-11-02T00:00:00Z",
        }),
        doc("sent", { status: "submitted" }),
      ],
      amendments: [
        amend("draft", { status: "draft", reviewState: null }),
        amend("fixme", {
          status: "draft",
          reviewState: "correction_requested",
          correctionNote: "Revisa el apartado 2",
        }),
        amend("waiting", { reviewState: "pending_validation" }),
      ],
      proponent: [
        presents("positions", { positionsPending: 3 }),
        presents("done"),
        presents("another", { positionsPending: 1 }),
      ],
      acceptances: [answer("t2", ["CEUM 2"])],
    });
    const tasks = homeWorkTasks(work, NOW);
    expect(tasks.map((task) => task.key)).toEqual([
      "document-fix",
      "amendment-fixme",
      // A transactional waiting for the user holds up their amendment.
      "acceptance-t2",
      "proponent-another",
      "proponent-positions",
      "document-late",
      "document-soon",
      "document-later",
      "document-nodue",
      "amendment-draft",
    ]);
    const byKey = new Map(tasks.map((task) => [task.key, task]));
    expect(byKey.get("document-late")).toMatchObject({
      kind: "document_send",
      overdue: true,
      target: "edit",
    });
    expect(byKey.get("document-soon")).toMatchObject({
      kind: "document_prepare",
      overdue: false,
    });
    expect(byKey.get("document-fix")?.note).toBe("Falta el anexo");
    expect(byKey.get("amendment-fixme")).toMatchObject({
      kind: "amendment_correction",
      note: "Revisa el apartado 2",
      target: "document",
      amendment: { id: "fixme", code: "FIXME" },
    });
    // Notes are only carried by corrections.
    expect(byKey.get("document-nodue")?.note).toBe(null);
    expect(byKey.get("proponent-another")).toMatchObject({
      kind: "proponent_review",
      target: "review",
      amendment: null,
      counts: { positions: 1 },
      document: { id: "another", slug: "another", title: "ANOTHER" },
    });
    expect(byKey.get("document-late")?.counts).toBe(null);
    // Answered in the document workspace, with the transactional open.
    expect(byKey.get("acceptance-t2")).toMatchObject({
      kind: "transactional_answer",
      target: "document",
      amendment: { id: "t2", code: "T2" },
      replaces: [{ id: "ceum 2", code: "CEUM 2" }],
      proposedBy: "SE",
      document: { id: "d1", slug: "d1", title: "Resolución" },
    });
    expect(homeWorkAmendmentQuery(byKey.get("acceptance-t2")!.amendment)).toBe(
      "?enmienda=t2",
    );
  });

  it("says when the amendment window of a draft closes (UXM-11)", () => {
    const closesAt = "2026-12-01T22:59:00Z";
    const work = empty({
      amendments: [
        amend("open", {
          status: "draft",
          reviewState: null,
          amendmentsCloseAt: closesAt,
        }),
        amend("nowindow", { status: "draft", reviewState: null }),
      ],
    });
    const at = (now: string) =>
      new Map(
        homeWorkTasks(work, new Date(now).getTime()).map((task) => [
          task.key,
          task,
        ]),
      );
    const before = at("2026-12-01T22:59:30Z");
    expect(before.get("amendment-open")).toMatchObject({
      kind: "amendment_draft",
      amendmentsClose: { at: closesAt, past: false },
      // A neutral line, never overdue.
      overdue: false,
      dueAt: null,
    });
    expect(before.get("amendment-nowindow")?.amendmentsClose).toBeUndefined();
    expect(
      at("2026-12-01T23:00:00Z").get("amendment-open")?.amendmentsClose,
    ).toEqual({ at: closesAt, past: true });
  });

  it("says where a draft acts, as «Mías» does (UXM-11)", () => {
    const where = { heading: "3. Devolución", paragraph: 2 };
    const tasks = new Map(
      homeWorkTasks(
        empty({
          amendments: [
            amend("draft", { status: "draft", reviewState: null, where }),
            amend("fix", {
              status: "draft",
              reviewState: "correction_requested",
              correctionNote: "Revisa el párrafo",
              where: { heading: "Artículo 15", paragraph: 0, item: "k)" },
            }),
            amend("nowhere", { status: "draft", reviewState: null }),
          ],
        }),
        NOW,
      ).map((task) => [task.key, task]),
    );
    expect(tasks.get("amendment-draft")).toMatchObject({
      kind: "amendment_draft",
      where,
    });
    // A correction is a draft too: its place stays.
    expect(tasks.get("amendment-fix")).toMatchObject({
      kind: "amendment_correction",
      where: { heading: "Artículo 15", item: "k)" },
    });
    expect(tasks.get("amendment-nowhere")).not.toHaveProperty("where");
  });

  it("keeps the deadline's own minute on time (MAN-6)", () => {
    const work = empty({
      documents: [doc("edge", { dueAt: "2026-12-01T22:59:00Z" })],
    });
    const overdueAt = (at: string) =>
      homeWorkTasks(work, new Date(at).getTime())[0]?.overdue;
    expect(overdueAt("2026-12-01T22:59:45Z")).toBe(false);
    expect(overdueAt("2026-12-01T23:00:00Z")).toBe(true);
  });

  it("counts what waits for the presenter", () => {
    expect(homeWorkProponentCounts(presents("a"))).toBe(null);
    expect(
      homeWorkProponentCounts(presents("a", { positionsPending: 2 })),
    ).toEqual({ positions: 2 });
    expect(
      homeWorkProponentCounts(presents("a", { positionsPending: -1 })),
    ).toBe(null);
  });

  it("asks for the answers before the assembly starts", () => {
    expect(homeWorkProponentDueAt(presents("a"), NOW)).toBe(
      "2026-11-14T09:00:00Z",
    );
    // In session, or past its start: no deadline left to count down to.
    expect(homeWorkProponentDueAt(presents("a", { answerBy: null }), NOW)).toBe(
      null,
    );
    expect(
      homeWorkProponentDueAt(
        presents("a", { answerBy: "2026-11-05T11:59:00Z" }),
        NOW,
      ),
    ).toBe(null);
    expect(
      homeWorkProponentDueAt(presents("a", { answerBy: "not a date" }), NOW),
    ).toBe(null);

    const tasks = homeWorkTasks(
      empty({
        proponent: [
          presents("later", { positionsPending: 1 }),
          presents("started", { positionsPending: 1, answerBy: null }, age),
          presents(
            "sooner",
            { positionsPending: 2, answerBy: "2026-11-07T09:00:00Z" },
            age,
          ),
        ],
      }),
      NOW,
    );
    // The soonest start first; one already in session after those ahead.
    expect(tasks.map((task) => [task.key, task.dueAt, task.overdue])).toEqual([
      ["proponent-sooner", "2026-11-07T09:00:00Z", false],
      ["proponent-later", "2026-11-14T09:00:00Z", false],
      ["proponent-started", null, false],
    ]);
  });

  it("says where the rest stands", () => {
    const work: MeWorkDto = empty({
      documents: [
        doc("pub", { status: "published" }),
        doc("sent", { status: "submitted" }),
        doc("gone", { status: "withdrawn" }),
        doc("todo", { hasContent: false }),
      ],
      amendments: [
        amend("e3", { reviewState: "published" }),
        amend("e1", { reviewState: "pending_validation" }),
        amend("e2", { reviewState: "validated" }),
        amend("e4", { status: "draft", reviewState: null }),
        amend("e5", { status: "inadmissible", reviewState: "published" }),
        // Late, checked by the Secretaría: the assembly decides first.
        amend("e6", { late: true, admission: "pending" }),
        // A transactional the user proposed, waiting for the main authors.
        amend("t1", { reviewState: "pending_authors", admission: "pending" }),
        // Late but still with the Secretaría: that comes first.
        amend("e7", {
          late: true,
          admission: "pending",
          reviewState: "pending_validation",
        }),
      ],
      proponent: [presents("pub")],
    });
    expect(
      homeWorkUpdates(work).map((update) => [update.key, update.kind]),
    ).toEqual([
      // Same step: by document title ("Resolución" before "SENT").
      ["amendment-e1", "amendment_review"],
      ["amendment-e7", "amendment_review"],
      ["amendment-t1", "amendment_authors"],
      ["document-sent", "document_review"],
      ["amendment-e2", "amendment_validated"],
      ["amendment-e6", "amendment_late"],
      ["document-pub", "document_published"],
      ["amendment-e3", "amendment_published"],
      ["amendment-e5", "amendment_other"],
    ]);
    // With amendments to answer, the published document is a task instead.
    expect(
      homeWorkUpdates({
        ...work,
        proponent: [presents("pub", { positionsPending: 4 })],
      }).map((update) => update.key),
    ).not.toContain("document-pub");
  });

  it("names a draft past its deadline as an update, never a task", () => {
    const closed = (id: string, kind: DocumentSummaryDto["kind"]) => ({
      ...doc(id, { kind }),
      presentationClosedAt: "2026-11-03T22:59:00Z",
    });
    const work = empty({
      documents: [
        closed("res", "resolution"),
        closed("can", "candidacy"),
        doc("open"),
      ],
    });
    expect(homeWorkDocumentTask(closed("res", "resolution"))).toBe(null);
    // Not counted, not overdue, never the primary button.
    expect(homeWorkTasks(work, NOW).map((task) => task.key)).toEqual([
      "document-open",
    ]);
    const updates = homeWorkUpdates(work);
    expect(updates.map((update) => [update.key, update.kind])).toEqual([
      ["document-can", "document_closed"],
      ["document-res", "document_closed"],
    ]);
    expect(updates.map((update) => update.closed)).toEqual([
      { at: "2026-11-03T22:59:00Z" },
      { at: "2026-11-03T22:59:00Z" },
    ]);
  });

  it("asks to sign a document where it is signed", () => {
    const tasks = homeWorkTasks(
      empty({
        signing: [
          toSign("budget"),
          toSign("report", "document"),
          toSign("acta-de-acuerdos", "agreements"),
        ],
        amendments: [amend("e", { status: "draft", reviewState: null })],
      }),
      NOW,
    );
    const signs = tasks.filter((task) => task.kind === "document_sign");
    // The acta de acuerdos on its own page (sorted by title, as the rest).
    expect(signs.map((task) => [task.document.id, task.target])).toEqual([
      ["acta-de-acuerdos", "agreements"],
      ["budget", "consolidated"],
      ["report", "document"],
    ]);
    // Before an amendment draft: it holds nothing up, but it is due now.
    expect(tasks.at(-1)?.kind).toBe("amendment_draft");
  });

  it("summarises the Secretaría's pending review", () => {
    const busy = review({ documentsToValidate: 2, documentsOverdue: 1 });
    const quiet = review({ assembly: age });
    expect(homeWorkReviewTotal(busy)).toBe(3);
    expect(homeWorkReviewTotal(quiet)).toBe(0);
    expect(homeWorkReviewPending([busy, quiet])).toEqual([busy]);
  });

  it("filters by assembly", () => {
    const work: MeWorkDto = {
      documents: [doc("a"), doc("b", {}, age)],
      amendments: [amend("e", {}, age)],
      review: [review(), review({ assembly: age, amendmentsToPublish: 1 })],
      proponent: [
        presents("p1", { positionsPending: 1 }),
        presents("p2", { positionsPending: 1 }, age),
      ],
      acceptances: [answer("t1", ["CEUM 1"]), answer("t9", ["CEUM 9"], age)],
      signing: [toSign("s-a"), toSign("s-b", "document", age)],
    };
    const ours = homeWorkForAssembly(work, "s1");
    expect(ours.signing.map((entry) => entry.document.id)).toEqual(["s-a"]);
    expect(ours.documents.map((entry) => entry.document.id)).toEqual(["a"]);
    expect(ours.amendments).toEqual([]);
    expect(ours.review.map((entry) => entry.assembly.id)).toEqual(["s1"]);
    expect(ours.proponent.map((entry) => entry.document.id)).toEqual(["p1"]);
    expect(ours.acceptances.map((entry) => entry.transactional.id)).toEqual([
      "t1",
    ]);
  });

  describe("news", () => {
    /** The member authored the amendment the news is about. */
    const mine = { ownAmendment: true };
    const words = (item: ReturnType<typeof homeWorkNewsItem>) => ({
      sentence: item.sentence.key,
      who: item.who
        ? "name" in item.who
          ? item.who.name
          : [item.who.key, item.who.params]
        : null,
      phrase: item.phrase ? [item.phrase.key, item.phrase.params] : null,
      tone: item.tone,
    });

    it("names the Admin who did it while acting as the account", () => {
      expect(homeWorkNewsItem(news("n")).impersonatedBy).toBeNull();
      expect(
        homeWorkNewsItem(
          news("n", { impersonatedBy: { id: "a".repeat(32), name: "Admin" } }),
        ).impersonatedBy,
      ).toBe("Admin");
    });

    it("says which office took a step the sentence leaves unnamed (SEG-6)", () => {
      const step = (over: Partial<MeWorkNewsDto>) =>
        homeWorkNewsItem(news("n", { ...mine, by: null, value: null, ...over }))
          .office;
      expect(
        step({ type: "amendment_validated", byOffice: "secretaria" }),
      ).toBe("secretaria");
      expect(step({ type: "amendment_withdrawn", byOffice: "mesa" })).toBe(
        "mesa",
      );
      expect(
        step({
          type: "document_published",
          amendment: null,
          byOffice: "presidencia",
        }),
      ).toBe("presidencia");
      // A server of an earlier release sends none.
      expect(step({ type: "amendment_validated" })).toBeNull();
      // The sentence names the Secretaría already.
      expect(
        step({ type: "amendment_reclassified", byOffice: "secretaria" }),
      ).toBeNull();
      // The assembly decided it: «por la Mesa» would read as the Mesa's.
      expect(step({ type: "amendment_admitted", byOffice: "mesa" })).toBeNull();
      expect(
        step({
          type: "document_voted",
          amendment: null,
          value: "approved",
          byOffice: "mesa",
        }),
      ).toBeNull();
    });

    it("says which office asked or changed it as the subject (SEG-6)", () => {
      const key = (over: Partial<MeWorkNewsDto>) =>
        homeWorkNewsItem(
          news("n", {
            ...mine,
            type: "amendment_correction_requested",
            ...over,
          }),
        ).sentence.key;
      expect(key({ byOffice: "presidencia" })).toBe(
        "home.news.amendment.correctionPresidencia",
      );
      expect(key({ byOffice: "mesa" })).toBe(
        "home.news.amendment.correctionMesa",
      );
      expect(key({ byOffice: "secretaria" })).toBe(
        "home.news.amendment.correction",
      );
      // A server of an earlier release sends none: the Secretaría.
      expect(key({})).toBe("home.news.amendment.correction");
      expect(officeSubjectKey("home.news.amendment.published", "mesa")).toBe(
        "home.news.amendment.published",
      );
    });

    it("says the Secretaría changed the kind of the amendment", () => {
      const reclassified = (value: string) =>
        words(
          homeWorkNewsItem(
            news("n", { ...mine, type: "amendment_reclassified", value }),
          ),
        );
      expect(reclassified("formal")).toMatchObject({
        sentence: "home.news.amendment.reclassifiedFormal",
        phrase: ["home.news.phrase.yourAmendment", { code: "CEUM 2" }],
        tone: "neutral",
      });
      expect(reclassified("partial").sentence).toBe(
        "home.news.amendment.reclassifiedContent",
      );
    });

    it("says the Secretaría changed who presents the amendment", () => {
      expect(
        words(
          homeWorkNewsItem(
            news("n", { ...mine, type: "amendment_authors_changed" }),
          ),
        ),
      ).toMatchObject({
        sentence: "home.news.amendment.authorsChanged",
        tone: "neutral",
      });
    });

    it("says what the main presenter answered", () => {
      expect(words(homeWorkNewsItem(news("n", mine)))).toEqual({
        sentence: "home.news.position.accept",
        who: ["home.news.who.mainPresenter", { member: "UPV" }],
        // The amendment is the user's own: "tu enmienda CEUM 2".
        phrase: ["home.news.phrase.yourAmendment", { code: "CEUM 2" }],
        tone: "success",
      });
      // Someone else's, in a document the member co-presents: neutral.
      expect(
        words(homeWorkNewsItem(news("n", { value: "reject" }))),
      ).toMatchObject({
        sentence: "home.news.position.reject",
        phrase: ["home.news.phrase.amendment", { code: "CEUM 2" }],
        tone: "error",
      });
      // A formal one is rejected at once, with no debate (UXM-10).
      expect(
        words(
          homeWorkNewsItem(
            news("n", {
              ...mine,
              value: "reject",
              amendment: { id: "e2", code: "CEUM 2", kind: "formal" },
            }),
          ),
        ),
      ).toMatchObject({
        sentence: "home.news.position.rejectFormal",
        tone: "error",
      });
      // Recorded by the Mesa before answers named the main presenter, or an
      // unknown answer.
      expect(
        words(homeWorkNewsItem(news("n", { ...mine, by: null, value: "x" }))),
      ).toMatchObject({
        sentence: "home.news.position.pending",
        who: ["home.news.who.mainPresenterUnknown", {}],
      });
    });

    it("says a formal amendment was answered by itself, naming nobody", () => {
      const automatic = { ...mine, by: null, automatic: true };
      expect(
        words(homeWorkNewsItem(news("n", { ...automatic, value: "accept" }))),
      ).toEqual({
        sentence: "home.news.position.autoAccept",
        who: null,
        phrase: ["home.news.phrase.yourAmendment", { code: "CEUM 2" }],
        tone: "success",
      });
      expect(
        words(homeWorkNewsItem(news("n", { ...automatic, value: "pending" }))),
      ).toMatchObject({
        sentence: "home.news.position.autoPending",
        who: null,
      });
      expect(
        words(
          homeWorkNewsItem(
            news("n", {
              ...automatic,
              type: "amendment_approved",
              value: "proponent",
            }),
          ),
        ),
      ).toMatchObject({
        sentence: "home.news.amendment.incorporatedAuto",
        who: null,
        tone: "success",
      });
    });

    it("leads co-presenters to the review of the main presenter's answers", () => {
      // A co-presenter reads the answer to someone else's amendment in the
      // read-only review, on that amendment.
      const answer = homeWorkNewsItem(news("n"));
      expect(answer.target).toBe("review");
      expect(homeWorkNewsLink(answer)).toBe("/revisar?enmienda=e2");
      // The answer to the member's own amendment opens the document on it.
      const own = homeWorkNewsItem(news("n", mine));
      expect(own.target).toBe("document");
      expect(homeWorkNewsLink(own)).toBe("?enmienda=e2");
      // Everything else opens the document, with the amendment if any.
      const voted = homeWorkNewsItem(
        news("n", { ...mine, type: "amendment_rejected", value: null }),
      );
      expect(voted.target).toBe("document");
      expect(
        homeWorkNewsLink(
          homeWorkNewsItem(
            news("n", {
              type: "document_published",
              amendment: null,
              value: null,
            }),
          ),
        ),
      ).toBe("");
    });

    it("says what a main author answered to the member's transactional", () => {
      const rejected = news("n", {
        ...mine,
        type: "acceptance_recorded",
        amendment: { id: "t2", code: "T2", kind: "transactional" },
        by: { ...upv, acronym: "CAUB" },
        value: "rejected",
      });
      expect(words(homeWorkNewsItem(rejected))).toEqual({
        sentence: "home.news.acceptance.rejected",
        who: "CAUB",
        phrase: ["home.news.phrase.yourTransactional", { code: "T2" }],
        tone: "error",
      });
      expect(
        words(homeWorkNewsItem({ ...rejected, value: "accepted" })),
      ).toMatchObject({
        sentence: "home.news.acceptance.accepted",
        phrase: ["home.news.phrase.yourTransactional", { code: "T2" }],
        tone: "success",
      });
      expect(
        homeWorkNewsItem({ ...rejected, value: "pending" }).sentence.key,
      ).toBe("home.news.acceptance.pending");
      // Unknown party: still a sentence.
      expect(homeWorkNewsItem({ ...rejected, by: null }).who).toEqual({
        key: "home.news.who.mainAuthorUnknown",
        params: {},
      });
    });

    it("says what a transactional over the member's amendment means for it", () => {
      // "CAUB rechazó la transaccional T2: sigue tu enmienda."
      const rejected = news("n", {
        type: "acceptance_recorded",
        amendment: { id: "t2", code: "T2", kind: "transactional" },
        by: { ...upv, acronym: "CAUB" },
        value: "rejected",
      });
      expect(words(homeWorkNewsItem(rejected))).toEqual({
        sentence: "home.news.acceptance.rejectedOverYours",
        who: "CAUB",
        phrase: ["home.news.phrase.transactional", { code: "T2" }],
        // The member's amendment carries on: not bad news for it.
        tone: "neutral",
      });
      expect(
        words(homeWorkNewsItem({ ...rejected, value: "accepted" })),
      ).toMatchObject({
        sentence: "home.news.acceptance.acceptedOverYours",
        phrase: ["home.news.phrase.transactional", { code: "T2" }],
        tone: "neutral",
      });
      // Not a position: it opens the document on the transactional.
      expect(homeWorkNewsItem(rejected).target).toBe("document");
    });

    it("names the main presenter who incorporated an amendment", () => {
      // "UPV, proponente principal, aceptó tu enmienda CEUM 2: ya está en
      // el texto sin votación."
      expect(
        words(
          homeWorkNewsItem(
            news("n", {
              ...mine,
              type: "amendment_approved",
              value: "proponent",
            }),
          ),
        ),
      ).toEqual({
        sentence: "home.news.amendment.incorporatedBy",
        who: ["home.news.who.mainPresenter", { member: "UPV" }],
        phrase: ["home.news.phrase.yourAmendment", { code: "CEUM 2" }],
        tone: "success",
      });
    });

    it("says plainly why a transactional was closed", () => {
      const closed = (value: string | null, own: boolean) =>
        homeWorkNewsItem(
          news("n", {
            type: "amendment_withdrawn",
            amendment: { id: "t2", code: "T2", kind: "transactional" },
            ownAmendment: own,
            by: null,
            value,
          }),
        );
      // Closed on its own: CEUM 2, which it groups, was settled first (the
      // value names it). The member's own transactional, or one over its
      // amendment (a party).
      expect(words(closed("CEUM 2", true))).toEqual({
        sentence: "home.news.amendment.closedBy",
        who: null,
        phrase: ["home.news.phrase.yourTransactional", { code: "T2" }],
        tone: "neutral",
      });
      expect(closed("CEUM 2", true).sentence.params).toEqual({
        code: "CEUM 2",
      });
      expect(words(closed("CEUM 2", false))).toMatchObject({
        sentence: "home.news.amendment.closedBy",
        phrase: ["home.news.phrase.transactional", { code: "T2" }],
      });
      // Withdrawn by whoever proposed it or by the Mesa: no value.
      expect(closed(null, true).sentence).toEqual({
        key: "home.news.amendment.withdrawn",
        params: {},
      });
      // Withdrawn once it had replaced the party's amendment: it stays
      // replaced. Its own authors read the plain withdrawal.
      expect(words(closed("replaced", false))).toMatchObject({
        sentence: "home.news.amendment.withdrawnReplacing",
        phrase: ["home.news.phrase.transactional", { code: "T2" }],
      });
      expect(closed("replaced", true).sentence).toEqual({
        key: "home.news.amendment.withdrawn",
        params: {},
      });
      // Back on its own: CEUM 2 was reopened (the value names it).
      const reopened = (value: string | null) =>
        homeWorkNewsItem(
          news("n", {
            type: "amendment_reopened",
            amendment: { id: "t2", code: "T2", kind: "transactional" },
            ownAmendment: false,
            by: null,
            value,
          }),
        );
      expect(reopened("CEUM 2")).toMatchObject({
        sentence: {
          key: "home.news.amendment.restoredBy",
          params: { code: "CEUM 2" },
        },
        who: null,
      });
      expect(reopened(null).sentence).toEqual({
        key: "home.news.amendment.reopened",
        params: {},
      });
      // Left behind because another transactional replaced what it groups.
      expect(
        homeWorkNewsItem(
          news("n", {
            type: "amendment_lapsed",
            amendment: { id: "t1", code: "T1", kind: "transactional" },
            by: null,
            value: "T2",
          }),
        ),
      ).toMatchObject({
        sentence: {
          key: "home.news.amendment.lapsedBy",
          params: { code: "T2" },
        },
        phrase: {
          key: "home.news.phrase.transactional",
          params: { code: "T1" },
        },
      });
      // Lapsed by the Mesa once it had replaced the party's amendment: it
      // stays replaced, and "replaced" is never read as a code. Its own
      // authors read the plain lapse.
      const lapsed = (own: boolean) =>
        homeWorkNewsItem(
          news("n", {
            type: "amendment_lapsed",
            amendment: { id: "t2", code: "T2", kind: "transactional" },
            ownAmendment: own,
            by: null,
            value: "replaced",
          }),
        );
      expect(words(lapsed(false))).toMatchObject({
        sentence: "home.news.amendment.lapsedReplacing",
        phrase: ["home.news.phrase.transactional", { code: "T2" }],
      });
      expect(lapsed(false).sentence.params).toEqual({});
      expect(lapsed(true).sentence).toEqual({
        key: "home.news.amendment.lapsed",
        params: {},
      });
    });

    it("says one decision once", () => {
      const at = "2026-11-04T10:00:00Z";
      const t2 = { id: "t2", code: "T2", kind: "transactional" as const };
      // CAUB rejects the member's transactional: it is closed (withdrawn)
      // in the same transaction.
      const rejection = [
        news("r1", {
          ...mine,
          type: "acceptance_recorded",
          amendment: t2,
          by: { ...upv, acronym: "CAUB" },
          value: "rejected",
          at,
        }),
        news("r2", {
          ...mine,
          type: "amendment_withdrawn",
          amendment: t2,
          by: null,
          value: null,
          at: "2026-11-04T10:00:00.000Z",
        }),
      ];
      expect(dedupeNews(rejection).map((x) => x.id)).toEqual(["r1"]);
      // Withdrawn later by whoever proposed it: both stay.
      expect(
        dedupeNews([
          rejection[0]!,
          { ...rejection[1]!, at: "2026-11-04T11:00:00Z" },
        ]).map((x) => x.id),
      ).toEqual(["r1", "r2"]);
      // The main presenter accepts, which incorporates it: the
      // incorporation names who, the bare answer goes.
      const accepted = [
        news("p1", { ...mine, at }),
        news("p2", {
          ...mine,
          type: "amendment_approved",
          value: "proponent",
          at,
        }),
      ];
      expect(dedupeNews(accepted).map((x) => x.id)).toEqual(["p2"]);
      // Takes it out again: the answer says so, the reopening goes.
      const changed = [
        news("c1", { ...mine, value: "reject", at }),
        news("c2", { ...mine, type: "amendment_reopened", value: null, at }),
      ];
      expect(dedupeNews(changed).map((x) => x.id)).toEqual(["c1"]);
      // Another amendment at the same time is another decision: the
      // amendment settled and the transactional it closed on its own.
      expect(
        dedupeNews([
          rejection[0]!,
          {
            ...rejection[1]!,
            amendment: { id: "t3", code: "T3", kind: "transactional" },
            value: "CEUM 2",
          },
        ]).map((x) => x.id),
      ).toEqual(["r1", "r2"]);
      expect(
        homeWorkNews([...rejection, ...accepted]).map((x) => x.key),
      ).toEqual(["p2", "r1"]);
    });

    it("tells transactional codes apart", () => {
      expect(isHomeWorkTransactionalCode("T2")).toBe(true);
      expect(isHomeWorkTransactionalCode("T12")).toBe(true);
      expect(isHomeWorkTransactionalCode("CEUM 2")).toBe(false);
      expect(isHomeWorkTransactionalCode("TUE 3")).toBe(false);
      expect(isHomeWorkTransactionalCode(null)).toBe(false);
    });

    it("words decisions of the Secretaría and the assembly", () => {
      const key = (over: Partial<MeWorkNewsDto>) =>
        homeWorkNewsItem(news("n", { ...mine, by: null, ...over })).sentence
          .key;
      expect(key({ type: "amendment_approved", value: "proponent" })).toBe(
        "home.news.amendment.incorporated",
      );
      expect(key({ type: "amendment_approved", value: "vote" })).toBe(
        "home.news.amendment.approved",
      );
      expect(key({ type: "amendment_validated", value: null })).toBe(
        "home.news.amendment.validated",
      );
      expect(key({ type: "amendment_validated", value: "admitted" })).toBe(
        "home.news.amendment.validated",
      );
      // Late: validated, but the assembly still decides whether to treat it.
      expect(key({ type: "amendment_validated", value: "pending" })).toBe(
        "home.news.amendment.validatedLate",
      );
      expect(key({ type: "amendment_admitted", value: null })).toBe(
        "home.news.amendment.admitted",
      );
      // An extended deadline admitted it (ENM-10): nobody decided it.
      expect(key({ type: "amendment_late_cleared", value: null })).toBe(
        "home.news.amendment.lateClearedAdmitted",
      );
      expect(key({ type: "amendment_inadmissible", value: null })).toBe(
        "home.news.amendment.inadmissible",
      );
      // The Secretaría's no while reviewing it: it cannot be corrected.
      expect(key({ type: "amendment_inadmissible", value: "review" })).toBe(
        "home.news.amendment.inadmissibleReview",
      );
      expect(key({ type: "amendment_transacted", value: null })).toBe(
        "home.news.amendment.transacted",
      );
      // Named after the transactional that replaced it.
      const transacted = homeWorkNewsItem(
        news("n", {
          ...mine,
          type: "amendment_transacted",
          value: "T2",
          by: null,
        }),
      );
      expect(transacted.sentence).toEqual({
        key: "home.news.amendment.transactedBy",
        params: { code: "T2" },
      });
      expect(transacted.phrase?.key).toBe("home.news.phrase.yourAmendment");
      // A transactional of the member that another one got ahead of.
      const behind = homeWorkNewsItem(
        news("n", {
          ...mine,
          type: "amendment_lapsed",
          amendment: { id: "t1", code: "T1", kind: "transactional" },
          value: "T2",
          by: null,
        }),
      );
      expect(behind.sentence).toEqual({
        key: "home.news.amendment.lapsedBy",
        params: { code: "T2" },
      });
      expect(behind.phrase?.key).toBe("home.news.phrase.yourTransactional");
      expect(key({ type: "amendment_lapsed", value: null })).toBe(
        "home.news.amendment.lapsed",
      );
      expect(
        key({ type: "document_voted", value: "rejected", amendment: null }),
      ).toBe("home.news.document.rejected");
      expect(
        key({
          type: "document_voted",
          value: "approved_pending",
          amendment: null,
        }),
      ).toBe("home.news.document.approvedPending");
      expect(
        key({
          type: "document_status_changed",
          value: "postponed",
          amendment: null,
        }),
      ).toBe("home.work.updates.document_postponed");
      // Something new: a general sentence, never an unknown key.
      expect(key({ type: "something_else" })).toBe("home.news.amendment.other");
      expect(key({ type: "something_else", amendment: null })).toBe(
        "home.news.document.other",
      );
      expect(
        homeWorkNewsItem(
          news("n", { amendment: { id: "x", code: null, kind: "partial" } }),
        ).phrase?.key,
      ).toBe("home.news.phrase.someAmendment");
      // A transactional is numbered on publication: before, its kind names it.
      expect(
        homeWorkNewsItem(
          news("n", {
            amendment: { id: "x", code: null, kind: "transactional" },
          }),
        ).phrase?.key,
      ).toBe("home.news.phrase.someTransactional");
      // A document's news names no amendment, even if flagged as own.
      expect(
        homeWorkNewsItem(
          news("n", { ...mine, type: "document_published", amendment: null }),
        ).phrase,
      ).toBe(null);
    });

    it("lists the latest first and says whose amendment it is as the server does", () => {
      const list = [
        news("old", { at: "2026-11-01T10:00:00Z" }),
        news("new", {
          ...mine,
          at: "2026-11-05T09:00:00Z",
          amendment: { id: "e1", code: "E1", kind: "partial" },
        }),
        // Decided and gone from the work list: still the member's.
        news("voted", {
          ...mine,
          type: "amendment_rejected",
          by: null,
          value: null,
          at: "2026-11-03T10:00:00Z",
        }),
      ];
      const items = homeWorkNews(list);
      expect(items.map((item) => item.key)).toEqual(["new", "voted", "old"]);
      expect(items.map((item) => item.phrase?.key)).toEqual([
        "home.news.phrase.yourAmendment",
        "home.news.phrase.yourAmendment",
        "home.news.phrase.amendment",
      ]);
    });
  });

  it("opens the amendment a task or update is about", () => {
    expect(homeWorkAmendmentQuery(null)).toBe("");
    expect(homeWorkAmendmentQuery({ id: "abc123" })).toBe("?enmienda=abc123");
    expect(homeWorkAmendmentQuery({ id: "a b&c" })).toBe("?enmienda=a%20b%26c");
  });
});

describe("homeNextDeadline", () => {
  const now = new Date("2026-11-10T10:00:00Z").getTime();
  const entry = (id: string, status: string, at: string | null) => ({
    id,
    status,
    nextMilestone: at ? { at } : null,
  });

  it("picks the assembly whose next milestone comes first", () => {
    const list = [
      entry("late", "convened", "2026-12-01T10:00:00Z"),
      entry("soon", "draft", "2026-11-12T10:00:00Z"),
      entry("none", "convened", null),
    ];
    expect(homeNextDeadline(list, now)?.id).toBe("soon");
  });

  it("leaves out closed assemblies and milestones already past", () => {
    const list = [
      entry("closed", "closed", "2026-11-11T10:00:00Z"),
      entry("past", "convened", "2026-11-09T10:00:00Z"),
    ];
    expect(homeNextDeadline(list, now)).toBeNull();
    expect(homeNextDeadline([], now)).toBeNull();
  });
});

describe("presenters' news", () => {
  const ucm = { id: "e5", code: "UCM5", kind: "partial" as const };
  const asPresenter = {
    asPresenter: true,
    ownAmendment: false,
    by: null,
    amendment: ucm,
  };

  it("says an amendment is new to the member's document, once", () => {
    for (const type of ["amendment_validated", "amendment_published"]) {
      const item = homeWorkNewsItem(
        news("n", { ...asPresenter, type, value: null }),
      );
      expect(item.sentence).toEqual({
        key: "home.news.amendment.arrived",
        params: {},
      });
      expect(item.phrase).toEqual({
        key: "home.news.phrase.amendment",
        params: { code: "UCM5" },
      });
      expect(item.who).toBeNull();
      expect(homeWorkNewsLink(item)).toBe("?enmienda=e5");
    }
    // A late one reads the same: new to the document.
    expect(
      homeWorkNewsItem(
        news("n", {
          ...asPresenter,
          type: "amendment_validated",
          value: "pending",
        }),
      ).sentence.key,
    ).toBe("home.news.amendment.arrived");
    // The author's own validation still reads as before.
    expect(
      homeWorkNewsItem(
        news("n", {
          ownAmendment: true,
          type: "amendment_validated",
          value: "admitted",
        }),
      ).sentence.key,
    ).toBe("home.news.amendment.validated");
  });

  it("leads the main presenter to the review while it waits for the answer", () => {
    const item = homeWorkNewsItem(
      news("n", {
        ...asPresenter,
        type: "amendment_published",
        value: null,
        awaitsAnswer: true,
      }),
    );
    expect(item.sentence.key).toBe("home.news.amendment.arrivedAwaiting");
    expect(homeWorkNewsLink(item)).toBe("/revisar?enmienda=e5");
  });

  it("tells presenters the plain closure of a transactional in force", () => {
    const t3 = { id: "t3", code: "T3", kind: "transactional" as const };
    for (const type of ["amendment_withdrawn", "amendment_lapsed"]) {
      const item = homeWorkNewsItem(
        news("n", { ...asPresenter, amendment: t3, type, value: "replaced" }),
      );
      expect(item.sentence.key, type).toBe(
        type === "amendment_withdrawn"
          ? "home.news.amendment.withdrawn"
          : "home.news.amendment.lapsed",
      );
      expect(item.phrase?.key).toBe("home.news.phrase.transactional");
    }
  });

  it("says a run of new amendments in one row, with its first codes", () => {
    const group = (over: Partial<MeWorkNewsDto> = {}) =>
      homeWorkNewsItem(
        news("g", {
          ...asPresenter,
          amendment: null,
          type: "amendment_published",
          value: null,
          count: 12,
          amendments: [
            { id: "a1", code: "UGR1", kind: "partial" },
            { id: "a2", code: "UGR2", kind: "partial" },
            { id: "a3", code: "UGR3", kind: "partial" },
          ],
          ...over,
        }),
      );
    const item = group();
    expect(item.amendment).toBeNull();
    expect(item.sentence).toEqual({
      key: "home.news.group.arrived",
      params: {},
    });
    expect(item.phrase).toEqual({
      key: "home.news.group.amendments",
      params: { count: "12" },
    });
    expect(item.codes).toEqual({
      key: "home.news.group.codesMore",
      params: { codes: "UGR1, UGR2, UGR3", rest: "9" },
    });
    // The document, since no single amendment opens.
    expect(homeWorkNewsLink(item)).toBe("");

    const awaiting = group({ awaitsAnswer: true });
    expect(awaiting.sentence.key).toBe("home.news.group.arrivedAwaiting");
    expect(homeWorkNewsLink(awaiting)).toBe("/revisar");

    // All of them named: no "y N más".
    expect(
      group({
        count: 2,
        amendments: [
          { id: "t1", code: "T1", kind: "transactional" },
          { id: "t2", code: "T2", kind: "transactional" },
        ],
      }),
    ).toMatchObject({
      phrase: { key: "home.news.group.transactionals", params: { count: "2" } },
      codes: { name: "T1, T2" },
    });
  });

  it("says a run of the member's own amendments validated or published in one row", () => {
    const own = (over: Partial<MeWorkNewsDto> = {}) =>
      homeWorkNewsItem(
        news("g", {
          amendment: null,
          ownAmendment: true,
          type: "amendment_validated",
          value: "admitted",
          count: 15,
          amendments: [
            { id: "a1", code: null, kind: "partial" },
            { id: "a2", code: null, kind: "partial" },
            { id: "a3", code: null, kind: "partial" },
          ],
          ...over,
        }),
      );
    const validated = own();
    expect(validated.sentence).toEqual({
      key: "home.news.group.ownValidated",
      params: {},
    });
    expect(validated.phrase).toEqual({
      key: "home.news.group.yourAmendments",
      params: { count: "15" },
    });
    // Validated, not yet published: no codes.
    expect(validated.codes).toEqual({
      key: "home.news.group.codesNone",
      params: {},
    });
    // Never the presenters' «Han llegado … a tu documento».
    expect(validated.sentence.key).not.toBe("home.news.group.arrived");
    expect(own({ value: "pending" }).sentence.key).toBe(
      "home.news.group.ownValidatedLate",
    );
    expect(
      own({
        type: "amendment_published",
        value: null,
        count: 2,
        amendments: [
          { id: "t1", code: "T1", kind: "transactional" },
          { id: "t2", code: "T2", kind: "transactional" },
        ],
      }),
    ).toMatchObject({
      sentence: { key: "home.news.group.ownPublished" },
      phrase: {
        key: "home.news.group.yourTransactionals",
        params: { count: "2" },
      },
      codes: { name: "T1, T2" },
    });
  });

  it("says a run of closures in one row, naming the transactional", () => {
    const closure = (type: string, value: string | null) =>
      homeWorkNewsItem(
        news("g", {
          ...asPresenter,
          amendment: null,
          type,
          value,
          count: 2,
          amendments: [
            { id: "a1", code: "UGR1", kind: "partial" },
            { id: "a2", code: "UGR2", kind: "partial" },
          ],
        }),
      ).sentence;
    expect(closure("amendment_transacted", "T4")).toEqual({
      key: "home.news.group.transactedBy",
      params: { code: "T4" },
    });
    expect(closure("amendment_transacted", null).key).toBe(
      "home.news.group.transacted",
    );
    expect(closure("amendment_lapsed", "T4")).toEqual({
      key: "home.news.group.lapsedBy",
      params: { code: "T4" },
    });
    expect(closure("amendment_lapsed", "replaced").key).toBe(
      "home.news.group.lapsed",
    );
    expect(closure("amendment_withdrawn", null).key).toBe(
      "home.news.group.withdrawn",
    );
    expect(closure("amendment_withdrawn", "replaced").key).toBe(
      "home.news.group.withdrawn",
    );
  });

  it("says transactionals closed by themselves in one row, naming what they grouped", () => {
    const item = homeWorkNewsItem(
      news("g", {
        ...asPresenter,
        amendment: null,
        type: "amendment_withdrawn",
        value: "UGR3",
        count: 2,
        amendments: [
          { id: "t1", code: "T1", kind: "transactional" },
          { id: "t2", code: "T2", kind: "transactional" },
        ],
      }),
    );
    expect(item.sentence).toEqual({
      key: "home.news.group.closedBy",
      params: { code: "UGR3" },
    });
    expect(item.phrase?.key).toBe("home.news.group.transactionals");
  });

  it("keeps a group whole when one decision said something else at once", () => {
    const list = [
      news("g", {
        ...asPresenter,
        amendment: null,
        type: "amendment_withdrawn",
        value: null,
        count: 2,
        amendments: [],
      }),
      news("r", {
        type: "acceptance_recorded",
        value: "rejected",
      }),
    ];
    expect(dedupeNews(list).map((item) => item.id)).toEqual(["g", "r"]);
  });
});

describe("the Mesa's news", () => {
  const t3 = { id: "t3", code: "T3", kind: "transactional" as const };
  const asMesa = {
    asMesa: true,
    ownAmendment: false,
    by: null,
    amendment: t3,
  };
  const key = (over: Partial<MeWorkNewsDto>) =>
    homeWorkNewsItem(news("n", { ...asMesa, ...over })).sentence.key;

  it("says a validation, late or not, as the authors read it", () => {
    const ucm = { id: "e5", code: "UCM5", kind: "partial" as const };
    expect(
      key({ amendment: ucm, type: "amendment_validated", value: "admitted" }),
    ).toBe("home.news.amendment.validated");
    expect(
      key({ amendment: ucm, type: "amendment_validated", value: "pending" }),
    ).toBe("home.news.amendment.validatedLate");
    const item = homeWorkNewsItem(
      news("n", {
        ...asMesa,
        amendment: ucm,
        type: "amendment_validated",
        value: "admitted",
      }),
    );
    // Never "a tu documento" nor "tu enmienda".
    expect(item.phrase).toEqual({
      key: "home.news.phrase.amendment",
      params: { code: "UCM5" },
    });
    expect(homeWorkNewsLink(item)).toBe("?enmienda=e5");
  });

  it("says a transactional every party accepted, whichever event made it so", () => {
    for (const type of ["acceptance_recorded", "amendment_submitted"]) {
      const item = homeWorkNewsItem(
        news("n", { ...asMesa, type, value: "ready", by: upv }),
      );
      expect(item.sentence.key, type).toBe("home.news.mesa.ready");
      expect(item.who).toBeNull();
      expect(item.tone).toBe("success");
      expect(item.phrase?.key).toBe("home.news.phrase.transactional");
    }
    expect(key({ type: "transactional_revision_ready", value: null })).toBe(
      "home.news.mesa.revisionReady",
    );
  });

  it("names the party that rejected it and the author that withdrew", () => {
    const rejected = homeWorkNewsItem(
      news("n", {
        ...asMesa,
        type: "acceptance_recorded",
        value: "rejected",
        by: upv,
      }),
    );
    expect(rejected.sentence.key).toBe("home.news.acceptance.rejected");
    expect(rejected.who).toEqual({ name: upv.acronym });
    expect(rejected.tone).toBe("error");
    expect(
      key({ type: "acceptance_recorded", value: "rejected", by: null }),
    ).toBe("home.news.mesa.rejected");

    const withdrawn = homeWorkNewsItem(
      news("n", {
        ...asMesa,
        amendment: { id: "e5", code: "UCM5", kind: "partial" },
        type: "amendment_withdrawn",
        value: null,
        by: upv,
      }),
    );
    expect(withdrawn.sentence.key).toBe("home.news.mesa.withdrawnByAuthor");
    expect(withdrawn.who).toEqual({ name: upv.acronym });
    expect(key({ type: "amendment_withdrawn", value: null })).toBe(
      "home.news.amendment.withdrawn",
    );
  });

  it("says a run of the Mesa's rows in one row, never as the presenters'", () => {
    const group = (over: Partial<MeWorkNewsDto>) =>
      homeWorkNewsItem(
        news("g", {
          ...asMesa,
          amendment: null,
          count: 12,
          amendments: [
            { id: "a1", code: "UGR1", kind: "partial" },
            { id: "a2", code: "UGR2", kind: "partial" },
            { id: "a3", code: "UGR3", kind: "partial" },
          ],
          ...over,
        }),
      );
    const validated = group({ type: "amendment_validated", value: "admitted" });
    expect(validated.sentence.key).toBe("home.news.mesa.group.validated");
    expect(validated.phrase).toEqual({
      key: "home.news.group.amendments",
      params: { count: "12" },
    });
    expect(validated.codes).toEqual({
      key: "home.news.group.codesMore",
      params: { codes: "UGR1, UGR2, UGR3", rest: "9" },
    });
    expect(homeWorkNewsLink(validated)).toBe("");
    // Late validations group apart (newsRunKey) and say so.
    expect(
      group({ type: "amendment_validated", value: "pending" }).sentence.key,
    ).toBe("home.news.mesa.group.validatedLate");
    expect(
      group({ type: "amendment_withdrawn", value: null }).sentence.key,
    ).toBe("home.news.mesa.group.withdrawn");
    const transactionals = [
      { id: "t1", code: "T1", kind: "transactional" as const },
      { id: "t2", code: "T2", kind: "transactional" as const },
    ];
    const ready = group({
      type: "acceptance_recorded",
      value: "ready",
      count: 2,
      amendments: transactionals,
    });
    expect(ready.sentence.key).toBe("home.news.mesa.group.ready");
    expect(ready.phrase?.key).toBe("home.news.group.transactionals");
    expect(
      group({
        type: "transactional_revision_ready",
        value: null,
        count: 2,
        amendments: transactionals,
      }).sentence.key,
    ).toBe("home.news.mesa.group.revisionReady");
  });
});

describe("an acta to sign again", () => {
  const voided = (over: Partial<MeWorkNewsDto> = {}) =>
    homeWorkNewsItem(
      news("n", {
        type: "document_signature_voided",
        amendment: null,
        by: null,
        document: { id: "d1", slug: "acta-79", title: "Acta de la 79.ª AGO" },
        value: "form_correction",
        ...over,
      }),
    );

  it("says why, names nobody and leads to the consolidated text", () => {
    const item = voided();
    expect(item.sentence.key).toBe(
      "home.news.document.signAgain.formCorrection",
    );
    expect(item.who).toBeNull();
    expect(item.phrase).toBeNull();
    expect(item.tone).toBe("neutral");
    expect(homeWorkNewsLink(item)).toBe("/consolidado");
    expect(homeWorkNewsPath(item)).toBe(
      `/asambleas/${ago.slug}/documentos/acta-79/consolidado`,
    );
    expect(voided({ value: "final_vote_annulled" }).sentence.key).toBe(
      "home.news.document.signAgain.finalVoteAnnulled",
    );
    expect(voided({ value: "unanimity_changed" }).sentence.key).toBe(
      "home.news.document.signAgain.unanimityChanged",
    );
    expect(voided({ value: null }).sentence.key).toBe(
      "home.news.document.signAgain.other",
    );
  });

  it("leads to the acta de acuerdos' own page for that one", () => {
    const item = voided({ agreementsRecord: true });
    expect(homeWorkNewsPath(item)).toBe(
      `/asambleas/${ago.slug}/acta-de-acuerdos`,
    );
  });

  it("tells the authors of its amendments a withdrawn document, on the agenda", () => {
    const item = homeWorkNewsItem(
      news("n", {
        type: "document_status_changed",
        amendment: null,
        value: "withdrawn",
        amendedDocument: true,
        byOffice: "mesa",
      }),
    );
    expect(item.sentence.key).toBe("home.news.document.withdrawnAmended");
    expect(item.office).toBe("mesa");
    expect(homeWorkNewsPath(item)).toBe(`/asambleas/${ago.slug}/orden-del-dia`);
    // Its presenters keep the plain sentence, on the document.
    const presenter = homeWorkNewsItem(
      news("n", {
        type: "document_status_changed",
        amendment: null,
        value: "withdrawn",
      }),
    );
    expect(presenter.sentence.key).toBe("home.work.updates.document_withdrawn");
    expect(homeWorkNewsPath(presenter)).toBe(
      `/asambleas/${ago.slug}/documentos/d1`,
    );
  });

  it("keeps the other rows under the document's path", () => {
    const item = homeWorkNewsItem(news("n"));
    expect(homeWorkNewsPath(item)).toBe(
      `/asambleas/${ago.slug}/documentos/d1/revisar?enmienda=e2`,
    );
  });

  it("says the acta de acuerdos was regenerated, on its own page", () => {
    const item = voided({
      value: "record_regenerated",
      agreementsRecord: true,
    });
    expect(item.sentence.key).toBe(
      "home.news.document.signAgain.recordRegenerated",
    );
    expect(item.target).toBe("agreements");
  });

  it("says who signs it or its kind changed, for an acta and a document", () => {
    expect(voided({ value: "signer_changed" }).sentence.key).toBe(
      "home.news.document.signAgain.signerChanged",
    );
    expect(voided({ value: "kind_changed" }).sentence.key).toBe(
      "home.news.document.signAgain.kindChanged",
    );
    expect(
      voided({ value: "signer_changed", signedDocument: true }).sentence.key,
    ).toBe("home.news.document.signAgainDocument.signerChanged");
    expect(
      voided({ value: "kind_changed", signedDocument: true }).sentence.key,
    ).toBe("home.news.document.signAgainDocument.kindChanged");
  });

  it("leads to the document's own page when nothing votes it", () => {
    // A report signed on its own page, its presenter changed: the notice
    // goes where its «Firmar» task does, never to a «Consolidado».
    const item = voided({
      value: "signer_changed",
      signedDocument: true,
      signedOnDocument: true,
      document: { id: "d1", slug: "memoria", title: "Memoria" },
    });
    expect(item.target).toBe("document");
    expect(homeWorkNewsLink(item)).toBe("");
    expect(homeWorkNewsPath(item)).toBe(
      `/asambleas/${ago.slug}/documentos/memoria`,
    );
  });
});

describe("a copy in Drive failing", () => {
  it("names nobody, reads as an error and leads to the settings' panel", () => {
    const item = homeWorkNewsItem(
      news("drive:a:2026-12-04T10:00:00.000Z", {
        type: DRIVE_FAILING_NOTICE_TYPE,
        document: null,
        amendment: null,
        by: null,
        value: "forbidden",
      }),
    );
    expect(item.sentence.key).toBe("home.news.drive.failing");
    expect(item.who).toBeNull();
    expect(item.phrase).toBeNull();
    expect(item.tone).toBe("error");
    expect(item.document).toBeNull();
    expect(homeWorkNewsPath(item)).toBe(
      `/asambleas/${ago.slug}/ajustes#${DRIVE_SETTINGS_ANCHOR}`,
    );
  });

  it("tells each failing assembly apart, even failing since the same moment", () => {
    const failing = (id: string, assembly: MeWorkAssemblyRef) =>
      news(`drive:${id}:2026-12-04T10:00:00.000Z`, {
        type: DRIVE_FAILING_NOTICE_TYPE,
        assembly,
        document: null,
        amendment: null,
        by: null,
        value: "unavailable",
        at: "2026-12-04T10:00:00.000Z",
      });
    const other = { ...ago, id: "a81", slug: "81-ago", number: 81 };
    const items = homeWorkNews([failing("a80", ago), failing("a81", other)]);
    expect(items.map((item) => item.assembly.slug).sort()).toEqual([
      ago.slug,
      "81-ago",
    ]);
  });
});

describe("a transactional waiting for the member's answer (UXM-8)", () => {
  const turn = (over: Partial<MeWorkNewsDto> = {}) =>
    homeWorkNewsItem(
      news("n", {
        type: "amendment_submitted",
        asParty: true,
        amendment: { id: "t2", code: "T2", kind: "transactional" },
        value: null,
        ...over,
      }),
    );

  it("says it is the member's turn, naming the transactional and nobody", () => {
    const item = turn();
    expect(item.sentence.key).toBe("home.news.acceptance.yourTurn");
    expect(item.phrase).toEqual({
      key: "home.news.phrase.transactional",
      params: { code: "T2" },
    });
    expect(item.who).toBeNull();
    expect(item.office).toBeNull();
    expect(item.tone).toBe("neutral");
    // Before it has a code, and on the reopening that asked again.
    expect(
      turn({ amendment: { id: "t2", code: null, kind: "transactional" } })
        .phrase,
    ).toEqual({ key: "home.news.phrase.someTransactional", params: {} });
    expect(turn({ type: "amendment_reopened", value: "A2" }).sentence.key).toBe(
      "home.news.acceptance.yourTurn",
    );
  });

  it("leads where the «Responder» task does", () => {
    const [task] = homeWorkTasks(
      empty({ acceptances: [answer("t2", ["A1"])] }),
      NOW,
    );
    expect(task!.kind).toBe("transactional_answer");
    expect(homeWorkNewsPath(turn())).toBe(homeTaskPath(task!));
    expect(homeWorkNewsPath(turn())).toBe(
      `/asambleas/${ago.slug}/documentos/d1?enmienda=t2`,
    );
  });
});

describe("homeTaskPath (ARQ-24: the same URLs as before)", () => {
  const task = (
    target: Parameters<typeof homeTaskPath>[0]["target"],
    amendment: { id: string } | null = null,
  ) =>
    ({
      target,
      assembly: ago,
      document: { slug: "informe cea" },
      amendment,
    }) as unknown as Parameters<typeof homeTaskPath>[0];

  it("leads to the document, its subpages or the acta de acuerdos", () => {
    const base = `/asambleas/${ago.slug}/documentos/informe%20cea`;
    expect(homeTaskPath(task("edit"))).toBe(`${base}/editar`);
    expect(homeTaskPath(task("review"))).toBe(`${base}/revisar`);
    expect(homeTaskPath(task("consolidated"))).toBe(`${base}/consolidado`);
    expect(homeTaskPath(task("document"))).toBe(base);
    expect(homeTaskPath(task("document", { id: "e/1" }))).toBe(
      `${base}?enmienda=e%2F1`,
    );
    expect(homeTaskPath(task("agreements"))).toBe(
      `/asambleas/${ago.slug}/acta-de-acuerdos`,
    );
  });
});
