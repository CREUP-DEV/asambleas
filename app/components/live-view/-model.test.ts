import { describe, expect, it } from "vitest";
import type { LiveType } from "~~/shared/constants/activity";
import { amendmentDto, voteDto } from "~~/shared/testing/dtos";
import type {
  AmendmentDto,
  LiveEventDto,
  PositionDto,
  SpeakersDto,
  SpeakingTurnDto,
  VoteDto,
} from "~~/shared/types/api";
import {
  affectsAgenda,
  affectsLiveVote,
  affectsSpeakers,
  affectsSpokenTurns,
  isNewerScroll,
  liveAssentKey,
  liveAmendmentCode,
  liveAmendmentCounts,
  liveAmendmentNote,
  liveAmendmentRows,
  liveAmendmentState,
  liveAmendmentStats,
  liveBlocEntries,
  liveBlocOutcome,
  livePositionLine,
  liveReplacedBy,
  liveSpeakers,
  liveTallyCast,
  liveTallyRows,
  liveTransactedCodes,
  liveVoteAmendments,
  liveVoteCounts,
  liveVoteGroupSubject,
  liveVoteQuestion,
  liveVoteSubject,
  liveVoteSubjectText,
  liveVoteOutcome,
  liveVoteOutcomeText,
  liveVoteAnnouncement,
} from "./-model";

const turn = (
  id: string,
  over: Partial<SpeakingTurnDto> = {},
): SpeakingTurnDto => ({
  id,
  member: {
    id: `m-${id}`,
    acronym: id.toUpperCase(),
    name: id,
    kind: "asociado",
  },
  speaker: null,
  agendaItemId: "i1",
  amendmentId: null,
  noted: false,
  status: "waiting",
  position: 0,
  startedAt: null,
  endedAt: null,
  limitSeconds: null,
  priority: false,
  createdAt: "2026-11-14T10:00:00Z",
  updatedAt: "2026-11-14T10:00:00Z",
  ...over,
});

const speakers = (turns: SpeakingTurnDto[], visible = true): SpeakersDto => ({
  visible,
  turns,
});

const amendment = (
  id: string,
  over: Partial<AmendmentDto> = {},
): AmendmentDto =>
  amendmentDto(id, [], {
    documentId: "d1",
    number: 1,
    code: id.toUpperCase(),
    submittedAt: "2026-11-01T00:00:00Z",
    validatedAt: "2026-11-02T00:00:00Z",
    publishedAt: "2026-11-02T00:00:00Z",
    updatedAt: "2026-11-02T00:00:00Z",
    ...over,
  });

const vote = (over: Partial<VoteDto> = {}): VoteDto =>
  voteDto({
    id: "v1",
    subjectType: "amendment",
    subjectId: "a",
    against: 5,
    abstentions: 2,
    recordedAt: "2026-11-14T10:30:00Z",
    updatedAt: "2026-11-14T10:30:00Z",
    ...over,
  });

describe("isNewerScroll", () => {
  const at = (time: string, documentId = "d1") => ({
    documentId,
    at: `2026-11-20T10:00:${time}Z`,
  });

  it("takes a read when the page has no position", () => {
    expect(isNewerScroll(null, at("05"))).toBe(true);
    expect(isNewerScroll(undefined, at("05"))).toBe(true);
  });

  it("drops a read that a newer position overtook", () => {
    expect(isNewerScroll(at("10"), at("05"))).toBe(false);
    expect(isNewerScroll(at("10"), at("10"))).toBe(false);
    expect(isNewerScroll(at("05"), at("10"))).toBe(true);
  });

  it("judges by time whatever the document", () => {
    // A late read of the previous document never replaces the new one's.
    expect(isNewerScroll(at("10", "d2"), at("05", "d1"))).toBe(false);
    expect(isNewerScroll(at("05", "d1"), at("10", "d2"))).toBe(true);
  });
});

