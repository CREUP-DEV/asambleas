import { describe, expect, it, vi } from "vitest";
import { loadAllExportLabels } from "../../testing/labels";

await loadAllExportLabels();

vi.mock("../../db", () => ({ db: {} }));

const {
  DEADLINE_REMINDER_EVENT_TYPE,
  deadlineReminderEvent,
  deadlineReminderKey,
  deadlineReminderPhase,
  noticesForEvent,
  parseDeadlineReminderKey,
} = await import("./rules");
const { eventMayNotify } = await import("./triggers");
const { renderDigestEmail, renderNoticeEmail } = await import("./template");
const { readSmtpConfig, describeSmtpError } = await import("./mailer");
const { inadmissibleWording } = await import("./wording");
const {
  emailAssemblyTag,
  emailHtmlLang,
  emailLocale,
  emailRoleName,
  emailTranslator,
  localizedOrigin,
} = await import("./locale");
const { default: esMessages } = await import("../../../i18n/locales/es.json");
const { default: enMessages } = await import("../../../i18n/locales/en.json");
const { default: caMessages } = await import("../../../i18n/locales/ca.json");
const { default: euMessages } = await import("../../../i18n/locales/eu.json");
const { default: glMessages } = await import("../../../i18n/locales/gl.json");
const { default: valMessages } = await import("../../../i18n/locales/val.json");
const { readNotificationSettings } =
  await import("~~/shared/utils/schemas/notifications");
const {
  DEFAULT_NOTIFICATION_SETTINGS,
  NOTIFICATION_AUDIENCE,
  NOTIFICATION_GROUPS,
  NOTIFICATION_KINDS,
} = await import("~~/shared/constants/notifications");

type Event = Parameters<typeof noticesForEvent>[0];
type Facts = Parameters<typeof noticesForEvent>[1];

function event(type: string, payload: Record<string, unknown> = {}): Event {
  return {
    id: "ev1",
    assemblyId: "asm1",
    entityType: type.startsWith("document") ? "document" : "amendment",
    entityId: "ent1",
    type,
    payload,
    actorUserId: "u1",
    actorMemberId: "m1",
    impersonationId: null,
  };
}

const documentFacts = (presenters: string[]): Facts => ({
  documentPresenterIds: presenters,
  amendment: null,
});

const amendmentFacts = (
  overrides: Partial<NonNullable<Facts["amendment"]>> = {},
): Facts => ({
  documentPresenterIds: [],
  amendment: {
    transactional: false,
    status: "submitted",
    validated: false,
    authorIds: ["m2", "m3"],
    parties: [],
    ...overrides,
  },
});

const kinds = (notices: ReturnType<typeof noticesForEvent>) =>
  notices.map((notice) => notice.kind);

describe("eventMayNotify", () => {
  it("queues only the events that may send an email", () => {
    expect(eventMayNotify("document_submitted", {})).toBe(true);
    expect(eventMayNotify("speaking_turn_added", {})).toBe(false);
    expect(eventMayNotify("document_content_updated", {})).toBe(false);
  });

  it("queues a document update only when presenters or the deadline change", () => {
    expect(
      eventMayNotify("document_updated", {
        changes: { title: { from: "a", to: "b" } },
      }),
    ).toBe(false);
    expect(
      eventMayNotify("document_updated", {
        changes: { dueAt: { from: null, to: "2026-12-01T00:00:00Z" } },
      }),
    ).toBe(true);
    expect(
      eventMayNotify("document_updated", {
        changes: { proponentMemberId: { from: "a", to: "b" } },
      }),
    ).toBe(true);
  });

  it("queues an acceptance only when it accepts", () => {
    expect(
      eventMayNotify("acceptance_recorded", { decision: "accepted" }),
    ).toBe(true);
    expect(
      eventMayNotify("acceptance_recorded", { decision: "rejected" }),
    ).toBe(false);
  });

  it("never queues the lapse a final vote records, only the Mesa's", () => {
    expect(
      eventMayNotify("amendment_lapsed", {
        reason: "final_vote",
        voteId: "v1",
      }),
    ).toBe(false);
    expect(eventMayNotify("amendment_lapsed", { by: "moderator" })).toBe(true);
    expect(
      eventMayNotify("amendment_lapsed", { reason: "sources_transacted" }),
    ).toBe(true);
  });

  it("queues an extended deadline only when it admitted the amendment", () => {
    const dates = {
      closesAt: "2026-12-20T22:59:00.000Z",
      previousClosesAt: "2026-12-10T22:59:00.000Z",
    };
    expect(
      eventMayNotify("amendment_late_cleared", { ...dates, admitted: true }),
    ).toBe(true);
    expect(eventMayNotify("amendment_late_cleared", dates)).toBe(false);
  });
});

