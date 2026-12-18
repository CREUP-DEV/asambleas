import {
  DEADLINE_REMINDER_DAYS_BEFORE,
  NOTIFICATION_AUDIENCE,
  type NotificationKind,
} from "~~/shared/constants/notifications";
import type {
  AcceptanceDecision,
  AmendmentStatus,
} from "~~/shared/constants/domain";
import { assemblyDayOffset } from "~~/shared/utils/calendar";

/**
 * Which notices one committed event gives rise to (docs/design.md, "Email
 * notifications"), before settings and accounts: pure, so the rule is
 * tested on its own. planDeliveries (./plan.ts) loads the facts and turns
 * the notices into one email per account.
 */

/** The columns of an event the plan reads. */
export interface NotifyingEvent {
  id: string;
  assemblyId: string;
  entityType: string;
  entityId: string;
  type: string;
  payload: Record<string, unknown>;
  actorUserId: string | null;
  actorMemberId: string | null;
  impersonationId: string | null;
}

/** What the plan knows about the entity, as it is once committed. */
export interface PlanFacts {
  /** A document event: its main presenter and co-presenters. */
  documentPresenterIds: string[];
  /** An amendment event: the amendment (null when gone). */
  amendment: {
    transactional: boolean;
    status: AmendmentStatus;
    validated: boolean;
    authorIds: string[];
    /** A transactional's parties (role "author") and their answers. */
    parties: { memberId: string; decision: AcceptanceDecision }[];
    /**
     * The member that presented a transactional (`meta.proposerMemberId`),
     * null when the Mesa did or for any other amendment.
     */
    proposerMemberId?: string | null;
  } | null;
}

