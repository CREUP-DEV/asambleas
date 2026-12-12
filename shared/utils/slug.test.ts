import { describe, expect, it } from "vitest";
import { LOCALE_CODES } from "../constants/locales";
import {
  assemblyOrdinal,
  formatAssemblyFullName,
  formatAssemblyLabel,
  formatAssemblyOrdinal,
  agendaItemSlugs,
  pickDocumentSlug,
  planDocumentSlugs,
  SLUG_MAX_LENGTH,
  slugify,
} from "./slug";

describe("agendaItemSlugs", () => {
  it("names each item after its title, the first created keeping the plain one", () => {
    const slugs = agendaItemSlugs([
      { id: "b", title: "Ruegos y preguntas", createdAt: "2026-02-01" },
      {
        id: "a",
        title: "Ratificación de la Mesa de Moderación",
        createdAt: "2026-01-01",
      },
      { id: "c", title: "Ruegos y preguntas", createdAt: "2026-01-15" },
      { id: "d", title: "¿?", createdAt: "2026-03-01" },
    ]);
    expect(Object.fromEntries(slugs)).toEqual({
      a: "ratificacion-de-la-mesa-de-moderacion",
      c: "ruegos-y-preguntas",
      b: "ruegos-y-preguntas-2",
      d: "punto",
    });
  });
});

describe("pickDocumentSlug", () => {
  it("takes the title's slug when free, else the next -n", () => {
    expect(pickDocumentSlug("Informe", new Set())).toBe("informe");
    expect(pickDocumentSlug("Informe", new Set(["informe", "informe-2"]))).toBe(
      "informe-3",
    );
  });

  it("never takes a word of the routes nor an empty slug", () => {
    expect(pickDocumentSlug("Nuevo", new Set())).toBe("nuevo-2");
    expect(pickDocumentSlug("¿?", new Set())).toBe("documento");
  });
});

describe("planDocumentSlugs", () => {
  it("lists only the documents whose slug changes, first come first served", () => {
    const longTitle =
      "Resolución sobre la metodología de medición y garantía del cumplimiento";
    expect(
      planDocumentSlugs([
        { id: "a", slug: "informe", title: "Informe" },
        {
          id: "b",
          slug: "resolucion-sobre-la-metodologia-de-medicion-y-garantia-del",
          title: longTitle,
        },
        { id: "c", slug: "informe-2", title: "Informe" },
        { id: "d", slug: "otro", title: "Informe" },
      ]),
    ).toEqual([
      {
        id: "b",
        from: "resolucion-sobre-la-metodologia-de-medicion-y-garantia-del",
        to: "resolucion-sobre-la-metodologia-de-medicion-y-garantia-del-cumplimiento",
      },
      { id: "d", from: "otro", to: "informe-3" },
    ]);
  });
});

describe("slugify", () => {
  it("keeps a short title whole", () => {
    expect(slugify("Resolución sobre Ponderaciones")).toBe(
      "resolucion-sobre-ponderaciones",
    );
  });

  it("keeps a usual long title whole", () => {
    expect(
      slugify(
        "Posicionamiento sobre el Aprendizaje Centrado en el Estudiantado",
      ),
    ).toBe("posicionamiento-sobre-el-aprendizaje-centrado-en-el-estudiantado");
  });

  it("keeps a very long title whole", () => {
    expect(
      slugify(
        "Moción Interna sobre la traducción de documentos a las lenguas oficiales del Estado y su publicación en la web",
      ),
    ).toBe(
      "mocion-interna-sobre-la-traduccion-de-documentos-a-las-lenguas-oficiales-del-estado-y-su-publicacion-en-la-web",
    );
  });

  it("cuts a title past the limit after its last whole word", () => {
    const words = Array.from({ length: SLUG_MAX_LENGTH }, () => "Lengua");
    const slug = slugify(words.join(" "));
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
    expect(slug.length).toBeGreaterThan(SLUG_MAX_LENGTH - "-lengua".length);
    expect(slug.endsWith("-lengua")).toBe(true);
  });

  it("keeps a word that ends exactly at the limit", () => {
    const title = `${"a".repeat(SLUG_MAX_LENGTH - 4)} bcd efg`;
    expect(slugify(title)).toBe(`${"a".repeat(SLUG_MAX_LENGTH - 4)}-bcd`);
  });

  it("cuts a single overlong word at the limit", () => {
    expect(slugify("x".repeat(SLUG_MAX_LENGTH + 10))).toHaveLength(
      SLUG_MAX_LENGTH,
    );
  });
});

