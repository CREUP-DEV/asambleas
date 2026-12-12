import { describe, expect, it } from "vitest";
import { picksAlreadyWaiting } from "./-speakerWaiting";

describe("picksAlreadyWaiting (CON-8)", () => {
  const waiting = [
    { member: { id: "m1" }, speaker: null },
    { member: { id: "m2" }, speaker: "Ana Pérez" },
    { member: null, speaker: "Invitada" },
  ];

  it("finds a member already waiting with no name", () => {
    expect(
      picksAlreadyWaiting(waiting, [
        { memberId: "m1", speaker: null, label: "CEUA" },
        { memberId: "m3", speaker: null, label: "CEUB" },
      ]).map((pick) => pick.label),
    ).toEqual(["CEUA"]);
  });

  it("compares the name without case or blanks", () => {
    expect(
      picksAlreadyWaiting(waiting, [
        { memberId: "m2", speaker: "  ana pérez ", label: "CEUC" },
      ]),
    ).toHaveLength(1);
  });

  it("takes another person of the same member as a turn of its own", () => {
    expect(
      picksAlreadyWaiting(waiting, [
        { memberId: "m2", speaker: "Luis", label: "CEUC" },
        { memberId: "m1", speaker: "Luis", label: "CEUA" },
      ]),
    ).toEqual([]);
  });

  it("finds a name alone already waiting", () => {
    expect(
      picksAlreadyWaiting(waiting, [
        { memberId: null, speaker: "invitada", label: "invitada" },
      ]),
    ).toHaveLength(1);
  });

  it("never matches an empty pick", () => {
    expect(
      picksAlreadyWaiting(
        [{ member: null, speaker: null }],
        [{ memberId: null, speaker: " ", label: "" }],
      ),
    ).toEqual([]);
  });
});
