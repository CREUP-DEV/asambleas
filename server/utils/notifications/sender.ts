import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from "drizzle-orm";
import { db } from "../../db";
import {
  assemblies,
  documents,
  emailDeliveries,
  events,
  notificationOutbox,
  users,
} from "../../db/schema";
import { logError, logInfo, logWarn } from "../core/logger";
import { loadActorForUser, type Actor } from "../domain/actor";
import type { Executor } from "../domain/events";
import { loadCoProponentIds } from "../domain/presenters";
import { emailFingerprint } from "../members/intranet";
import { RETIRED_EMAIL_SUFFIX } from "~~/shared/constants/identity";
import {
  DEADLINE_REMINDER_DAYS_BEFORE,
  EMAIL_MAX_ATTEMPTS,
  EMAIL_TEST_KIND,
  NOTIFICATION_KINDS,
  type EmailSkipReason,
  type NotificationFrequency,
  type NotificationKind,
  type NotificationSettings,
} from "~~/shared/constants/notifications";
import type { LocaleCode } from "~~/shared/constants/locales";
import { composeNotice } from "./compose";
import {
  emailLocale,
  emailTranslator,
  loadEmailLabels,
  localizedOrigin,
} from "./locale";
import {
  describeSmtpError,
  readSmtpConfig,
  sendEmail,
  siteOrigin,
  type SmtpConfig,
} from "./mailer";
import {
  loadMemberAccounts,
  planDeliveries,
  type NotifyingEvent,
} from "./plan";
import {
  deadlineReminderEvent,
  deadlineReminderKey,
  deadlineReminderPhase,
} from "./rules";
import { loadNotificationSettings } from "./settings";
import {
  renderDigestEmail,
  renderNoticeEmail,
  type EmailNotice,
  type RenderedEmail,
} from "./template";

/**
 * The sender (docs/design.md, "Email notifications"):
 * 1. `processOutbox` reads the committed events of notification_outbox and
 *    queues one email_deliveries row per account and notice (planDeliveries).
 * 2. `sendImmediate` sends the `immediate` deliveries one by one, retrying
 *    a failed send with a growing pause up to EMAIL_MAX_ATTEMPTS.
 * 3. `sendDigests` sends the `daily` ones once a day, one email per account.
 * 4. `queueDueReminders` queues the deadline reminders, rows without an
 *    event, before the daily summaries (the same daily job).
 * Each email is composed when it goes, as its account sees things then,
 * in its language (users.locale; Spanish while it has none).
 * Rows are claimed with SKIP LOCKED, so two processes never send one twice.
 * Logs never carry an address (`accountRef`).
 */

type DeliveryRow = typeof emailDeliveries.$inferSelect;

const OUTBOX_BATCH = 50;
const SEND_BATCH = 20;
/** Outbox attempts before an event is given up (logged). */
const OUTBOX_MAX_ATTEMPTS = 5;
/** Pause after the n-th failed send, in minutes. */
const RETRY_MINUTES = [1, 5, 15, 60, 180];

function isKind(value: string): value is NotificationKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

/**
 * One event as the notices read it. The outbox pass passes its transaction,
 * so it holds one connection instead of waiting for a second one (SRV-7).
 */
async function loadEvent(
  executor: Executor,
  id: string,
): Promise<NotifyingEvent | null> {
  const [row] = await executor
    .select({
      id: events.id,
      assemblyId: events.assemblyId,
      entityType: events.entityType,
      entityId: events.entityId,
      type: events.type,
      payload: events.payload,
      actorUserId: events.actorUserId,
      actorMemberId: events.actorMemberId,
      impersonationId: events.impersonationId,
    })
    .from(events)
    .where(eq(events.id, id));
  return row ?? null;
}

// 1. Outbox -------------------------------------------------------------------

/** Turns committed events into deliveries. Returns how many it read. */
export async function processOutbox(): Promise<number> {
  const { settings } = await loadNotificationSettings(db);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        eventId: notificationOutbox.eventId,
        attempts: notificationOutbox.attempts,
      })
      .from(notificationOutbox)
      .where(isNull(notificationOutbox.processedAt))
      .orderBy(asc(notificationOutbox.createdAt))
      .limit(OUTBOX_BATCH)
      .for("update", { skipLocked: true });

    for (const row of rows) {
      try {
        // A savepoint: one event that fails leaves the others going.
        await tx.transaction(async (sp) => {
          const event = await loadEvent(sp, row.eventId);
          const planned = event
            ? await planDeliveries(sp, event, settings)
            : [];
          if (event && planned.length > 0) {
            await sp
              .insert(emailDeliveries)
              .values(
                planned.map((delivery) => ({
                  kind: delivery.kind,
                  eventId: event.id,
                  assemblyId: event.assemblyId,
                  userId: delivery.userId,
                  dedupeKey: delivery.dedupeKey,
                  frequency: delivery.frequency,
                })),
              )
              .onConflictDoNothing({
                target: [emailDeliveries.userId, emailDeliveries.dedupeKey],
              });
          }
          await sp
            .update(notificationOutbox)
            .set({ processedAt: new Date() })
            .where(eq(notificationOutbox.eventId, row.eventId));
        });
      } catch (error) {
        const attempts = row.attempts + 1;
        logError("email.outbox", error, { eventId: row.eventId, attempts });
        await tx
          .update(notificationOutbox)
          .set({
            attempts,
            lastError: describeSmtpError(error),
            ...(attempts >= OUTBOX_MAX_ATTEMPTS
              ? { processedAt: new Date() }
              : {}),
          })
          .where(eq(notificationOutbox.eventId, row.eventId));
      }
    }
    return rows.length;
  });
}