describe("noticesForEvent", () => {
  it("tells the roles about submissions", () => {
    expect(
      kinds(
        noticesForEvent(event("document_submitted"), documentFacts(["m1"])),
      ),
    ).toEqual(["document_submitted"]);
    expect(
      kinds(noticesForEvent(event("amendment_submitted"), amendmentFacts())),
    ).toEqual(["amendment_submitted"]);
  });

  it("asks the pending parties of a transactional proposed by a member", () => {
    const notices = noticesForEvent(
      event("amendment_submitted", { awaitsAuthors: true }),
      amendmentFacts({
        transactional: true,
        parties: [
          { memberId: "m1", decision: "accepted" },
          { memberId: "m4", decision: "pending" },
        ],
      }),
    );
    expect(notices).toEqual([
      {
        kind: "transactional_acceptance_requested",
        memberIds: ["m4"],
        dedupeKey: "transactional_acceptance_requested:ev1",
      },
    ]);
  });

  it("tells the roles once a transactional reaches the Secretaría", () => {
    const ready = amendmentFacts({
      transactional: true,
      parties: [
        { memberId: "m1", decision: "accepted" },
        { memberId: "m4", decision: "accepted" },
      ],
    });
    const fromSubmission = noticesForEvent(
      event("amendment_submitted", { admission: "pending" }),
      ready,
    );
    const fromAcceptance = noticesForEvent(
      event("acceptance_recorded", { decision: "accepted" }),
      ready,
    );
    expect(kinds(fromSubmission)).toEqual(["transactional_ready"]);
    expect(kinds(fromAcceptance)).toEqual(["transactional_ready"]);
    // Whichever path gets it there, one email per account.
    expect(fromSubmission[0]!.dedupeKey).toBe(fromAcceptance[0]!.dedupeKey);
  });

  it("does not tell about a transactional still waiting or already validated", () => {
    const waiting = amendmentFacts({
      transactional: true,
      parties: [
        { memberId: "m1", decision: "accepted" },
        { memberId: "m4", decision: "pending" },
      ],
    });
    expect(
      noticesForEvent(
        event("acceptance_recorded", { decision: "accepted" }),
        waiting,
      ),
    ).toEqual([]);
    const validated = amendmentFacts({
      transactional: true,
      validated: true,
      parties: [{ memberId: "m4", decision: "accepted" }],
    });
    expect(
      noticesForEvent(
        event("acceptance_recorded", { decision: "accepted" }),
        validated,
      ),
    ).toEqual([]);
  });

  it("never tells about the Mesa's own transactional", () => {
    const mesa = amendmentFacts({ transactional: true });
    expect(
      noticesForEvent(
        event("amendment_submitted", { admission: "admitted" }),
        mesa,
      ),
    ).toEqual([]);
    expect(
      noticesForEvent(event("amendment_validated", { method: "mesa" }), mesa),
    ).toEqual([]);
  });

  it("tells the Mesa and the authors what was validated", () => {
    expect(
      noticesForEvent(
        event("amendment_validated", { publish: true }),
        amendmentFacts(),
      ),
    ).toEqual([
      {
        kind: "submission_validated",
        memberIds: [],
        dedupeKey: "submission_validated:ev1",
      },
      {
        kind: "presenter_validated",
        memberIds: ["m2", "m3"],
        dedupeKey: "presenter_validated:ev1",
      },
    ]);
    expect(
      kinds(
        noticesForEvent(event("document_published"), documentFacts(["m2"])),
      ),
    ).toEqual(["submission_validated", "presenter_validated"]);
  });

  it("tells the authors of a late amendment an extended deadline admitted", () => {
    const facts = amendmentFacts({ validated: true });
    expect(
      noticesForEvent(
        event("amendment_late_cleared", { admitted: true }),
        facts,
      ),
    ).toEqual([
      {
        kind: "presenter_validated",
        memberIds: ["m2", "m3"],
        dedupeKey: "presenter_validated:ev1",
      },
    ]);
    // Not validated yet: only on time, nobody is told.
    expect(
      noticesForEvent(event("amendment_late_cleared"), amendmentFacts()),
    ).toEqual([]);
  });

  it("asks the document's presenters to answer a validated transactional", () => {
    const facts = (
      authorIds: string[],
      proposerMemberId: string | null = authorIds[0] ?? null,
    ): Facts => ({
      documentPresenterIds: ["m4", "m5"],
      amendment: {
        transactional: true,
        status: "submitted",
        validated: true,
        authorIds,
        parties: [],
        proposerMemberId,
      },
    });
    const told = (input: Facts) =>
      noticesForEvent(
        event("amendment_validated", { publish: true }),
        input,
      ).find((notice) => notice.kind === "presenter_transactional")?.memberIds;
    // Proposed by a party: both presenters answer it.
    expect(
      noticesForEvent(
        event("amendment_validated", { publish: true }),
        facts(["m2"]),
      ).find((notice) => notice.kind === "presenter_transactional"),
    ).toEqual({
      kind: "presenter_transactional",
      memberIds: ["m4", "m5"],
      dedupeKey: "presenter_transactional:ev1",
    });
    // Proposed by a presenter: presenting it was the document's answer
    // (one answer for all its presenters), so nobody is asked.
    expect(told(facts(["m4"]))).toBeUndefined();
    expect(told(facts(["m5", "m2"]))).toBeUndefined();
    // A presenter a party named as co-author did not present it: asked.
    expect(told(facts(["m2", "m4"], "m2"))).toEqual(["m4", "m5"]);
    // An ordinary amendment, or the Mesa's own transactional: nothing.
    expect(
      kinds(
        noticesForEvent(
          event("amendment_validated", { publish: true }),
          amendmentFacts(),
        ),
      ),
    ).not.toContain("presenter_transactional");
    expect(
      noticesForEvent(
        event("amendment_validated", { method: "mesa" }),
        facts(["m2"]),
      ),
    ).toEqual([]);
  });

  it("tells the new presenters only when a document changes hands", () => {
    const notices = noticesForEvent(
      event("document_updated", {
        changes: {
          proponentMemberId: { from: "m2", to: "m5" },
          coProponentMemberIds: { from: ["m3"], to: ["m3", "m6"] },
        },
      }),
      documentFacts(["m5", "m3", "m6"]),
    );
    expect(notices).toEqual([
      {
        kind: "presenter_assigned",
        memberIds: ["m5", "m6"],
        dedupeKey: "presenter_assigned:ev1",
      },
    ]);
  });

  it("tells the presenters about a new deadline, but not the newly assigned twice", () => {
    const notices = noticesForEvent(
      event("document_updated", {
        changes: {
          coProponentMemberIds: { from: [], to: ["m6"] },
          dueAt: { from: null, to: "2026-12-01T10:00:00Z" },
        },
      }),
      documentFacts(["m5", "m6"]),
    );
    expect(notices.map((notice) => [notice.kind, notice.memberIds])).toEqual([
      ["presenter_assigned", ["m6"]],
      ["presenter_changed", ["m5"]],
    ]);
  });

  it("drops a members' notice with nobody to tell", () => {
    expect(
      noticesForEvent(
        event("document_correction_requested"),
        documentFacts([]),
      ),
    ).toEqual([]);
  });

  it("tells the authors when their amendment is settled or changed", () => {
    for (const type of [
      "amendment_approved",
      "amendment_rejected",
      "amendment_inadmissible",
      "amendment_lapsed",
      "amendment_transacted",
      "amendment_withdrawn",
    ]) {
      expect(kinds(noticesForEvent(event(type), amendmentFacts()))).toEqual([
        "presenter_decided",
      ]);
    }
    // A transactional in force the Mesa lapsed or withdrew: only its own
    // authors get the email. The authors of what it replaced (its parties)
    // read it in their news only.
    for (const type of ["amendment_lapsed", "amendment_withdrawn"]) {
      const notices = noticesForEvent(
        event(type, {
          by: "moderator",
          replacedSources: true,
          replacedSourceIds: ["s1"],
        }),
        amendmentFacts({
          transactional: true,
          status: type === "amendment_lapsed" ? "lapsed" : "withdrawn",
          validated: true,
          parties: [{ memberId: "m4", decision: "accepted" }],
        }),
      );
      expect(notices.map((notice) => [notice.kind, notice.memberIds])).toEqual([
        ["presenter_decided", ["m2", "m3"]],
      ]);
    }
    expect(
      kinds(noticesForEvent(event("amendment_reclassified"), amendmentFacts())),
    ).toEqual(["presenter_changed"]);
    expect(
      kinds(
        noticesForEvent(
          event("amendment_correction_requested"),
          amendmentFacts(),
        ),
      ),
    ).toEqual(["presenter_correction"]);
  });
});

