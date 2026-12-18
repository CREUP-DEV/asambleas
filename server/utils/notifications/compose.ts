import { eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { assemblies, documents, members } from "../../db/schema";
import {
  canManageDocuments,
  canReviewAmendments,
  type Actor,
} from "../domain/actor";
import {
  canSeeLoadedAmendment,
  findAmendmentsByIds,
  loadedMainAuthor,
  type LoadedAmendment,
} from "../domain/amendments";
import { loadCoProponentIds } from "../domain/presenters";
import {
  canSeeAssembly,
  canSeeDocument,
  visibleAcronym,
} from "../domain/visibility";
import { formatExportDateTime } from "../export/labels";
import type {
  EmailSkipReason,
  NotificationKind,
} from "~~/shared/constants/notifications";
import type { LocaleCode } from "~~/shared/constants/locales";
import { assemblyDayOffset } from "~~/shared/utils/calendar";
import { buildAssemblySlug } from "~~/shared/utils/slug";
import {
  emailAssemblyTag,
  emailRoleName,
  emailTranslator,
  loadEmailLabels,
  localizedOrigin,
  type EmailTranslate,
} from "./locale";
import type { NotifyingEvent } from "./plan";
import type { EmailDetail, EmailNotice } from "./template";
import { inadmissibleWording } from "./wording";

/**
 * What one notice says to one account (docs/design.md, "Email
 * notifications"). It is composed when the email goes, as that account
 * sees things then: the same visibility rules as the platform
 * (canSeeAssembly, canSeeDocument, canSeeLoadedAmendment) and the
 * executive offices as "CEA" for whoever may not see them
 * (visibleAcronym). Never the text of a document or an amendment: the code,
 * the title, who presents it and a link. In the account's language
 * (./locale.ts): every sentence is one key of `email.*` with the title, the
 * code and the members as placeholders, never pieced together from
 * fragments, since word order differs between languages.
 */

export type ComposeResult =
  | { notice: EmailNotice; reason: string }
  | { skip: EmailSkipReason };

interface MemberLite {
  id: string;
  acronym: string;
  kind: string;
}

interface Context {
  actor: Actor;
  event: NotifyingEvent;
  /** The platform's pages in the account's language (localizedOrigin). */
  pages: string;
  locale: LocaleCode;
  t: EmailTranslate;
  assembly: {
    id: string;
    number: number;
    type: string;
    status: (typeof assemblies.$inferSelect)["status"];
  };
  document: typeof documents.$inferSelect & {
    coProponentMemberIds: string[];
  };
  amendment: LoadedAmendment | null;
  members: Map<string, MemberLite>;
  /** Codes of what a transactional groups, only those the account sees. */
  sourceCodes: Map<string, string>;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function acronyms(ctx: Context, ids: readonly string[]): string {
  const names = [
    ...new Set(
      ids
        .map((id) => ctx.members.get(id))
        .filter((member): member is MemberLite => Boolean(member))
        .map((member) =>
          visibleAcronym(ctx.actor, {
            acronym: member.acronym,
            kind: member.kind as never,
          }),
        ),
    ),
  ];
  return names.join(", ");
}

function code(amendment: { code: string | null }, t: EmailTranslate): string {
  return amendment.code ?? t("email.details.noNumber");
}

function documentPresenterIds(ctx: Context): string[] {
  return [
    ...(ctx.document.proponentMemberId ? [ctx.document.proponentMemberId] : []),
    ...ctx.document.coProponentMemberIds,
  ];
}

function amendmentAuthorIds(amendment: LoadedAmendment): string[] {
  const main = loadedMainAuthor(amendment);
  const ids = amendment.authors.map((author) => author.memberId);
  return main ? [main, ...ids.filter((id) => id !== main)] : ids;
}

function base(ctx: Context): {
  assemblyPath: string;
  documentPath: string;
  details: EmailDetail[];
} {
  const assemblyPath = `${ctx.pages}/asambleas/${buildAssemblySlug(ctx.assembly)}`;
  return {
    assemblyPath,
    documentPath: `${assemblyPath}/documentos/${encodeURIComponent(ctx.document.slug)}`,
    // The assembly is the email's badge (EmailNotice.tag).
    details: [
      { label: ctx.t("email.details.document"), value: ctx.document.title },
    ],
  };
}

/**
 * The key of an outcome a vote decided, by how it was voted: a plain vote,
 * or one between alternatives with or without a winner (user's decisions
 * of 2026-11-20). The winner goes in `option` ("A", "B"...).
 */
function voteOutcome(
  payload: Record<string, unknown>,
  key: "approvedVote" | "rejectedVote",
): { key: string; option: string } {
  const prefix = `email.notices.presenterDecided.${key}`;
  if (payload.alternatives !== true) return { key: prefix, option: "" };
  const winner = payload.winningOption;
  return typeof winner === "number"
    ? {
        key: `${prefix}Alternatives`,
        option: String.fromCharCode(65 + winner),
      }
    : { key: `${prefix}NoWinner`, option: "" };
}

function amendmentLink(documentPath: string, amendment: { id: string }) {
  return `${documentPath}?enmienda=${encodeURIComponent(amendment.id)}`;
}

/** What a transactional groups, by code: none for any other amendment. */
function groupsDetails(
  ctx: Context,
  amendment: LoadedAmendment,
): EmailDetail[] {
  if (amendment.kind !== "transactional" || amendment.sources.length === 0) {
    return [];
  }
  return [
    {
      label: ctx.t("email.details.groups"),
      value: amendment.sources
        .map(
          (source) =>
            ctx.sourceCodes.get(source.sourceId) ??
            ctx.t("email.details.noNumber"),
        )
        .join(", "),
    },
  ];
}

function amendmentDetails(
  ctx: Context,
  amendment: LoadedAmendment,
): EmailDetail[] {
  const { t } = ctx;
  const details: EmailDetail[] = [
    { label: t("email.details.amendment"), value: code(amendment, t) },
    {
      label:
        amendment.authors.length > 1
          ? t("email.details.presentedByMany")
          : t("email.details.presentedBy"),
      value: acronyms(ctx, amendmentAuthorIds(amendment)),
    },
  ];
  if (amendment.kind !== "transactional") {
    const kindKey = `amendment.kinds.${amendment.kind}`;
    const kind = t(kindKey);
    details.push({
      label: t("email.details.kind"),
      value: kind === kindKey ? amendment.kind : kind,
    });
  }
  return [...details, ...groupsDetails(ctx, amendment)];
}

/** Where a notice about submissions points: the inbox, for who reviews. */
function reviewLink(ctx: Context, paths: ReturnType<typeof base>): string {
  return canReviewAmendments(ctx.actor) || canManageDocuments(ctx.actor)
    ? `${paths.assemblyPath}/validacion`
    : ctx.amendment
      ? amendmentLink(paths.documentPath, ctx.amendment)
      : paths.documentPath;
}

function deadline(ctx: Context, date: Date | null): string | null {
  return date ? formatExportDateTime(date, ctx.locale) : null;
}

/** The "after a correction" row of a submission sent again. */
function afterCorrectionDetails(ctx: Context): EmailDetail[] {
  return ctx.event.payload.afterCorrection === true
    ? [
        {
          label: ctx.t("email.details.submission"),
          value: ctx.t("email.details.afterCorrection"),
        },
      ]
    : [];
}

type Composer = (ctx: Context) => Omit<EmailNotice, "tag"> | null;

const COMPOSERS: Record<NotificationKind, Composer> = {
  document_submitted(ctx) {
    const { t } = ctx;
    const k = "email.notices.documentSubmitted";
    const paths = base(ctx);
    const by = acronyms(ctx, documentPresenterIds(ctx));
    const title = ctx.document.title;
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: by ? t(`${k}.leadBy`, { by, title }) : t(`${k}.lead`, { title }),
      details: [
        ...paths.details,
        ...(by ? [{ label: t("email.details.presentedBy"), value: by }] : []),
        ...afterCorrectionDetails(ctx),
      ],
      note: null,
      action: { label: t("email.actions.review"), url: reviewLink(ctx, paths) },
    };
  },

  amendment_submitted(ctx) {
    const amendment = ctx.amendment;
    if (!amendment) return null;
    const { t } = ctx;
    const k = "email.notices.amendmentSubmitted";
    const paths = base(ctx);
    const by = acronyms(ctx, amendmentAuthorIds(amendment));
    const title = ctx.document.title;
    const details = [...paths.details, ...amendmentDetails(ctx, amendment)];
    if (amendment.late) {
      details.push({
        label: t("email.details.deadline"),
        value: t("email.details.lateForReview"),
      });
    }
    details.push(...afterCorrectionDetails(ctx));
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: t(`${k}.lead`, { by, title }),
      details,
      note: null,
      action: { label: t("email.actions.review"), url: reviewLink(ctx, paths) },
    };
  },

  transactional_ready(ctx) {
    const amendment = ctx.amendment;
    if (!amendment) return null;
    const { t } = ctx;
    const k = "email.notices.transactionalReady";
    const paths = base(ctx);
    const by = acronyms(ctx, amendmentAuthorIds(amendment));
    const title = ctx.document.title;
    // An inclusion every party accepted: validated on the transactional.
    if (ctx.event.type === "transactional_revision_ready") {
      return {
        subject: t(`${k}.revisionSubject`, { title }),
        heading: t(`${k}.revisionHeading`),
        lead: t(`${k}.revisionLead`, { code: code(amendment, t), title }),
        details: [...paths.details, ...amendmentDetails(ctx, amendment)],
        note: null,
        action: {
          label: t("email.actions.validate"),
          url: amendmentLink(paths.documentPath, amendment),
        },
      };
    }
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: t(`${k}.lead`, { by, title }),
      details: [...paths.details, ...amendmentDetails(ctx, amendment)],
      note: null,
      action: { label: t("email.actions.review"), url: reviewLink(ctx, paths) },
    };
  },

  submission_validated(ctx) {
    const { t } = ctx;
    const k = "email.notices.submissionValidated";
    const paths = base(ctx);
    const amendment = ctx.amendment;
    const title = ctx.document.title;
    if (!amendment) {
      const by = acronyms(ctx, documentPresenterIds(ctx));
      return {
        subject: t("email.subjects.documentPublished", { title }),
        heading: t(`${k}.documentHeading`),
        lead: by
          ? t(`${k}.documentLeadBy`, { by, title })
          : t(`${k}.documentLead`, { title }),
        details: [
          ...paths.details,
          ...(by ? [{ label: t("email.details.presentedBy"), value: by }] : []),
        ],
        note: null,
        action: {
          label: t("email.actions.viewDocument"),
          url: paths.documentPath,
        },
      };
    }
    const details = [...paths.details, ...amendmentDetails(ctx, amendment)];
    if (amendment.late && amendment.admission === "pending") {
      details.push({
        label: t("email.details.deadline"),
        value: t("email.details.lateForMesa"),
      });
    }
    if (!amendment.publishedAt) {
      details.push({
        label: t("email.details.published"),
        value: t("email.details.notYet"),
      });
    }
    const transactional = amendment.kind === "transactional";
    return {
      subject: t("email.subjects.amendmentValidated", { title }),
      heading: t(
        transactional ? `${k}.transactionalHeading` : `${k}.amendmentHeading`,
      ),
      lead: t(transactional ? `${k}.transactionalLead` : `${k}.amendmentLead`, {
        code: code(amendment, t),
        title,
      }),
      details,
      note: null,
      action: {
        label: t("email.actions.viewAmendment"),
        url: amendmentLink(paths.documentPath, amendment),
      },
    };
  },

  transactional_acceptance_requested(ctx) {
    const amendment = ctx.amendment;
    if (!amendment) return null;
    const { t } = ctx;
    const k = "email.notices.acceptanceRequested";
    const paths = base(ctx);
    const by = acronyms(ctx, amendmentAuthorIds(amendment));
    const title = ctx.document.title;
    const action = {
      label: t("email.actions.respond"),
      url: amendmentLink(paths.documentPath, amendment),
    };
    if (ctx.event.type === "transactional_revision_proposed") {
      return {
        subject: t(`${k}.revisionSubject`, { title }),
        heading: t(`${k}.revisionHeading`),
        lead: t(`${k}.revisionLead`, { code: code(amendment, t), title }),
        details: [...paths.details],
        note: null,
        action,
      };
    }
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: t(`${k}.lead`, { by, title }),
      details: [
        ...paths.details,
        { label: t("email.details.proposedBy"), value: by },
        ...groupsDetails(ctx, amendment),
      ],
      note: null,
      action,
    };
  },

  presenter_assigned(ctx) {
    const { t } = ctx;
    const k = "email.notices.presenterAssigned";
    const paths = base(ctx);
    const own = ctx.actor.memberId;
    const member =
      (own ? ctx.members.get(own)?.acronym : undefined) ?? t(`${k}.yourMember`);
    const main = own !== null && ctx.document.proponentMemberId === own;
    const due = deadline(ctx, ctx.document.dueAt);
    const title = ctx.document.title;
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: t(main ? `${k}.leadMain` : `${k}.leadCo`, { member, title }),
      details: [
        ...paths.details,
        ...(due
          ? [{ label: t("email.details.internalDeadline"), value: due }]
          : []),
      ],
      note: null,
      action:
        ctx.document.status === "draft"
          ? {
              label: t("email.actions.prepareDocument"),
              url: `${paths.documentPath}/editar`,
            }
          : { label: t("email.actions.viewDocument"), url: paths.documentPath },
    };
  },

  presenter_correction(ctx) {
    const { t } = ctx;
    const k = "email.notices.presenterCorrection";
    const paths = base(ctx);
    const note = text(ctx.event.payload.note);
    const amendment = ctx.amendment;
    const title = ctx.document.title;
    return {
      subject: amendment
        ? t(`${k}.amendmentSubject`, { title })
        : t(`${k}.documentSubject`, { title }),
      heading: t(`${k}.heading`),
      lead: amendment
        ? t(`${k}.amendmentLead`, { code: code(amendment, t), title })
        : t(`${k}.documentLead`, { title }),
      details: [
        ...paths.details,
        ...(amendment ? amendmentDetails(ctx, amendment) : []),
      ],
      note: note
        ? { label: t("email.details.secretariaNote"), text: note }
        : null,
      action: amendment
        ? {
            label: t("email.actions.correctAmendment"),
            url: amendmentLink(paths.documentPath, amendment),
          }
        : {
            label: t("email.actions.correctDocument"),
            url: `${paths.documentPath}/editar`,
          },
    };
  },

  presenter_validated(ctx) {
    const { t } = ctx;
    const k = "email.notices.presenterValidated";
    const paths = base(ctx);
    const amendment = ctx.amendment;
    const title = ctx.document.title;
    if (!amendment) {
      return {
        subject: t("email.subjects.documentPublished", { title }),
        heading: t(`${k}.documentHeading`),
        lead: t(`${k}.documentLead`, { title }),
        details: paths.details,
        note: null,
        action: {
          label: t("email.actions.viewDocument"),
          url: paths.documentPath,
        },
      };
    }
    const params = { code: code(amendment, t), title };
    // Admitted after it was validated late: by the Mesa, or by an extended
    // deadline that left it on time (amendment_late_cleared, ENM-10).
    const admitted =
      ctx.event.type === "amendment_admitted" ||
      ctx.event.type === "amendment_late_cleared";
    let lead: string;
    if (ctx.event.type === "amendment_late_cleared") {
      lead = t(`${k}.lateClearedLead`, params);
    } else if (admitted) {
      lead = t(`${k}.admittedLead`, params);
    } else {
      lead = t(
        amendment.kind === "transactional"
          ? `${k}.transactionalLead`
          : `${k}.amendmentLead`,
        params,
      );
      if (amendment.late && amendment.admission === "pending") {
        lead += ` ${t(`${k}.lateAddition`)}`;
      } else if (amendment.publishedAt) {
        lead += ` ${t(`${k}.publicAddition`)}`;
      }
    }
    return {
      subject: t("email.subjects.amendmentValidated", { title }),
      heading: t(admitted ? `${k}.admittedHeading` : `${k}.validatedHeading`),
      lead,
      details: [...paths.details, ...amendmentDetails(ctx, amendment)],
      note: null,
      action: {
        label: t("email.actions.viewAmendment"),
        url: amendmentLink(paths.documentPath, amendment),
      },
    };
  },

  presenter_transactional(ctx) {
    const amendment = ctx.amendment;
    if (!amendment) return null;
    const { t } = ctx;
    const k = "email.notices.presenterTransactional";
    const paths = base(ctx);
    const by = acronyms(ctx, amendmentAuthorIds(amendment));
    const title = ctx.document.title;
    return {
      subject: t(`${k}.subject`, { title }),
      heading: t(`${k}.heading`),
      lead: t(`${k}.lead`, { by, code: code(amendment, t), title }),
      details: [
        ...paths.details,
        { label: t("email.details.presentedBy"), value: by },
        ...groupsDetails(ctx, amendment),
      ],
      note: null,
      action: {
        label: t("email.actions.respond"),
        url: amendmentLink(paths.documentPath, amendment),
      },
    };
  },

  presenter_decided(ctx) {
    const { t } = ctx;
    const k = "email.notices.presenterDecided";
    const paths = base(ctx);
    const amendment = ctx.amendment;
    const payload = ctx.event.payload;
    const title = ctx.document.title;
    if (!amendment) {
      const result = payload.result;
      const lead =
        result === "approved"
          ? t(`${k}.documentApproved`, { title })
          : result === "rejected"
            ? t(`${k}.documentRejected`, { title })
            : t(`${k}.documentVoted`, { title });
      return {
        subject: t(`${k}.documentSubject`, { title }),
        heading: t(`${k}.documentHeading`),
        lead,
        details: paths.details,
        note: null,
        action: {
          label: t("email.actions.viewDocument"),
          url: paths.documentPath,
        },
      };
    }
    const params = { code: code(amendment, t), title };
    let heading = t(`${k}.resolvedHeading`);
    let lead: string;
    // Why it was not admitted: the note the decision carries (the
    // Secretaría's when it reviewed it, the Mesa's otherwise).
    const outcomeNote = text(payload.outcomeNote);
    let note: { label: string; text: string } | null = outcomeNote
      ? { label: t("email.details.note"), text: outcomeNote }
      : null;
    switch (ctx.event.type) {
      case "amendment_approved": {
        heading = t(`${k}.approvedHeading`);
        // A formal amendment is accepted by itself, not by the presenter.
        if (payload.method !== "proponent") {
          const outcome = voteOutcome(payload, "approvedVote");
          lead = t(outcome.key, { ...params, option: outcome.option });
        } else {
          lead = t(
            payload.reason === "formal"
              ? `${k}.approvedFormal`
              : `${k}.approvedByPresenter`,
            params,
          );
        }
        break;
      }
      case "amendment_rejected": {
        heading = t(`${k}.rejectedHeading`);
        // A formal one its main presenter rejected is not debated by
        // default (positionEffect "reject").
        if (payload.reason === "formal_rejected") {
          lead = t(`${k}.rejectedFormal`, params);
        } else {
          const outcome = voteOutcome(payload, "rejectedVote");
          lead = t(outcome.key, { ...params, option: outcome.option });
        }
        break;
      }
      case "amendment_inadmissible": {
        heading = t(`${k}.inadmissibleHeading`);
        const wording = inadmissibleWording(payload, params, t);
        lead = wording.lead;
        note = wording.note ?? note;
        break;
      }
      case "amendment_transacted": {
        heading = t(`${k}.transactedHeading`);
        const by = text(payload.code);
        lead = by
          ? t(`${k}.transacted`, { ...params, transactional: by })
          : t(`${k}.transactedUnnamed`, params);
        break;
      }
      case "amendment_lapsed":
        heading = t(`${k}.lapsedHeading`);
        lead = t(
          payload.reason === "sources_transacted"
            ? `${k}.lapsedSourcesTransacted`
            : payload.reason === "sources_inadmissible"
              ? `${k}.lapsedSourcesInadmissible`
              : `${k}.lapsed`,
          params,
        );
        break;
      case "amendment_withdrawn":
        if (payload.by === "sources_closed") {
          heading = t(`${k}.closedHeading`);
          lead = t(`${k}.closedSourcesResolved`, params);
        } else if (payload.by === "author_rejection") {
          heading = t(`${k}.closedHeading`);
          lead = t(`${k}.closedPartyRejected`, params);
        } else {
          heading = t(`${k}.withdrawnHeading`);
          lead = t(`${k}.withdrawn`, params);
        }
        break;
      default:
        lead = t(`${k}.resolved`, params);
    }
    return {
      subject: t("email.subjects.headingAndTitle", { heading, title }),
      heading,
      lead,
      details: [...paths.details, ...amendmentDetails(ctx, amendment)],
      note,
      action: {
        label: t("email.actions.viewAmendment"),
        url: amendmentLink(paths.documentPath, amendment),
      },
    };
  },

  presenter_changed(ctx) {
    const { t } = ctx;
    const k = "email.notices.presenterChanged";
    const paths = base(ctx);
    const amendment = ctx.amendment;
    const payload = ctx.event.payload;
    const title = ctx.document.title;
    if (!amendment) {
      const due = deadline(ctx, ctx.document.dueAt);
      return {
        subject: t(`${k}.deadlineSubject`, { title }),
        heading: t(`${k}.deadlineHeading`),
        lead: due
          ? t(`${k}.deadlineLead`, { date: due, title })
          : t(`${k}.noDeadlineLead`, { title }),
        details: paths.details,
        note: null,
        action:
          ctx.document.status === "draft"
            ? {
                label: t("email.actions.prepareDocument"),
                url: `${paths.documentPath}/editar`,
              }
            : {
                label: t("email.actions.viewDocument"),
                url: paths.documentPath,
              },
      };
    }
    const params = { code: code(amendment, t), title };
    let heading: string;
    let lead: string;
    if (ctx.event.type === "amendment_reclassified") {
      const kindLabel = (value: unknown): string => {
        const key = `amendment.kinds.${String(value)}`;
        const label = t(key);
        return label === key ? "" : label;
      };
      const from = kindLabel(payload.from);
      const to = kindLabel(payload.to);
      heading = t(`${k}.reclassifiedHeading`);
      lead =
        from && to
          ? t(`${k}.reclassifiedLeadFromTo`, { ...params, from, to })
          : t(`${k}.reclassifiedLead`, params);
    } else {
      heading = t(`${k}.authorsHeading`);
      lead = t(`${k}.authorsLead`, params);
    }
    return {
      subject: t("email.subjects.headingAndTitle", { heading, title }),
      heading,
      lead,
      details: [...paths.details, ...amendmentDetails(ctx, amendment)],
      note: null,
      action: {
        label: t("email.actions.viewAmendment"),
        url: amendmentLink(paths.documentPath, amendment),
      },
    };
  },

  presenter_deadline_reminder(ctx) {
    const { t } = ctx;
    // Queued without an event (queueDueReminders): gone once the document
    // was sent, or its deadline removed or moved since.
    const dueAt = ctx.document.dueAt;
    const expected = ctx.event.payload.dueAt;
    if (
      !dueAt ||
      ctx.document.status !== "draft" ||
      typeof expected !== "number" ||
      dueAt.getTime() !== expected
    ) {
      return null;
    }
    // Worded as things are when it goes: a send retried the next morning,
    // or a deadline earlier than the job, reads as passed.
    const now = new Date();
    // A «soon» reminder still waiting on the deadline's day or later (its
    // sends failed): that day's own «due» row says it, or nothing does.
    if (
      ctx.event.payload.phase === "soon" &&
      assemblyDayOffset(dueAt, now) <= 0
    ) {
      return null;
    }
    const which =
      dueAt.getTime() <= now.getTime()
        ? "passed"
        : assemblyDayOffset(dueAt, now) === 0
          ? "due"
          : "soon";
    const k = "email.notices.presenterDeadlineReminder";
    const paths = base(ctx);
    const title = ctx.document.title;
    const date = deadline(ctx, dueAt)!;
    const heading = t(`${k}.${which}Heading`);
    return {
      subject: t("email.subjects.headingAndTitle", { heading, title }),
      heading,
      lead: t(`${k}.${which}Lead`, { date, title }),
      details: [
        ...paths.details,
        { label: t("email.details.internalDeadline"), value: date },
      ],
      note: null,
      action: {
        label: t("email.actions.prepareDocument"),
        url: `${paths.documentPath}/editar`,
      },
    };
  },
};

