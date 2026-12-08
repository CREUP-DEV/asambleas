import { describe, expect, it } from "vitest";
import { sheetSpeakers } from "~~/shared/utils/controlSheet";
import type { AmendmentDto, VoteDto } from "~~/shared/types/api";
import type { VoteBallot } from "~~/shared/utils/rollCall";
import { registeredVotes, speakersCell } from "./-export";
import type { AmendmentSheetRow, GeneralSheetRow } from "./-model";

describe("speakersCell", () => {
  it("lists each speaker once by acronym, in the order they first spoke", () => {
    const speakers = sheetSpeakers([
      { member: { id: "m2", acronym: "UGR" }, speaker: "Ana" },
      { member: { id: "m1", acronym: "ULE" }, speaker: null },
      { member: { id: "m2", acronym: "UGR" }, speaker: "Luis" },
    ]);
    expect(speakersCell(speakers)).toBe("UGR, ULE");
  });

  it("names a person noted without a member as the page labels them", () => {
    const speakers = sheetSpeakers([
      { member: null, speaker: "Invitada" },
      { member: { id: "m1", acronym: "ULE" }, speaker: null },
    ]);
    expect(speakersCell(speakers)).toBe("Invitada, ULE");
  });

  it("leaves the cell empty when nobody spoke", () => {
    expect(speakersCell([])).toBe("");
  });
});

const ballot = (acronym: string, choice: VoteBallot["choice"]): VoteBallot => ({
  memberId: acronym,
  acronym,
  name: acronym,
  choice,
  option: null,
  delegate: null,
});

const vote = (over: Partial<VoteDto>): VoteDto =>
  ({
    id: "v",
    method: "roll_call",
    question: null,
    ballots: null,
    voidedAt: null,
    recordedAt: "2026-11-21T10:00:00.000Z",
    ...over,
  }) as VoteDto;

const generalRow = (over: Partial<GeneralSheetRow>): GeneralSheetRow =>
  ({
    id: "i",
    number: "1",
    title: "Punto",
    documents: [],
    votedThroughDocuments: false,
    itemVotes: [],
    ...over,
  }) as GeneralSheetRow;

const amendmentRow = (
  id: string,
  code: string | null,
  outcomeVote: VoteDto | null,
): AmendmentSheetRow =>
  ({
    amendment: { id, code, outcomeVote } as AmendmentDto,
  }) as AmendmentSheetRow;

describe("registeredVotes", () => {
  const roll = [ballot("CEUM", "in_favor"), ballot("CEUPV", "against")];

  it("gathers the item's votes, the final votes and the amendments' with ballots", () => {
    const itemVote = vote({
      id: "item",
      question: "Ratificación",
      ballots: roll,
      recordedAt: "2026-11-21T12:00:00.000Z",
    });
    const finalVote = vote({
      id: "final",
      ballots: roll,
      recordedAt: "2026-11-21T11:00:00.000Z",
    });
    const shown = vote({ id: "hands", method: "show_of_hands" });
    const amendmentVote = vote({
      id: "amend",
      ballots: roll,
      recordedAt: "2026-11-21T10:00:00.000Z",
    });
    const votes = registeredVotes({
      general: [
        generalRow({ id: "1", number: "3", itemVotes: [itemVote, shown] }),
        generalRow({
          id: "2",
          number: "4",
          votedThroughDocuments: true,
          documents: [
            {
              id: "d1",
              title: "Memoria",
              finalVote,
            } as GeneralSheetRow["documents"][number],
          ],
        }),
      ],
      documents: [
        {
          title: "Memoria",
          number: "4",
          showPositions: false,
          rows: [amendmentRow("a1", "T1", amendmentVote)],
        },
      ],
    });
    // In the order they were recorded; a vote without ballots is left out.
    expect(votes.map((entry) => [entry.vote.id, entry.number])).toEqual([
      ["amend", "4"],
      ["final", "4"],
      ["item", "3"],
    ]);
    expect(votes.map((entry) => entry.subject)).toEqual([
      { kind: "amendments", document: "Memoria", codes: ["T1"] },
      { kind: "final", document: "Memoria" },
      { kind: "item", label: "Ratificación" },
    ]);
  });

  it("lists a vote that decided several amendments once, with every code", () => {
    const bloc = vote({ id: "bloc", ballots: roll });
    const votes = registeredVotes({
      general: [],
      documents: [
        {
          title: "Estatutos",
          number: null,
          showPositions: false,
          rows: [
            amendmentRow("a1", "T1", bloc),
            amendmentRow("a2", null, bloc),
            amendmentRow("a3", "T3", null),
          ],
        },
      ],
    });
    expect(votes).toHaveLength(1);
    expect(votes[0]!.subject).toEqual({
      kind: "amendments",
      document: "Estatutos",
      codes: ["T1", null],
    });
  });

  it("names an item vote without a question by the item, and skips voided ones", () => {
    const votes = registeredVotes({
      general: [
        generalRow({
          title: "Elección",
          itemVotes: [
            vote({ id: "kept", question: " ", ballots: roll }),
            vote({
              id: "voided",
              ballots: roll,
              voidedAt: "2026-11-21T13:00:00.000Z",
            }),
          ],
        }),
      ],
      documents: [],
    });
    expect(votes.map((entry) => [entry.vote.id, entry.subject])).toEqual([
      ["kept", { kind: "item", label: "Elección" }],
    ]);
  });

  it("gives nothing when no vote has ballots", () => {
    expect(
      registeredVotes({
        general: [generalRow({ itemVotes: [vote({ ballots: [] })] })],
        documents: [],
      }),
    ).toEqual([]);
  });
});