describe("deadline reminders", () => {
  // 08:00 in Madrid on 8 December (UTC+1).
  const now = new Date("2026-12-08T07:00:00Z");
  const phase = (dueAt: string) => deadlineReminderPhase(new Date(dueAt), now);

  it("reminds two days before and on the day, by Madrid days", () => {
    expect(phase("2026-12-10T22:59:00Z")).toBe("soon");
    expect(phase("2026-12-10T07:00:00Z")).toBe("soon");
    expect(phase("2026-12-08T22:59:00Z")).toBe("due");
    // Already past at 08:00, but still today's deadline.
    expect(phase("2026-12-08T06:00:00Z")).toBe("due");
    // 00:30 on the 11th in Madrid: three days ahead.
    expect(phase("2026-12-10T23:30:00Z")).toBeNull();
    // One day ahead: no second "soon".
    expect(phase("2026-12-09T12:00:00Z")).toBeNull();
    // Yesterday: never for a deadline already past.
    expect(phase("2026-12-07T22:59:00Z")).toBeNull();
    expect(deadlineReminderPhase(new Date(Number.NaN), now)).toBeNull();
  });

  it("keys a reminder by document, phase and deadline", () => {
    const dueAt = new Date("2026-12-10T22:59:00Z");
    const key = deadlineReminderKey("doc1", "soon", dueAt);
    expect(key).toBe(
      `presenter_deadline_reminder:doc1:soon:${dueAt.getTime()}`,
    );
    expect(parseDeadlineReminderKey(key)).toEqual({
      documentId: "doc1",
      phase: "soon",
      dueAt: dueAt.getTime(),
    });
    expect(
      deadlineReminderKey("doc1", "soon", new Date("2026-12-11T22:59:00Z")),
    ).not.toBe(key);
    expect(parseDeadlineReminderKey("presenter_assigned:ev1")).toBeNull();
    expect(
      parseDeadlineReminderKey("presenter_deadline_reminder:doc1:late:1"),
    ).toBeNull();
    expect(
      parseDeadlineReminderKey("presenter_deadline_reminder:doc1:due:soon"),
    ).toBeNull();
    expect(parseDeadlineReminderKey(`${key}:extra`)).toBeNull();
  });

  it("reads an eventless reminder row as a document event", () => {
    const dueAt = new Date("2026-12-08T22:59:00Z");
    const row = {
      id: "d1",
      kind: "presenter_deadline_reminder",
      dedupeKey: deadlineReminderKey("doc1", "due", dueAt),
      assemblyId: "asm1",
    };
    expect(deadlineReminderEvent(row)).toEqual({
      id: "d1",
      assemblyId: "asm1",
      entityType: "document",
      entityId: "doc1",
      type: DEADLINE_REMINDER_EVENT_TYPE,
      payload: { phase: "due", dueAt: dueAt.getTime() },
      actorUserId: null,
      actorMemberId: null,
      impersonationId: null,
    });
    expect(
      deadlineReminderEvent({ ...row, kind: "presenter_assigned" }),
    ).toBeNull();
    expect(deadlineReminderEvent({ ...row, dedupeKey: "doc1" })).toBeNull();
    expect(deadlineReminderEvent({ ...row, assemblyId: null })).toBeNull();
  });

  it("never comes from a recorded event", () => {
    expect(eventMayNotify(DEADLINE_REMINDER_EVENT_TYPE, {})).toBe(false);
    expect(
      noticesForEvent(
        event(DEADLINE_REMINDER_EVENT_TYPE),
        documentFacts(["m2"]),
      ),
    ).toEqual([]);
  });
});