/** Why the account gets it: the footer's sentence. */
function reasonFor(kind: NotificationKind, ctx: Context): string {
  const { t } = ctx;
  if (
    kind === "document_submitted" ||
    kind === "amendment_submitted" ||
    kind === "transactional_ready" ||
    kind === "submission_validated"
  ) {
    const role = ctx.actor.user.role?.name;
    return role
      ? t("email.reasons.role", { role: emailRoleName(role, t) })
      : t("email.reasons.roleUnnamed");
  }
  const own = ctx.actor.memberId ? ctx.members.get(ctx.actor.memberId) : null;
  return own
    ? t("email.reasons.member", { member: own.acronym })
    : t("email.reasons.memberUnnamed");
}

/**
 * The notice of one delivery for its account, in `locale` (the account's
 * language), or why it is not sent: `gone` when what it was about no
 * longer exists, `not_visible` when the account may not see it now.
 */
export async function composeNotice(input: {
  kind: NotificationKind;
  event: NotifyingEvent;
  actor: Actor;
  origin: string;
  locale: LocaleCode;
}): Promise<ComposeResult> {
  const { event, actor } = input;
  let amendment: LoadedAmendment | null = null;
  let documentId: string;
  if (event.entityType === "amendment") {
    [amendment = null] = await findAmendmentsByIds(db, [event.entityId]);
    if (!amendment) return { skip: "gone" };
    documentId = amendment.documentId;
  } else if (event.entityType === "document") {
    documentId = event.entityId;
  } else {
    return { skip: "gone" };
  }

  const [[assembly], [documentRow], coIds] = await Promise.all([
    db
      .select({
        id: assemblies.id,
        number: assemblies.number,
        type: assemblies.type,
        status: assemblies.status,
      })
      .from(assemblies)
      .where(eq(assemblies.id, event.assemblyId)),
    db.select().from(documents).where(eq(documents.id, documentId)),
    loadCoProponentIds(db, [documentId]),
  ]);
  if (!assembly || !documentRow) return { skip: "gone" };
  const document = {
    ...documentRow,
    coProponentMemberIds: coIds.get(documentId) ?? [],
  };

  if (!canSeeAssembly(actor, assembly)) return { skip: "not_visible" };
  if (!canSeeDocument(actor, document)) return { skip: "not_visible" };
  if (amendment && !canSeeLoadedAmendment(actor, amendment, document)) {
    return { skip: "not_visible" };
  }

  const sourceIds = amendment?.sources.map((source) => source.sourceId) ?? [];
  const memberIds = new Set<string>([
    ...(document.proponentMemberId ? [document.proponentMemberId] : []),
    ...document.coProponentMemberIds,
    ...(amendment?.authors.map((author) => author.memberId) ?? []),
    ...(actor.memberId ? [actor.memberId] : []),
  ]);
  const [memberRows, sources] = await Promise.all([
    db
      .select({ id: members.id, acronym: members.acronym, kind: members.kind })
      .from(members)
      .where(inArray(members.id, [...memberIds])),
    sourceIds.length > 0 ? findAmendmentsByIds(db, sourceIds) : [],
  ]);

  await loadEmailLabels(input.locale);
  const t = emailTranslator(input.locale);
  const ctx: Context = {
    actor,
    event,
    pages: localizedOrigin(input.origin, input.locale),
    locale: input.locale,
    t,
    assembly,
    document,
    amendment,
    members: new Map(memberRows.map((row) => [row.id, row])),
    sourceCodes: new Map(
      sources
        .filter((source) => canSeeLoadedAmendment(actor, source, document))
        .map((source) => [source.id, code(source, t)]),
    ),
  };
  const composed = COMPOSERS[input.kind](ctx);
  if (!composed) return { skip: "gone" };
  return {
    notice: { ...composed, tag: emailAssemblyTag(assembly, input.locale) },
    reason: reasonFor(input.kind, ctx),
  };
}