describe("live speakers", () => {
  it("stays hidden unless the Mesa shows the turns", () => {
    const dto = speakers([turn("a", { status: "speaking" })]);
    expect(liveSpeakers(dto, false)).toBe(null);
    expect(liveSpeakers(speakers(dto.turns, false), true)).toBe(null);
    expect(liveSpeakers(null, true)).toBe(null);
    expect(liveSpeakers(dto, true)?.current?.id).toBe("a");
  });

  it("keeps the one speaking and the queue in order", () => {
    const dto = speakers([
      turn("done", { status: "done", position: 0 }),
      turn("third", { position: 3 }),
      turn("first", { position: 1 }),
      turn("gone", { status: "cancelled", position: 0 }),
      turn("now", { status: "speaking", startedAt: "2026-11-14T10:05:00Z" }),
      turn("second", { position: 2 }),
      turn("fourth", { position: 4 }),
    ]);
    const view = liveSpeakers(dto, true, 2);
    expect(view?.current?.id).toBe("now");
    expect(view?.next.map((item) => item.id)).toEqual(["first", "second"]);
    expect(view?.more).toBe(2);
  });

  it("shows an empty floor", () => {
    expect(liveSpeakers(speakers([]), true)).toEqual({
      current: null,
      next: [],
      more: 0,
    });
  });

  it("refreshes on speaking-turn changes, not on the live state", () => {
    const event = (over: Partial<LiveEventDto>): LiveEventDto => ({
      type: "amendment_submitted",
      entityType: "amendment",
      entityId: "x",
      ...over,
    });
    expect(affectsSpeakers([event({})])).toBe(false);
    expect(affectsSpeakers([event({ type: "poll" })])).toBe(true);
    // The Mesa's most frequent event: whether the turns show changes with
    // speakers_visibility_changed in the same batch.
    expect(
      affectsSpeakers([event({ type: "live_changed", entityType: "live" })]),
    ).toBe(false);
    expect(
      affectsSpeakers([
        event({ type: "live_changed", entityType: "live" }),
        event({ type: "speakers_visibility_changed", entityType: "speakers" }),
      ]),
    ).toBe(true);
    expect(
      affectsSpeakers([
        event({ type: "speaking_turn_added", entityType: "speakers" }),
      ]),
    ).toBe(true);
    expect(
      affectsSpeakers([
        event({ type: "speakers_visibility_changed", entityType: "speakers" }),
      ]),
    ).toBe(true);
  });

  it("reads the turns that spoke again only when they may change", () => {
    const event = (type: LiveType, entityType = "speakers"): LiveEventDto => ({
      type,
      entityType,
      entityId: "x",
    });
    for (const type of [
      "speaking_turn_started",
      "speaking_turn_finished",
      "speaking_turn_cancelled",
      "speaking_turn_restored",
      "speaking_turn_updated",
      "speaking_turn_noted",
      "speaking_turn_unnoted",
    ] as const) {
      expect(affectsSpokenTurns([event(type)]), type).toBe(true);
    }
    expect(affectsSpokenTurns([event("poll", "assembly")])).toBe(true);
    expect(
      affectsSpokenTurns([
        event("speaking_turn_added"),
        event("speaking_turn_moved"),
        event("speakers_visibility_changed"),
        event("live_changed", "live"),
        event("amendment_approved", "amendment"),
      ]),
    ).toBe(false);
  });

  it("leaves the agenda alone when only the turns or the live state change", () => {
    const event = (over: Partial<LiveEventDto>): LiveEventDto => ({
      type: "speaking_turn_started",
      entityType: "speakers",
      entityId: "x",
      ...over,
    });
    expect(affectsAgenda([event({})])).toBe(false);
    expect(
      affectsAgenda([
        event({ type: "speakers_visibility_changed" }),
        event({ type: "live_changed", entityType: "live" }),
        event({ type: "amendment_approved", entityType: "amendment" }),
      ]),
    ).toBe(false);
    expect(affectsAgenda([event({ type: "poll" })])).toBe(true);
    for (const entityType of ["assembly", "agenda_item", "document"]) {
      expect(
        affectsAgenda([
          event({ type: "changed" as string as LiveType, entityType }),
        ]),
      ).toBe(true);
    }
  });

  it("leaves the agenda alone when a document changes no title", () => {
    const document = (type: LiveType): LiveEventDto => ({
      type,
      entityType: "document",
      entityId: "acta",
      documentId: "acta",
    });
    // The acta written again after each item vote, its corrections and
    // signing, corrections of form and conciliations, the answers.
    for (const type of [
      "agreements_record_updated",
      "agreements_record_corrected",
      "agreements_record_regenerated",
      "agreements_record_signed",
      "document_form_corrected",
      "document_form_correction_rejected",
      "passage_conciliated",
      "document_positions_debate_started",
      "passage_worded",
    ] as const) {
      expect(affectsAgenda([document(type)]), type).toBe(false);
    }
    for (const type of [
      "document_updated",
      "document_published",
      "document_status_changed",
      "document_content_updated",
    ] as const) {
      expect(affectsAgenda([document(type)]), type).toBe(true);
    }
  });
});