describe("inadmissibleWording", () => {
  const amendment = { code: "ABC 4", title: "Ley" };
  const t = emailTranslator("es");

  it("says the Secretaría's no cannot be corrected, with its note", () => {
    const wording = inadmissibleWording(
      { method: "secretaria", onReview: true, note: "Fuera del objeto." },
      amendment,
      t,
    );
    expect(wording.lead).toContain("La Secretaría no ha admitido");
    expect(wording.lead).toContain("No se puede corregir");
    expect(wording.note).toEqual({
      label: "Nota de la Secretaría",
      text: "Fuera del objeto.",
    });
  });

  it("gives the Mesa's note, and no note when there is none", () => {
    const mesa = inadmissibleWording(
      { method: "mesa", note: "Motivo." },
      amendment,
      t,
    );
    expect(mesa.lead).toBe(
      "Tu enmienda ABC 4 al documento «Ley» no ha sido admitida.",
    );
    expect(mesa.note).toEqual({ label: "Nota", text: "Motivo." });
    expect(
      inadmissibleWording({ method: "vote" }, amendment, t).note,
    ).toBeNull();
  });

  it("speaks the account's language", () => {
    const wording = inadmissibleWording(
      { method: "mesa", note: "Reason." },
      amendment,
      emailTranslator("en"),
    );
    expect(wording.lead).toBe(
      "Your amendment ABC 4 to the document “Ley” has not been admitted.",
    );
    expect(wording.note).toEqual({ label: "Note", text: "Reason." });
  });
});

