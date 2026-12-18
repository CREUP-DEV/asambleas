import { describe, expect, it } from "vitest";
import { amendmentDto } from "~~/shared/testing/dtos";
import type {
  AmendmentDto,
  DocumentSummaryDto,
  SpeakingTurnDto,
  VoteDto,
} from "~~/shared/types/api";
import type { Block } from "~~/shared/types/content";
import { diffPassage } from "~~/shared/utils/content/diff";
import { validateOps } from "~~/shared/utils/content/ops";
import {
  transactionalComposerSeed,
  transactionalSameBlocks,
  transactionalSameIds,
} from "~/composables/amendment/transactional";
import { sortAmendments } from "~/composables/amendment/workspace";
import {
  sessionAdmissionTransactionalEffects,
  sessionSourcesAwaitingAdmission,
  buildSessionQueue,
  isSessionAdmissionEligible,
  isSessionFinalVoteReady,
  isSessionVoteReady,
  sessionAdmissionCandidates,
  sessionAssentPlan,
  sessionBlocToggle,
  sessionCleanVote,
  sessionApprovalImpact,
  sessionConsolidatedPreview,
  sessionPreviewMemo,
  sessionWordingSeed,
  sessionEmptyVote,
  sessionFinalVoteResult,
  sessionLapseOffer,
  sessionInadmissionLapseOffer,
  sessionSameBlocks,
  sessionSameIds,
  sessionTransactionalSeed,
  sessionTransactionalParties,
  sessionVoteOutcome,
  buildSessionAgendaRows,
  isSessionDocumentUnpublished,
  sessionDocumentDebateRefusal,
  isVoteTie,
  sessionRollCallKept,
  sessionRollCallHeadcount,
  sessionRollCallStale,
  sessionAlternativesDecided,
  sessionErrorData,
  sessionQueueOrder,
  sessionQueueCounts,
  sessionValidationIds,
  sessionValidationBreakdown,
  sessionFinalVoteBlockers,
  sessionFinalVoteBlocking,
  sessionFinalVoteBlockingIds,
  isSessionAwaitingAuthors,
  isSessionIncorporated,
  isSessionReopenable,
  isSessionReplacing,
  isSessionSuperseded,
  sessionSupersededSourceIds,
  sessionPartySourceIds,
  sessionReplacedIds,
  sessionReplacingIds,
  sessionTransactionalRejectors,
  isSessionAwaitingValidation,
  isSessionDebatable,
  isSessionDecidable,
  isSessionOpen,
  isSessionTransactable,
  isSessionSpeakersEvent,
  affectsSessionProgress,
  sessionLiveMoved,
  sessionAmendmentStage,
  consoleConnectionState,
  isConsoleStale,
  sessionConnectionState,
  sessionElapsedSeconds,
  sessionFinalVoteReasons,
  sessionFormatDuration,
  sessionItemDocuments,
  sessionItemGoneThrough,
  sessionNextAgendaTarget,
  sessionSubItemsLeft,
  sessionNextItemDocument,
  sessionNextAmendmentId,
  sessionSpeakers,
  sessionTurnDuration,
  sessionTurnMoveIndex,
  sessionTurnWho,
  isSessionPendingAdmission,
  isSessionPublishable,
  isSessionUndecided,
  isSessionUnpublished,
  isSessionValidatable,
  isSessionPositionByMesa,
  sessionClosingSourceIds,
  isSessionClosureReversible,
  sessionLapsingTransactionalIds,
  sessionPositionMenu,
  sessionFillPresent,
  sessionPendingTransactionalIds,
  sessionSettleConfirm,
  sessionTransactionalWaitsFor,
  sessionElectionCandidates,
  sessionElectionOfVenues,
  sessionItemVotePlan,
  sessionItemVotes,
  sortSessionAmendments,
  openRoomAlternatives,
  sessionRowAfterDecision,
  sessionVoteMissedScreen,
} from "./sessionModel";

const b = (id: string, text: string): Block => ({
  id,
  type: "paragraph",
  text,
  marks: [],
});
const base = [
  b("b1", "El gato come pescado."),
  b("b2", "La casa es grande y bonita."),
  b("b3", "Fin del texto."),
];
let n = 0;
const am = (id: string, over: Partial<AmendmentDto>): AmendmentDto =>
  amendmentDto(id, [], {
    documentId: "d",
    number: ++n,
    code: id.toUpperCase(),
    // Validated and published by the Secretaría unless a test says otherwise.
    submittedAt: "2026-01-01T00:00:00Z",
    validatedAt: "2026-01-01T00:00:00Z",
    publishedAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    can: { ...amendmentDto(id, []).can, moderate: true, review: true },
    ...over,
  });
/** Presented, not validated by the Secretaría yet. */
const unvalidated = (id: string, over: Partial<AmendmentDto>): AmendmentDto =>
  am(id, {
    admission: "pending",
    validatedAt: null,
    publishedAt: null,
    reviewState: "pending_validation",
    ...over,
  });
const rep = (blockId: string, from: number, to: number, text: string) => {
  const bt = base.find((x) => x.id === blockId)!.text.slice(from, to);
  return { op: "replace" as const, blockId, from, to, text, baseText: bt };
};