describe("live amendments", () => {
  it("says where each amendment stands", () => {
    expect(liveAmendmentState(amendment("a"), "a")).toBe("debating");
    expect(liveAmendmentState(amendment("a"), "b")).toBe("pending");
    expect(liveAmendmentState(amendment("a"), null)).toBe("pending");
    expect(
      liveAmendmentState(
        amendment("a", { late: true, admission: "pending" }),
        null,
      ),
    ).toBe("late");
    // Once admitted, a late amendment is debated like any other.
    expect(
      liveAmendmentState(
        amendment("a", { late: true, admission: "admitted" }),
        "a",
      ),
    ).toBe("debating");
    for (const status of [
      "approved",
      "rejected",
      "transacted",
      "withdrawn",
      "lapsed",
      "inadmissible",
    ] as const) {
      // Decided: the outcome wins even while the projection still shows it.
      expect(liveAmendmentState(amendment("a", { status }), "a")).toBe(status);
    }
    // Accepted by the main presenter of a document that incorporates
    // accepted amendments: in the text without a vote.
    expect(
      liveAmendmentState(
        amendment("a", { status: "approved", approvalMethod: "proponent" }),
        "a",
      ),
    ).toBe("incorporated");
    expect(
      liveAmendmentState(
        amendment("a", { status: "approved", approvalMethod: "vote" }),
        null,
      ),
    ).toBe("approved");
  });

  it("groups the rows by answer once the answers are public", () => {
    const answer = (position: "accept" | "reject" | "transact") => ({
      position,
      recordedBy: "presenter" as const,
      comment: null,
      updatedAt: "",
    });
    const list = [
      amendment("open", { positionKey: 1 }),
      amendment("no", { positionKey: 2, position: answer("reject") }),
      amendment("yes", { positionKey: 3, position: answer("accept") }),
      amendment("deal", { positionKey: 4, position: answer("transact") }),
    ];
    const ids = (byAnswer?: boolean) =>
      liveAmendmentRows(list, null, { byAnswer }).map(
        (row) => row.amendment.id,
      );
    expect(ids()).toEqual(["open", "no", "yes", "deal"]);
    expect(ids(false)).toEqual(["open", "no", "yes", "deal"]);
    expect(ids(true)).toEqual(["yes", "deal", "no", "open"]);
  });

  it("counts incorporated amendments as part of the text", () => {
    const rows = liveAmendmentRows(
      [
        amendment("voted", { status: "approved", approvalMethod: "vote" }),
        amendment("in", { status: "approved", approvalMethod: "proponent" }),
        amendment("open"),
      ],
      null,
    );
    expect(liveAmendmentStats(rows)).toEqual({
      approved: 2,
      undecided: 1,
      total: 3,
    });
    expect(liveAmendmentCounts(rows)).toEqual([
      { state: "pending", count: 1 },
      { state: "approved", count: 1 },
      { state: "incorporated", count: 1 },
    ]);
  });

  describe("transactionals", () => {
    const member = (id: string) => ({
      id,
      acronym: id.toUpperCase(),
      name: id,
      kind: "asociado" as const,
    });
    const party = (
      id: string,
      decision: "pending" | "accepted" | "rejected",
    ) => ({
      member: member(id),
      role: "author" as const,
      decision,
      decidedAt: null,
      recordedBy: "party" as const,
    });
    // CEUM 1 and UPV 1 replaced by T1 (accepted by both, still debated);
    // T2 over UPV 1 was turned down by UPV.
    const ceum = amendment("c1", {
      code: "CEUM 1",
      positionKey: 1,
      status: "transacted",
      transactionalIds: ["t1"],
    });
    const upv = amendment("u1", {
      code: "UPV 1",
      positionKey: 2,
      status: "transacted",
      transactionalIds: ["t2", "t1"],
    });
    const t1 = amendment("t1", {
      code: "T1",
      kind: "transactional",
      positionKey: 1,
      sourceIds: ["c1", "u1"],
      acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
    });
    const t2 = amendment("t2", {
      code: "T2",
      kind: "transactional",
      positionKey: 2,
      status: "rejected",
      sourceIds: ["u1"],
      acceptances: [party("upv", "rejected")],
    });
    const rows = liveAmendmentRows([ceum, upv, t1, t2], "t1");
    const row = (id: string) => rows.find((x) => x.amendment.id === id)!;

    it("names the transactional that replaced an amendment", () => {
      expect(liveReplacedBy(row("u1"), rows)?.amendment.id).toBe("t1");
      expect(liveAmendmentNote(row("u1"), rows)).toEqual({
        key: "liveView.state.transacted.by",
        params: { code: "T1" },
      });
      // Not listed (private): the general sentence.
      const alone = liveAmendmentRows([ceum], null);
      expect(liveAmendmentNote(alone[0]!, alone)).toEqual({
        key: "liveView.state.transacted.sentence",
      });
    });

    it("says what a transactional replaced or why it closed", () => {
      expect(liveAmendmentNote(row("t1"), rows)).toEqual({
        key: "liveView.amendments.replaces",
        params: { codes: "CEUM 1, UPV 1" },
      });
      expect(liveAmendmentNote(row("t2"), rows)).toEqual({
        key: "liveView.amendments.turnedDown",
        params: { members: "UPV" },
      });
      // Drafted in the room, not accepted by every main author yet.
      const live = amendment("t3", {
        code: "T3",
        kind: "transactional",
        sourceIds: ["o1"],
        acceptances: [party("ceum", "pending")],
      });
      const open = amendment("o1", {
        code: "CEUM 2",
        transactionalIds: ["t3"],
      });
      const pending = liveAmendmentRows([open, live], null);
      expect(
        liveAmendmentNote(
          pending.find((x) => x.amendment.id === "t3")!,
          pending,
        ),
      ).toEqual({
        key: "liveView.amendments.awaitingAuthors",
        params: { codes: "CEUM 2" },
      });
      expect(
        liveAmendmentNote(
          pending.find((x) => x.amendment.id === "o1")!,
          pending,
        ),
      ).toBe(null);
    });

    it("shows a transactional a main author turned down as such", () => {
      // The server closes it as withdrawn, but nobody withdrew it.
      const closed = { ...t2, status: "withdrawn" as const };
      expect(liveAmendmentState(closed, null)).toBe("turned_down");
      expect(liveAmendmentState(t2, "t2")).toBe("turned_down");
      // Withdrawn by whoever proposed it: still "withdrawn".
      expect(
        liveAmendmentState(
          { ...t2, acceptances: [], status: "withdrawn" },
          null,
        ),
      ).toBe("withdrawn");
      const list = liveAmendmentRows([ceum, upv, t1, closed], null);
      expect(liveAmendmentCounts(list)).toEqual([
        { state: "pending", count: 1 },
        { state: "transacted", count: 2 },
        { state: "turned_down", count: 1 },
      ]);
      // Neither in the text nor still to decide.
      expect(liveAmendmentStats(list)).toEqual({
        approved: 0,
        undecided: 1,
        total: 4,
      });
      expect(
        liveAmendmentNote(
          list.find((x) => x.amendment.id === "t2")!,
          list,
        ),
      ).toEqual({
        key: "liveView.amendments.turnedDown",
        params: { members: "UPV" },
      });
    });

    it("says when another transactional got ahead of one", () => {
      // T4 over UPV 1, drafted in the room after T1 already replaced it:
      // it can never go ahead.
      const t4 = amendment("t4", {
        code: "T4",
        kind: "transactional",
        positionKey: 2,
        sourceIds: ["u1"],
        acceptances: [party("upv", "pending")],
      });
      const list = liveAmendmentRows(
        [ceum, { ...upv, transactionalIds: ["t4", "t1"] }, t1, t4],
        null,
      );
      const find = (id: string) => list.find((x) => x.amendment.id === id)!;
      expect(liveAmendmentNote(find("t4"), list)).toEqual({
        key: "liveView.amendments.superseded",
        params: { codes: "UPV 1" },
      });
      // T1 replaced UPV 1, not the stuck T4 listed first.
      expect(liveReplacedBy(find("u1"), list)?.amendment.id).toBe("t1");
      // Nor does T4 claim what T1 replaced.
      expect(liveAmendmentNote(find("t1"), list)?.key).toBe(
        "liveView.amendments.replaces",
      );
    });

    it("explains late and incorporated amendments", () => {
      const list = liveAmendmentRows(
        [
          amendment("l", { late: true, admission: "pending", positionKey: 1 }),
          amendment("i", {
            status: "approved",
            approvalMethod: "proponent",
            positionKey: 2,
          }),
        ],
        null,
      );
      expect(list.map((x) => liveAmendmentNote(x, list)?.key)).toEqual([
        "liveView.state.late.sentence",
        "liveView.state.incorporated.sentence",
      ]);
    });
  });

  it("lists only what the room can read, in text order", () => {
    const rows = liveAmendmentRows(
      [
        amendment("later", { positionKey: 20, number: 3 }),
        amendment("private", {
          positionKey: 5,
          publishedAt: null,
          reviewState: "validated",
        }),
        amendment("draft", { status: "draft", positionKey: 1 }),
        amendment("first", { positionKey: 10, number: 1 }),
        amendment("won", { positionKey: 15, status: "approved", number: 2 }),
      ],
      "first",
    );
    expect(
      rows.map((row) => [row.amendment.id, row.state, row.current]),
    ).toEqual([
      ["first", "debating", true],
      ["won", "approved", false],
      ["later", "pending", false],
    ]);
    expect(liveAmendmentCounts(rows)).toEqual([
      { state: "debating", count: 1 },
      { state: "pending", count: 1 },
      { state: "approved", count: 1 },
    ]);
  });

  it("counts for the projection only what the room can read", () => {
    const rows = liveAmendmentRows(
      [
        amendment("open"),
        amendment("late", { late: true, admission: "pending" }),
        amendment("won", { status: "approved" }),
        amendment("lost", { status: "rejected" }),
        // Private ones a Mesa or Secretaría account also receives.
        amendment("presenter", {
          publishedAt: null,
          reviewState: "pending_authors",
        }),
        amendment("validated", { publishedAt: null, reviewState: "validated" }),
        amendment("draft", { status: "draft", publishedAt: null }),
      ],
      null,
    );
    expect(liveAmendmentStats(rows)).toEqual({
      approved: 1,
      undecided: 2,
      total: 4,
    });
    expect(liveAmendmentStats([])).toEqual({
      approved: 0,
      undecided: 0,
      total: 0,
    });
  });

  it("labels an amendment by code or number", () => {
    expect(liveAmendmentCode(amendment("a", { code: "CEUM 4" }))).toBe(
      "CEUM 4",
    );
    expect(liveAmendmentCode(amendment("a", { code: null, number: 12 }))).toBe(
      "#12",
    );
    expect(
      liveAmendmentCode(amendment("a", { code: null, number: null })),
    ).toBe("");
    expect(liveAmendmentCode(null)).toBe("");
  });
});