describe("email language", () => {
  type Tree = { [key: string]: string | Tree };
  const leaves = (node: Tree, prefix = ""): [string, string][] =>
    Object.entries(node).flatMap(([key, value]) =>
      typeof value === "string"
        ? [[`${prefix}${key}`, value] as [string, string]]
        : leaves(value, `${prefix}${key}.`),
    );
  const placeholders = (value: string) =>
    [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

  it("has every email text in every language, with the same placeholders", () => {
    const es = new Map(leaves((esMessages as { email: Tree }).email));
    const others = {
      en: enMessages,
      ca: caMessages,
      eu: euMessages,
      gl: glMessages,
      val: valMessages,
    };
    for (const [code, messages] of Object.entries(others)) {
      const target = new Map(leaves((messages as { email: Tree }).email));
      expect([...target.keys()].sort(), code).toEqual([...es.keys()].sort());
      for (const [key, value] of es) {
        expect(placeholders(target.get(key)!), `${code} ${key}`).toEqual(
          placeholders(value),
        );
      }
    }
  });

  it("has the admin texts of every kind in every language", () => {
    type AdminTexts = {
      admin: {
        notifications: {
          kinds: Record<string, { title?: unknown; description?: unknown }>;
          audience: Record<string, unknown>;
        };
      };
    };
    const all = {
      es: esMessages,
      en: enMessages,
      ca: caMessages,
      eu: euMessages,
      gl: glMessages,
      val: valMessages,
    };
    const filled = (value: unknown) =>
      typeof value === "string" && value.trim() !== "";
    for (const [code, messages] of Object.entries(all)) {
      const admin = (messages as unknown as AdminTexts).admin.notifications;
      for (const kind of NOTIFICATION_KINDS) {
        const label = `${code} ${kind}`;
        expect(filled(admin.kinds[kind]?.title), label).toBe(true);
        expect(filled(admin.kinds[kind]?.description), label).toBe(true);
        if (NOTIFICATION_AUDIENCE[kind] === "presenters") {
          expect(filled(admin.audience[kind]), label).toBe(true);
        }
      }
    }
    const grouped = NOTIFICATION_GROUPS.flatMap((group) => group.kinds);
    expect([...grouped].sort()).toEqual([...NOTIFICATION_KINDS].sort());
  });

  it("reads an account without a language, or with an unknown one, as Spanish", () => {
    expect(emailLocale(null)).toBe("es");
    expect(emailLocale("fr")).toBe("es");
    expect(emailLocale("val")).toBe("val");
  });

  it("prefixes the pages but Spanish's, as the router does", () => {
    expect(localizedOrigin("https://asambleas.example", "es")).toBe(
      "https://asambleas.example",
    );
    expect(localizedOrigin("https://asambleas.example", "en")).toBe(
      "https://asambleas.example/en",
    );
    expect(localizedOrigin("https://asambleas.example", "val")).toBe(
      "https://asambleas.example/val",
    );
  });

  it("tags the html with the language's BCP 47 tag", () => {
    expect(emailHtmlLang("es")).toBe("es-ES");
    expect(emailHtmlLang("en")).toBe("en-GB");
    expect(emailHtmlLang("val")).toBe("ca-ES-valencia");
  });

  it("names the assembly with the language's ordinal", () => {
    const assembly = { number: 80, type: "AGO" };
    expect(emailAssemblyTag(assembly, "es")).toBe("80.ª AGO");
    expect(emailAssemblyTag(assembly, "en")).toBe("80th AGO");
    expect(emailAssemblyTag(assembly, "val")).toBe("80a AGO");
    expect(emailAssemblyTag(assembly, "eu")).toBe("80. AGO");
  });

  it("names a system role as the UI does and keeps a custom one", () => {
    expect(emailRoleName("Secretaría", emailTranslator("en"))).toBe(
      "Secretariat",
    );
    expect(emailRoleName("Secretaría", emailTranslator("es"))).toBe(
      "Secretaría",
    );
    expect(emailRoleName("Tesorería", emailTranslator("en"))).toBe("Tesorería");
  });
});

describe("DEFAULT_NOTIFICATION_SETTINGS", () => {
  it("sends presented amendments and deadline reminders in the daily summary and the rest at once", () => {
    const daily = ["amendment_submitted", "presenter_deadline_reminder"];
    for (const [kind, settings] of Object.entries(
      DEFAULT_NOTIFICATION_SETTINGS.kinds,
    )) {
      expect(settings.frequency, kind).toBe(
        daily.includes(kind) ? "daily" : "immediate",
      );
    }
    expect(
      DEFAULT_NOTIFICATION_SETTINGS.kinds.presenter_deadline_reminder,
    ).toEqual({ enabled: true, roles: [], frequency: "daily" });
  });
});

describe("readNotificationSettings", () => {
  it("reads nothing stored as the defaults", () => {
    expect(readNotificationSettings(undefined)).toEqual(
      readNotificationSettings(DEFAULT_NOTIFICATION_SETTINGS),
    );
  });

  it("fills a kind or a field the row lacks and drops unknown ones", () => {
    const settings = readNotificationSettings({
      enabled: false,
      kinds: {
        document_submitted: {
          enabled: false,
          roles: ["Presidencia", "Admin", "Admin"],
        },
        old_kind: { enabled: true, roles: [], frequency: "daily" },
      },
    });
    expect(settings.enabled).toBe(false);
    expect(settings.kinds.document_submitted).toEqual({
      enabled: false,
      roles: ["Admin", "Presidencia"],
      frequency: "immediate",
    });
    expect(settings.kinds.submission_validated).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS.kinds.submission_validated,
    );
    expect("old_kind" in settings.kinds).toBe(false);
  });
});