describe("assemblyOrdinal", () => {
  it("writes the English suffixes, 11th to 13th included", () => {
    const cases: [number, string][] = [
      [1, "1st"],
      [2, "2nd"],
      [3, "3rd"],
      [4, "4th"],
      [11, "11th"],
      [12, "12th"],
      [13, "13th"],
      [21, "21st"],
      [22, "22nd"],
      [23, "23rd"],
      [80, "80th"],
      [101, "101st"],
      [111, "111th"],
      [112, "112th"],
      [113, "113th"],
    ];
    for (const [value, expected] of cases) {
      expect(assemblyOrdinal(value, "en")).toBe(expected);
    }
  });

  it("abbreviates the feminine ordinal of every other language", () => {
    expect(assemblyOrdinal(80, "es")).toBe("80.ª");
    expect(assemblyOrdinal(80, "gl")).toBe("80.ª");
    expect(assemblyOrdinal(1, "ca")).toBe("1a");
    expect(assemblyOrdinal(2, "ca")).toBe("2a");
    expect(assemblyOrdinal(3, "val")).toBe("3a");
    expect(assemblyOrdinal(4, "val")).toBe("4a");
    expect(assemblyOrdinal(80, "eu")).toBe("80.");
  });

  it("has a form for every language", () => {
    for (const locale of LOCALE_CODES) {
      expect(assemblyOrdinal(33, locale)).toMatch(/^33\D/);
    }
  });
});

describe("formatAssemblyOrdinal", () => {
  it("keeps the acronym in every language", () => {
    const ago = { number: 80, type: "AGO" };
    expect(formatAssemblyOrdinal(ago, "es")).toBe("80.ª AGO");
    expect(formatAssemblyOrdinal(ago, "en")).toBe("80th AGO");
    expect(formatAssemblyOrdinal(ago, "ca")).toBe("80a AGO");
    expect(formatAssemblyOrdinal(ago, "val")).toBe("80a AGO");
    expect(formatAssemblyOrdinal(ago, "gl")).toBe("80.ª AGO");
    expect(formatAssemblyOrdinal(ago, "eu")).toBe("80. AGO");
    expect(formatAssemblyOrdinal({ number: 33, type: "AGET" }, "en")).toBe(
      "33rd AGET",
    );
  });
});

describe("formatAssemblyLabel", () => {
  it("stays Spanish, the official form", () => {
    expect(formatAssemblyLabel({ number: 80, type: "AGO" })).toBe("80.ª AGO");
    expect(formatAssemblyLabel({ number: 31, type: "AGE" })).toBe("31.ª AGE");
  });
});

describe("formatAssemblyFullName", () => {
  it("puts the ordinal of the language before the translated type", () => {
    expect(
      formatAssemblyFullName(
        { number: 80 },
        "es",
        "Asamblea General Ordinaria",
      ),
    ).toBe("80.ª Asamblea General Ordinaria");
    expect(
      formatAssemblyFullName(
        { number: 33 },
        "en",
        "Telematic Extraordinary General Assembly",
      ),
    ).toBe("33rd Telematic Extraordinary General Assembly");
    expect(
      formatAssemblyFullName(
        { number: 80 },
        "ca",
        "Assemblea General Ordinària",
      ),
    ).toBe("80a Assemblea General Ordinària");
  });

  it("writes what the convocatoria and the package wrote by hand", () => {
    for (const locale of LOCALE_CODES) {
      expect(formatAssemblyFullName({ number: 80 }, locale, "X")).toBe(
        `${assemblyOrdinal(80, locale)} X`,
      );
    }
  });
});