describe("live position line", () => {
  const presenter = { acronym: "CEUM", name: "Consejo de Estudiantes" };
  const answered = (
    position: PositionDto["position"],
    recordedBy: PositionDto["recordedBy"] = "presenter",
  ) =>
    amendment("a", {
      position: {
        position,
        comment: "Por qué",
        recordedBy,
        updatedAt: "2026-11-14T10:00:00Z",
      },
    });

  it("names the main presenter and its answer", () => {
    // By its name, never its acronym.
    expect(livePositionLine(answered("accept"), presenter)).toEqual({
      key: "amendment.position.answers.accept",
      params: { member: "Consejo de Estudiantes" },
    });
    expect(livePositionLine(answered("reject"), presenter)?.key).toBe(
      "amendment.position.answers.reject",
    );
    expect(livePositionLine(answered("transact"), presenter)?.key).toBe(
      "amendment.position.answers.transact",
    );
  });

  it("says when the Mesa recorded the answer on its behalf", () => {
    expect(livePositionLine(answered("reject", "mesa"), presenter)).toEqual({
      key: "amendment.position.answersByMesa.reject",
      params: { member: "Consejo de Estudiantes" },
    });
    // The Secretaría, when it was the one who answered.
    const bySecretaria = answered("reject", "mesa");
    bySecretaria.position!.recorder = "secretaria";
    expect(livePositionLine(bySecretaria, presenter)?.key).toBe(
      "amendment.position.answersBySecretaria.reject",
    );
  });

  it("says a formal amendment was accepted by itself", () => {
    expect(livePositionLine(answered("accept", "auto"), presenter)).toEqual({
      key: "amendment.position.answerAuto",
      params: {},
    });
    expect(livePositionLine(answered("pending", "auto"), presenter)).toBeNull();
  });

  it("says nothing without an answer, a position or a main presenter", () => {
    expect(livePositionLine(answered("pending"), presenter)).toBeNull();
    expect(livePositionLine(answered("pending", "mesa"), presenter)).toBeNull();
    expect(livePositionLine(amendment("a"), presenter)).toBeNull();
    expect(livePositionLine(answered("accept"), null)).toBeNull();
    expect(livePositionLine(answered("accept"), undefined)).toBeNull();
  });
});