describe("templates", () => {
  const notice = {
    tag: "80.ª AGO" as string | null,
    subject: "Enmienda presentada al documento «<Ley>»",
    heading: "Nueva enmienda",
    lead: "CEUAH ha presentado una enmienda al documento «<Ley>».",
    details: [{ label: "Documento", value: "Ley <de prueba>" }],
    note: { label: "Nota", text: "Línea 1\nLínea <2>" },
    action: { label: "Revisar", url: "https://asambleas.example/a?b=1&c=2" },
  };
  const frame = {
    origin: "https://asambleas.example",
    reason: "Por tu rol.",
    locale: "es" as const,
  };

  it("escapes every value and keeps a plain text part", () => {
    const email = renderNoticeEmail(notice, frame);
    expect(email.html).not.toContain("<Ley>");
    expect(email.html).toContain("«&lt;Ley&gt;»");
    expect(email.html).toContain("Línea 1<br />Línea &lt;2&gt;");
    expect(email.html).toContain(
      'href="https://asambleas.example/a?b=1&amp;c=2"',
    );
    expect(email.html).toContain(
      "https://asambleas.example/marca/correo-cabecera.png",
    );
    expect(email.html).toContain(">80.ª AGO</span>");
    expect(email.text).toContain(
      "Revisar: https://asambleas.example/a?b=1&c=2",
    );
    expect(email.text).toContain("Asamblea: 80.ª AGO");
    expect(email.html).toContain('<html lang="es-ES">');
    expect(email.html).toContain(
      '<a href="https://asambleas.example" style="color:',
    );
    expect(email.text).toContain(
      "configura la Secretaría en la plataforma de asambleas de CREUP: https://asambleas.example\n",
    );
  });

  it("writes the fixed texts in the account's language", () => {
    const email = renderNoticeEmail(notice, { ...frame, locale: "en" });
    expect(email.html).toContain('<html lang="en-GB">');
    expect(email.html).toContain("Email notices are set up");
    expect(email.html).not.toContain("los configura la Secretaría");
    // Pages open in the account's language; the logo and fonts do not move.
    expect(email.html).toContain('<a href="https://asambleas.example/en"');
    expect(email.html).toContain(
      "https://asambleas.example/marca/correo-cabecera.png",
    );
    expect(email.html).toContain(
      "https://asambleas.example/fonts/raleway/Raleway-Regular.woff",
    );
    expect(email.text).toContain("Assembly: 80.ª AGO");
    expect(email.text).toContain(
      "assemblies platform: https://asambleas.example/en\n",
    );
    const digest = renderDigestEmail([notice, notice], {
      ...frame,
      locale: "en",
    });
    expect(digest.subject).toBe(
      "[80.ª AGO] Notice summary: 2 updates on the assemblies platform",
    );
    expect(digest.text.startsWith("Notice summary\n")).toBe(true);
  });

  it("writes the fixed texts in Catalan, Basque, Galician and Valencian", () => {
    const spanish = renderDigestEmail([notice, notice], frame);
    const tags = {
      ca: "ca-ES",
      eu: "eu-ES",
      gl: "gl-ES",
      val: "ca-ES-valencia",
    };
    for (const [locale, tag] of Object.entries(tags) as [
      keyof typeof tags,
      string,
    ][]) {
      const email = renderNoticeEmail(notice, { ...frame, locale });
      expect(email.html, locale).toContain(`<html lang="${tag}">`);
      expect(email.html, locale).toContain(
        `<a href="https://asambleas.example/${locale}"`,
      );
      expect(email.html, locale).not.toContain("email.");
      expect(email.text, locale).not.toContain("email.");
      expect(email.text, locale).not.toContain("los configura la Secretaría");
      const digest = renderDigestEmail([notice, notice], { ...frame, locale });
      expect(digest.subject, locale).not.toBe(spanish.subject);
      expect(digest.subject.startsWith("[80.ª AGO] "), locale).toBe(true);
    }
    // A Catalan apostrophe reaches the plain text as written and the html
    // escaped, never as a vue-i18n escape or a missing key.
    const digest = renderDigestEmail([notice, notice], {
      ...frame,
      locale: "val",
    });
    expect(digest.subject).toBe(
      "[80.ª AGO] Resum d'avisos: 2 novetats en la plataforma d'assemblees",
    );
    expect(digest.text).toContain(
      "plataforma d'assemblees de la CREUP: https://asambleas.example/val",
    );
    expect(digest.html).toContain("plataforma d&#39;assemblees");
  });

  it("puts the assembly in brackets before the subject", () => {
    expect(renderNoticeEmail(notice, frame).subject).toBe(
      "[80.ª AGO] Enmienda presentada al documento «<Ley>»",
    );
    expect(renderNoticeEmail({ ...notice, tag: null }, frame).subject).toBe(
      "Enmienda presentada al documento «<Ley>»",
    );
    expect(renderNoticeEmail(notice, frame).html).toContain(
      "<title>[80.ª AGO] Enmienda",
    );
  });

  it("puts several notices in one summary", () => {
    const email = renderDigestEmail(
      [notice, { ...notice, heading: "Otra" }],
      frame,
    );
    expect(email.subject).toBe(
      "[80.ª AGO] Resumen de avisos: 2 novedades en la plataforma de asambleas",
    );
    expect(email.text).toContain("Otra");
  });

  it("names each assembly of a summary once", () => {
    const email = renderDigestEmail(
      [notice, notice, { ...notice, tag: "34.ª AGE" }],
      frame,
    );
    expect(email.subject.startsWith("[80.ª AGO, 34.ª AGE] ")).toBe(true);
  });
});