describe("session model", () => {
  const a1 = am("a1", { ops: [rep("b2", 3, 7, "choza")], positionKey: 1.1 });
  const a2 = am("a2", {
    ops: [rep("b2", 3, 15, "choza es")],
    positionKey: 1.1,
  });
  const a3 = am("a3", { ops: [rep("b1", 3, 7, "perro")], positionKey: 0.1 });
  const a4 = am("a4", {
    ops: [rep("b3", 0, 3, "Final")],
    positionKey: 2,
    admission: "pending",
    late: true,
  });
  const a5 = am("a5", {
    status: "draft",
    positionKey: 0,
    submittedAt: null,
    validatedAt: null,
    publishedAt: null,
    reviewState: null,
  });

  it("builds a queue", () => {
    const q = buildSessionQueue([a1, a2, a3, a4, a5]);
    expect(q.validation).toEqual([]);
    expect(q.pending.map((x) => x.id)).toEqual(["a4"]);
    expect(
      q.entries.map((e) =>
        e.type === "cluster"
          ? e.amendments.map((x) => x.id).join("+")
          : e.amendment.id,
      ),
    ).toEqual(["a3", "a1+a2"]);
    expect(sessionQueueOrder(q)).toEqual(["a4", "a3", "a1", "a2"]);
  });

  it("keeps a global replacement out of the passage groups, off the bloc while it shares one (MOT-5)", () => {
    const globalReplace = { find: "gato", replace: "felino" };
    const g = am("g", {
      ops: [rep("b1", 3, 7, "felino"), rep("b3", 4, 7, "de")],
      globalReplace,
      positionKey: 0.05,
    });
    const x1 = am("x1", {
      ops: [rep("b1", 3, 12, "perro come")],
      positionKey: 0.1,
    });
    const x3 = am("x3", {
      ops: [rep("b3", 0, 7, "Final del")],
      positionKey: 2.1,
    });
    const { entries } = buildSessionQueue([x3, g, x1]);
    expect(entries.every((entry) => entry.type === "amendment")).toBe(true);
    expect(
      entries.map((entry) =>
        entry.type === "amendment" ? entry.amendment.id : entry.id,
      ),
    ).toEqual(["g", "x1", "x3"]);
    // Every row that meets g stays off the bloc, g included.
    expect(entries[0]).toMatchObject({ sharesPassage: true });
    expect(entries[1]).toMatchObject({ sharesPassage: true });
    expect(entries[2]).toMatchObject({ sharesPassage: true });

    // A global replacement that meets no other amendment.
    const alone = am("alone", {
      ops: [rep("b2", 3, 7, "choza")],
      globalReplace: { find: "casa", replace: "choza" },
      positionKey: 1,
    });
    const queue = buildSessionQueue([alone, x1]);
    const entry = queue.entries.find(
      (other) => other.type === "amendment" && other.amendment.id === "alone",
    );
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty("sharesPassage");
    // An amendment that meets no global replacement is offered as before.
    expect(
      queue.entries.find(
        (other) => other.type === "amendment" && other.amendment.id === "x1",
      ),
    ).not.toHaveProperty("sharesPassage");
  });

  it("finds the row the focus goes to after a decision in the queue (ACC-4)", () => {
    const order = ["a", "b", "c"];
    // Still shown: its own row.
    expect(sessionRowAfterDecision(order, order, "b")).toBe("b");
    // Hidden by «Ocultar decididas»: the next row shown.
    expect(sessionRowAfterDecision(order, ["a", "c"], "b")).toBe("c");
    expect(sessionRowAfterDecision(["a", "b"], ["a"], "b")).toBe(null);
    expect(sessionRowAfterDecision(["a"], ["a"], "x")).toBe(null);
  });

  describe("order by the main presenter's answers", () => {
    const answer = (
      position: "accept" | "reject" | "transact" | "pending",
    ) => ({
      position,
      recordedBy: "presenter" as const,
      comment: null,
      updatedAt: "",
    });
    const r1 = am("r1", { positionKey: 0.1, position: answer("reject") });
    const p1 = am("p1", { positionKey: 0.2, position: answer("pending") });
    const n1 = am("n1", { positionKey: 0.3 });
    const t1 = am("t1", { positionKey: 0.4, position: answer("transact") });
    const c1 = am("c1", { positionKey: 0.5, position: answer("accept") });
    const r2 = am("r2", { positionKey: 0.6, position: answer("reject") });
    const list = [c1, r2, n1, t1, p1, r1];
    const ids = (sorted: AmendmentDto[]) => sorted.map((x) => x.id);

    it("orders a passage's transactionals by code, as the document page", () => {
      const transactional = (id: string, code: string, submittedAt: string) =>
        am(id, {
          kind: "transactional",
          number: null,
          code,
          positionKey: 0.7,
          submittedAt,
        });
      const tied = [
        // T1 presented again: its time is the latest, its place stays.
        transactional("x1", "T1", "2026-03-01T00:00:00Z"),
        transactional("x10", "T10", "2026-01-03T00:00:00Z"),
        transactional("x2", "T2", "2026-01-02T00:00:00Z"),
      ];
      expect(ids(sortSessionAmendments(tied))).toEqual(["x1", "x2", "x10"]);
      expect(ids(sortSessionAmendments(tied))).toEqual(
        ids(sortAmendments(tied)),
      );
    });

    it("keeps text order until the answers are public", () => {
      const text = ["r1", "p1", "n1", "t1", "c1", "r2"];
      expect(ids(sortSessionAmendments(list))).toEqual(text);
      expect(ids(sortSessionAmendments(list, { byAnswer: false }))).toEqual(
        text,
      );
    });

    it("groups accepted, transactions, rejected and the rest once public, in text order", () => {
      expect(ids(sortSessionAmendments(list, { byAnswer: true }))).toEqual([
        "c1",
        "t1",
        "r1",
        "r2",
        "p1",
        "n1",
      ]);
      expect(
        sessionQueueOrder(buildSessionQueue(list, { byAnswer: true })),
      ).toEqual(["c1", "t1", "r1", "r2", "p1", "n1"]);
    });

    it("keeps a passage's amendments together, where the first one lands", () => {
      // a3 (b1) rejected; a1 and a2 overlap on b2: a2 accepted, a1 not answered.
      const queue = buildSessionQueue(
        [
          { ...a1, position: null },
          { ...a2, position: answer("accept") },
          { ...a3, position: answer("reject") },
        ],
        { byAnswer: true },
      );
      expect(
        queue.entries.map((e) =>
          e.type === "cluster"
            ? e.amendments.map((x) => x.id).join("+")
            : e.amendment.id,
        ),
      ).toEqual(["a2+a1", "a3"]);
    });
  });

  describe("validation by the Secretaría", () => {
    // Presented on time, not validated: overlaps a1 but must not join it.
    const v1 = unvalidated("v1", {
      ops: [rep("b2", 3, 7, "cabaña")],
      positionKey: 1.1,
      can: { ...a1.can, validate: true },
    });
    // Presented late, not validated.
    const v2 = unvalidated("v2", { positionKey: 0.5, late: true });
    // Sent back to its authors: a draft again, with a note.
    const v3 = unvalidated("v3", {
      status: "draft",
      positionKey: 0.2,
      reviewState: "correction_requested",
      correctionNote: "Falta la justificación",
    });
    // Validated, not published: debated like any other.
    const hidden = am("h1", {
      positionKey: 3,
      publishedAt: null,
      reviewState: "validated",
      can: { ...a1.can, publish: true },
    });

    it("keeps unvalidated amendments out of the debate", () => {
      const q = buildSessionQueue([a1, a2, a3, a4, a5, v1, v2, v3, hidden]);
      expect(q.validation.map((x) => x.id)).toEqual(["v3", "v2", "v1"]);
      // v2's admission is pending, but it is not the Mesa's to admit yet.
      expect(q.pending.map((x) => x.id)).toEqual(["a4"]);
      expect(
        q.entries.map((e) =>
          e.type === "cluster"
            ? e.amendments.map((x) => x.id).join("+")
            : e.amendment.id,
        ),
      ).toEqual(["a3", "a1+a2", "h1"]);
      // The folded group is not reachable with j/k.
      expect(sessionQueueOrder(q)).toEqual(["a4", "a3", "a1", "a2", "h1"]);
    });

    it("leaves plain drafts out and counts the group apart", () => {
      const q = buildSessionQueue([a5, v3]);
      expect(q.validation.map((x) => x.id)).toEqual(["v3"]);
      // Presented, validated or not (the agenda's figure): not the drafts
      // a5 and v3.
      expect(sessionQueueCounts([a1, a4, a5, v1, v2, v3, hidden])).toEqual({
        presented: 5,
        total: 3,
        undecided: 3,
        approved: 0,
        awaitingValidation: 3,
        // Nobody here may answer for the main presenter (can.position).
        unanswered: 0,
      });
      expect(
        sessionQueueCounts([{ ...a1, status: "approved" }, a5]),
      ).toMatchObject({ total: 1, undecided: 0, approved: 1 });
    });

    it("counts those still without the main presenter's answer (UXS-20)", () => {
      const answerable = { ...a1.can, position: true };
      const answer = (position: "accept" | "pending") => ({
        position,
        recordedBy: "presenter" as const,
        comment: null,
        updatedAt: "",
      });
      const list = [
        { ...a1, position: null, can: answerable },
        { ...a4, position: answer("pending"), can: answerable },
        { ...a5, can: answerable },
        { ...hidden, id: "h2", position: answer("accept"), can: answerable },
        { ...v1, can: answerable },
        // Private and nobody may answer it yet: it waits, not counted.
        { ...hidden, id: "h3", position: null },
        { ...a1, id: "x1", status: "approved" as const, can: answerable },
      ];
      expect(sessionQueueCounts(list).unanswered).toBe(2);
    });

    it("classifies review states", () => {
      expect(isSessionAwaitingValidation(v1)).toBe(true);
      expect(isSessionAwaitingValidation(v3)).toBe(true);
      expect(isSessionAwaitingValidation(a5)).toBe(false);
      expect(isSessionAwaitingValidation(hidden)).toBe(false);
      // Withdrawn before validation: closed, not waiting for anything.
      expect(isSessionAwaitingValidation({ ...v2, status: "withdrawn" })).toBe(
        false,
      );

      expect(isSessionOpen(v1)).toBe(false);
      expect(isSessionOpen({ ...v1, admission: "admitted" })).toBe(false);
      expect(isSessionOpen(hidden)).toBe(true);
      expect(isSessionPendingAdmission(v2)).toBe(false);
      expect(isSessionPendingAdmission(a4)).toBe(true);
      expect(isSessionUndecided(v1)).toBe(false);
      expect(isSessionUndecided(hidden)).toBe(true);

      expect(isSessionUnpublished(hidden)).toBe(true);
      expect(isSessionUnpublished(a1)).toBe(false);
      expect(isSessionPublishable(hidden)).toBe(true);
      expect(isSessionPublishable({ ...hidden, can: a1.can })).toBe(false);

      expect(isSessionValidatable(v1)).toBe(true);
      // Without the permission, or already back with its authors.
      expect(isSessionValidatable(v2)).toBe(false);
      expect(
        isSessionValidatable({ ...v3, can: { ...v3.can, validate: true } }),
      ).toBe(false);
    });

    it("lists what a bulk validation sends", () => {
      const v4 = unvalidated("v4", {
        positionKey: 0.1,
        can: { ...a1.can, validate: true },
      });
      const list = [a1, v1, v2, v3, v4, hidden];
      expect(sessionValidationIds(list)).toEqual(["v4", "v1"]);
      expect(sessionValidationIds(list, ["v1", "v2", "a1"])).toEqual(["v1"]);
      expect(sessionValidationIds(list, [])).toEqual([]);
    });

    it("says who the folded group waits for", () => {
      expect(sessionValidationBreakdown([a1, a5, v1, v2, v3, hidden])).toEqual({
        toValidate: 2,
        inCorrection: 1,
        awaitingAuthors: 0,
      });
      expect(sessionValidationBreakdown([a1, hidden])).toEqual({
        toValidate: 0,
        inCorrection: 0,
        awaitingAuthors: 0,
      });
    });

    it("splits what blocks the final vote by who has to act", () => {
      // v3 is a draft again (sent back): it no longer blocks the vote. v1
      // and v2 were never validated: they lapse with the vote instead of
      // blocking it (user's decision of 2026-12-09).
      const decided = { ...a2, status: "approved" as const };
      expect(
        sessionFinalVoteBlockers([a1, decided, a4, a5, v1, v2, v3, hidden]),
      ).toEqual({
        undecided: ["a1"],
        superseded: [],
        // Late: the assembly has not decided to treat it yet.
        late: ["a4"],
        awaitingAuthors: [],
        // Validated, not published: the Secretaría publishes it first.
        unpublished: ["h1"],
        lapsing: ["v2", "v1"],
      });
      expect(sessionFinalVoteBlockers([decided, a5])).toEqual({
        undecided: [],
        superseded: [],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: [],
      });
    });

    it("blocks one approved before anyone else could read it", () => {
      // Accepted by an office of the CEA under «incorporar las aceptadas»
      // as soon as it was validated, before its publication.
      const accepted = {
        ...hidden,
        status: "approved" as const,
        approvalMethod: "proponent" as const,
      };
      const blockers = sessionFinalVoteBlockers([accepted]);
      expect(blockers.unpublished).toEqual(["h1"]);
      expect(
        sessionFinalVoteReasons({
          document: { voted: true, status: "published" },
          amendmentsLoaded: true,
          blockers,
        }),
      ).toEqual([{ key: "unpublished", count: 1 }]);
      // Published: in the text for everyone, nothing to wait for.
      expect(
        sessionFinalVoteBlockers([
          {
            ...accepted,
            publishedAt: a1.publishedAt,
            reviewState: "published",
          },
        ]).unpublished,
      ).toEqual([]);
    });

    it("adds the ids a refused final vote reported", () => {
      const decided = { ...a2, status: "approved" as const };
      // "x9" is not loaded yet; a2 was decided since the server answered,
      // and v1 lapses rather than blocks.
      expect(
        sessionFinalVoteBlockers([a1, decided, v1], ["v1", "a2", "x9", "a1"]),
      ).toEqual({
        undecided: ["a1", "x9"],
        superseded: [],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: ["v1"],
      });
    });

    it("never offers unvalidated amendments for admission", () => {
      const list = [a1, a4, v1, v2];
      expect(isSessionAdmissionEligible(v2, "admitted")).toBe(false);
      expect(isSessionAdmissionEligible(v1, "inadmissible")).toBe(false);
      const ids = (
        decision: "admitted" | "inadmissible",
        requested?: string[],
      ) =>
        sessionAdmissionCandidates(list, decision, requested).map((x) => x.id);
      expect(ids("admitted")).toEqual(["a4"]);
      expect(ids("admitted", ["v2"])).toEqual(["a4"]);
      expect(ids("inadmissible", ["v1", "a1"])).toEqual(["a1", "a4"]);
    });

    it("never offers unvalidated amendments to lapse or assent", () => {
      const approved = { ...a1, status: "approved" as const };
      const offer = sessionLapseOffer(approved, [approved, a2, v1], [], {
        overlapsWithApproved: [],
        incompatible: ["v1", "a2"],
      });
      expect(offer.lapse).toEqual(["a2"]);

      const accept = {
        position: "accept" as const,
        recordedBy: "presenter" as const,
        comment: null,
        updatedAt: "",
      };
      const plan = sessionAssentPlan([
        { ...v1, admission: "admitted", position: accept },
        { ...a3, position: accept },
      ]);
      expect(plan.ready.map((x) => x.id)).toEqual(["a3"]);
      expect(plan.skipped).toEqual([]);
    });
  });

  it("offers lapses by link only, never for changing the same text", () => {
    const approved = { ...a1, status: "approved" as const };
    const offer = sessionLapseOffer(
      approved,
      [approved, a2, a3],
      [
        {
          id: "r",
          fromId: "a3",
          toId: "a1",
          kind: "incompatible",
          note: null,
          createdAt: "",
        },
      ],
      { overlapsWithApproved: [], incompatible: ["a3"] },
    );
    // a2 changes the same text as a1: it is debated, not lapsed.
    expect(offer.lapse).toEqual(["a3"]);
  });

  it("marks the agenda's documents not published yet (UXS-8)", () => {
    expect(isSessionDocumentUnpublished({ status: "draft" })).toBe(true);
    expect(isSessionDocumentUnpublished({ status: "submitted" })).toBe(true);
    for (const status of ["published", "withdrawn", "postponed"] as const) {
      expect(isSessionDocumentUnpublished({ status })).toBe(false);
    }
  });

  it("refuses debating a document that is not public, on the console in control, unless already in debate (UXS-8)", () => {
    const refusal = (
      status: DocumentSummaryDto["status"],
      debated: string | null,
      inControl = true,
    ) => sessionDocumentDebateRefusal({ id: "d1", status }, debated, inControl);
    for (const status of ["draft", "submitted"] as const) {
      expect(refusal(status, null)).toBe("common.errors.documentNotPublished");
      expect(refusal(status, "d2")).toBe("common.errors.documentNotPublished");
      // On screen from before the rule: pressing it again changes nothing.
      expect(refusal(status, "d1")).toBeNull();
      // Without control only this console's cursor moves: nothing on screen.
      expect(refusal(status, null, false)).toBeNull();
    }
    // Withdrawn, whether it was ever published or not: not public.
    expect(refusal("withdrawn", null)).toBe("common.errors.documentWithdrawn");
    expect(refusal("withdrawn", "d2")).toBe("common.errors.documentWithdrawn");
    expect(refusal("withdrawn", "d1")).toBeNull();
    expect(refusal("withdrawn", null, false)).toBeNull();
    for (const status of ["published", "postponed"] as const) {
      expect(refusal(status, null)).toBeNull();
      expect(refusal(status, "d2")).toBeNull();
    }
  });

  it("offers the dependants of one that no longer goes on (SES-14)", () => {
    const dependsOn = (fromId: string, toId: string, id = `r-${fromId}`) => ({
      id,
      fromId,
      toId,
      kind: "depends_on" as const,
      note: null,
      createdAt: "",
    });
    const relations = [dependsOn("a2", "a1"), dependsOn("a3", "a2")];
    for (const status of [
      "rejected",
      "withdrawn",
      "lapsed",
      "inadmissible",
    ] as const) {
      const target = { ...a1, status };
      expect(
        sessionLapseOffer(target, [target, a2, a3], relations).lapse,
      ).toEqual(["a2"]);
    }
    // Still open, or replaced by a transactional: nothing to offer.
    for (const status of ["submitted", "transacted"] as const) {
      const target = { ...a1, status };
      expect(
        sessionLapseOffer(target, [target, a2, a3], relations).lapse,
      ).toEqual([]);
    }

    // Declared inadmissible together, before the list catches up: one
    // offer for all, never one of those just inadmitted.
    expect(
      sessionInadmissionLapseOffer(["a1", "a2"], [a1, a2, a3], relations).lapse,
    ).toEqual(["a3"]);
    expect(
      sessionInadmissionLapseOffer(["a1"], [a1, a2, a3], relations).lapse,
    ).toEqual(["a2"]);
    expect(
      sessionInadmissionLapseOffer(["missing"], [a1, a2, a3], relations).lapse,
    ).toEqual([]);
  });

  it("plans bulk assent", () => {
    const accept = {
      position: "accept" as const,
      recordedBy: "presenter" as const,
      comment: null,
      updatedAt: "",
    };
    const plan = sessionAssentPlan([
      { ...a1, position: accept },
      { ...a2, position: accept },
      { ...a3, position: accept },
    ]);
    expect(plan.ready.map((x) => x.id)).toEqual(["a3", "a1"]);
    expect(plan.skipped.map((x) => [x.amendment.id, x.reason])).toEqual([
      ["a2", "overlap_candidate"],
    ]);

    // Changes that only touch are left out too: the Mesa words them.
    const touching = am("a9", {
      ops: [rep("b2", 7, 7, " grande")],
      positionKey: 1.2,
    });
    const touched = sessionAssentPlan([
      { ...a1, position: accept },
      { ...touching, position: accept },
    ]);
    expect(touched.ready.map((x) => x.id)).toEqual(["a1"]);
    expect(touched.skipped.map((x) => [x.amendment.id, x.reason])).toEqual([
      ["a9", "overlap_candidate"],
    ]);
    const afterApproved = sessionAssentPlan([
      { ...a1, status: "approved" },
      { ...touching, position: accept },
    ]);
    expect(afterApproved.skipped.map((x) => x.reason)).toEqual([
      "overlap_approved",
    ]);
  });

  it("works the preview out again only when the approved text changes (MES-5)", () => {
    const approved = [
      { ...a1, status: "approved" as const, decidedAt: "2026-01-01T10:00:00Z" },
      { ...a3 },
    ];
    const previewOf = sessionPreviewMemo();
    const first = previewOf(base, "v1", approved);
    // A reload: new arrays, same content.
    expect(
      previewOf(
        [...base],
        "v1",
        approved.map((a) => ({ ...a })),
      ),
    ).toBe(first);
    // An undecided amendment changing does not touch the approved text.
    expect(
      previewOf(base, "v1", [approved[0]!, { ...a3, updatedAt: "later" }]),
    ).toBe(first);
    // Nor an approved one saved again with the same changes.
    expect(
      previewOf(base, "v1", [
        { ...approved[0]!, updatedAt: "2026-01-02T00:00:00Z" },
        a3,
      ]),
    ).toBe(first);
    // Its changes corrected, another base version or a wording does.
    const edited = previewOf(base, "v1", [
      { ...approved[0]!, ops: a3.ops },
      a3,
    ]);
    expect(edited).not.toBe(first);
    expect(previewOf(base, "v2", approved)).not.toBe(edited);
    const worded = previewOf(base, "v2", approved, [
      { id: "w", amendmentIds: ["a1"], blockIds: ["b2"], ops: [] },
    ]);
    expect(worded).not.toBe(previewOf(base, "v2", approved));
  });

  it("previews colliding approvals as a passage the Mesa words", () => {
    const approved = [
      { ...a1, status: "approved" as const, decidedAt: "2026-01-01T10:00:00Z" },
      { ...a2, status: "approved" as const, decidedAt: "2026-01-01T11:00:00Z" },
    ];
    const p = sessionConsolidatedPreview(base, approved);
    expect(p.applied).toEqual(["a1", "a2"]);
    expect(p.conflicts).toEqual([]);
    // Until the Mesa words it, the last approved wins over the same text.
    expect(p.passages).toEqual([
      expect.objectContaining({
        amendmentIds: ["a1", "a2"],
        status: "pending",
        dropped: ["a1"],
      }),
    ]);
    const text = "La " + "choza es" + base[1]!.text.slice(15);
    expect(p.blocks[1]!.text).toBe(text);

    // The editor starts from the passage as it reads.
    const seed = sessionWordingSeed(base, p, p.passages[0]!);
    expect(seed.basePassage.map((block) => block.id)).toEqual(["b2"]);
    expect(seed.anchorBefore).toBe("b1");
    expect(seed.seed.map((block) => block.text)).toEqual([text]);

    // The Mesa's wording applies to exactly that passage.
    const worded = sessionConsolidatedPreview(base, approved, [
      {
        id: "w",
        amendmentIds: ["a1", "a2"],
        blockIds: ["b2"],
        ops: [rep("b2", 3, 7, "chabola")],
      },
    ]);
    expect(worded.passages[0]!.status).toBe("worded");
    expect(worded.blocks[1]!.text).toBe("La chabola es grande y bonita.");

    // Before deciding a2: what approving it would do.
    const impact = sessionApprovalImpact(base, [approved[0]!, a2], a2);
    expect(impact?.others).toEqual(["a1"]);
    expect(sessionApprovalImpact(base, [a2], a2)).toBeNull();
  });

  it("seeds a transactional and diffs back", () => {
    const ins = am("a6", {
      ops: [
        {
          op: "insert",
          afterBlockId: "b2",
          blocks: [b("nb", "Nuevo párrafo.")],
        },
      ],
    });
    const seed = sessionTransactionalSeed(
      base,
      [a1, a2, a3, ins],
      () => "fresh" + Math.random().toString(36).slice(2, 8),
    );
    expect(seed.passage.map((x) => x.id)).toEqual(["b1", "b2"]);
    expect(seed.anchorBefore).toBe(null);
    expect(seed.skipped).toEqual(["a2"]);
    expect(seed.seed.map((x) => x.text)).toEqual([
      "El perro come pescado.",
      "La choza es grande y bonita.",
      "Nuevo párrafo.",
    ]);
    let k = 0;
    const ops = diffPassage(
      seed.passage,
      seed.seed,
      seed.anchorBefore,
      () => "x" + ++k,
    );
    expect(validateOps(base, ops)).toEqual([]);
    // Passage in the middle
    const seed2 = sessionTransactionalSeed(base, [a1], () => "q");
    expect(seed2.anchorBefore).toBe("b1");
    const seed3 = sessionTransactionalSeed(base, [am("t", {})], () => "q");
    expect(seed3.passage).toEqual([]);
    const del = am("d1", { ops: [{ op: "delete", blockIds: ["b3"] }] });
    const seed4 = sessionTransactionalSeed(base, [del, a1], () => "q");
    expect(seed4.passage.map((x) => x.id)).toEqual(["b2", "b3"]);
    expect(seed4.seed.map((x) => x.id)).toEqual(["b2"]);
    const ops4 = diffPassage(
      seed4.passage,
      seed4.seed,
      seed4.anchorBefore,
      () => "y",
    );
    expect(validateOps(base, ops4)).toEqual([]);
    expect(ops4.some((o) => o.op === "delete")).toBe(true);
  });

  it("flattens agenda", () => {
    const it = (id: string, parentId: string | null, order: number) => ({
      id,
      slug: id,
      parentId,
      title: id,
      description: null,
      order,
      acceptsSubmissions: false,
      submissionKinds: [],
      voted: false,
      auto: false,
      generatedForDocumentId: null,
      titleHidden: false,
      unlisted: false,
      publicTitleHidden: false,
      titleCustom: false,
      updatedAt: "",
    });
    const rows = buildSessionAgendaRows(
      [it("c", "a", 1), it("a", null, 1), it("b", null, 0), it("d", "a", 0)],
      [],
    );
    expect(rows.map((r) => `${r.number}:${r.item.id}`)).toEqual([
      "1:b",
      "2:a",
      "2.1:d",
      "2.2:c",
    ]);
    // An item not everyone receives keeps its place, without a number.
    const mixed = buildSessionAgendaRows(
      [
        it("r", null, 0),
        { ...it("draft", "r", 0), unlisted: true, publicTitleHidden: true },
        it("published", "r", 1),
      ],
      [],
    );
    expect(mixed.map((r) => [r.item.id, r.number])).toEqual([
      ["r", "1"],
      ["draft", null],
      ["published", "1.1"],
    ]);
  });

  it("reads error data", () => {
    expect(
      sessionErrorData({
        data: { statusCode: 409, data: { reason: "vote_tie" } },
      }),
    ).toEqual({ reason: "vote_tie" });
    expect(
      sessionErrorData({
        data: { statusCode: 409, data: { undecided: ["a1"] } },
      }),
    ).toEqual({ undecided: ["a1"] });
    expect(sessionErrorData(new Error("x"))).toBe(null);
  });

  it("reads a tie from its reason", () => {
    const refusal = (data: Record<string, unknown>) => ({
      statusCode: 409,
      data: { statusCode: 409, data },
    });
    expect(isVoteTie(refusal({ reason: "vote_tie" }))).toBe(true);
    expect(isVoteTie(refusal({ reason: "vote_tie", undecided: "short" }))).toBe(
      true,
    );
    expect(isVoteTie(refusal({ tie: true }))).toBe(false);
    expect(isVoteTie(refusal({ reason: "stale_write" }))).toBe(false);
    expect(isVoteTie(refusal({}))).toBe(false);
    expect(isVoteTie(new Error("x"))).toBe(false);
  });

  it("reads what holds a refused final vote back, and why", () => {
    const refusal = (data: Record<string, unknown>) => ({
      statusCode: 409,
      data: { statusCode: 409, data },
    });
    expect(
      sessionFinalVoteBlocking(
        refusal({
          reason: "final_vote_amendments_open",
          blocking: [
            { id: "a1", cause: "undecided" },
            { id: "h1", cause: "unpublished" },
            { cause: "unpublished" },
          ],
        }),
      ),
    ).toEqual([
      { id: "a1", cause: "undecided" },
      { id: "h1", cause: "unpublished" },
    ]);
    // Only `blocking` names them: ids alone under `undecided` read nothing.
    const idsAlone = refusal({
      reason: "final_vote_amendments_open",
      undecided: ["a1"],
    });
    expect(sessionFinalVoteBlockingIds(idsAlone)).toEqual([]);
    expect(sessionFinalVoteBlocking(refusal({ undecided: ["a1"] }))).toEqual(
      [],
    );
    const tie = refusal({ reason: "vote_tie" });
    expect(sessionFinalVoteBlocking(tie)).toEqual([]);
    expect(sessionFinalVoteBlocking(new Error("x"))).toEqual([]);
  });

  it("drops the roll call's ballots of delegations no longer voting", () => {
    const ballots = [
      { memberId: "m1", choice: "in_favor" as const },
      { memberId: "m2", choice: "against" as const },
      { memberId: "m3", choice: "abstention" as const },
    ];
    // The headcount corrected in place: m2 left, m4 came.
    const kept = sessionRollCallKept(ballots, [
      { memberId: "m1" },
      { memberId: "m3" },
      { memberId: "m4" },
    ]);
    expect(kept.map((ballot) => ballot.memberId)).toEqual(["m1", "m3"]);
    // Nothing to drop: the same array, so the form is not rewritten.
    const voters = ["m1", "m2", "m3", "m4"].map((memberId) => ({ memberId }));
    expect(sessionRollCallKept(ballots, voters)).toBe(ballots);
  });

  it("pins a roll call to the headcount of its first mark", () => {
    const latest = { id: "c2", entries: ["x"] };
    const older = { id: "c1", entries: ["y"] };
    const stripped = { id: "c1", entries: [] as string[] };
    const kept = { id: "c1", entries: ["z"] };
    expect(sessionRollCallHeadcount({ calledFrom: null, latest })).toBe(latest);
    // A correction of the pinned count keeps its id: it flows in.
    expect(sessionRollCallHeadcount({ calledFrom: "c2", latest })).toBe(latest);
    // The Mesa gets every count whole.
    expect(
      sessionRollCallHeadcount({
        calledFrom: "c1",
        latest,
        headcounts: [latest, older],
      }),
    ).toBe(older);
    // A reader whose list carries no entries: the copy the form kept.
    expect(
      sessionRollCallHeadcount({
        calledFrom: "c1",
        latest,
        headcounts: [latest, stripped],
        kept,
      }),
    ).toBe(kept);
    // Neither the list nor a copy: the latest, as a last resort.
    expect(sessionRollCallHeadcount({ calledFrom: "c1", latest })).toBe(latest);
    expect(
      sessionRollCallHeadcount({ calledFrom: null, latest: undefined }),
    ).toBeUndefined();
  });

  it("says when a newer headcount came after the pin", () => {
    expect(sessionRollCallStale(null, { id: "c2" })).toBe(false);
    expect(sessionRollCallStale("c2", { id: "c2" })).toBe(false);
    expect(sessionRollCallStale("c1", { id: "c2" })).toBe(true);
    expect(sessionRollCallStale("c1", undefined)).toBe(false);
    expect(sessionRollCallStale("c1", null)).toBe(false);
  });

  it("keeps the marks of delegations still voting when the roll is called again", () => {
    const ballots = [
      { memberId: "m1", choice: "in_favor" as const },
      { memberId: "m2", choice: "against" as const },
      { memberId: "m3", choice: "abstention" as const },
    ];
    // «Pasar lista con el nuevo»: m2 is not in the new count, m4 is new.
    const kept = sessionRollCallKept(ballots, [
      { memberId: "m1" },
      { memberId: "m3" },
      { memberId: "m4" },
    ]);
    expect(kept.map((ballot) => ballot.memberId)).toEqual(["m1", "m3"]);
    expect(kept.some((ballot) => ballot.memberId === "m4")).toBe(false);
  });

  it("lists the alternatives' amendments decided elsewhere", () => {
    const byId = new Map([
      ["a", { status: "submitted" }],
      ["b", { status: "approved" }],
      ["c", { status: "rejected" }],
    ]);
    // In the dialog's order; one missing from the list is left out.
    const ids = ["a", "b", "c", "missing"];
    expect(sessionAlternativesDecided(ids, byId)).toEqual(["b", "c"]);
    expect(sessionAlternativesDecided(["a"], byId)).toEqual([]);
  });

  it("decides who can be admitted or declared inadmissible", () => {
    const onTime = a1;
    const late = a4;
    const inadmissible = am("i1", {
      status: "inadmissible",
      admission: "inadmissible",
      late: true,
      positionKey: 3,
    });
    const approved = am("p1", { status: "approved", positionKey: 4 });

    // Mirrors the server: inadmission for any undecided amendment, admission
    // for pending ones and to re-admit inadmissible ones.
    expect(isSessionAdmissionEligible(onTime, "inadmissible")).toBe(true);
    expect(isSessionAdmissionEligible(late, "inadmissible")).toBe(true);
    expect(isSessionAdmissionEligible(inadmissible, "inadmissible")).toBe(
      false,
    );
    expect(isSessionAdmissionEligible(approved, "inadmissible")).toBe(false);
    expect(isSessionAdmissionEligible(onTime, "admitted")).toBe(false);
    expect(isSessionAdmissionEligible(late, "admitted")).toBe(true);
    expect(isSessionAdmissionEligible(inadmissible, "admitted")).toBe(true);
    expect(isSessionAdmissionEligible(approved, "admitted")).toBe(false);

    const list = [onTime, late, inadmissible, approved, a5];
    const ids = (decision: "admitted" | "inadmissible", requested?: string[]) =>
      sessionAdmissionCandidates(list, decision, requested).map((x) => x.id);

    // Bulk actions only reach the amendments pending admission.
    expect(ids("admitted")).toEqual(["a4"]);
    expect(ids("inadmissible")).toEqual(["a4"]);
    // From a card: re-admit an inadmissible one, or inadmit an on-time one.
    expect(ids("admitted", ["i1"])).toEqual(["a4", "i1"]);
    expect(ids("inadmissible", ["a1"])).toEqual(["a1", "a4"]);
    // Requested ids the server would refuse are left out.
    expect(ids("admitted", ["a1", "p1"])).toEqual(["a4"]);
    expect(ids("inadmissible", ["i1"])).toEqual(["a4"]);
  });

  it("records a final vote by assent", () => {
    const settings = {
      denominator: "valid_votes",
      tieRule: "repeat",
    } as const;
    const empty = sessionEmptyVote("simple");
    const emptyOutcome = sessionVoteOutcome(empty, settings);
    expect(isSessionVoteReady(empty, emptyOutcome)).toBe(false);
    expect(isSessionFinalVoteReady(empty, emptyOutcome)).toBe(false);

    const assent = { ...empty, method: "assent" as const, note: "  Actas " };
    const assentOutcome = sessionVoteOutcome(assent, settings);
    expect(isSessionFinalVoteReady(assent, assentOutcome)).toBe(true);
    expect(sessionFinalVoteResult(assent, assentOutcome)).toBe("approved");
    // Only the method and the note travel: no counts, present or majority.
    expect(sessionCleanVote(assent)).toEqual({
      method: "assent",
      note: "Actas",
    });

    const hands = { ...empty, inFavor: 30, against: 12 };
    const handsOutcome = sessionVoteOutcome(hands, settings);
    expect(isSessionFinalVoteReady(hands, handsOutcome)).toBe(true);
    expect(sessionFinalVoteResult(hands, handsOutcome)).toBe("approved");
    expect(sessionCleanVote(hands)).toMatchObject({
      method: "show_of_hands",
      inFavor: 30,
      against: 12,
      majority: "simple",
    });
  });

  it("keeps unanimity only on an assent vote", () => {
    const empty = sessionEmptyVote("simple");
    expect(
      sessionCleanVote({ ...empty, method: "assent", unanimous: true }),
    ).toEqual({ method: "assent", unanimous: true });
    expect(
      sessionCleanVote({ ...empty, method: "assent", unanimous: false }),
    ).toEqual({ method: "assent" });
    // Counted votes never carry it, whatever the form held.
    expect(
      sessionCleanVote({ ...empty, inFavor: 10, unanimous: true }),
    ).not.toHaveProperty("unanimous");
  });

  it("seeds and compares drafts as the members' composer does", () => {
    // One implementation (shared/utils/content/transactionalSeed.ts, tested
    // there), so the two composers never seed or compare differently.
    expect(sessionTransactionalSeed).toBe(transactionalComposerSeed);
    expect(sessionSameBlocks).toBe(transactionalSameBlocks);
    expect(sessionSameIds).toBe(transactionalSameIds);
  });

  describe("transactionals and their main authors", () => {
    const m = (id: string) => ({
      id,
      acronym: id.toUpperCase(),
      name: id,
      kind: "asociado" as const,
    });
    const party = (
      id: string,
      decision: "pending" | "accepted" | "rejected",
    ) => ({
      member: m(id),
      role: "author" as const,
      decision,
      decidedAt: null,
      recordedBy: "party" as const,
    });
    // Proposed by a member over a1 and a2: submitted, admission pending,
    // waiting for the main authors before the Secretaría.
    const tp = am("tp", {
      kind: "transactional",
      positionKey: 1.1,
      admission: "pending",
      validatedAt: null,
      publishedAt: null,
      reviewState: "pending_authors",
      sourceIds: ["a1", "a2"],
      acceptances: [party("ceum", "accepted"), party("upv", "pending")],
    });
    const tpDraft = { ...tp, id: "tpd", status: "draft" as const };

    it("keeps them out of the debate and of the late group", () => {
      expect(isSessionAwaitingAuthors(tp)).toBe(true);
      expect(isSessionAwaitingAuthors(tpDraft)).toBe(true);
      expect(isSessionAwaitingValidation(tp)).toBe(true);
      expect(isSessionPendingAdmission(tp)).toBe(false);
      expect(isSessionOpen(tp)).toBe(false);
      expect(isSessionAdmissionEligible(tp, "admitted")).toBe(false);
      expect(sessionAmendmentStage(tp)).toBe("awaiting_authors");
      // Withdrawn before the main authors answered: closed.
      expect(isSessionAwaitingAuthors({ ...tp, status: "withdrawn" })).toBe(
        false,
      );

      const q = buildSessionQueue([a1, a2, a4, tp, tpDraft]);
      expect(q.validation.map((x) => x.id)).toEqual(["tp", "tpd"]);
      expect(q.pending.map((x) => x.id)).toEqual(["a4"]);
      expect(sessionQueueOrder(q)).toEqual(["a4", "a1", "a2"]);
    });

    it("counts them apart in the folded group and the final vote", () => {
      const v1 = unvalidated("v1", {});
      expect(sessionValidationBreakdown([tp, tpDraft, v1])).toEqual({
        toValidate: 1,
        inCorrection: 0,
        awaitingAuthors: 2,
      });
      // Neither was validated: both lapse with the final vote, a member's
      // transactional still waiting for its main authors too.
      expect(sessionFinalVoteBlockers([a1, tp, v1])).toEqual({
        undecided: ["a1"],
        superseded: [],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: ["v1", "tp"],
      });
    });

    it("waits for the answers given in the room to the Mesa transactional", () => {
      // Drafted live by the Mesa: validated and published at once.
      const live = am("tl", {
        kind: "transactional",
        positionKey: 1.1,
        sourceIds: ["a1", "a2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      expect(sessionAmendmentStage(live)).toBe("acceptances");
      expect(isSessionDecidable(live)).toBe(false);
      const blockers = sessionFinalVoteBlockers([a1, live]);
      expect(blockers.awaitingAuthors).toEqual(["tl"]);
      expect(
        sessionFinalVoteReasons({
          document: { voted: true, status: "published" },
          amendmentsLoaded: true,
          blockers,
        }),
      ).toEqual([
        { key: "undecided", count: 1 },
        { key: "awaitingAuthors", count: 1 },
      ]);
      const accepted = {
        ...live,
        acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
      };
      expect(sessionAmendmentStage(accepted)).toBe("open");
      expect(isSessionDecidable(accepted)).toBe(true);
    });

    it("closes one a main author turns down, whatever its status", () => {
      const rejected = {
        ...tp,
        id: "tr",
        acceptances: [party("ceum", "accepted"), party("upv", "rejected")],
      };
      expect(sessionTransactionalRejectors(rejected).map((x) => x.id)).toEqual([
        "upv",
      ]);
      expect(sessionAmendmentStage(rejected)).toBe("turned_down");
      expect(
        sessionAmendmentStage({
          ...rejected,
          status: "rejected",
          reviewState: null,
        }),
      ).toBe("turned_down");
      expect(sessionTransactionalRejectors(tp)).toEqual([]);
      // Only transactionals have parties to turn them down.
      expect(
        sessionTransactionalRejectors({
          ...a1,
          acceptances: [party("upv", "rejected")],
        }),
      ).toEqual([]);
      // Still presented and never validated: it lapses with the final vote.
      expect(sessionFinalVoteBlockers([rejected])).toEqual({
        undecided: [],
        superseded: [],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: ["tr"],
      });
      // Validated and published, still presented: it blocks the final vote,
      // but waits for neither the main authors nor the Secretaría: the Mesa
      // settles it.
      expect(
        sessionFinalVoteBlockers([
          {
            ...rejected,
            admission: "admitted",
            validatedAt: a1.validatedAt,
            publishedAt: a1.publishedAt,
            reviewState: "published",
          },
        ]),
      ).toEqual({
        undecided: ["tr"],
        superseded: [],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: [],
      });
      // Closed: nothing waits for it any more.
      expect(
        sessionFinalVoteBlockers([
          { ...rejected, status: "withdrawn", reviewState: null },
        ]).undecided,
      ).toEqual([]);
    });

    it("never transacts one its main authors have not all accepted", () => {
      // Drafted live over a1 and a2: validated, admitted and published at
      // once, so open, but UPV has not answered. The server refuses it as
      // the source of another transactional.
      const live = am("tl", {
        kind: "transactional",
        positionKey: 1.1,
        ops: [rep("b2", 3, 7, "cabaña")],
        sourceIds: ["a1", "a2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      expect(isSessionOpen(live)).toBe(true);
      expect(isSessionTransactable(live)).toBe(false);
      // It clusters with its own sources, but "Transaccionar N" leaves it
      // out.
      const cluster = buildSessionQueue([a1, a2, live]).entries[0];
      expect(cluster?.type === "cluster" ? cluster.amendments.length : 0).toBe(
        3,
      );
      expect(cluster?.type === "cluster" ? cluster.openIds : null).toEqual([
        "a1",
        "a2",
      ]);
      const accepted = {
        ...live,
        acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
      };
      expect(isSessionTransactable(accepted)).toBe(true);
    });

    it("knows when a transactional replaced what it groups", () => {
      const live = am("tl", {
        kind: "transactional",
        sourceIds: ["a1"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      // Validated (the Mesa's at once) and accepted by every main author.
      expect(isSessionReplacing(live)).toBe(false);
      const all = {
        ...live,
        acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
      };
      expect(isSessionReplacing(all)).toBe(true);
      // A member's, accepted but not validated yet: nothing replaced.
      expect(
        isSessionReplacing({
          ...all,
          validatedAt: null,
          reviewState: "pending_validation",
        }),
      ).toBe(false);
      expect(isSessionReplacing({ ...all, status: "approved" })).toBe(true);
      // Decided afterwards: what it replaced stays replaced.
      for (const status of [
        "rejected",
        "withdrawn",
        "lapsed",
        "transacted",
      ] as const) {
        expect(isSessionReplacing({ ...all, status })).toBe(true);
      }
      // Withdrawn before the Secretaría validated it: it replaced nothing.
      expect(
        isSessionReplacing({
          ...all,
          status: "withdrawn",
          validatedAt: null,
          reviewState: null,
        }),
      ).toBe(false);
      expect(isSessionReplacing({ ...all, status: "draft" })).toBe(false);
      expect(isSessionReplacing(a1)).toBe(false);
    });

    it("keeps naming what a decided transactional replaced", () => {
      // T1 replaced s1 in the room, then the assembly voted it down: s1
      // stays replaced by T1.
      const s1 = am("s1", { status: "transacted", transactionalIds: ["t1"] });
      const t1 = am("t1", {
        kind: "transactional",
        status: "rejected",
        sourceIds: ["s1"],
        acceptances: [party("ceum", "accepted")],
      });
      const byId = new Map([s1, t1].map((x) => [x.id, x]));
      expect(sessionReplacedIds(t1, byId)).toEqual(["s1"]);
      expect(sessionReplacingIds(s1, byId)).toEqual(["t1"]);
      // Replaced in turn by T3, which groups T1 and s2.
      const s2 = am("s2", { status: "transacted", transactionalIds: ["t3"] });
      const t1Over = {
        ...t1,
        status: "transacted" as const,
        transactionalIds: ["t3"],
      };
      const t3 = am("t3", {
        kind: "transactional",
        sourceIds: ["t1", "s2"],
        acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
      });
      const chain = new Map([s1, s2, t1Over, t3].map((x) => [x.id, x]));
      expect(sessionReplacingIds(s1, chain)).toEqual(["t1"]);
      expect(sessionReplacedIds(t1Over, chain)).toEqual(["s1"]);
      expect(sessionReplacingIds(t1Over, chain)).toEqual(["t3"]);
      expect(sessionReplacedIds(t3, chain)).toEqual(["t1", "s2"]);
      // An open amendment lists only the transactionals still proposed.
      const open = am("o1", { transactionalIds: ["t1", "t4"] });
      const t4 = am("t4", {
        kind: "transactional",
        sourceIds: ["o1"],
        acceptances: [party("ceum", "pending")],
      });
      expect(
        sessionReplacingIds(open, new Map([t1, t4].map((x) => [x.id, x]))),
      ).toEqual(["t4"]);
    });

    it("reopens only what the server would reopen", () => {
      const s1 = am("s1", { status: "transacted", transactionalIds: ["t1"] });
      const s2 = am("s2", { transactionalIds: ["t2"] });
      // T2 lapsed when T1 replaced s1 first: reopening it brings it back
      // stuck.
      const t2 = am("t2", {
        kind: "transactional",
        status: "lapsed",
        sourceIds: ["s1", "s2"],
        acceptances: [party("ceum", "pending")],
      });
      const byId = new Map([s1, s2, t2].map((x) => [x.id, x]));
      expect(isSessionReopenable(t2, byId)).toBe(false);
      // Its sources still open: it can come back.
      expect(
        isSessionReopenable(
          { ...t2, sourceIds: ["s2"] },
          new Map([s2].map((x) => [x.id, x])),
        ),
      ).toBe(true);
      // One that replaced them keeps them replaced.
      const voted = am("t1", {
        kind: "transactional",
        status: "rejected",
        sourceIds: ["s1"],
        acceptances: [party("ceum", "accepted")],
      });
      expect(isSessionReopenable(voted, byId)).toBe(true);
      // Turned down by a main author: closed for good.
      expect(
        isSessionReopenable(
          { ...t2, sourceIds: ["s2"], acceptances: [party("upv", "rejected")] },
          byId,
        ),
      ).toBe(false);
      expect(isSessionReopenable({ ...a1, status: "lapsed" }, byId)).toBe(true);
      expect(isSessionReopenable(a1, byId)).toBe(false);
    });

    it("leaves an incorporated amendment to its answer while it can change", () => {
      const byId = new Map<string, AmendmentDto>();
      const incorporated = am("i1", {
        status: "approved",
        approvalMethod: "proponent",
        can: { ...a1.can, position: true },
      });
      // Reopened, its acceptance would incorporate it again: the answer is
      // what takes it out.
      expect(isSessionReopenable(incorporated, byId)).toBe(false);
      // Nobody here may change the answer (or the rule is "vote" now).
      expect(
        isSessionReopenable(
          { ...incorporated, can: { ...incorporated.can, position: false } },
          byId,
        ),
      ).toBe(true);
      // Approved by the assembly: reopened as before, answerable or not.
      expect(
        isSessionReopenable({ ...incorporated, approvalMethod: "vote" }, byId),
      ).toBe(true);
    });

    it("leaves behind a transactional another one got ahead of", () => {
      // T2 replaced s1 first; T1 over s1 and s2 still waits for UPV and
      // can never replace s1 now (the server answers 409).
      const s1 = am("s1", {
        status: "transacted",
        positionKey: 1,
        transactionalIds: ["t1", "t2"],
      });
      const s2 = am("s2", { positionKey: 2, transactionalIds: ["t1"] });
      const t1 = am("t1", {
        kind: "transactional",
        positionKey: 1,
        sourceIds: ["s1", "s2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      const t2 = am("t2", {
        kind: "transactional",
        positionKey: 1,
        sourceIds: ["s1"],
        acceptances: [party("ceum", "accepted")],
      });
      const list = [s1, s2, t1, t2];
      const byId = new Map(list.map((x) => [x.id, x]));
      expect(sessionSupersededSourceIds(t1, byId)).toEqual(["s1"]);
      expect(isSessionSuperseded(t1, byId)).toBe(true);
      expect(isSessionSuperseded(t2, byId)).toBe(false);
      expect(sessionAmendmentStage(t1, byId)).toBe("superseded");
      // Without the other amendments, the stage cannot tell.
      expect(sessionAmendmentStage(t1)).toBe("acceptances");
      // It does not claim s1, and s1 names T2 only.
      expect(sessionReplacedIds(t1, byId)).toEqual([]);
      expect(sessionReplacedIds(t2, byId)).toEqual(["s1"]);
      expect(sessionReplacingIds(s1, byId)).toEqual(["t2"]);
      // s2 still has T1 proposed over it.
      expect(sessionReplacingIds(s2, byId)).toEqual(["t1"]);
      // Only withdrawing it settles it: not the main authors' to wait for.
      expect(sessionFinalVoteBlockers(list)).toEqual({
        undecided: ["t2", "s2"],
        superseded: ["t1"],
        late: [],
        awaitingAuthors: [],
        unpublished: [],
        lapsing: [],
      });
      expect(
        sessionFinalVoteReasons({
          document: { voted: true, status: "published" },
          amendmentsLoaded: true,
          blockers: sessionFinalVoteBlockers(list),
        }).map((reason) => reason.key),
      ).toEqual(["undecided", "superseded"]);
      // "Siguiente" never offers it.
      expect(
        sessionNextAmendmentId(buildSessionQueue([s1, t1, t2]), "t2"),
      ).toBe(null);
      // A member's one, still waiting for the Secretaría: the same.
      const proposed = {
        ...t1,
        admission: "pending" as const,
        validatedAt: null,
        publishedAt: null,
        reviewState: "pending_validation" as const,
        acceptances: [party("ceum", "accepted"), party("upv", "accepted")],
      };
      const withProposed = new Map(byId).set("t1", proposed);
      expect(sessionAmendmentStage(proposed, withProposed)).toBe("superseded");
      // Withdrawn or turned down: closed, nothing to settle.
      expect(isSessionSuperseded({ ...t1, status: "withdrawn" }, byId)).toBe(
        false,
      );
      expect(
        isSessionSuperseded(
          { ...t1, acceptances: [party("upv", "rejected")] },
          byId,
        ),
      ).toBe(false);
    });

    it("says a transactional closed on its own and why", () => {
      // T5 over s1 and s2 still waited for UPV when s1 was withdrawn: in the
      // same moment the server closed T5 (withdrawn, no outcome note: the
      // console puts the reason into words).
      const at = "2026-01-02T10:00:00.000Z";
      const s1 = am("s1", {
        status: "withdrawn",
        decidedAt: at,
        transactionalIds: ["t5"],
      });
      const s2 = am("s2", { transactionalIds: ["t5"] });
      const t5 = am("t5", {
        kind: "transactional",
        status: "withdrawn",
        decidedAt: "2026-01-02T10:00:00Z",
        outcomeNote: null,
        sourceIds: ["s1", "s2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      const byId = new Map([s1, s2, t5].map((x) => [x.id, x]));
      expect(sessionClosingSourceIds(t5, byId)).toEqual(["s1"]);
      expect(sessionAmendmentStage(t5, byId)).toBe("closed");
      // Without the other amendments, the stage cannot tell.
      expect(sessionAmendmentStage(t5)).toBe("withdrawn");
      // It cannot come back: what it grouped is no longer all open.
      expect(isSessionReopenable(t5, byId)).toBe(false);
      // Incorporated by the main presenter's acceptance in that moment: the
      // same.
      const incorporated = new Map(byId)
        .set("s1", { ...s1, status: "submitted", decidedAt: null })
        .set("s2", {
          ...s2,
          status: "approved",
          approvalMethod: "proponent",
          decidedAt: at,
        });
      expect(sessionClosingSourceIds(t5, incorporated)).toEqual(["s2"]);
      // Withdrawn earlier by whoever proposed it: an ordinary withdrawal.
      const earlier = { ...t5, decidedAt: "2026-01-02T09:00:00Z" };
      expect(sessionClosingSourceIds(earlier, byId)).toEqual([]);
      expect(sessionAmendmentStage(earlier, byId)).toBe("withdrawn");
      // The source was reopened since: nothing to name.
      expect(
        sessionClosingSourceIds(
          t5,
          new Map(byId).set("s1", { ...s1, status: "submitted" }),
        ),
      ).toEqual([]);
      // Reopened and settled again later: the instants no longer match, and
      // without the server naming the closure it reads as a withdrawal.
      const settledAgain = new Map(byId).set("s1", {
        ...s1,
        decidedAt: "2026-01-02T11:00:00Z",
      });
      expect(sessionClosingSourceIds(t5, settledAgain)).toEqual([]);
      expect(sessionAmendmentStage(t5, settledAgain)).toBe("withdrawn");
      // Turned down by a main author: that is what it says.
      const rejected = {
        ...t5,
        acceptances: [party("ceum", "accepted"), party("upv", "rejected")],
      };
      expect(sessionClosingSourceIds(rejected, byId)).toEqual([]);
      expect(sessionAmendmentStage(rejected, byId)).toBe("turned_down");
      // Still presented, or not a transactional: nothing.
      expect(
        sessionClosingSourceIds({ ...t5, status: "submitted" }, byId),
      ).toEqual([]);
      expect(
        sessionClosingSourceIds(
          { ...s2, status: "withdrawn", decidedAt: at, sourceIds: ["s1"] },
          byId,
        ),
      ).toEqual([]);
    });

    it("says a closed transactional comes back only while it can", () => {
      // T5 over s1 and s2, closed when s1 was withdrawn.
      const at = "2026-01-02T10:00:00.000Z";
      const s1 = am("s1", {
        status: "withdrawn",
        decidedAt: at,
        transactionalIds: ["t5"],
      });
      const s2 = am("s2", { transactionalIds: ["t5"] });
      const t5 = am("t5", {
        kind: "transactional",
        status: "withdrawn",
        decidedAt: at,
        sourceIds: ["s1", "s2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      const byId = new Map([s1, s2, t5].map((x) => [x.id, x]));
      // s2 still open: reopening s1 brings it back, until the final vote.
      expect(isSessionClosureReversible(t5, byId, false)).toBe(true);
      expect(isSessionClosureReversible(t5, byId, true)).toBe(false);
      // s2 approved later, at another instant: reopening s1 alone does not.
      const s2Approved = new Map(byId).set("s2", {
        ...s2,
        status: "approved",
        decidedAt: "2026-01-02T11:00:00.000Z",
      });
      expect(sessionClosingSourceIds(t5, s2Approved)).toEqual(["s1"]);
      expect(isSessionClosureReversible(t5, s2Approved, false)).toBe(false);
      // Both settled in that same moment: both named, both reopen it.
      const both = new Map(byId).set("s2", {
        ...s2,
        status: "inadmissible",
        decidedAt: at,
      });
      expect(sessionClosingSourceIds(t5, both)).toEqual(["s1", "s2"]);
      expect(isSessionClosureReversible(t5, both, false)).toBe(true);
      // Not closed on its own: nothing to say.
      expect(
        isSessionClosureReversible(
          { ...t5, decidedAt: "2026-01-02T09:00:00Z" },
          byId,
          false,
        ),
      ).toBe(false);
    });

    it("names the transactional that got ahead of a lapsed one", () => {
      // T1 and T2 both group s1. T2 was accepted by everyone and validated
      // first: s1 turned transacted and, in that same moment, the server let
      // T1 lapse (no outcome note).
      const at = "2026-01-02T10:00:00.000Z";
      const s1 = am("s1", {
        status: "transacted",
        decidedAt: at,
        transactionalIds: ["t1", "t2"],
      });
      const s2 = am("s2", { transactionalIds: ["t1"] });
      const t1 = am("t1", {
        kind: "transactional",
        status: "lapsed",
        decidedAt: "2026-01-02T10:00:00Z",
        sourceIds: ["s1", "s2"],
        acceptances: [party("ceum", "accepted"), party("upv", "pending")],
      });
      const t2 = am("t2", {
        kind: "transactional",
        sourceIds: ["s1"],
        acceptances: [party("ceum", "accepted")],
      });
      const byId = new Map([s1, s2, t1, t2].map((x) => [x.id, x]));
      expect(sessionLapsingTransactionalIds(t1, byId)).toEqual(["t2"]);
      // Still a lapsed amendment: the badge keeps its status.
      expect(sessionAmendmentStage(t1, byId)).toBe("lapsed");
      // The Mesa declared it lapsed at another moment: nothing to name.
      expect(
        sessionLapsingTransactionalIds(
          { ...t1, decidedAt: "2026-01-02T12:00:00Z" },
          byId,
        ),
      ).toEqual([]);
      // What it grouped is not loaded: nothing to name either.
      expect(sessionLapsingTransactionalIds(t1, new Map([["t1", t1]]))).toEqual(
        [],
      );
      // The transactional that replaced s1 is not loaded: kept by id, it
      // may be the one, but never the lapsed one itself.
      expect(
        sessionLapsingTransactionalIds(
          t1,
          new Map([
            ["s1", s1],
            ["t1", t1],
          ]),
        ),
      ).toEqual(["t2"]);
      // Turned down by a main author, or not lapsed: not this.
      expect(
        sessionLapsingTransactionalIds(
          { ...t1, acceptances: [party("upv", "rejected")] },
          byId,
        ),
      ).toEqual([]);
      expect(
        sessionLapsingTransactionalIds({ ...t1, status: "withdrawn" }, byId),
      ).toEqual([]);
      expect(
        sessionLapsingTransactionalIds(
          { ...s2, status: "lapsed", decidedAt: at, sourceIds: ["s1"] },
          byId,
        ),
      ).toEqual([]);
    });

    it("tells what a transactional replaced and what replaced an amendment", () => {
      const s1 = am("s1", { status: "transacted", transactionalIds: ["t2"] });
      const s2 = am("s2", { transactionalIds: ["tx", "t2"] });
      const t2 = am("t2", {
        kind: "transactional",
        sourceIds: ["s1", "s2", "gone"],
        acceptances: [party("ceum", "accepted")],
      });
      const tx = am("tx", {
        kind: "transactional",
        status: "rejected",
        sourceIds: ["s2"],
        acceptances: [party("upv", "rejected")],
      });
      const byId = new Map([s1, s2, t2, tx].map((x) => [x.id, x]));
      expect(sessionReplacedIds(t2, byId)).toEqual(["s1"]);
      // The one turned down never replaces anything.
      expect(sessionReplacingIds(s2, byId)).toEqual(["t2"]);
      expect(sessionReplacingIds(s1, byId)).toEqual(["t2"]);
      // Not loaded: kept, it may be the one.
      expect(
        sessionReplacingIds({ ...s1, transactionalIds: ["zz"] }, byId),
      ).toEqual(["zz"]);
    });
  });

  describe("the main presenter's answer", () => {
    const can = (over: Partial<AmendmentDto["can"]>) => ({
      ...a1.can,
      moderate: false,
      ...over,
    });
    const answerable = am("p", { can: can({ position: true }) });
    const none = { waitsPublication: false };

    it("is recorded only on published amendments, until the final vote", () => {
      expect(sessionPositionMenu(answerable, "vote", false)).toEqual(none);
      expect(sessionPositionMenu(answerable, "incorporate", false)).toEqual(
        none,
      );
      // After the final vote nothing changes.
      expect(sessionPositionMenu(answerable, "vote", true)).toBe(null);
      // Nobody here may record it.
      expect(
        sessionPositionMenu(am("p", { can: can({}) }), "vote", false),
      ).toBe(null);
      // Decided, except an incorporated one: changing its answer takes it
      // out of the text again.
      // A rejected one is answered too (2026-11-21), without effect.
      expect(
        sessionPositionMenu(
          { ...answerable, status: "rejected" },
          "vote",
          false,
        ),
      ).toMatchObject({ waitsPublication: false });
      expect(
        sessionPositionMenu(
          { ...answerable, status: "withdrawn" },
          "vote",
          false,
        ),
      ).toBe(null);
      expect(
        sessionPositionMenu(
          { ...answerable, status: "approved", approvalMethod: "proponent" },
          "incorporate",
          false,
        ),
      ).toEqual(none);
      // Approved by the assembly: the answer may still change, under either
      // rule, and accepting is never blocked (it changes nothing else).
      for (const rule of ["vote", "incorporate"] as const) {
        const approved = {
          ...answerable,
          status: "approved" as const,
          approvalMethod: "vote" as const,
        };
        expect(sessionPositionMenu(approved, rule, false)).toEqual(none);
        expect(sessionPositionMenu(approved, rule, true)).toBe(null);
        expect(
          sessionPositionMenu({ ...approved, can: can({}) }, rule, false),
        ).toBe(null);
      }
      // Not validated, or late and not admitted: not the presenter's yet.
      expect(
        sessionPositionMenu(
          unvalidated("u", { can: can({ moderate: true }) }),
          "vote",
          false,
        ),
      ).toBe(null);
      expect(
        sessionPositionMenu(
          { ...a4, can: can({ moderate: true }) },
          "vote",
          false,
        ),
      ).toBe(null);
    });

    it("waits for the Secretaría to publish a private one", () => {
      const hidden = am("h", {
        publishedAt: null,
        reviewState: "validated",
        can: can({ moderate: true }),
      });
      // The Mesa sees it disabled: every answer waits for publication,
      // under either rule.
      expect(sessionPositionMenu(hidden, "incorporate", false)).toEqual({
        waitsPublication: true,
      });
      expect(sessionPositionMenu(hidden, "vote", false)).toEqual({
        waitsPublication: true,
      });
      // Unless the server takes the answer already: an office of the CEA
      // presents the document, and its main presenter reads it validated.
      for (const rule of ["vote", "incorporate"] as const) {
        expect(
          sessionPositionMenu(
            { ...hidden, can: can({ position: true }) },
            rule,
            false,
          ),
        ).toEqual({ waitsPublication: false });
      }
      // Nobody else is shown anything.
      expect(
        sessionPositionMenu({ ...hidden, can: can({}) }, "vote", false),
      ).toBe(null);
      expect(sessionPositionMenu(hidden, "vote", true)).toBe(null);
      // A transactional some main author has not accepted: not yet.
      expect(
        sessionPositionMenu(
          {
            ...hidden,
            kind: "transactional",
            acceptances: [
              {
                member: { id: "m", acronym: "M", name: "M", kind: "asociado" },
                role: "author",
                decision: "pending",
                decidedAt: null,
                recordedBy: "party" as const,
              },
            ],
          },
          "vote",
          false,
        ),
      ).toBe(null);
    });

    it("says when the Mesa recorded it for the main presenter", () => {
      const position = (
        value: "accept" | "pending",
        recordedBy: "presenter" | "mesa",
      ) => ({ position: value, comment: null, recordedBy, updatedAt: "" });
      expect(isSessionPositionByMesa(position("accept", "mesa"))).toBe(true);
      expect(isSessionPositionByMesa(position("accept", "presenter"))).toBe(
        false,
      );
      // Set back to pending: nobody answered.
      expect(isSessionPositionByMesa(position("pending", "mesa"))).toBe(false);
      expect(isSessionPositionByMesa(null)).toBe(false);
    });
  });

  describe("main authors", () => {
    const m = (id: string) => ({
      id,
      acronym: id,
      name: id,
      kind: "asociado" as const,
    });

    // The main author itself: amendmentMainAuthor (workspace.test.ts).
    it("lists the main author of each source as a party", () => {
      const x = am("x", { authors: [m("A"), m("B")] });
      const y = am("y", { authors: [m("B"), m("C")], mainAuthorId: "C" });
      const z = am("z", { authors: [m("A")] });
      const parties = sessionTransactionalParties([x, y, z]);
      expect(parties.map((p) => [p.member.id, p.sourceIds])).toEqual([
        ["A", ["x", "z"]],
        ["C", ["y"]],
      ]);
      const t = am("t", { kind: "transactional", sourceIds: ["x", "y", "z"] });
      const byId = new Map([x, y, z].map((a) => [a.id, a]));
      expect(sessionPartySourceIds(t, "A", byId)).toEqual(["x", "z"]);
      expect(sessionPartySourceIds(t, "B", byId)).toEqual([]);
    });

    it("asks the originals' main authors through a transactional (2026-11-20)", () => {
      const original = am("uex1", { authors: [m("UEX")] });
      const t12 = am("t12", {
        kind: "transactional",
        sourceIds: ["uex1"],
        authors: [m("UCO")],
      });
      const byId = new Map([original, t12].map((a) => [a.id, a]));
      expect(
        sessionTransactionalParties([t12], byId).map((p) => [
          p.member.id,
          p.sourceIds,
        ]),
      ).toEqual([["UEX", ["uex1"]]]);
      // Without the document's amendments it reads the source itself.
      expect(
        sessionTransactionalParties([t12]).map((p) => p.member.id),
      ).toEqual(["UCO"]);
    });
  });

  describe("debate", () => {
    it("says where an amendment stands", () => {
      const stage = (over: Partial<AmendmentDto>) =>
        sessionAmendmentStage(am("s", over));
      expect(stage({})).toBe("open");
      expect(stage({ admission: "pending", late: true })).toBe("late");
      expect(
        stage({
          kind: "transactional",
          acceptances: [
            {
              member: { id: "m", acronym: "M", name: "M", kind: "asociado" },
              role: "author",
              decision: "pending",
              decidedAt: null,
              recordedBy: "party" as const,
            },
          ],
        }),
      ).toBe("acceptances");
      expect(stage({ status: "approved" })).toBe("approved");
      expect(stage({ status: "transacted" })).toBe("transacted");
      expect(stage({ reviewState: "pending_authors" })).toBe(
        "awaiting_authors",
      );
      // Accepted by the main presenter of a document that incorporates
      // accepted amendments: in the text without a vote.
      expect(stage({ status: "approved", approvalMethod: "proponent" })).toBe(
        "incorporated",
      );
      expect(stage({ status: "approved", approvalMethod: "vote" })).toBe(
        "approved",
      );
      expect(
        isSessionIncorporated(
          am("i", { status: "approved", approvalMethod: "proponent" }),
        ),
      ).toBe(true);
      expect(
        isSessionIncorporated(am("i", { approvalMethod: "proponent" })),
      ).toBe(false);
      expect(
        stage({ admission: "pending", reviewState: "pending_validation" }),
      ).toBe("awaiting_validation");
      expect(
        stage({ status: "draft", reviewState: "correction_requested" }),
      ).toBe("correction_requested");
    });

    it("picks the next amendment the Mesa can decide", () => {
      // a3 (0.1), a1 + a2 (1.1, one cluster), d1 decided, u1 unvalidated,
      // a4 late and not admitted yet.
      const d1 = am("d1", { status: "approved", positionKey: 1.5 });
      const u1 = unvalidated("u1", { positionKey: 1.6 });
      const q = buildSessionQueue([a1, a2, a3, a4, d1, u1]);
      expect(sessionNextAmendmentId(q, null)).toBe("a3");
      expect(sessionNextAmendmentId(q, "a3")).toBe("a1");
      expect(sessionNextAmendmentId(q, "a1")).toBe("a2");
      // After the last one, back to those skipped before it.
      expect(sessionNextAmendmentId(q, "a2")).toBe("a3");
      // From a decided one, the next open one after it.
      expect(sessionNextAmendmentId(q, "d1")).toBe("a3");
      expect(sessionNextAmendmentId(q, "a4")).toBe("a3");
      // Late, unvalidated and decided ones are never offered.
      expect(
        sessionNextAmendmentId(buildSessionQueue([a4, d1, u1]), null),
      ).toBe(null);
      // Nothing else left.
      expect(sessionNextAmendmentId(buildSessionQueue([a3, d1]), "a3")).toBe(
        null,
      );
    });

    it("goes from a transacted amendment to the transactional replacing it", () => {
      // s1 (1) was transacted into t1, which edits an earlier passage (0.5);
      // a3 (0.1) comes first in the text.
      const s1 = am("s1", {
        status: "transacted",
        positionKey: 1,
        transactionalIds: ["t1"],
      });
      const t1 = am("t1", {
        kind: "transactional",
        positionKey: 0.5,
        sourceIds: ["s1"],
      });
      const q = buildSessionQueue([a3, t1, s1]);
      expect(sessionNextAmendmentId(q, "s1")).toBe("t1");
      // From the transactional on, the usual order.
      expect(sessionNextAmendmentId(q, "t1")).toBe("a3");
      // Once the transactional is decided, back to the usual order.
      const decided = { ...t1, status: "approved" as const };
      expect(
        sessionNextAmendmentId(buildSessionQueue([a3, decided, s1]), "s1"),
      ).toBe("a3");
    });

    it("skips private amendments the actor cannot publish", () => {
      // p1 (0.5) is validated but private: the projection cannot show it.
      const p1 = am("p1", {
        positionKey: 0.5,
        publishedAt: null,
        reviewState: "validated",
      });
      const canPublish = { ...p1, can: { ...p1.can, publish: true } };
      expect(isSessionOpen(p1)).toBe(true);
      expect(isSessionDebatable(p1)).toBe(false);
      expect(isSessionDebatable(canPublish)).toBe(true);
      // Nobody decides or transacts it while it is private.
      expect(isSessionDecidable(canPublish)).toBe(false);
      expect(isSessionDecidable(a3)).toBe(true);
      expect(isSessionTransactable(canPublish)).toBe(false);
      expect(isSessionTransactable(a3)).toBe(true);
      const hidden2 = {
        ...a2,
        publishedAt: null,
        reviewState: "validated" as const,
      };
      const cluster = buildSessionQueue([a1, hidden2]).entries[0];
      expect(cluster?.type === "cluster" ? cluster.openIds : null).toEqual([
        "a1",
      ]);

      // A plain moderator goes from a3 straight to a1.
      expect(
        sessionNextAmendmentId(buildSessionQueue([a1, a3, p1]), "a3"),
      ).toBe("a1");
      expect(sessionNextAmendmentId(buildSessionQueue([p1]), null)).toBe(null);
      // Whoever can publish it is offered it (publish, then debate).
      expect(
        sessionNextAmendmentId(buildSessionQueue([a1, a3, canPublish]), "a3"),
      ).toBe("p1");
      // Nor is it approved in bulk by assent.
      const accept = {
        position: "accept" as const,
        recordedBy: "presenter" as const,
        comment: null,
        updatedAt: "",
      };
      expect(
        sessionAssentPlan([{ ...canPublish, position: accept }]).ready,
      ).toEqual([]);
    });

    it("never lapses a late amendment the assembly has not agreed to treat", () => {
      const approved = { ...a3, status: "approved" as const };
      const offer = sessionLapseOffer(approved, [approved, a4], [], {
        overlapsWithApproved: [],
        incompatible: ["a4"],
      });
      expect(offer.lapse).toEqual([]);
      const admitted = { ...a4, admission: "admitted" as const };
      expect(
        sessionLapseOffer(approved, [approved, admitted], [], {
          overlapsWithApproved: [],
          incompatible: ["a4"],
        }).lapse,
      ).toEqual(["a4"]);
    });

    it("finds the next agenda item and its only document", () => {
      const item = (id: string, order: number) => ({
        id,
        slug: id,
        parentId: null,
        title: id,
        description: null,
        order,
        acceptsSubmissions: false,
        submissionKinds: [],
        voted: false,
        auto: false,
        generatedForDocumentId: null,
        titleHidden: false,
        unlisted: false,
        publicTitleHidden: false,
        titleCustom: false,
        updatedAt: "",
      });
      const doc = (id: string, agendaItemId: string, status: string) =>
        ({ id, agendaItemId, status }) as unknown as DocumentSummaryDto;
      const rows = buildSessionAgendaRows(
        [item("i1", 0), item("i2", 1), item("i3", 2)],
        [
          doc("d1", "i2", "published"),
          doc("d2", "i2", "draft"),
          doc("d3", "i3", "published"),
          doc("d4", "i3", "published"),
        ],
      );
      const target = (current: string | null) => {
        const next = sessionNextAgendaTarget(rows, current);
        return next ? [next.row.item.id, next.document?.id ?? null] : null;
      };
      expect(target(null)).toEqual(["i1", null]);
      expect(target("i1")).toEqual(["i2", "d1"]);
      // Two published documents: the Mesa chooses.
      expect(target("i2")).toEqual(["i3", null]);
      expect(target("i3")).toBe(null);
      expect(target("missing")).toEqual(["i1", null]);

      // Within an item, the next published document, then nothing.
      const i3 = rows.find((row) => row.item.id === "i3");
      expect(sessionItemDocuments(i3).map((document) => document.id)).toEqual([
        "d3",
        "d4",
      ]);
      expect(sessionNextItemDocument(i3, "d3")?.id).toBe("d4");
      expect(sessionNextItemDocument(i3, "d4")).toBe(null);
      expect(sessionNextItemDocument(i3, null)).toBe(null);
      // A draft is never debated, nor is a document of another item.
      const i2 = rows.find((row) => row.item.id === "i2");
      expect(sessionItemDocuments(i2).map((document) => document.id)).toEqual([
        "d1",
      ]);
      expect(sessionNextItemDocument(i2, "d1")).toBe(null);
      expect(sessionNextItemDocument(i2, "d3")).toBe(null);
    });

    it("explains why the final vote waits", () => {
      type Input = Parameters<typeof sessionFinalVoteReasons>[0];
      const blockers = sessionFinalVoteBlockers([a1]);
      const reasons = (over: Partial<Input>) =>
        sessionFinalVoteReasons({
          document: { voted: true, status: "published" },
          amendmentsLoaded: true,
          blockers,
          ...over,
        }).map((reason) => reason.key);
      expect(reasons({ document: null })).toEqual([]);
      expect(
        reasons({ document: { voted: false, status: "published" } }),
      ).toEqual(["notVoted"]);
      expect(reasons({ document: { voted: true, status: "draft" } })).toEqual([
        "notPublished",
      ]);
      expect(reasons({ amendmentsLoaded: false })).toEqual([
        "amendmentsLoading",
      ]);
      expect(reasons({})).toEqual(["undecided"]);
      const decided = { ...a1, status: "approved" as const };
      expect(
        reasons({ blockers: sessionFinalVoteBlockers([decided]) }),
      ).toEqual([]);
    });
  });

  it("says connecting until the first connection", () => {
    expect(sessionConnectionState(false, false, false)).toBe("connecting");
    expect(sessionConnectionState(true, false, false)).toBe("live");
    expect(sessionConnectionState(false, true, false)).toBe("polling");
    expect(sessionConnectionState(false, false, true)).toBe("offline");
    expect(sessionConnectionState(true, true, true)).toBe("live");
  });

  it("turns the console's badge amber while a read has not recovered", () => {
    expect(consoleConnectionState("live", false)).toBe("live");
    expect(consoleConnectionState("live", true)).toBe("stale");
    // Polling with a read that failed: the polls fail too, so it is not
    // «Se actualiza periódicamente» but «Sin conexión · …».
    expect(consoleConnectionState("polling", false)).toBe("polling");
    expect(consoleConnectionState("polling", true)).toBe("staleOffline");
    expect(isConsoleStale("staleOffline")).toBe(true);
    expect(isConsoleStale("stale")).toBe(true);
    expect(isConsoleStale("polling")).toBe(false);
    // Offline and connecting say more than a failed read.
    expect(consoleConnectionState("offline", true)).toBe("offline");
    expect(consoleConnectionState("connecting", true)).toBe("connecting");
  });

  describe("speaking turns", () => {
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
      agendaItemId: null,
      amendmentId: null,
      noted: false,
      status: "waiting",
      position: 0,
      startedAt: null,
      endedAt: null,
      limitSeconds: null,
      priority: false,
      createdAt: "2026-01-01T10:00:00Z",
      updatedAt: "2026-01-01T10:00:00Z",
      ...over,
    });

    it("splits who speaks, who waits and who spoke", () => {
      const view = sessionSpeakers([
        turn("c", { position: 2 }),
        turn("a", { position: 0 }),
        turn("b", { position: 1 }),
        turn("tie", { position: 1, createdAt: "2026-01-01T11:00:00Z" }),
        turn("s", { status: "speaking", startedAt: "2026-01-01T10:05:00Z" }),
        turn("d1", {
          status: "done",
          startedAt: "2026-01-01T10:00:00Z",
          endedAt: "2026-01-01T10:02:00Z",
        }),
        turn("d2", {
          status: "done",
          startedAt: "2026-01-01T10:02:00Z",
          endedAt: "2026-01-01T10:04:30Z",
        }),
        turn("x", { status: "cancelled" }),
      ]);
      expect(view.speaking?.id).toBe("s");
      expect(view.waiting.map((x) => x.id)).toEqual(["a", "b", "tie", "c"]);
      expect(view.done.map((x) => x.id)).toEqual(["d2", "d1"]);
      expect(sessionTurnDuration(view.done[0]!)).toBe(150);
      expect(sessionTurnDuration(turn("w"))).toBe(null);
      expect(sessionSpeakers([]).speaking).toBe(null);
    });

    it("moves a waiting turn one place", () => {
      const waiting = [turn("a"), turn("b"), turn("c")];
      expect(sessionTurnMoveIndex(waiting, "b", -1)).toBe(0);
      expect(sessionTurnMoveIndex(waiting, "b", 1)).toBe(2);
      expect(sessionTurnMoveIndex(waiting, "a", -1)).toBe(null);
      expect(sessionTurnMoveIndex(waiting, "c", 1)).toBe(null);
      expect(sessionTurnMoveIndex(waiting, "zz", 1)).toBe(null);
    });

    it("adds clicks made while a move is under way (SAL-2)", () => {
      const waiting = [turn("a"), turn("b"), turn("c"), turn("d")];
      // «d» is already on its way to 2: one more up takes it to 1, then 0.
      expect(sessionTurnMoveIndex(waiting, "d", -1, 2)).toBe(1);
      expect(sessionTurnMoveIndex(waiting, "d", -1, 0)).toBe(null);
      expect(sessionTurnMoveIndex(waiting, "a", 1, 3)).toBe(null);
    });

    it("times the current speaker", () => {
      const start = "2026-01-01T10:00:00Z";
      const at = (iso: string) => new Date(iso).getTime();
      expect(sessionElapsedSeconds(start, at("2026-01-01T10:01:05.900Z"))).toBe(
        65,
      );
      // The client clock may run behind the server's.
      expect(sessionElapsedSeconds(start, at("2026-01-01T09:59:58Z"))).toBe(0);
      expect(sessionElapsedSeconds(null, Date.now())).toBe(0);
      expect(sessionElapsedSeconds("nonsense", Date.now())).toBe(0);
      expect(sessionFormatDuration(0)).toBe("0:00");
      expect(sessionFormatDuration(65)).toBe("1:05");
      expect(sessionFormatDuration(3725)).toBe("1:02:05");
    });

    it("names who a turn is for", () => {
      expect(sessionTurnWho(turn("ceum", { speaker: " Ana Pérez " }))).toBe(
        "CEUM (Ana Pérez)",
      );
      expect(sessionTurnWho(turn("ceum"))).toBe("CEUM");
      expect(sessionTurnWho(turn("x", { member: null, speaker: "Ana" }))).toBe(
        "Ana",
      );
      expect(sessionTurnWho(turn("x", { member: null, speaker: "  " }))).toBe(
        null,
      );
    });

    it("knows which live events touch the turns", () => {
      const event = (entityType: string, type = "changed") => ({
        entityType,
        entityId: "x",
        type,
      });
      expect(isSessionSpeakersEvent(event("speakers"))).toBe(true);
      expect(isSessionSpeakersEvent(event("speaking_turn"))).toBe(false);
      // The live state moves the Mesa's list only with its agenda item
      // (sessionLiveMoved), not on every move of the debate.
      expect(isSessionSpeakersEvent(event("live", "live_changed"))).toBe(false);
      expect(isSessionSpeakersEvent(event("assembly", "poll"))).toBe(true);
      expect(isSessionSpeakersEvent(event("amendment"))).toBe(false);
    });

    it("refetches the speakers and the progress only when the debate moves on", () => {
      const at = (agendaItemId: string | null, documentId: string | null) => ({
        agendaItemId,
        documentId,
      });
      // The first read: the first loads fetch both anyway.
      expect(sessionLiveMoved(undefined, at("i1", "d1"))).toEqual({
        speakers: false,
        progress: false,
      });
      // Another amendment or vote of the same document on screen.
      expect(sessionLiveMoved(at("i1", "d1"), at("i1", "d1"))).toEqual({
        speakers: false,
        progress: false,
      });
      // Another document of the same item: projected for the first time.
      expect(sessionLiveMoved(at("i1", "d1"), at("i1", "d2"))).toEqual({
        speakers: false,
        progress: true,
      });
      // Another agenda item: its own turns.
      expect(sessionLiveMoved(at("i1", "d1"), at("i2", null))).toEqual({
        speakers: true,
        progress: true,
      });
      expect(sessionLiveMoved(at(null, null), at("i1", null))).toEqual({
        speakers: true,
        progress: true,
      });
    });

    it("refetches the progress only with what its rule reads", () => {
      const event = (
        entityType: string,
        entityId = "x",
        documentId?: string,
      ) => ({ entityType, entityId, ...(documentId ? { documentId } : {}) });
      // Kept: the sheet's marks, documents, items, item votes, the final vote.
      expect(affectsSessionProgress(event("control_sheet"), null)).toBe(true);
      expect(affectsSessionProgress(event("document", "d1", "d1"), null)).toBe(
        true,
      );
      expect(affectsSessionProgress(event("agenda_item"), null)).toBe(true);
      expect(affectsSessionProgress(event("assembly"), null)).toBe(true);
      expect(affectsSessionProgress(event("vote", "v1"), null)).toBe(true);
      expect(affectsSessionProgress(event("vote", "fv", "d1"), "fv")).toBe(
        true,
      );
      // Dropped: an amendment's vote, the live state, amendments.
      expect(affectsSessionProgress(event("vote", "v2", "d1"), "fv")).toBe(
        false,
      );
      expect(affectsSessionProgress(event("vote", "v2", "d1"), null)).toBe(
        false,
      );
      expect(affectsSessionProgress(event("live"), null)).toBe(false);
      expect(affectsSessionProgress(event("amendment", "a1", "d1"), null)).toBe(
        false,
      );
    });
  });
});

describe("pending transactionals over an amendment (SES-3)", () => {
  const member = (id: string) => ({
    id,
    acronym: id.toUpperCase(),
    name: id,
    kind: "asociado" as const,
  });
  const party = (id: string, decision: "pending" | "accepted") => ({
    member: member(id),
    role: "author" as const,
    decision,
    decidedAt: null,
    recordedBy: "party" as const,
  });
  const accept = {
    position: "accept" as const,
    recordedBy: "presenter" as const,
    comment: null,
    updatedAt: "",
  };
  // T9 merges x1 and y1 and waits for UPV: proposed by a member, not
  // published yet, so it has no code.
  const t9 = am("t9", {
    kind: "transactional",
    code: null,
    positionKey: 1.1,
    admission: "pending",
    validatedAt: null,
    publishedAt: null,
    reviewState: "pending_authors",
    sourceIds: ["x1", "y1"],
    ops: [rep("b2", 3, 15, "choza era muy")],
    acceptances: [party("ugr", "accepted"), party("upv", "pending")],
  });
  // UGR 3: accepted by the presenter, with T9 over it.
  const x1 = am("x1", {
    ops: [rep("b2", 3, 7, "choza")],
    positionKey: 1.1,
    position: accept,
    transactionalIds: ["t9"],
  });
  // UPV 2: not accepted by the presenter, also under T9.
  const y1 = am("y1", {
    ops: [rep("b2", 3, 7, "cabaña")],
    positionKey: 1.1,
    transactionalIds: ["t9"],
  });
  // Clashes with T9 (which stays out of the batch) but not with x1.
  const x3 = am("x3", {
    ops: [rep("b2", 11, 17, "enorme")],
    positionKey: 1.2,
    position: accept,
  });
  // Elsewhere in the text: nothing in its way.
  const x4 = am("x4", {
    ops: [rep("b1", 3, 7, "perro")],
    positionKey: 0.1,
    position: accept,
    transactionalIds: ["draft"],
  });
  const draft = am("draft", {
    kind: "transactional",
    status: "draft",
    sourceIds: ["x4"],
    ops: [rep("b1", 3, 7, "loro")],
    submittedAt: null,
    validatedAt: null,
    publishedAt: null,
    reviewState: null,
  });
  const list = [t9, x1, y1, x3, x4, draft];
  const byId = new Map(list.map((amendment) => [amendment.id, amendment]));

  it("names the presented transactionals settling it would withdraw", () => {
    expect(sessionPendingTransactionalIds(x1, byId)).toEqual(["t9"]);
    expect(sessionPendingTransactionalIds(y1, byId)).toEqual(["t9"]);
    // A draft is not withdrawn by the server, nor counted here.
    expect(sessionPendingTransactionalIds(x4, byId)).toEqual([]);
    // Nothing once it is decided, nor once T9 replaced it.
    expect(
      sessionPendingTransactionalIds({ ...x1, status: "approved" }, byId),
    ).toEqual([]);
    const replacing = {
      ...t9,
      validatedAt: "2026-01-01T00:00:00Z",
      reviewState: "published" as const,
      acceptances: [party("ugr", "accepted"), party("upv", "accepted")],
    };
    const replaced = new Map(byId).set("t9", replacing);
    expect(
      sessionPendingTransactionalIds({ ...x1, status: "transacted" }, replaced),
    ).toEqual([]);
    // Withdrawn already (a main author said no, or the Mesa withdrew it).
    const closed = new Map(byId).set("t9", { ...t9, status: "withdrawn" });
    expect(sessionPendingTransactionalIds(x1, closed)).toEqual([]);
  });

  it("says who a transactional waits for", () => {
    expect(sessionTransactionalWaitsFor(t9)).toEqual({
      members: [member("upv")],
      validation: false,
    });
    expect(
      sessionTransactionalWaitsFor({
        ...t9,
        acceptances: [party("ugr", "accepted"), party("upv", "accepted")],
      }),
    ).toEqual({ members: [], validation: true });
    // The Mesa's own: validated at once, waiting for the parties.
    expect(
      sessionTransactionalWaitsFor({
        ...t9,
        validatedAt: "2026-01-01T00:00:00Z",
        acceptances: [party("ugr", "accepted"), party("upv", "accepted")],
      }),
    ).toEqual({ members: [], validation: false });
  });

  it("leaves them and what clashes with them out of bulk assent", () => {
    const plan = sessionAssentPlan(list);
    expect(plan.ready.map((x) => x.id)).toEqual(["x4"]);
    expect(
      plan.skipped.map((x) => [x.amendment.id, x.reason, x.conflictsWith]),
    ).toEqual([
      ["x1", "transactional_pending", ["t9"]],
      ["x3", "transactional_clash", ["t9"]],
    ]);
  });

  it("keeps the batch as before once the transactional is gone", () => {
    const withdrawn = { ...t9, status: "withdrawn" as const };
    const plan = sessionAssentPlan([withdrawn, x1, y1, x3, x4]);
    expect(plan.ready.map((x) => x.id)).toEqual(["x4", "x1", "x3"]);
    expect(plan.skipped).toEqual([]);
    expect(plan.notAccepted).toEqual([]);
  });

  it("plans a bloc the Mesa picks with the same exclusions (2026-11-19)", () => {
    // Not accepted, yet in the selection: kept out only by T9.
    const plan = sessionAssentPlan(list, ["y1", "x3", "x4"]);
    expect(plan.ready.map((x) => x.id)).toEqual(["x4"]);
    expect(
      plan.skipped.map((x) => [x.amendment.id, x.reason, x.conflictsWith]),
    ).toEqual([
      ["y1", "transactional_pending", ["t9"]],
      ["x3", "transactional_clash", ["t9"]],
    ]);

    // Without T9: the one not accepted goes in, flagged; an accepted one
    // left out of the selection stays out, and a decided one is dropped.
    const withdrawn = { ...t9, status: "withdrawn" as const };
    const decided = { ...x4, status: "approved" as const };
    const bloc = sessionAssentPlan(
      [withdrawn, x1, y1, x3, decided],
      ["y1", "x3", "x4"],
    );
    expect(bloc.ready.map((x) => x.id)).toEqual(["y1", "x3"]);
    expect(bloc.notAccepted).toEqual(["y1"]);
    expect(bloc.skipped).toEqual([]);

    // Two of the selection on the same words: the second waits.
    const clash = sessionAssentPlan([withdrawn, x1, y1], ["x1", "y1"]);
    expect(clash.ready).toHaveLength(1);
    expect(clash.skipped.map((x) => x.reason)).toEqual(["overlap_candidate"]);
  });

  it("asks once for a one-click decision, naming what applies", () => {
    expect(
      sessionSettleConfirm({ notDebated: false, pendingTransactionals: 0 }),
    ).toBeNull();
    expect(
      sessionSettleConfirm({ notDebated: false, pendingTransactionals: 1 }),
    ).toEqual({
      title: "transactional",
      parts: ["transactional"],
      color: "warning",
    });
    expect(
      sessionSettleConfirm({ notDebated: true, pendingTransactionals: 0 }),
    ).toEqual({
      title: "not_debated",
      parts: ["not_debated"],
      color: "primary",
    });
    // Both: one dialog, the debated amendment first.
    expect(
      sessionSettleConfirm({ notDebated: true, pendingTransactionals: 2 }),
    ).toEqual({
      title: "not_debated",
      parts: ["not_debated", "transactional"],
      color: "warning",
    });
  });
});

describe("the members present of a vote", () => {
  const settings = { denominator: "present", tieRule: "rejected" } as const;
  const vote = {
    method: "show_of_hands" as const,
    inFavor: 25,
    against: 3,
    abstentions: 4,
    present: null,
    majority: "two_thirds" as const,
  };

  it("counts an empty field on the latest headcount", () => {
    // Of yesterday's 40 it takes 27: rejected. Typed, today's 32 take 22.
    expect(sessionFillPresent(vote, { present: 40 }, settings).present).toBe(
      40,
    );
    expect(sessionVoteOutcome(vote, settings, { present: 40 })).toMatchObject({
      result: "rejected",
      threshold: 27,
      denominator: 40,
    });
    expect(
      sessionVoteOutcome({ ...vote, present: 32 }, settings, { present: 40 }),
    ).toMatchObject({ result: "approved", threshold: 22, denominator: 32 });
    // Without a headcount the preview stays on the valid votes.
    expect(sessionVoteOutcome(vote, settings)).toMatchObject({
      denominator: 32,
    });
  });
});

describe("agenda item votes", () => {
  const itemVote = (over: Partial<VoteDto> = {}): VoteDto => ({
    id: "v1",
    subjectType: "agenda_item",
    subjectId: "i1",
    method: "show_of_hands",
    inFavor: 30,
    against: 2,
    abstentions: 1,
    blank: 0,
    invalid: 0,
    notCast: 0,
    present: null,
    majority: "simple",
    result: "approved",
    note: null,
    question: "3. Ratificación",
    unanimous: false,
    options: null,
    winningOption: null,
    tieResolution: null,
    winnerOutcome: null,
    ballots: null,
    blocAmendmentIds: null,
    election: null,
    recordedAt: "2026-11-15T10:00:00Z",
    updatedAt: "2026-11-15T10:00:00Z",
    voidedAt: null,
    ...over,
  });
  const row = (
    over: {
      voted?: boolean;
      acceptsSubmissions?: boolean;
      documents?: { voted: boolean; status: DocumentSummaryDto["status"] }[];
    } = {},
  ) => ({
    item: {
      id: "i1",
      voted: over.voted ?? false,
      acceptsSubmissions: over.acceptsSubmissions ?? false,
    },
    documents: over.documents ?? [],
  });

  it("keeps the votes on the item, voided ones too", () => {
    const votes = [
      itemVote({ id: "a" }),
      itemVote({ id: "b", subjectId: "i2" }),
      itemVote({ id: "c", subjectType: "document" }),
      itemVote({ id: "d", voidedAt: "2026-11-15T11:00:00Z" }),
    ];
    expect(sessionItemVotes(votes, "i1").map((vote) => vote.id)).toEqual([
      "a",
      "d",
    ]);
  });

  it("offers a vote of its own unless its documents are voted", () => {
    expect(sessionItemVotePlan(row(), [], "in_session")).toEqual({
      takesVote: true,
      vote: null,
      canRecord: true,
      canChange: true,
      pending: false,
    });
    // A voted document that is presented makes the item voted through it.
    expect(
      sessionItemVotePlan(
        row({ documents: [{ voted: true, status: "published" }] }),
        [],
        "in_session",
      ).takesVote,
    ).toBe(false);
    // Drafts, withdrawn and postponed documents, and unvoted ones, do not.
    expect(
      sessionItemVotePlan(
        row({
          documents: [
            { voted: true, status: "draft" },
            { voted: true, status: "withdrawn" },
            { voted: true, status: "postponed" },
            { voted: false, status: "published" },
          ],
        }),
        [],
        "in_session",
      ).takesVote,
    ).toBe(true);
    // Nor a container, whose documents hang from their own sub-items.
    expect(
      sessionItemVotePlan(row({ acceptsSubmissions: true }), [], "in_session")
        .takesVote,
    ).toBe(false);
  });

  it("makes a flagged item's vote the next step until one is in force", () => {
    expect(
      sessionItemVotePlan(row({ voted: true }), [], "in_session").pending,
    ).toBe(true);
    const plan = sessionItemVotePlan(
      row({ voted: true }),
      [
        itemVote({ id: "a", recordedAt: "2026-11-15T10:00:00Z" }),
        itemVote({ id: "b", recordedAt: "2026-11-15T10:05:00Z" }),
      ],
      "in_session",
    );
    expect(plan.pending).toBe(false);
    expect(plan.vote?.id).toBe("b");
    // A voided vote gives nothing: the item is pending again.
    const voided = sessionItemVotePlan(
      row({ voted: true }),
      [itemVote({ voidedAt: "2026-11-15T10:10:00Z" })],
      "in_session",
    );
    expect(voided.vote).toBeNull();
    expect(voided.pending).toBe(true);
  });

  it("records only while the assembly is convened or in session", () => {
    for (const status of ["draft", "closed", null] as const) {
      const plan = sessionItemVotePlan(row({ voted: true }), [], status);
      expect(plan.canRecord).toBe(false);
      expect(plan.pending).toBe(false);
    }
    expect(sessionItemVotePlan(row(), [], "convened").canRecord).toBe(true);
    expect(sessionItemVotePlan(row(), [], "closed").canChange).toBe(false);
    expect(sessionItemVotePlan(row(), [], "convened").canChange).toBe(true);
  });

  it("ignores votes on an item voted through its documents", () => {
    const plan = sessionItemVotePlan(
      row({ documents: [{ voted: true, status: "published" }] }),
      [itemVote()],
      "in_session",
    );
    expect(plan.vote).toBeNull();
    expect(plan.canRecord).toBe(false);
  });
});

describe("late amendments in a transactional (2026-11-19)", () => {
  const late = am("ull1", { late: true, admission: "pending" });
  const onTime = am("um3", {});
  const t5 = am("t5", {
    kind: "transactional",
    sourceIds: ["um3", "ull1"],
    acceptances: [],
  });
  const tLate = am("t6", {
    kind: "transactional",
    sourceIds: ["ull1"],
    acceptances: [],
  });
  const byId = new Map([late, onTime, t5, tLate].map((a) => [a.id, a]));

  it("lets a late one awaiting admission be grouped", () => {
    expect(isSessionTransactable(late)).toBe(true);
    expect(
      isSessionTransactable(
        am("x", {
          late: true,
          admission: "inadmissible",
          status: "inadmissible",
        }),
      ),
    ).toBe(false);
  });

  it("holds the transactional until the assembly decides on it", () => {
    expect(sessionSourcesAwaitingAdmission(t5, byId).map((a) => a.id)).toEqual([
      "ull1",
    ]);
    expect(sessionAmendmentStage(t5, byId)).toBe("sources_admission");
    expect(isSessionDecidable(t5, byId)).toBe(false);
    // Without the list nothing is known: as before.
    expect(isSessionDecidable(t5)).toBe(true);
  });

  it("says what each decision does to the transactionals over it", () => {
    expect(
      sessionAdmissionTransactionalEffects("ull1", "admitted", [], byId),
    ).toEqual([
      { transactionalId: "t5", effect: "included" },
      { transactionalId: "t6", effect: "included" },
    ]);
    expect(
      sessionAdmissionTransactionalEffects("ull1", "inadmissible", [], byId),
    ).toEqual([
      { transactionalId: "t5", effect: "leaves" },
      { transactionalId: "t6", effect: "lapses" },
    ]);
  });
});

describe("bloc selection (2026-11-19)", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("toggles one row", () => {
    expect(
      sessionBlocToggle([], order, "b", { anchor: null, range: false }),
    ).toEqual(["b"]);
    expect(
      sessionBlocToggle(["b", "d"], order, "b", { anchor: "d", range: false }),
    ).toEqual(["d"]);
  });

  it("selects or clears a range with shift, in the queue's order", () => {
    expect(
      sessionBlocToggle(["a"], order, "d", { anchor: "b", range: true }),
    ).toEqual(["a", "b", "c", "d"]);
    // Upwards too.
    expect(
      sessionBlocToggle([], order, "b", { anchor: "d", range: true }),
    ).toEqual(["b", "c", "d"]);
    // The clicked row was selected: the range is cleared.
    expect(
      sessionBlocToggle(["a", "b", "c", "d"], order, "c", {
        anchor: "a",
        range: true,
      }),
    ).toEqual(["d"]);
    // An anchor no longer listed: the row alone.
    expect(
      sessionBlocToggle([], order, "c", { anchor: "zz", range: true }),
    ).toEqual(["c"]);
  });
});

describe("openRoomAlternatives (VOT-3)", () => {
  const options = [["e3", "e5"], ["e4"]];
  const byId = (...list: AmendmentDto[]) =>
    new Map(list.map((amendment) => [amendment.id, amendment]));

  it("keeps the options on screen while any of them is open", () => {
    expect(
      openRoomAlternatives(
        options,
        byId(am("e3", {}), am("e4", {}), am("e5", {})),
      ),
    ).toBe(options);
    // One withdrawn meanwhile: the vote is still pending.
    expect(
      openRoomAlternatives(
        options,
        byId(am("e3", { status: "withdrawn" }), am("e4", {}), am("e5", {})),
      ),
    ).toBe(options);
    // Not loaded yet: they still block assent.
    expect(openRoomAlternatives(options, byId())).toBe(options);
  });

  it("drops them once a vote decided them all", () => {
    expect(
      openRoomAlternatives(
        options,
        byId(
          am("e3", { status: "approved" }),
          am("e4", { status: "rejected" }),
          am("e5", { status: "approved" }),
        ),
      ),
    ).toBeNull();
    expect(openRoomAlternatives(null, byId())).toBeNull();
  });
});

describe("sessionElectionCandidates (an election point among its candidacies)", () => {
  const item = (
    id: string,
    title: string,
    over: {
      parentId?: string | null;
      unlisted?: boolean;
      titleHidden?: boolean;
      publicTitleHidden?: boolean;
    } = {},
  ) => ({
    id,
    title,
    parentId: over.parentId ?? null,
    unlisted: over.unlisted ?? false,
    titleHidden: over.titleHidden ?? false,
    publicTitleHidden: over.publicTitleHidden ?? false,
  });
  const candidacy = (
    title: string,
    status: DocumentSummaryDto["status"] = "published",
  ) => ({ kind: "candidacy" as const, status, title });
  const venue = (
    title: string,
    status: DocumentSummaryDto["status"] = "published",
  ) => ({ kind: "venue" as const, status, title });
  const convocation = {
    kind: "other" as const,
    status: "published" as const,
    title: "Convocatoria",
  };

  it("names each candidacy sub-item without «Candidatura:»", () => {
    const rows = [
      {
        item: item("p", "Elección de la Comisión Ejecutiva"),
        documents: [convocation],
      },
      {
        item: item("a", "Candidatura: EL VALOR DE ESTAR UNIDOS", {
          parentId: "p",
        }),
        documents: [candidacy("Programa Electoral: EL VALOR DE ESTAR UNIDOS")],
      },
      {
        item: item("b", "Candidatura - Otra lista", { parentId: "p" }),
        documents: [candidacy("CV"), candidacy("Aval")],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([
      "EL VALOR DE ESTAR UNIDOS",
      "Otra lista",
    ]);
  });

  it("leaves out sub-items without a published candidacy", () => {
    const rows = [
      { item: item("p", "Elección"), documents: [] },
      {
        item: item("a", "Candidatura: Retirada", { parentId: "p" }),
        documents: [candidacy("Programa", "withdrawn")],
      },
      {
        item: item("b", "Otra cosa", { parentId: "p" }),
        documents: [convocation],
      },
      {
        item: item("c", "Candidatura: Ana Pérez", { parentId: "p" }),
        documents: [candidacy("CV Ana Pérez")],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual(["Ana Pérez"]);
  });

  it("leaves empty a candidacy whose title the room does not read", () => {
    const rows = [
      { item: item("p", "Elección"), documents: [] },
      {
        item: item("a", "Candidatura: Oculta", {
          parentId: "p",
          publicTitleHidden: true,
        }),
        documents: [candidacy("Programa")],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([""]);
  });

  it("takes the item's own candidacies when it has no such sub-items", () => {
    const rows = [
      {
        item: item("p", "Elección del Comité"),
        documents: [convocation, candidacy("Ana Pérez"), candidacy("Luis Gil")],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([
      "Ana Pérez",
      "Luis Gil",
    ]);
  });

  it("names each venue sub-item without «Sede:» or «Candidatura a sede:»", () => {
    const rows = [
      {
        item: item("p", "Elección de la sede de la 82.ª AGO"),
        documents: [],
      },
      {
        item: item("a", "Sede: Universidad de León", { parentId: "p" }),
        documents: [venue("Candidatura de la Universidad de León")],
      },
      {
        item: item("b", "Candidatura a sede - Universidad de Cádiz", {
          parentId: "p",
        }),
        documents: [venue("Dossier de la Universidad de Cádiz")],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([
      "Universidad de León",
      "Universidad de Cádiz",
    ]);
  });

  it("takes the item's own published venues", () => {
    const rows = [
      {
        item: item("p", "Sede de la 82.ª AGO"),
        documents: [
          convocation,
          venue("Candidatura a sede: Universidad de León"),
          venue("Universidad de Cádiz", "withdrawn"),
        ],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([
      "Universidad de León",
    ]);
  });

  it("leaves out a venue voted by itself (stored before ENM-7)", () => {
    const rows = [
      { item: item("p", "Elección de la sede"), documents: [] },
      {
        item: item("a", "Sede: Universidad de León", { parentId: "p" }),
        documents: [{ ...venue("Dossier de León"), voted: true }],
      },
      {
        item: item("b", "Sede: Universidad de Cádiz", { parentId: "p" }),
        documents: [{ ...venue("Dossier de Cádiz"), voted: false }],
      },
    ];
    expect(sessionElectionCandidates("p", rows)).toEqual([
      "Universidad de Cádiz",
    ]);
  });

  it("proposes nothing for an item that is not an election", () => {
    expect(
      sessionElectionCandidates("p", [
        { item: item("p", "Ratificación"), documents: [convocation] },
      ]),
    ).toEqual([]);
  });

  // User's decision of 2026-12-09: a single venue opens by assent.
  describe("sessionElectionOfVenues", () => {
    it("knows a point among venues, in sub-items or held by itself", () => {
      expect(
        sessionElectionOfVenues("p", [
          { item: item("p", "Elección de la sede"), documents: [] },
          {
            item: item("a", "Sede: Universidad de León", { parentId: "p" }),
            documents: [venue("Dossier de León")],
          },
        ]),
      ).toBe(true);
      expect(
        sessionElectionOfVenues("p", [
          {
            item: item("p", "Sede de la 82.ª AGO"),
            documents: [convocation, venue("Universidad de León")],
          },
        ]),
      ).toBe(true);
    });

    it("never reads a point among candidacies, or a mixed one, as venues", () => {
      expect(
        sessionElectionOfVenues("p", [
          {
            item: item("p", "Elección del Comité"),
            documents: [candidacy("Ana Pérez")],
          },
        ]),
      ).toBe(false);
      expect(
        sessionElectionOfVenues("p", [
          { item: item("p", "Elección"), documents: [] },
          {
            item: item("a", "Candidatura: Ana Pérez", { parentId: "p" }),
            documents: [candidacy("CV")],
          },
          {
            item: item("b", "Sede: Universidad de León", { parentId: "p" }),
            documents: [venue("Dossier")],
          },
        ]),
      ).toBe(false);
    });

    it("leaves out a withdrawn venue or one voted by itself", () => {
      expect(
        sessionElectionOfVenues("p", [
          { item: item("p", "Elección de la sede"), documents: [] },
          {
            item: item("a", "Sede: Universidad de León", { parentId: "p" }),
            documents: [{ ...venue("Dossier de León"), voted: true }],
          },
          {
            item: item("b", "Sede: Universidad de Cádiz", { parentId: "p" }),
            documents: [venue("Dossier de Cádiz", "withdrawn")],
          },
        ]),
      ).toBe(false);
      expect(
        sessionElectionOfVenues("p", [
          { item: item("p", "Ratificación"), documents: [convocation] },
        ]),
      ).toBe(false);
    });
  });
});

describe("sessionNextAgendaTarget around an item voted as a whole", () => {
  const item = (
    id: string,
    order: number,
    parentId: string | null = null,
    voted = false,
  ) => ({
    id,
    slug: id,
    parentId,
    title: id,
    description: null,
    order,
    acceptsSubmissions: false,
    submissionKinds: [],
    voted,
    auto: false,
    generatedForDocumentId: null,
    titleHidden: false,
    unlisted: false,
    publicTitleHidden: false,
    titleCustom: false,
    updatedAt: "",
  });
  // 21, 22 (an election voted as a whole) with 22.1 and 22.2, then 23.
  const rows = buildSessionAgendaRows(
    [
      item("p21", 0),
      item("p22", 1, null, true),
      item("c1", 0, "p22"),
      item("c2", 1, "p22"),
      item("p23", 2),
    ],
    [],
  );
  const flow = (
    votes: Record<string, "pending" | "recorded">,
    treated: string[] = [],
  ) => ({
    vote: (row: (typeof rows)[number]) => votes[row.item.id] ?? null,
    goneThrough: (row: (typeof rows)[number]) => treated.includes(row.item.id),
  });
  const next = (
    current: string,
    votes: Record<string, "pending" | "recorded">,
    treated: string[] = [],
  ) => {
    const found = sessionNextAgendaTarget(rows, current, flow(votes, treated));
    return found ? [found.row.item.id, found.returning] : null;
  };

  it("goes through the sub-items, then back to the item to vote it", () => {
    const pending = { p22: "pending" } as const;
    expect(next("p21", pending)).toEqual(["p22", false]);
    expect(next("p22", pending)).toEqual(["c1", false]);
    expect(next("c1", pending, ["c1"])).toEqual(["c2", false]);
    expect(next("c2", pending, ["c1", "c2"])).toEqual(["p22", true]);
  });

  it("moves past the sub-items once they are treated or the vote is in force", () => {
    expect(next("p22", { p22: "pending" }, ["c1", "c2"])).toEqual([
      "p23",
      false,
    ]);
    expect(next("p22", { p22: "recorded" })).toEqual(["p23", false]);
    // Its vote in force: the last sub-item leads on to the next item.
    expect(next("c2", { p22: "recorded" })).toEqual(["p23", false]);
  });

  it("keeps the plain order for an item not voted as a whole", () => {
    expect(next("c2", {})).toEqual(["p23", false]);
    expect(next("p22", {})).toEqual(["c1", false]);
    expect(sessionNextAgendaTarget(rows, "c2")?.row.item.id).toBe("p23");
  });

  it("says whether an item has sub-items left to go through", () => {
    const treated = (ids: string[]) => (row: (typeof rows)[number]) =>
      ids.includes(row.item.id);
    expect(sessionSubItemsLeft(rows, "p22", treated(["c1"]))).toBe(true);
    expect(sessionSubItemsLeft(rows, "p22", treated(["c1", "c2"]))).toBe(false);
    expect(sessionSubItemsLeft(rows, "p21", treated([]))).toBe(false);
  });
});

describe("sessionItemGoneThrough", () => {
  const row = {
    item: { id: "c1" },
    documents: [{ id: "d1" }],
  } as unknown as Parameters<typeof sessionItemGoneThrough>[0];

  it("takes an item treated or with a document already on screen", () => {
    expect(sessionItemGoneThrough(row, new Set(["c1"]), new Set())).toBe(true);
    // Presented while it waited for a vote: never marked, but projected.
    expect(sessionItemGoneThrough(row, new Set(), new Set(["d1"]))).toBe(true);
    expect(sessionItemGoneThrough(row, new Set(), new Set(["d2"]))).toBe(false);
  });
});

describe("a vote that did not reach the screen (CON-7)", () => {
  it("is a miss only when the console asked and the server said no", () => {
    expect(sessionVoteMissedScreen(true, false)).toBe(true);
    expect(sessionVoteMissedScreen(true, true)).toBe(false);
    // Not asked for (no control, an outcome other than a vote).
    expect(sessionVoteMissedScreen(false, false)).toBe(false);
    // A server of an earlier release, which does not say.
    expect(sessionVoteMissedScreen(true, undefined)).toBe(false);
  });
});

describe("a late document the assembly has not decided to treat (2026-12-16)", () => {
  const blockers = sessionFinalVoteBlockers([]);
  const document = { voted: true, status: "published" as const };

  it("holds the final vote back, as the server does", () => {
    expect(
      sessionFinalVoteReasons({
        document,
        amendmentsLoaded: false,
        blockers,
        lateDecision: "not_treated",
      }),
    ).toEqual([{ key: "notTreated" }]);
  });

  it("holds it back until the assembly decides to treat it, as the server does", () => {
    expect(
      sessionFinalVoteReasons({
        document,
        amendmentsLoaded: true,
        blockers,
        lateDecision: null,
        lateUndecided: true,
      }),
    ).toEqual([{ key: "lateUndecided" }]);
  });

  it("lets it through once treated, or when it needs no decision", () => {
    for (const lateDecision of ["treated", null, undefined] as const) {
      expect(
        sessionFinalVoteReasons({
          document,
          amendmentsLoaded: true,
          blockers,
          lateDecision,
        }),
      ).toEqual([]);
    }
  });
});