describe("live votes", () => {
  const agenda = [
    { item: { id: "i3", title: "Ratificación de cargos" }, number: "3" },
    { item: { id: "i9", title: "Elección" }, number: null },
  ];
  const context = {
    amendments: [amendment("a", { code: "T1" })],
    document: { id: "d1", title: "Resolución", reference: "RES 012/2026" },
    agenda,
  };
  const t = (key: string, params?: Record<string, unknown>) =>
    params ? `${key}(${JSON.stringify(params)})` : key;

  it("names what was voted", () => {
    expect(liveVoteSubject(vote(), context)).toEqual({
      kind: "amendment",
      code: "T1",
    });
    expect(liveVoteSubject(vote({ subjectId: "hidden" }), context)).toEqual({
      kind: "amendmentUnknown",
    });
    expect(
      liveVoteSubject(
        vote({ subjectType: "document", subjectId: "d1" }),
        context,
      ),
    ).toEqual({ kind: "document", title: "RES 012/2026" });
    expect(
      liveVoteSubject(
        vote({ subjectType: "document", subjectId: "d2" }),
        context,
      ),
    ).toEqual({ kind: "documentUnknown" });
    expect(liveVoteSubject(vote({ subjectType: "decision" }), context)).toEqual(
      { kind: "decision" },
    );
    expect(liveVoteSubject(vote({ subjectType: "other" }), context)).toEqual({
      kind: "other",
    });
  });

  it("names an agenda item from the viewer's own agenda", () => {
    const itemVote = (subjectId: string) =>
      vote({ subjectType: "agenda_item", subjectId });
    expect(liveVoteSubject(itemVote("i3"), context)).toEqual({
      kind: "agendaItem",
      number: "3",
      title: "Ratificación de cargos",
    });
    expect(liveVoteSubject(itemVote("i9"), context)).toEqual({
      kind: "agendaItem",
      number: null,
      title: "Elección",
    });
    // An item the viewer does not receive, or no agenda at all.
    expect(liveVoteSubject(itemVote("gone"), context)).toEqual({
      kind: "agendaItemUnknown",
    });
    expect(
      liveVoteSubject(itemVote("i3"), { amendments: [], document: null }),
    ).toEqual({ kind: "agendaItemUnknown" });
  });

  it("words an agenda item's vote with its number", () => {
    const text = (key: string, params?: Record<string, unknown>) =>
      key === "agenda.unlisted.inText"
        ? "(sin publicar)"
        : `${key}:${String(params?.title ?? "")}`;
    expect(
      liveVoteSubjectText(
        { kind: "agendaItem", number: "3", title: "Ratificación" },
        text,
      ),
    ).toBe("projection.vote.agendaItem:3. Ratificación");
    expect(
      liveVoteSubjectText(
        { kind: "agendaItem", number: null, title: "Elección" },
        text,
      ),
    ).toBe("projection.vote.agendaItem:Elección (sin publicar)");
    expect(liveVoteSubjectText({ kind: "agendaItemUnknown" }, t)).toBe(
      "projection.vote.agendaItemUnknown",
    );
  });

  it("shows what was voted unless it repeats the item's title", () => {
    const subject = {
      kind: "agendaItem",
      number: "3",
      title: "Ratificación de cargos",
    } as const;
    const mark = "(sin publicar)";
    expect(liveVoteQuestion(vote(), subject, mark)).toBeNull();
    expect(liveVoteQuestion(vote({ question: "  " }), subject, mark)).toBe(
      null,
    );
    expect(
      liveVoteQuestion(
        vote({ question: "3.  Ratificación de cargos " }),
        subject,
        mark,
      ),
    ).toBeNull();
    expect(
      liveVoteQuestion(
        vote({ question: "ratificación de cargos" }),
        subject,
        mark,
      ),
    ).toBeNull();
    expect(
      liveVoteQuestion(
        vote({ question: "Elección (sin publicar)" }),
        { kind: "agendaItem", number: null, title: "Elección" },
        mark,
      ),
    ).toBeNull();
    expect(
      liveVoteQuestion(
        vote({ question: "Ratificar a María como tesorera" }),
        subject,
        mark,
      ),
    ).toBe("Ratificar a María como tesorera");
    // Without a known item, the question is all the room has.
    expect(
      liveVoteQuestion(
        vote({ question: "3. Ratificación de cargos" }),
        { kind: "agendaItemUnknown" },
        mark,
      ),
    ).toBe("3. Ratificación de cargos");
  });

  it("words an assent vote by its unanimity", () => {
    expect(liveAssentKey(vote({ method: "assent" }))).toBe(
      "session.enums.approvalMethod.assent",
    );
    expect(liveAssentKey(vote({ method: "assent", unanimous: true }))).toBe(
      "projection.vote.unanimous",
    );
    expect(liveAssentKey(vote())).toBeNull();
    expect(liveAssentKey(vote({ unanimous: true }))).toBeNull();
  });

  it("reads the live state again when the vote on screen changes", () => {
    const event = (over: Partial<LiveEventDto>): LiveEventDto => ({
      entityType: "vote",
      entityId: "v1",
      type: "vote_unanimity_changed",
      ...over,
    });
    expect(affectsLiveVote([event({})], "v1")).toBe(true);
    expect(affectsLiveVote([event({ entityId: "v2" })], "v1")).toBe(false);
    expect(affectsLiveVote([event({ entityType: "amendment" })], "v1")).toBe(
      false,
    );
    expect(affectsLiveVote([event({})], null)).toBe(false);
  });

  it("words the heading through the translator", () => {
    expect(liveVoteSubjectText({ kind: "amendment", code: "T1" }, t)).toBe(
      'projection.vote.amendment({"code":"T1"})',
    );
    expect(liveVoteSubjectText({ kind: "documentUnknown" }, t)).toBe(
      'projection.vote.document({"title":"projection.vote.documentUnknown"})',
    );
    expect(liveVoteSubjectText({ kind: "other" }, t)).toBe(
      "projection.vote.other",
    );
  });

  it("shows blank and invalid votes only when there were any", () => {
    expect(liveVoteCounts(vote()).map((count) => count.key)).toEqual([
      "inFavor",
      "against",
      "abstentions",
    ]);
    expect(
      liveVoteCounts(vote({ blank: 1, invalid: 2 })).map((count) => [
        count.key,
        count.value,
      ]),
    ).toEqual([
      ["inFavor", 20],
      ["against", 5],
      ["abstentions", 2],
      ["blank", 1],
      ["invalid", 2],
    ]);
  });
});