describe("mailer configuration", () => {
  it("needs a host and a sender", () => {
    expect(readSmtpConfig({ NUXT_SMTP_HOST: "smtp" })).toBeNull();
    expect(
      readSmtpConfig({
        NUXT_SMTP_HOST: "smtp",
        NUXT_SMTP_FROM_EMAIL: "asambleas@creup.example",
        NUXT_SMTP_SECURE: "true",
      }),
    ).toMatchObject({ host: "smtp", port: 465, secure: true, user: null });
  });

  it("never logs an address", () => {
    expect(
      describeSmtpError(
        new Error("550 <ana@creup.example>: mailbox unavailable\nmore"),
      ),
    ).toBe("550 <[address]>: mailbox unavailable");
  });
});

describe("notification settings across releases", () => {
  it("keeps what is stored for a kind a previous page does not send", async () => {
    const { mergeNotificationKinds, notificationSettingsBodySchema } =
      await import("~~/shared/utils/schemas/notifications");
    const { DEFAULT_NOTIFICATION_SETTINGS } =
      await import("~~/shared/constants/notifications");
    const stored = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      kinds: {
        ...DEFAULT_NOTIFICATION_SETTINGS.kinds,
        presenter_deadline_reminder: {
          enabled: false,
          roles: [],
          frequency: "daily" as const,
        },
      },
    };
    const older = Object.fromEntries(
      Object.entries(DEFAULT_NOTIFICATION_SETTINGS.kinds).filter(
        ([kind]) => kind !== "presenter_deadline_reminder",
      ),
    ) as Partial<typeof DEFAULT_NOTIFICATION_SETTINGS.kinds>;
    const body = notificationSettingsBodySchema.parse({
      settings: { enabled: true, kinds: older },
      updatedAt: null,
    });
    const merged = mergeNotificationKinds(body.settings, stored);
    expect(merged.kinds.presenter_deadline_reminder.enabled).toBe(false);
    expect(merged.kinds.document_submitted).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS.kinds.document_submitted,
    );
    // An unknown kind is still refused.
    expect(
      notificationSettingsBodySchema.safeParse({
        settings: {
          enabled: true,
          kinds: { ...older, unknown_kind: older.document_submitted },
        },
        updatedAt: null,
      }).success,
    ).toBe(false);
  });

  it("completes the kinds a previous server does not send with the defaults", async () => {
    const { completeNotificationSettings } =
      await import("~~/shared/utils/schemas/notifications");
    const { DEFAULT_NOTIFICATION_SETTINGS } =
      await import("~~/shared/constants/notifications");
    const older = Object.fromEntries(
      Object.entries(DEFAULT_NOTIFICATION_SETTINGS.kinds).filter(
        ([kind]) => kind !== "presenter_deadline_reminder",
      ),
    ) as Partial<typeof DEFAULT_NOTIFICATION_SETTINGS.kinds>;
    const complete = completeNotificationSettings({
      enabled: false,
      kinds: older,
    });
    expect(complete.enabled).toBe(false);
    expect(complete.kinds.presenter_deadline_reminder).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS.kinds.presenter_deadline_reminder,
    );
  });
});