// 2. Immediate emails -----------------------------------------------------------

/** Takes due deliveries of one frequency (status `sending`, one more attempt). */
async function claim(
  frequency: "immediate" | "daily",
  limit: number,
  userId?: string,
): Promise<DeliveryRow[]> {
  const result = await db.execute<{ id: string }>(sql`
    update ${emailDeliveries}
    set status = 'sending', attempts = ${emailDeliveries.attempts} + 1
    where ${emailDeliveries.id} in (
      select ${emailDeliveries.id} from ${emailDeliveries}
      where ${emailDeliveries.status} = 'pending'
        and ${emailDeliveries.frequency} = ${frequency}
        and ${emailDeliveries.nextAttemptAt} <= now()
        ${userId ? sql`and ${emailDeliveries.userId} = ${userId}` : sql``}
      order by ${emailDeliveries.createdAt}
      limit ${limit}
      for update skip locked
    )
    returning ${emailDeliveries.id}`);
  const ids = result.rows.map((row) => row.id);
  if (ids.length === 0) return [];
  return db
    .select()
    .from(emailDeliveries)
    .where(inArray(emailDeliveries.id, ids))
    .orderBy(asc(emailDeliveries.createdAt));
}

async function finish(
  ids: string[],
  values: Partial<DeliveryRow>,
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(emailDeliveries)
    .set(values)
    .where(inArray(emailDeliveries.id, ids));
}

async function skip(ids: string[], reason: EmailSkipReason): Promise<void> {
  await finish(ids, { status: "skipped", reason, lastError: null });
}

/** After a failed send: pending again after a pause, or failed for good. */
async function failed(rows: DeliveryRow[], error: unknown): Promise<void> {
  const message = describeSmtpError(error);
  for (const row of rows) {
    const last = row.attempts >= EMAIL_MAX_ATTEMPTS;
    const pause =
      RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length) - 1]!;
    await finish([row.id], {
      status: last ? "failed" : "pending",
      lastError: message,
      nextAttemptAt: new Date(Date.now() + pause * 60_000),
    });
  }
}

interface Recipient {
  email: string;
  actor: Actor;
  locale: LocaleCode;
}