describe("the amendments a bloc or alternatives vote decided", () => {
  const list = [
    amendment("a1", { code: "UM1" }),
    amendment("a3", { code: "UM3" }),
    amendment("a7", { code: null, number: 7 }),
  ];
  const t = (key: string, params?: Record<string, unknown>) =>
    params ? `${key}(${JSON.stringify(params)})` : key;

  it("names a bloc's amendments in the vote's order, leaving out unknown ones", () => {
    const groups = liveVoteAmendments(
      vote({ blocAmendmentIds: ["a3", "hidden", "a1", "a7"] }),
      list,
    );
    expect(groups).toEqual({
      bloc: [
        { id: "a3", code: "UM3" },
        { id: "a1", code: "UM1" },
        { id: "a7", code: "#7" },
      ],
      options: null,
    });
    expect(liveVoteGroupSubject(groups, t)).toBe(
      'projection.vote.bloc({"codes":"UM3, UM1, #7"})',
    );
  });

  it("says only «en bloque» when the viewer reads none of them", () => {
    const groups = liveVoteAmendments(
      vote({ blocAmendmentIds: ["hidden"] }),
      list,
    );
    expect(groups.bloc).toEqual([]);
    expect(liveVoteGroupSubject(groups, t)).toBe("amendment.vote.bloc");
  });

  it("names each alternative's amendments", () => {
    const groups = liveVoteAmendments(
      vote({
        options: [
          { amendmentIds: ["a1", "a3"], count: 12 },
          { amendmentIds: ["a7", "hidden"], count: 8 },
        ],
      }),
      list,
    );
    expect(groups).toEqual({
      bloc: null,
      options: [
        [
          { id: "a1", code: "UM1" },
          { id: "a3", code: "UM3" },
        ],
        [{ id: "a7", code: "#7" }],
      ],
    });
    expect(liveVoteGroupSubject(groups, t)).toBe(
      "amendment.vote.alternatives.title",
    );
  });

  it("leaves any other vote to its own subject", () => {
    const groups = liveVoteAmendments(vote({ options: [] }), list);
    expect(groups).toEqual({ bloc: null, options: null });
    expect(liveVoteGroupSubject(groups, t)).toBeNull();
  });
});

describe("what a transactional combines", () => {
  const list = [
    amendment("e5", { code: "E5", positionKey: 2 }),
    amendment("e3", { code: "E3", positionKey: 1 }),
    amendment("e7", { code: "E7", positionKey: 3, publishedAt: null }),
  ];

  it("lists the codes of its sources in text order, whatever order they come in", () => {
    expect(
      liveTransactedCodes(
        amendment("t1", { kind: "transactional", sourceIds: ["e5", "e3"] }),
        list,
      ),
    ).toEqual(["E3", "E5"]);
    expect(
      liveTransactedCodes(
        amendment("t1", { kind: "transactional", sourceIds: ["e12", "e3"] }),
        [
          amendment("e12", { code: "E12", positionKey: 1, number: 12 }),
          amendment("e3", { code: "E3", positionKey: 1, number: 3 }),
        ],
      ),
    ).toEqual(["E3", "E12"]);
  });

  it("leaves out sources the room cannot read", () => {
    expect(
      liveTransactedCodes(
        amendment("t1", {
          kind: "transactional",
          sourceIds: ["e3", "e7", "gone"],
        }),
        list,
      ),
    ).toEqual(["E3"]);
  });

  it("says nothing for any other amendment", () => {
    expect(
      liveTransactedCodes(amendment("e9", { sourceIds: ["e3"] }), list),
    ).toEqual([]);
  });
});

describe("a bloc on screen (2026-11-19)", () => {
  const ugr = {
    id: "m1",
    acronym: "UGR",
    name: "Universidad",
    kind: "asociado" as const,
  };
  const list = [
    amendment("e5", { code: "E5", positionKey: 2, authors: [ugr] }),
    amendment("e3", { code: "E3", positionKey: 1, status: "approved" }),
    amendment("e7", { code: "E7", positionKey: 3, publishedAt: null }),
    amendment("e9", { code: "E9", positionKey: 4, status: "withdrawn" }),
    amendment("e1", { code: "E1", positionKey: 0 }),
  ];

  it("lists its amendments in text order, with author and state", () => {
    expect(liveBlocEntries(["e5", "e3", "e9"], list)).toEqual([
      {
        id: "e3",
        code: "E3",
        author: null,
        outcome: "approved",
        approved: true,
        settled: false,
        transacts: [],
      },
      {
        id: "e5",
        code: "E5",
        author: ugr,
        outcome: null,
        approved: false,
        settled: false,
        transacts: [],
      },
      {
        id: "e9",
        code: "E9",
        author: null,
        outcome: null,
        approved: false,
        settled: true,
        transacts: [],
      },
    ]);
  });

  it("says which amendments a transactional of the bloc transacts", () => {
    const withTransactional = [
      ...list,
      amendment("t1", {
        code: "T1",
        positionKey: 5,
        kind: "transactional",
        sourceIds: ["e5", "e1", "e7"],
      }),
    ];
    expect(
      liveBlocEntries(["t1"], withTransactional).map(
        (entry) => entry.transacts,
      ),
    ).toEqual([["E1", "E5"]]);
  });

  it("leaves out what the room cannot read, and is empty without a bloc", () => {
    expect(liveBlocEntries(["e7", "gone"], list)).toEqual([]);
    expect(liveBlocEntries([], list)).toEqual([]);
    expect(liveBlocEntries(undefined, list)).toEqual([]);
  });
});

describe("a proposal on admission on screen (2026-11-21)", () => {
  const late = (id: string, over: Partial<AmendmentDto> = {}) =>
    amendment(id, {
      code: id.toUpperCase(),
      late: true,
      admission: "pending",
      ...over,
    });
  const list = [
    late("uclm2", { positionKey: 2 }),
    late("uclm1", { positionKey: 1, admission: "admitted" }),
    late("uclm3", {
      positionKey: 3,
      admission: "inadmissible",
      status: "inadmissible",
    }),
    late("uclm4", { positionKey: 4, publishedAt: null }),
    // Admitted and approved since: still «Admitida» on the proposal.
    late("uclm5", {
      positionKey: 5,
      admission: "admitted",
      status: "approved",
    }),
  ];

  it("shows each one admitted, not admitted or still pending", () => {
    const entries = liveBlocEntries(
      ["uclm1", "uclm2", "uclm3", "uclm4", "uclm5"],
      list,
      "admit",
    );
    expect(
      entries.map((entry) => [entry.code, entry.outcome, entry.settled]),
    ).toEqual([
      ["UCLM1", "admitted", false],
      ["UCLM2", null, false],
      ["UCLM3", "notAdmitted", true],
      ["UCLM5", "admitted", false],
    ]);
    // A proposal not to admit reads the same outcomes.
    expect(
      liveBlocEntries(["uclm1", "uclm3"], list, "inadmit").map(
        (entry) => entry.outcome,
      ),
    ).toEqual(["admitted", "notAdmitted"]);
  });

  it("never reads an admission as an approval, nor the reverse", () => {
    expect(
      liveBlocOutcome({ status: "submitted", admission: "admitted" }),
    ).toBe(null);
    expect(
      liveBlocOutcome({ status: "approved", admission: "admitted" }, "admit"),
    ).toBe("admitted");
    expect(
      liveBlocOutcome({ status: "withdrawn", admission: "pending" }, "admit"),
    ).toBeNull();
  });
});

