import { describe, expect, it } from "vitest";
import type { Block } from "../../types/content";
import {
  approvalFill,
  fillApprovalLines,
  filledApprovalText,
  findImportPlaceholders,
  findPlaceholders,
  isApprovalLine,
  isUnfilledApprovalLine,
  type ApprovalFill,
} from "./approvalLine";

const p = (id: string, text: string, marks: Block["marks"] = []): Block => ({
  id,
  type: "paragraph",
  text,
  marks,
});

const fill: ApprovalFill = {
  assembly: { number: 80, type: "AGO" },
  vote: {
    method: "show_of_hands",
    majority: "simple",
    inFavor: 30,
    against: 4,
    abstentions: 2,
    recordedAt: new Date("2026-11-21T17:30:00Z"),
  },
};

describe("approvalFill (ARQ-33)", () => {
  const assembly = { number: 80, type: "AGO" as const, name: "ignored" };

  it("fills from an approving final vote, with only the assembly's number and type", () => {
    const vote = { ...fill.vote, result: "approved" };
    expect(approvalFill(vote, assembly)).toEqual({
      assembly: { number: 80, type: "AGO" },
      vote,
    });
  });

  it("leaves the line out otherwise", () => {
    expect(approvalFill({ ...fill.vote, result: "rejected" }, assembly)).toBe(
      null,
    );
    expect(approvalFill(null, assembly)).toBe(null);
    expect(approvalFill(undefined, assembly)).toBe(null);
  });
});

describe("findPlaceholders", () => {
  it("finds the template's fields", () => {
    expect(
      findPlaceholders(
        "Aprobada por [Mayoría] en la [Nº] Asamblea General [Ordinaria/Extraordinaria] el [Día] de [Mes] de [Año].",
      ),
    ).toEqual([
      "[Mayoría]",
      "[Nº]",
      "[Ordinaria/Extraordinaria]",
      "[Día]",
      "[Mes]",
      "[Año]",
    ]);
    expect(
      findPlaceholders("el XX de xxxxxxxxx de 202x y el DD de noviembre"),
    ).toEqual(["XX", "xxxxxxxxx", "202x", "DD"]);
  });

  it("leaves numeric references and ordinary words alone", () => {
    expect(findPlaceholders("Según el informe [3], el gasto subió.")).toEqual(
      [],
    );
    expect(findPlaceholders("Siglo XXI y la LOSU")).toEqual([]);
  });
});