export interface PlannedNotice {
  kind: NotificationKind;
  /** For the members' notices: the members whose accounts get it. */
  memberIds: string[];
  /** Unique per account (email_deliveries.dedupe_key). */
  dedupeKey: string;
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function change(
  payload: Record<string, unknown>,
  key: string,
): { from: unknown; to: unknown } | null {
  const changes = payload.changes;
  if (!changes || typeof changes !== "object") return null;
  const entry = (changes as Record<string, unknown>)[key];
  if (!entry || typeof entry !== "object") return null;
  const { from, to } = entry as { from?: unknown; to?: unknown };
  return { from, to };
}

/** The notices one event gives rise to, before settings and accounts. */
export function noticesForEvent(
  event: NotifyingEvent,
  facts: PlanFacts,
): PlannedNotice[] {
  const notices: PlannedNotice[] = [];
  const add = (
    kind: NotificationKind,
    memberIds: string[] = [],
    dedupeKey = `${kind}:${event.id}`,
  ) => {
    if (NOTIFICATION_AUDIENCE[kind] === "presenters" && memberIds.length === 0)
      return;
    notices.push({ kind, memberIds: [...new Set(memberIds)], dedupeKey });
  };
  const presenters = facts.documentPresenterIds;
  const amendment = facts.amendment;
  const authors = amendment?.authorIds ?? [];
  // A transactional reaching the Secretaría is told once, whichever path
  // gets it there (and however many times an answer is recorded again).
  const readyKey = `transactional_ready:${event.entityId}`;

  switch (event.type) {
    case "document_created":
      add("presenter_assigned", presenters);
      break;
    case "document_updated": {
      const main = change(event.payload, "proponentMemberId");
      const co = change(event.payload, "coProponentMemberIds");
      const assigned = [
        ...(main && typeof main.to === "string" ? [main.to] : []),
        ...(co ? ids(co.to).filter((id) => !ids(co.from).includes(id)) : []),
      ];
      add("presenter_assigned", assigned);
      if (change(event.payload, "dueAt")) {
        add(
          "presenter_changed",
          presenters.filter((id) => !assigned.includes(id)),
        );
      }
      break;
    }
    case "document_submitted":
      add("document_submitted");
      break;
    case "document_correction_requested":
      add("presenter_correction", presenters);
      break;
    case "document_published":
      add("submission_validated");
      add("presenter_validated", presenters);
      break;
    case "document_voted":
      add("presenter_decided", presenters);
      break;
    case "amendment_submitted":
      if (!amendment) break;
      if (!amendment.transactional) {
        add("amendment_submitted");
      } else if (event.payload.awaitsAuthors === true) {
        add(
          "transactional_acceptance_requested",
          amendment.parties
            .filter((party) => party.decision === "pending")
            .map((party) => party.memberId),
        );
      } else if (event.payload.admission !== "admitted") {
        // Every party accepted already (the proposer was the only one):
        // straight to the Secretaría. One the Mesa presents is admitted at
        // once and needs no validation.
        add("transactional_ready", [], readyKey);
      }
      break;
    case "acceptance_recorded":
      if (
        amendment?.transactional &&
        amendment.status === "submitted" &&
        !amendment.validated &&
        amendment.parties.length > 0 &&
        amendment.parties.every((party) => party.decision === "accepted")
      ) {
        add("transactional_ready", [], readyKey);
      }
      break;
    case "transactional_revision_proposed":
      // Including amendments in a transactional: its parties answer again
      // (the ones still to answer travel in the payload, never shown).
      add(
        "transactional_acceptance_requested",
        ids(event.payload.pendingMemberIds),
      );
      break;
    case "transactional_revision_ready":
      // A member's inclusion every party accepted: to the Secretaría.
      add(
        "transactional_ready",
        [],
        `transactional_revision_ready:${String(event.payload.revisionId)}`,
      );
      break;
    case "amendment_validated":
      // The Mesa's own transactional, validated as it presents it.
      if (event.payload.method === "mesa") break;
      add("submission_validated");
      add("presenter_validated", authors);
      // A member's transactional: the document's presenters answer it
      // next, unless one of them presented it, which was their answer
      // (user's decision of 2026-11-21: one answer for the document). A
      // presenter another member named as co-author still answers it.
      if (
        amendment?.transactional &&
        !(
          amendment.proposerMemberId &&
          presenters.includes(amendment.proposerMemberId)
        )
      ) {
        add("presenter_transactional", presenters);
      }
      break;
    case "amendment_correction_requested":
      add("presenter_correction", authors);
      break;
    case "amendment_admitted":
      add("presenter_validated", authors);
      break;
    case "amendment_late_cleared":
      // An extended deadline admitted it, as the Mesa's admission would
      // (ENM-10); only on time, with no admission, it tells nobody.
      if (event.payload.admitted === true) add("presenter_validated", authors);
      break;
    case "amendment_inadmissible":
    case "amendment_approved":
    case "amendment_rejected":
    case "amendment_lapsed":
    case "amendment_transacted":
    case "amendment_withdrawn":
      add("presenter_decided", authors);
      break;
    case "amendment_reclassified":
    case "amendment_authors_changed":
      add("presenter_changed", authors);
      break;
  }
  return notices;
}

// Deadline reminders (no event: queueDueReminders in ./sender.ts queues them)

export type DeadlineReminderPhase = "soon" | "due";

const DEADLINE_REMINDER_KIND: NotificationKind = "presenter_deadline_reminder";

/**
 * The type of the event deadlineReminderEvent builds for the composer:
 * never stored, never in NOTIFYING_EVENT_TYPES.
 */
export const DEADLINE_REMINDER_EVENT_TYPE = "document_deadline_reminder";

/**
 * Which reminder a deadline gets on `now`'s day, by calendar days in
 * Europe/Madrid: `soon` exactly DEADLINE_REMINDER_DAYS_BEFORE days before,
 * `due` on its day, none otherwise (never for a day already past).
 */
export function deadlineReminderPhase(
  dueAt: Date,
  now: Date,
): DeadlineReminderPhase | null {
  const days = assemblyDayOffset(dueAt, now);
  if (days === 0) return "due";
  if (days === DEADLINE_REMINDER_DAYS_BEFORE) return "soon";
  return null;
}

/**
 * The dedupe key of a reminder: one per account, document, phase and
 * deadline, so a moved deadline gets its own. Ids hold no colon.
 */
export function deadlineReminderKey(
  documentId: string,
  phase: DeadlineReminderPhase,
  dueAt: Date,
): string {
  return `${DEADLINE_REMINDER_KIND}:${documentId}:${phase}:${dueAt.getTime()}`;
}

/** What a reminder's dedupe key names. */
export interface DeadlineReminderKey {
  documentId: string;
  phase: DeadlineReminderPhase;
  /** The deadline it was queued for, in epoch milliseconds. */
  dueAt: number;
}

/** The parts of a reminder's dedupe key, null when it is not one. */
export function parseDeadlineReminderKey(
  key: string,
): DeadlineReminderKey | null {
  const parts = key.split(":");
  if (parts.length !== 4) return null;
  const [kind, documentId, phase, time] = parts as [
    string,
    string,
    string,
    string,
  ];
  if (kind !== DEADLINE_REMINDER_KIND || !documentId) return null;
  if (phase !== "soon" && phase !== "due") return null;
  if (!/^[0-9]+$/.test(time)) return null;
  return { documentId, phase, dueAt: Number(time) };
}

/**
 * The event a reminder row stands for: it has none, and its key names the
 * document. Null for any other row.
 */
export function deadlineReminderEvent(row: {
  id: string;
  kind: string;
  dedupeKey: string;
  assemblyId: string | null;
}): NotifyingEvent | null {
  if (row.kind !== DEADLINE_REMINDER_KIND || !row.assemblyId) return null;
  const key = parseDeadlineReminderKey(row.dedupeKey);
  if (!key) return null;
  return {
    id: row.id,
    assemblyId: row.assemblyId,
    entityType: "document",
    entityId: key.documentId,
    type: DEADLINE_REMINDER_EVENT_TYPE,
    payload: { phase: key.phase, dueAt: key.dueAt },
    actorUserId: null,
    actorMemberId: null,
    impersonationId: null,
  };
}