/** The account as it is now, or why nothing goes to it. */
async function loadRecipient(
  userId: string,
): Promise<Recipient | EmailSkipReason> {
  const [user] = await db
    .select({
      email: users.email,
      accessRevokedAt: users.accessRevokedAt,
      locale: users.locale,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (
    !user ||
    user.accessRevokedAt ||
    !user.email.includes("@") ||
    user.email.endsWith(RETIRED_EMAIL_SUFFIX)
  ) {
    return "no_access";
  }
  const actor = await loadActorForUser(userId);
  if (!actor) return "no_access";
  const locale = emailLocale(user.locale);
  // Every email to this account is rendered in its language from here on.
  await loadEmailLabels(locale);
  return { email: user.email, actor, locale };
}

/** The notice of one delivery for its account, or why it does not go. */
async function noticeFor(
  row: DeliveryRow,
  recipient: Recipient,
  settings: NotificationSettings,
  origin: string,
): Promise<{ notice: EmailNotice; reason: string } | EmailSkipReason> {
  if (!isKind(row.kind)) return "gone";
  if (!settings.enabled || !settings.kinds[row.kind].enabled) return "disabled";
  // A deadline reminder has no event: its key names the document. Any other
  // row whose event was deleted (event_id set null) is gone.
  const event = row.eventId
    ? await loadEvent(db, row.eventId)
    : deadlineReminderEvent(row);
  if (!event) return "gone";
  const result = await composeNotice({
    kind: row.kind,
    event,
    actor: recipient.actor,
    origin,
    locale: recipient.locale,
  });
  return "skip" in result ? result.skip : result;
}

async function deliver(
  config: SmtpConfig,
  rows: DeliveryRow[],
  recipient: Recipient,
  email: RenderedEmail,
): Promise<boolean> {
  try {
    await sendEmail(config, {
      to: recipient.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
      messageId: `<${rows[0]!.id}@asambleas.creup>`,
    });
    await finish(
      rows.map((row) => row.id),
      {
        status: "sent",
        sentAt: new Date(),
        subject: email.subject,
        lastError: null,
      },
    );
    logInfo("email.sent", {
      kind: rows.length === 1 ? rows[0]!.kind : "digest",
      count: rows.length,
      accountRef: emailFingerprint(recipient.email),
    });
    return true;
  } catch (error) {
    logWarn("email.send_failed", {
      error: describeSmtpError(error),
      accountRef: emailFingerprint(recipient.email),
    });
    await failed(rows, error);
    return false;
  }
}

/** Sends the due immediate emails. Returns how many it took. */
export async function sendImmediate(): Promise<number> {
  const rows = await claim("immediate", SEND_BATCH);
  if (rows.length === 0) return 0;
  const config = readSmtpConfig();
  if (!config) {
    await skip(
      rows.map((row) => row.id),
      "unconfigured",
    );
    return rows.length;
  }
  const { settings } = await loadNotificationSettings(db);
  const origin = siteOrigin();
  for (const row of rows) {
    try {
      const recipient = await loadRecipient(row.userId);
      if (typeof recipient === "string") {
        await skip([row.id], recipient);
        continue;
      }
      const notice = await noticeFor(row, recipient, settings, origin);
      if (typeof notice === "string") {
        await skip([row.id], notice);
        continue;
      }
      await deliver(
        config,
        [row],
        recipient,
        renderNoticeEmail(notice.notice, {
          origin,
          reason: notice.reason,
          locale: recipient.locale,
        }),
      );
    } catch (error) {
      logError("email.compose", error, { deliveryId: row.id });
      await failed([row], error);
    }
  }
  return rows.length;
}

// 3. Daily summaries ------------------------------------------------------------

/**
 * Sends every account its due `daily` deliveries in one email. Run by the
 * daily schedule (./schedule.ts). Returns how many emails went.
 */
export async function sendDigests(): Promise<number> {
  const pending = await db
    .selectDistinct({ userId: emailDeliveries.userId })
    .from(emailDeliveries)
    .where(
      and(
        eq(emailDeliveries.status, "pending"),
        eq(emailDeliveries.frequency, "daily"),
        lte(emailDeliveries.nextAttemptAt, new Date()),
      ),
    );
  const config = readSmtpConfig();
  const { settings } = await loadNotificationSettings(db);
  const origin = siteOrigin();
  let sent = 0;
  for (const { userId } of pending) {
    const rows = await claim("daily", 200, userId);
    if (rows.length === 0) continue;
    if (!config) {
      await skip(
        rows.map((row) => row.id),
        "unconfigured",
      );
      continue;
    }
    try {
      const recipient = await loadRecipient(userId);
      if (typeof recipient === "string") {
        await skip(
          rows.map((row) => row.id),
          recipient,
        );
        continue;
      }
      const going: DeliveryRow[] = [];
      const notices: EmailNotice[] = [];
      let reason = "";
      for (const row of rows) {
        const notice = await noticeFor(row, recipient, settings, origin);
        if (typeof notice === "string") {
          await skip([row.id], notice);
          continue;
        }
        going.push(row);
        notices.push(notice.notice);
        reason ||= notice.reason;
      }
      if (going.length === 0) continue;
      const { locale } = recipient;
      const email =
        notices.length === 1
          ? renderNoticeEmail(notices[0]!, { origin, reason, locale })
          : renderDigestEmail(notices, {
              origin,
              reason: emailTranslator(locale)("email.reasons.digest"),
              locale,
            });
      if (await deliver(config, going, recipient, email)) sent += 1;
    } catch (error) {
      logError("email.digest", error, { count: rows.length });
      await failed(rows, error);
    }
  }
  return sent;
}

/** At boot: rows a stopped process left half sent go back to pending. */
export async function releaseStaleClaims(): Promise<void> {
  await db
    .update(emailDeliveries)
    .set({ status: "pending" })
    .where(eq(emailDeliveries.status, "sending"));
}

// 4. Deadline reminders ---------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;

/**
 * Queues the reminders of the commissioned drafts whose internal deadline
 * falls in DEADLINE_REMINDER_DAYS_BEFORE days, or today, in Madrid: one row
 * per account, phase and deadline (the dedupe key, so a retry or a second
 * run never repeats one, and a moved deadline gets its own). Run by the
 * daily job before the summaries; the composer drops a row whose document
 * changed meanwhile. Rows have no event. Never logs an address.
 */
export async function queueDueReminders(
  now: Date = new Date(),
): Promise<{ queued: number; immediate: boolean }> {
  const { settings } = await loadNotificationSettings(db);
  const config = settings.kinds.presenter_deadline_reminder;
  if (!settings.enabled || !config.enabled) {
    return { queued: 0, immediate: false };
  }
  const candidates = await db
    .select({
      id: documents.id,
      assemblyId: documents.assemblyId,
      dueAt: documents.dueAt,
      proponentMemberId: documents.proponentMemberId,
    })
    .from(documents)
    .innerJoin(assemblies, eq(assemblies.id, documents.assemblyId))
    .where(
      and(
        eq(documents.status, "draft"),
        isNull(documents.generated),
        isNotNull(documents.dueAt),
        gte(documents.dueAt, new Date(now.getTime() - DAY)),
        lte(
          documents.dueAt,
          new Date(now.getTime() + (DEADLINE_REMINDER_DAYS_BEFORE + 1) * DAY),
        ),
        inArray(assemblies.status, ["convened", "in_session"]),
      ),
    );
  const due = candidates.flatMap((row) => {
    if (!row.dueAt) return [];
    const phase = deadlineReminderPhase(row.dueAt, now);
    return phase ? [{ ...row, dueAt: row.dueAt, phase }] : [];
  });
  if (due.length === 0) return { queued: 0, immediate: false };

  const co = await loadCoProponentIds(
    db,
    due.map((row) => row.id),
  );
  const presenters = new Map(
    due.map((row) => [
      row.id,
      new Set([
        ...(row.proponentMemberId ? [row.proponentMemberId] : []),
        ...(co.get(row.id) ?? []),
      ]),
    ]),
  );
  const accounts = await loadMemberAccounts(db, [
    ...new Set([...presenters.values()].flatMap((ids) => [...ids])),
  ]);
  const values: {
    kind: NotificationKind;
    eventId: null;
    assemblyId: string;
    userId: string;
    dedupeKey: string;
    frequency: NotificationFrequency;
  }[] = [];
  for (const row of due) {
    const members = presenters.get(row.id)!;
    const dedupeKey = deadlineReminderKey(row.id, row.phase, row.dueAt);
    // One row per account: an account acts for one member at most.
    for (const account of accounts) {
      if (!account.memberId || !members.has(account.memberId)) continue;
      values.push({
        kind: "presenter_deadline_reminder",
        eventId: null,
        assemblyId: row.assemblyId,
        userId: account.id,
        dedupeKey,
        frequency: config.frequency,
      });
    }
  }
  if (values.length === 0) return { queued: 0, immediate: false };
  const inserted = await db
    .insert(emailDeliveries)
    .values(values)
    .onConflictDoNothing({
      target: [emailDeliveries.userId, emailDeliveries.dedupeKey],
    })
    .returning({ id: emailDeliveries.id });
  return {
    queued: inserted.length,
    immediate: config.frequency === "immediate" && inserted.length > 0,
  };
}

// Test email ---------------------------------------------------------------------

/**
 * A test email to the caller's own address (POST
 * /api/admin/notifications/test), sent now, with a delivery row in the log,
 * in the caller's language like every email.
 */
export async function sendTestEmail(actor: Actor): Promise<{
  status: "sent" | "failed" | "skipped";
  reason: EmailSkipReason | null;
}> {
  const [row] = await db
    .insert(emailDeliveries)
    .values({
      kind: EMAIL_TEST_KIND,
      userId: actor.user.id,
      dedupeKey: `${EMAIL_TEST_KIND}:${crypto.randomUUID()}`,
      status: "sending",
      attempts: 1,
    })
    .returning();
  const config = readSmtpConfig();
  if (!config) {
    await skip([row!.id], "unconfigured");
    return { status: "skipped", reason: "unconfigured" };
  }
  const origin = siteOrigin();
  const [account] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.id, actor.user.id));
  const locale = emailLocale(account?.locale);
  await loadEmailLabels(locale);
  const t = emailTranslator(locale);
  const email = renderNoticeEmail(
    {
      tag: null,
      subject: t("email.test.subject"),
      heading: t("email.test.heading"),
      lead: t("email.test.lead"),
      details: [{ label: t("email.details.sender"), value: config.fromEmail }],
      note: null,
      action: {
        label: t("email.actions.openSettings"),
        url: `${localizedOrigin(origin, locale)}/admin/notificaciones`,
      },
    },
    { origin, reason: t("email.reasons.test"), locale },
  );
  try {
    await sendEmail(config, {
      to: actor.user.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
    await finish([row!.id], {
      status: "sent",
      sentAt: new Date(),
      subject: email.subject,
    });
    return { status: "sent", reason: null };
  } catch (error) {
    await finish([row!.id], {
      status: "failed",
      lastError: describeSmtpError(error),
    });
    return { status: "failed", reason: null };
  }
}