describe("a decision vote names what it decided (2026-11-21)", () => {
  const list = [
    amendment("u2", { code: "UCLM2", positionKey: 2, late: true }),
    amendment("u1", { code: "UCLM1", positionKey: 1, late: true }),
    amendment("u3", { code: "UCLM3", positionKey: 3, publishedAt: null }),
  ];
  const decisionVote = (result: "approved" | "rejected") =>
    vote({ subjectType: "decision", subjectId: "dec", result });
  const context = (
    kind: "admit_late" | "inadmission" | "other",
    ids: string[],
  ) => ({
    amendments: list,
    document: null,
    decision: { kind, subjectIds: ids },
  });

  it("says what came of admitting them, both ways", () => {
    expect(
      liveVoteSubject(
        decisionVote("approved"),
        context("admit_late", ["u2", "u1"]),
      ),
    ).toEqual({
      kind: "admission",
      admitted: true,
      codes: ["UCLM1", "UCLM2"],
      hidden: 0,
    });
    // A failed vote to admit leaves them not admitted.
    expect(
      liveVoteSubject(decisionVote("rejected"), context("admit_late", ["u1"])),
    ).toMatchObject({ kind: "admission", admitted: false });
    // Declaring them inadmissible: the other way round.
    expect(
      liveVoteSubject(decisionVote("approved"), context("inadmission", ["u1"])),
    ).toMatchObject({ kind: "admission", admitted: false });
    expect(
      liveVoteSubject(decisionVote("rejected"), context("inadmission", ["u1"])),
    ).toMatchObject({ kind: "admission", admitted: true });
  });

  it("counts what the viewer cannot read, and keeps other decisions generic", () => {
    expect(
      liveVoteSubject(
        decisionVote("rejected"),
        context("admit_late", ["u1", "u3"]),
      ),
    ).toEqual({
      kind: "admission",
      admitted: false,
      codes: ["UCLM1"],
      hidden: 1,
    });
    expect(
      liveVoteSubject(decisionVote("approved"), context("other", ["u1"])),
    ).toEqual({ kind: "decision" });
    expect(
      liveVoteSubject(decisionVote("approved"), {
        amendments: list,
        document: null,
      }),
    ).toEqual({ kind: "decision" });
    // A count in progress has no result yet.
    expect(
      liveVoteSubject(
        { subjectType: "decision", subjectId: null },
        context("admit_late", ["u1"]),
      ),
    ).toEqual({ kind: "decision" });
  });

  it("titles the result by what it made of them, not by the vote (SES-7)", () => {
    // A failed vote to declare one inadmissible admits it: never «Rechazada».
    const kept = liveVoteOutcome(
      "rejected",
      liveVoteSubject(decisionVote("rejected"), context("inadmission", ["u1"])),
    );
    expect(kept).toEqual({
      positive: true,
      key: "projection.vote.admission.outcomeAdmitted",
      count: 1,
    });
    // Admitting two that the vote turned down, one of them hidden.
    expect(
      liveVoteOutcome(
        "rejected",
        liveVoteSubject(
          decisionVote("rejected"),
          context("admit_late", ["u1", "u3"]),
        ),
      ),
    ).toEqual({
      positive: false,
      key: "projection.vote.admission.outcomeNotAdmitted",
      count: 2,
    });
    // Any other vote keeps «Aprobada» or «Rechazada».
    expect(liveVoteOutcome("approved", { kind: "decision" })).toEqual({
      positive: true,
      key: "projection.vote.approved",
      count: 1,
    });
    expect(liveVoteOutcome("rejected", null)).toMatchObject({
      positive: false,
      key: "projection.vote.rejected",
    });
    const t = (key: string, _params?: unknown, plural?: number) =>
      `${key}[${plural}]`;
    expect(liveVoteOutcomeText(kept, t)).toBe(
      "projection.vote.admission.outcomeAdmitted[1]",
    );
  });

  it("announces a vote on admission by its heading alone", () => {
    const t = (key: string, _params?: unknown, plural?: number) =>
      `${key}[${plural}]`;
    const admission = liveVoteSubject(
      decisionVote("rejected"),
      context("inadmission", ["u1"]),
    );
    // The heading already says «Admitida a debate: …»: never twice.
    expect(
      liveVoteAnnouncement("Admitida a debate: UAM3", "rejected", admission, t),
    ).toBe("Admitida a debate: UAM3");
    expect(liveVoteAnnouncement("", "rejected", admission, t)).toBe(
      "projection.vote.admission.outcomeAdmitted[1]",
    );
    expect(
      liveVoteAnnouncement(
        "Enmienda UAM3",
        "approved",
        { kind: "decision" },
        t,
      ),
    ).toBe("Enmienda UAM3: projection.vote.approved[1]");
  });

  it("words the heading with the codes, or a count", () => {
    const t = (
      key: string,
      params?: Record<string, unknown>,
      plural?: number,
    ) =>
      `${key}${plural === undefined ? "" : `[${plural}]`}${params ? JSON.stringify(params) : ""}`;
    expect(
      liveVoteSubjectText(
        {
          kind: "admission",
          admitted: true,
          codes: ["UCLM1", "UCLM2"],
          hidden: 0,
        },
        t,
      ),
    ).toBe('projection.vote.admission.admitted[2]{"what":"UCLM1, UCLM2"}');
    expect(
      liveVoteSubjectText(
        { kind: "admission", admitted: false, codes: [], hidden: 3 },
        t,
      ),
    ).toBe(
      'projection.vote.admission.notAdmitted[3]{"what":"projection.vote.admission.amendments[3]{\\"count\\":3}"}',
    );
    expect(
      liveVoteSubjectText(
        { kind: "admission", admitted: true, codes: ["UCLM1"], hidden: 2 },
        t,
      ),
    ).toBe(
      'projection.vote.admission.admitted[3]{"what":"projection.vote.admission.more[2]{\\"codes\\":\\"UCLM1\\",\\"count\\":2}"}',
    );
  });
});