describe("findImportPlaceholders (MOT-12)", () => {
  it("finds the template's fields and dates left open", () => {
    expect(
      findImportPlaceholders(
        "Aprobada por [Mayoría] en la [Nº] Asamblea General [Ordinaria/Extraordinaria] el [Día] de [Mes] de [Año].",
      ),
    ).toEqual([
      "[Mayoría]",
      "[Nº]",
      "[Ordinaria/Extraordinaria]",
      "[Día]",
      "[Mes]",
      "[Año]",
    ]);
    expect(
      findImportPlaceholders("el XX de xxxxxxxxx de 202x y el DD de noviembre"),
    ).toEqual(["XX", "xxxxxxxxx", "202x", "DD"]);
    expect(
      findImportPlaceholders("Plazo hasta el XX/XX/XXXX o el DD/MM/AAAA."),
    ).toEqual(["XX/XX/XXXX", "DD/MM/AAAA"]);
    expect(
      findImportPlaceholders(
        "Se celebrará el día XX en la XX.ª Asamblea, el XX de [Mes] de 20XX.",
      ),
    ).toEqual(["XX", "[Mes]", "20XX"]);
    expect(findImportPlaceholders("Firmado en [CIUDAD], a XXXX.")).toEqual([
      "[CIUDAD]",
      "XXXX",
    ]);
    // An assembly's number, and Word's non-breaking space before "de".
    expect(
      findImportPlaceholders(
        "Modificado en la XX Asamblea General Ordinaria el DD de noviembre.",
      ),
    ).toEqual(["XX", "DD"]);
  });

  it("finds a gap left in any other place and a lower-case field", () => {
    for (const text of [
      "Según el artículo XX del RRI.",
      "Acuerdo n.º XX.",
      "Una cuota de XX euros por consejo.",
      "En el plazo de XX días hábiles.",
      "Con XX votos a favor.",
      "Participan XX Consejos de Estudiantes.",
      "Firman XX Universidades.",
      "La sesión se celebra el DD.",
    ]) {
      expect(findImportPlaceholders(text), text).toHaveLength(1);
    }
    expect(
      findImportPlaceholders(
        "Firmado por [nombre de la universidad] el [fecha].",
      ),
    ).toEqual(["[nombre de la universidad]", "[fecha]"]);
  });

  it("leaves quotations, bibliographies and Roman numerals alone", () => {
    for (const text of [
      "La LOSU dispone que «[…] las universidades garantizarán» la participación.",
      "La ley [...] lo prevé.",
      "Según el texto [sic], la norma «se aplicara».",
      "«El estudiantado [Sic] participará».",
      "CRUE (2024). Informe anual [en línea]. Madrid.",
      "Disponible en: https://example.org [En línea] [Consulta: 3 de marzo].",
      "Lo dicen los informes [1, 2] y [3].",
      "La «universidad [pública] y de calidad».",
      "«[L]as universidades garantizarán» y «[E]l estudiantado participará».",
      "La Comisión de DD.HH. del Consejo.",
      "Las reformas educativas del siglo XX de España.",
      "Desde finales del siglo XX.",
      "Se aprobó en el XX Congreso de CREUP.",
      "Siglo XXI y la LOSU",
      "Entre los siglos XIX y XX hubo pocas universidades.",
      "Del s. XX a hoy.",
      "En los siglos XX-XXI.",
      "Las XX Jornadas de Representación.",
      "Según la DD. HH. y el estudiantado.",
    ]) {
      expect(findImportPlaceholders(text), text).toEqual([]);
    }
  });

  it("leaves the approval line's own reading as it was", () => {
    // A kept approval line goes through findPlaceholders, which fills the
    // line in the PDF and on screen: the import's stricter reading must not
    // change which lines count as unfilled.
    for (const text of [
      "Aprobado por [MAYORÍA] en la 80.ª Asamblea General Ordinaria el DD de noviembre de 2026.",
      "Modificado parcialmente en la 80ª Asamblea General Ordinaria el XX de xxxxxxxxx de 202x.",
      "Aprobado en la 80.ª Asamblea General Ordinaria el XX de noviembre de 2026",
    ]) {
      expect(isUnfilledApprovalLine(p("a", text)), text).toBe(true);
    }
    expect(findPlaceholders("Aprobado por [sic] en la XX AGO")).toEqual([
      "[sic]",
      "XX",
    ]);
  });
});

describe("isApprovalLine", () => {
  it("recognizes approval and history lines", () => {
    expect(
      isApprovalLine(
        "Aprobado por [MAYORÍA] en la 80.ª Asamblea General Ordinaria el DD de noviembre de 2026.",
      ),
    ).toBe(true);
    expect(
      isApprovalLine(
        "Modificado parcialmente en la 80ª Asamblea General Ordinaria el XX de xxxxxxxxx de 202x.",
      ),
    ).toBe(true);
    expect(isApprovalLine("Aprobada la reforma, la Tesorería informará")).toBe(
      false,
    );
  });

  it("tells an unfilled line from one already filled in", () => {
    expect(
      isUnfilledApprovalLine(
        p(
          "a",
          "Aprobado en la 76ª Asamblea General Ordinaria el 23 de noviembre de 2024",
        ),
      ),
    ).toBe(false);
    expect(
      isUnfilledApprovalLine(
        p(
          "a",
          "Aprobado en la 80.ª Asamblea General Ordinaria el XX de noviembre de 2026",
        ),
      ),
    ).toBe(true);
  });
});

describe("an assent asked for unanimity", () => {
  it("reads «unanimidad» once nobody objected", () => {
    const assent = {
      ...fill,
      vote: { ...fill.vote, method: "assent" as const, unanimous: true },
    };
    expect(
      filledApprovalText("Aprobado por [MAYORÍA] en la …", assent),
    ).toContain("por unanimidad");
    expect(
      filledApprovalText("Aprobado por [MAYORÍA] en la …", {
        ...assent,
        vote: { ...assent.vote, unanimous: false },
      }),
    ).toContain("por asentimiento");
  });
});