describe("a secret vote being counted", () => {
  it("shows the running count with each share of the largest", () => {
    const tally = {
      counts: { inFavor: 6, against: 3, blank: 0, invalid: 1 },
    };
    expect(liveTallyRows(tally)).toEqual([
      { key: "inFavor", option: null, count: 6, share: 1 },
      { key: "against", option: null, count: 3, share: 0.5 },
      { key: "blank", option: null, count: 0, share: 0 },
      { key: "invalid", option: null, count: 1, share: 1 / 6 },
    ]);
    expect(liveTallyCast(tally)).toBe(10);
  });

  it("counts each option of a vote between alternatives", () => {
    const tally = {
      counts: { inFavor: 0, against: 0, blank: 1, invalid: 0 },
      options: [4, 2],
    };
    expect(liveTallyRows(tally)).toEqual([
      { key: "option", option: 0, count: 4, share: 1 },
      { key: "option", option: 1, count: 2, share: 0.5 },
      { key: "blank", option: null, count: 1, share: 0.25 },
      { key: "invalid", option: null, count: 0, share: 0 },
    ]);
    expect(liveTallyCast(tally)).toBe(7);
  });

  it("counts each candidate of an election as the votes come in", () => {
    const election = {
      candidates: ["Ana", ""],
      counts: [6, 3],
      ballots: null,
      posts: 1,
      maxChoices: 1,
      rule: "absolute_runoff" as const,
    };
    const tally = {
      method: "secret" as const,
      counts: { inFavor: 0, against: 0, blank: 2, invalid: 1 },
      election,
    };
    expect(liveTallyRows(tally)).toEqual([
      { key: "candidate", option: 0, name: "Ana", count: 6, share: 1 },
      { key: "candidate", option: 1, name: "", count: 3, share: 0.5 },
      { key: "blank", option: null, count: 2, share: 2 / 6 },
      { key: "invalid", option: null, count: 1, share: 1 / 6 },
    ]);
    // One mark per ballot: the votes, the blank and the invalid ones.
    expect(liveTallyCast(tally)).toBe(12);
    // Several marks per ballot: the ballots that marked someone instead.
    expect(
      liveTallyCast({
        ...tally,
        election: { ...election, maxChoices: 2, ballots: 7 },
      }),
    ).toBe(10);
    // By show of hands: no blank nor invalid ballots on screen.
    expect(
      liveTallyRows({ ...tally, method: "show_of_hands" }).map(
        (row) => row.key,
      ),
    ).toEqual(["candidate", "candidate"]);
  });

  it("shows no count when the result comes at the end", () => {
    expect(liveTallyRows({ counts: null })).toEqual([]);
    expect(liveTallyCast({ counts: null })).toBe(0);
    expect(liveTallyRows(null)).toEqual([]);
  });

  it("names what is voted from what the room reads", () => {
    expect(
      liveVoteSubject(
        { subjectType: "amendment", subjectId: "e3" },
        { amendments: [amendment("e3", { code: "E3" })], document: null },
      ),
    ).toEqual({ kind: "amendment", code: "E3" });
    expect(
      liveVoteSubject(
        { subjectType: "decision", subjectId: null },
        { amendments: [], document: null },
      ),
    ).toEqual({ kind: "decision" });
  });
});

describe("a vote on treating a late document (2026-12-16)", () => {
  const shown = { id: "doc", title: "Ponencia", reference: "P-3" };
  const decisionVote = (result: "approved" | "rejected") =>
    vote({ subjectType: "decision", subjectId: "dec", result });
  const context = (
    kind: "admit_late_document" | "inadmission_document",
    document: typeof shown | null = shown,
  ) => ({
    amendments: [],
    document,
    decision: { kind, subjectIds: ["doc"] },
  });

  it("says what the vote made of it, both ways, naming the document shown", () => {
    expect(
      liveVoteSubject(decisionVote("approved"), context("admit_late_document")),
    ).toEqual({ kind: "lateDocument", treated: true, title: "P-3" });
    // A failed vote to treat it leaves it untreated, and the reverse.
    expect(
      liveVoteSubject(decisionVote("rejected"), context("admit_late_document")),
    ).toMatchObject({ treated: false });
    expect(
      liveVoteSubject(
        decisionVote("approved"),
        context("inadmission_document"),
      ),
    ).toMatchObject({ treated: false });
    expect(
      liveVoteSubject(
        decisionVote("rejected"),
        context("inadmission_document", { ...shown, id: "other" }),
      ),
    ).toEqual({ kind: "lateDocument", treated: true, title: null });
  });

  it("titles the result by what it made of the document, said once", () => {
    const subject = liveVoteSubject(
      decisionVote("rejected"),
      context("inadmission_document"),
    );
    expect(liveVoteOutcome("rejected", subject)).toEqual({
      positive: true,
      key: "projection.vote.lateDocument.outcomeTreated",
      count: 1,
    });
    const t = (key: string, params?: Record<string, unknown>) =>
      `${key}${params ? JSON.stringify(params) : ""}`;
    expect(liveVoteSubjectText(subject!, t)).toBe(
      'projection.vote.lateDocument.treated{"title":"P-3"}',
    );
    expect(
      liveVoteSubjectText(
        { kind: "lateDocument", treated: false, title: null },
        t,
      ),
    ).toBe(
      'projection.vote.lateDocument.notTreated{"title":"projection.vote.lateDocument.unknown"}',
    );
    expect(liveVoteAnnouncement("Se trata: P-3", "rejected", subject, t)).toBe(
      "Se trata: P-3",
    );
  });
});