describe("filledApprovalText", () => {
  it("keeps the line's own opening and writes the vote's data", () => {
    expect(
      filledApprovalText(
        "Aprobada por [Mayoría] en la [Nº] Asamblea General [Ordinaria/Extraordinaria] el [Día] de [Mes] de [Año].",
        fill,
      ),
    ).toBe(
      "Aprobada por mayoría simple en la 80.ª Asamblea General Ordinaria el 21 de noviembre de 2026.",
    );
    expect(
      filledApprovalText(
        "Modificado parcialmente en la 80ª Asamblea General Ordinaria el XX de xxxxxxxxx de 202x.",
        fill,
      ),
    ).toBe(
      "Modificado parcialmente en la 80.ª Asamblea General Ordinaria el 21 de noviembre de 2026.",
    );
  });

  it("says unanimity and assent", () => {
    const unanimous = { ...fill.vote, against: 0, abstentions: 0 };
    expect(
      filledApprovalText("Aprobado por [MAYORÍA] en la …", {
        ...fill,
        vote: unanimous,
      }),
    ).toContain("por unanimidad");
    expect(
      filledApprovalText("Aprobado por [MAYORÍA] en la …", {
        ...fill,
        vote: { ...fill.vote, method: "assent" },
      }),
    ).toContain("por asentimiento");
  });

  it("names the assembly by its type, in the date of Madrid", () => {
    expect(
      filledApprovalText("Aprobado en la [Nº] AGET el XX", {
        assembly: { number: 34, type: "AGET" },
        vote: { ...fill.vote, recordedAt: new Date("2026-10-13T23:30:00Z") },
      }),
    ).toBe(
      "Aprobado por mayoría simple en la 34.ª Asamblea General Extraordinaria Telemática el 14 de octubre de 2026.",
    );
  });
});

describe("fillApprovalLines", () => {
  const blocks = [
    p("title", "Reglamento de Funcionamiento del Comité de Garantías"),
    p(
      "history",
      "Aprobado en la 76ª Asamblea General Ordinaria el 23 de noviembre de 2024",
    ),
    p(
      "pending",
      "Modificado parcialmente en la 80ª Asamblea General Ordinaria el XX de xxxxxxxxx de 202x.",
      [{ type: "italic", from: 0, to: 88 }],
    ),
    p("body", "Artículo 1. Objeto."),
  ];

  it("fills only the unfilled lines, keeping a whole-line style", () => {
    const result = fillApprovalLines(blocks, fill);
    expect(result.filled).toBe(1);
    expect(result.blocks.map((block) => block.id)).toEqual([
      "title",
      "history",
      "pending",
      "body",
    ]);
    const line = result.blocks[2]!;
    expect(line.text).toBe(
      "Modificado parcialmente en la 80.ª Asamblea General Ordinaria el 21 de noviembre de 2026.",
    );
    expect(line.marks).toEqual([
      { type: "italic", from: 0, to: line.text.length },
    ]);
    expect(result.blocks[1]).toBe(blocks[1]);
  });

  it("leaves the unfilled lines out while nothing is approved", () => {
    const result = fillApprovalLines(blocks, null);
    expect(result.filled).toBe(0);
    expect(result.blocks.map((block) => block.id)).toEqual([
      "title",
      "history",
      "body",
    ]);
  });

  it("only looks at the opening blocks", () => {
    const late = [
      p("1", "Uno"),
      p("2", "Dos"),
      p("3", "Tres"),
      p("4", "Cuatro"),
      p("5", "Aprobado por [MAYORÍA] en la 80.ª Asamblea General Ordinaria"),
    ];
    expect(fillApprovalLines(late, null).blocks).toHaveLength(5);
  });

  it("counts no blank line among the opening blocks", () => {
    const spaced = [
      p("1", "Título"),
      p("b1", ""),
      p("b2", ""),
      p("b3", ""),
      p("b4", ""),
      p("2", "Aprobado por [MAYORÍA] en la 80.ª Asamblea General Ordinaria"),
    ];
    expect(fillApprovalLines(spaced, null).blocks.map((b) => b.id)).toEqual([
      "1",
      "b1",
      "b2",
      "b3",
      "b4",
    ]);
  });
});
