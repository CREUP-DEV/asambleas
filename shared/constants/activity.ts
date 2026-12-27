import { MILESTONE_KEYS } from "./domain";

/**
 * Catalogs of the traceability layer: audit actions, event types, sources,
 * activity categories and impersonation end reasons. Shared by the writers
 * (server/utils/domain/audit.ts, recordEvent), the activity read API and the
 * pages, so every action has one name and one i18n key
 * (`activity.actions.<action>`, `activity.categories.<category>`...).
 */

/**
 * Where an audit row comes from (audit_log.source):
 * - `user`: a request by a signed-in account (the default);
 * - `intranet`: role sync, member links, roster sync (manual or scheduled)
 *   and the loss or return of access, driven by the intranet;
 * - `auth`: better-auth sign-in, sign-out and account creation;
 * - `seed`: `pnpm db:seed`;
 * - `system`: the platform itself (an impersonation that expired or was revoked);
 * - `import`: bulk imports that go through the domain functions.
 */
export const AUDIT_SOURCES = [
  "user",
  "intranet",
  "auth",
  "seed",
  "system",
  "import",
] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];

/**
 * Every audit_log action. Write them only through recordAudit
 * (server/utils/domain/audit.ts). The comment says who writes it, what the
 * target is and what `before`/`after` hold.
 */
export const AUDIT_ACTIONS = {
  // Admin section ---------------------------------------------------------
  /** PUT /api/admin/users/[id]/role. Target user; before/after {roleId, roleName}. */
  ROLE_ASSIGN: "role.assign",
  /** PUT /api/admin/users/[id]/permissions. Target user; before/after {permissions}. */
  USER_PERMISSIONS_SET: "user.permissions_set",
  /**
   * The account's member link: PUT /api/admin/users/[id]/member (source
   * user) or the automatic link after role sync (source intranet,
   * after.reason "role_sync"). Target user; before/after {memberId}.
   */
  USER_MEMBER_LINK: "user.member_link",
  /** PUT /api/admin/roles/[id]/permissions. Target role; before/after {permissions}. */
  PERMISSIONS_SET: "permissions.set",

  // Members ---------------------------------------------------------------
  /**
   * POST /api/members (source user), or a member created by the sign-in
   * link (source intranet, after.reason "sign_in_link"). Target member;
   * after = MemberDto-like.
   */
  MEMBER_CREATE: "member.create",
  /** PUT /api/members/[id]. Target member; before/after MemberDto-like. */
  MEMBER_UPDATE: "member.update",
  /**
   * Roster sync summary: POST /api/members/sync (actor the account that ran
   * it) or the scheduled job (actor null). Source intranet. Target
   * members/"intranet"; after {created, updated, deactivated, unchanged,
   * skipped (the lists the Intranet could not give), ignored (acronyms
   * listed twice or held by another member, accounts without initials),
   * manualConflicts, batchId}.
   */
  MEMBERS_SYNC: "members.sync",
  /**
   * A roster sync refused because it would deactivate every active member of
   * a kind, or more than max(3, 30%) of them, without confirmDeactivation
   * (the manual sync answers 409 large_deactivation; the scheduled job never
   * confirms). Nothing is written but this row. Source intranet; actor the
   * account that ran it, or null for the scheduled job. Target
   * members/"intranet"; after {reason: "large_deactivation", kinds:
   * MemberSyncDeactivationKind[], trigger: "manual" | "scheduled"}.
   */
  MEMBERS_SYNC_BLOCKED: "members.sync_blocked",
  /** One per member the roster sync created. Target member; after {..., batchId}. */
  MEMBER_SYNC_CREATE: "member.sync_create",
  /** One per member the roster sync changed. Target member; before/after, after.batchId. */
  MEMBER_SYNC_UPDATE: "member.sync_update",
  /** One per member the roster sync deactivated. Target member; after {active: false, batchId}. */
  MEMBER_SYNC_DEACTIVATE: "member.sync_deactivate",

  // Assemblies and documents ---------------------------------------------
  /** DELETE /api/assemblies/[assembly] (draft). Target assembly; before = summary. */
  ASSEMBLY_DELETE: "assembly.delete",
  /**
   * An offline import script loaded an assembly (agenda, documents, events)
   * from outside the platform. Target assembly; assemblyId set; source
   * import; after = a summary of what was loaded (counts, origin, ids).
   */
  ASSEMBLY_IMPORT: "assembly.import",
  /** POST .../documents/[document]/import (DOCX to blocks, no state). Target document; after {fileName, blockCount}. */
  DOCUMENT_IMPORT: "document.import",
  /**
   * PUT /api/calendar-rules/[type]: the default offsets and regulatory
   * minimums of an assembly type changed. Target calendar_rules/the type
   * ("AGO"); before/after {rules: CalendarRules}.
   */
  CALENDAR_RULES_UPDATE: "calendar_rules.update",
  /**
   * `pnpm db:seed` stored the initial rules of a type that had none (it never
   * overwrites a stored row). Target calendar_rules/the type; source seed;
   * after {rules: CalendarRules}.
   */
  CALENDAR_RULES_SEED: "calendar_rules.seed",

  // Email notifications ---------------------------------------------------
  /**
   * PUT /api/admin/notifications: what is notified by email, to whom and
   * how often. Target notification_settings/"email"; before and after
   * {settings}.
   */
  NOTIFICATIONS_UPDATE: "notifications.update",
  /**
   * POST /api/admin/notifications/test: a test email to the caller's own
   * address. Target notification_settings/"email"; after {status, reason}.
   */
  NOTIFICATIONS_TEST: "notifications.test",

  // Account and sign-in ---------------------------------------------------
  /** First Google sign-in created the account (better-auth user.create.after). Target user; source auth. */
  USER_CREATED: "user.created",
  /**
   * Intranet role sync changed something other than lastRoleSyncAt. Target
   * user; source intranet; before/after {roleName, externalRole,
   * externalName, externalInitials, university, universityAcronym,
   * memberId}.
   */
  USER_ROLE_SYNC: "user.role_sync",
  /** INITIAL_ADMIN_EMAIL received Admin on sign-in. Target user; source intranet. */
  USER_INITIAL_ADMIN: "user.initial_admin",
  /**
   * The account lost access because the Intranet deleted it: an
   * authenticated role lookup answered 404 {"error":"not_found"} for an
   * account the Intranet knew before. In one transaction its sessions are
   * deleted, its member link cleared, its role set to Otro and the open
   * impersonations of it closed (revoked). Source intranet; actor null;
   * target user; before {roleName, memberId, accessRevokedReason: null};
   * after {roleName: "Otro", memberId: null, accessRevokedReason:
   * "intranet_deleted", sessionsEnded, impersonationsEnded}.
   */
  USER_ACCESS_REVOKED: "user.access_revoked",
  /**
   * A revoked account signed in again and the Intranet knows it (200):
   * access is back and sign-in goes on with the normal role sync. Source
   * intranet; actor null; target user; before {accessRevokedReason:
   * "intranet_deleted"}; after {accessRevokedReason: null}.
   */
  USER_ACCESS_RESTORED: "user.access_restored",
  /**
   * The Intranet deleted an account that holds a PROTECTED_ROLES role
   * (Admin, Secretaria, Presidencia, Moderador): nothing changes, this row
   * and a warning log record it. Source intranet; actor null; target user;
   * after {roleName}.
   */
  USER_INTRANET_MISSING: "user.intranet_missing",
  /**
   * A sign-in was refused because the address belongs here to this user,
   * who signs in with another Google account
   * (server/utils/auth/googleIdentity.ts). Once per Google account that
   * tries. Target user (the one that holds the address); source auth; actor
   * null; no payload.
   */
  USER_IDENTITY_CONFLICT: "user.identity_conflict",
  /**
   * The user signs in with another Google account from now on: its account
   * was deleted and created again in Google. By POST
   * /api/admin/identity-conflicts/[id]/resolve (source user), or by itself
   * for INITIAL_ADMIN_EMAIL (source auth, actor null). Target user; after
   * {sessionsEnded, impersonationsEnded}.
   */
  USER_IDENTITY_RELINKED: "user.identity_relinked",
  /**
   * The address passed to somebody else: the user gives it up with its role,
   * member, own permissions and sessions, and keeps its history. By POST
   * /api/admin/identity-conflicts/[id]/resolve. Target user; before
   * {roleName, memberId, permissions}; after {roleName: null, memberId:
   * null, permissions: [], sessionsEnded, impersonationsEnded}.
   */
  USER_IDENTITY_RETIRED: "user.identity_retired",
  /**
   * The address is another account's now: the user gives up only that and its
   * sessions, and takes its new one at its next sign-in. By POST
   * /api/admin/identity-conflicts/[id]/resolve. Target user; after
   * {sessionsEnded, impersonationsEnded}.
   */
  USER_IDENTITY_RELEASED: "user.identity_released",
  /**
   * A conflict was dismissed: nothing else changed. By POST
   * /api/admin/identity-conflicts/[id]/resolve. Target user; no payload.
   */
  USER_IDENTITY_DISMISSED: "user.identity_dismissed",
  /**
   * The Intranet closed every session of the account (POST
   * /api/internal/sessions/revoke). Each session also writes its own
   * `auth.session_ended`. Target user; source intranet; actor null; no
   * payload.
   */
  USER_SESSIONS_REVOKED: "user.sessions_revoked",
  /**
   * The daily access re-check (server/utils/auth/accessRecheck.ts) found
   * that the Intranet no longer has too many of the accounts it answered
   * for, more than max(3, 30%), and revoked none: an Intranet pointed at an
   * empty or partial database would otherwise sign everybody out. Source
   * intranet; actor null; target users/"intranet"; after {reason:
   * "mass_not_found", checked, notFound}.
   */
  USERS_ACCESS_RECHECK_BLOCKED: "users.access_recheck_blocked",
  /**
   * No longer written: the welcome is now kept per browser. Older rows
   * recorded that the account closed it for the first time (the endpoint
   * POST /api/me/onboarding is gone, and migration 0074 dropped the column
   * users.onboarding_seen_at). Target user; before {onboardingSeen: false}; after
   * {onboardingSeen: true}.
   */
  USER_ONBOARDING_SEEN: "user.onboarding_seen",
  /**
   * A sign-in (better-auth session.create.after). Target user; source auth;
   * after {sessionId, roleSync: "ok" | "not_found" | "conflict" | "failed" |
   * "unconfigured"}; the row's ip_address and user_agent hold the access.
   */
  AUTH_SIGN_IN: "auth.sign_in",
  /** The user signed out (session.delete.after with a request). Target user; source auth; after {sessionId}. */
  AUTH_SIGN_OUT: "auth.sign_out",
  /** A session ended without a request (expiry or revocation). Target user; source auth; after {sessionId}. */
  AUTH_SESSION_ENDED: "auth.session_ended",

  // Document images ---------------------------------------------------------
  /**
   * The daily clean-up (server/utils/domain/imageCleanup.ts) removed images
   * of a document that nothing used. Source system; actor null; target the
   * document; after {count}.
   */
  DOCUMENT_IMAGES_CLEANUP: "document_images.cleanup",
  /**
   * `pnpm db:reslug` (drizzle/reslug-documents.ts) gave the documents of an
   * assembly the slug of their current title under today's rule. Source
   * import; actor null; target the assembly; after {count, documents:
   * [{id, from, to}]} (the slugs carry titles, drafts' too: Admins only).
   */
  DOCUMENTS_RESLUG: "documents.reslug",
  /**
   * `pnpm db:recode-amendments` (drizzle/recode-amendments.ts) gave the
   * amendments of a document the code of today's rule ("UGR1"). Source
   * import; actor null; target the document; after {count, amendments:
   * [{id, from, to}]} (codes of amendments not published yet: Admins only).
   */
  AMENDMENTS_RECODE: "amendments.recode",

  // Copy in Drive ---------------------------------------------------------
  /**
   * PUT /api/assemblies/[assembly]/drive: the assembly bound to its folder
   * in the shared drive (server/utils/drive/service.ts). Target the
   * assembly; before {folderId} (or null), after {folderId}.
   */
  DRIVE_BIND: "drive.bind",
  /**
   * POST /api/assemblies/[assembly]/drive/folder: the platform made the
   * assembly's own folder in the drive, inside its type's folder; drive.bind
   * follows. Target the assembly; after {folderId, name}.
   */
  DRIVE_FOLDER_CREATE: "drive.folder_create",
  /**
   * DELETE /api/assemblies/[assembly]/drive: the copy stops; what it put in
   * Drive stays. Target the assembly; before {folderId}.
   */
  DRIVE_UNBIND: "drive.unbind",
  /**
   * A sync that changed something in Drive (the queue's job, source
   * system, actor null). Target the assembly; after DriveSyncSummary
   * {files, created, updated, moved, retired, covered, foldersCreated}.
   */
  DRIVE_SYNC: "drive.sync",
  /**
   * POST /api/assemblies/[assembly]/drive/sync: a manager asked for a sync
   * now (it runs in the queue, which records drive.sync if it changes
   * anything). Target the assembly.
   */
  DRIVE_SYNC_REQUEST: "drive.sync_request",

  // Exports ---------------------------------------------------------------
  /**
   * POST .../export. Target document or assembly; assemblyId set; after
   * {jobId, variant, locale, documentId}. POST .../package (the
   * documentation package): target the assembly; after {package, locale,
   * editable}.
   */
  EXPORT_REQUEST: "export.request",
  /**
   * GET /api/exports/[jobId]/download. Target document or assembly; after
   * {jobId}. GET .../package/download: target the assembly; after {package,
   * locale, editable}.
   */
  EXPORT_DOWNLOAD: "export.download",

  // Read marks ------------------------------------------------------------
  /**
   * PUT /api/assemblies/[assembly]/read-marks: the account marked published
   * documents or amendments as read, or as not read. Target assembly;
   * assemblyId set; after {read, documents, amendments} (counts only).
   */
  READ_MARKS_SET: "read_marks.set",

  // Private notes ---------------------------------------------------------
  /**
   * POST, PUT and DELETE .../documents/[document]/notes: the account wrote,
   * changed or deleted a private note on a published document. Target
   * document; assemblyId set; after (or before, on delete) {anchored}:
   * whether it is on the text or about the whole document. Never its text
   * nor where it is.
   */
  DOCUMENT_NOTE_CREATED: "document_note.created",
  DOCUMENT_NOTE_UPDATED: "document_note.updated",
  DOCUMENT_NOTE_DELETED: "document_note.deleted",
  /**
   * POST, PUT and DELETE .../amendments/[amendment]/notes: the account
   * wrote, changed or deleted a private note on an amendment. Target the
   * amendment's document; assemblyId set; no payload: never its text.
   */
  AMENDMENT_NOTE_CREATED: "amendment_note.created",
  AMENDMENT_NOTE_UPDATED: "amendment_note.updated",
  AMENDMENT_NOTE_DELETED: "amendment_note.deleted",

  // Roles seed ------------------------------------------------------------
  /** `pnpm db:seed` added grants. Target role; source seed; after {added: keys}. */
  RBAC_SEED: "rbac.seed",

  // Impersonation ---------------------------------------------------------
  /** An Admin started acting as an account. Actor the Admin; target the user; after {reason, expiresAt}. */
  IMPERSONATION_START: "impersonation.start",
  /** The Admin went back to their account, or signed out (after.endReason). */
  IMPERSONATION_STOP: "impersonation.stop",
  /** The time limit passed (closed lazily). Source system. */
  IMPERSONATION_EXPIRE: "impersonation.expire",
  /**
   * It stopped applying: the Admin lost the role, the target became Admin,
   * was deleted or lost access (user.access_revoked). Source system.
   */
  IMPERSONATION_REVOKE: "impersonation.revoke",
  /**
   * Optional safety net: an unsafe request made while impersonating, by a
   * mutation that writes no event or audit row of its own. Target the
   * effective user; after {method, path, status}.
   */
  IMPERSONATION_REQUEST: "impersonation.request",
} as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
export const AUDIT_ACTION_VALUES: readonly AuditAction[] =
  Object.values(AUDIT_ACTIONS);

/** What an audit row is about (audit_log.target_type). */
export const AUDIT_TARGET_TYPES = [
  "user",
  "role",
  "member",
  /** The whole roster (members.sync), targetId "intranet". */
  "members",
  /** The platform accounts as a whole (users.access_recheck_blocked), targetId "intranet". */
  "users",
  "assembly",
  "document",
  "impersonation",
  /** The calendar rules of an assembly type, targetId the type ("AGO"). */
  "calendar_rules",
  /** The email notification settings, targetId "email". */
  "notification_settings",
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/**
 * Every events.type that recordEvent writes today. Add new types here so
 * the activity pages get an i18n key (`activity.actions.<type>`).
 */
export const EVENT_TYPES = [
  // Assembly, calendar
  "assembly_created",
  "assembly_updated",
  "assembly_status_changed",
  "assembly_deleted",
  "calendar_updated",
  "agenda_finalized",
  "agenda_reopened",
  "convocation_uploaded",
  "convocation_removed",
  /** A signed convocatoria a later upload replaced, deleted (UXS-15). */
  "convocation_version_deleted",
  // Agenda items
  "agenda_item_created",
  "agenda_item_updated",
  "agenda_item_deleted",
  "agenda_reordered",
  // Live session, speakers, votes and decisions
  "live_changed",
  "projection_control_changed",
  "speakers_visibility_changed",
  "speaking_turn_added",
  "speaking_turn_started",
  "speaking_turn_finished",
  "speaking_turn_resumed",
  "speaking_turn_cancelled",
  "speaking_turn_restored",
  "speaking_turn_moved",
  "speaking_turn_updated",
  "speaking_turn_noted",
  "speaking_turn_unnoted",
  "headcount_recorded",
  "headcount_corrected",
  "vote_recorded",
  "vote_voided",
  "vote_unanimity_changed",
  "decision_recorded",
  // Control sheet (hoja de control)
  "control_sheet_observations_updated",
  "control_sheet_treated_changed",
  "control_sheet_result_changed",
  "control_sheet_listed_changed",
  // The room (Sala)
  "seating_synced",
  "seating_layout_updated",
  "seating_assignments_changed",
  "seating_group_created",
  "seating_group_updated",
  "seating_group_deleted",
  "seating_person_created",
  "seating_person_updated",
  "seating_person_deleted",
  "seating_source_changed",
  "seating_photos_removed",
  // Documents
  "document_created",
  "document_updated",
  "document_status_changed",
  "document_content_updated",
  "document_file_uploaded",
  "document_image_uploaded",
  "document_images_imported",
  "document_submitted",
  "document_correction_requested",
  "document_published",
  "document_positions_published",
  "document_positions_unpublished",
  "document_positions_debate_started",
  "document_deleted",
  "document_voted",
  "final_vote_annulled",
  // The assembly treats a late document or not (owner's decision of
  // 2026-12-16): the decision itself is a decision_recorded.
  "document_late_treated",
  "document_late_not_treated",
  "document_form_corrected",
  "document_form_correction_proposed",
  "document_form_correction_rejected",
  "document_form_correction_withdrawn",
  // The Secretaría's corrections to the acta de acuerdos.
  "agreements_record_corrected",
  "agreements_record_regenerated",
  "agreements_record_updated",
  "agreements_record_prepared",
  "agreements_record_signed",
  "agreements_record_signature_removed",
  // An approved acta's signing (documentSigning.ts).
  "document_signing_prepared",
  "document_signed",
  "document_signature_removed",
  "document_signature_voided",
  "passage_conciliated",
  "passage_conciliation_proposed",
  "passage_worded",
  "passage_wording_removed",
  // Amendments
  "amendment_created",
  "amendment_updated",
  "amendment_deleted",
  "amendment_submitted",
  "amendment_withdrawn",
  "amendment_correction_requested",
  "amendment_reclassified",
  "amendment_authors_changed",
  "amendment_validated",
  "amendment_validation_undone",
  "amendment_published",
  "amendment_admitted",
  "amendment_inadmissible",
  // An extended deadline put a late one back on time (ENM-10).
  "amendment_late_cleared",
  "amendment_approved",
  "amendment_rejected",
  "amendment_reopened",
  "amendment_vote_without_effect",
  "amendment_transacted",
  "amendment_lapsed",
  "transactional_source_dropped",
  "transactional_revision_proposed",
  "transactional_revision_answered",
  "transactional_revision_ready",
  "transactional_revision_applied",
  "transactional_revision_rejected",
  "transactional_revision_cancelled",
  "position_changed",
  "acceptance_recorded",
  "relation_created",
  "relation_deleted",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * The live notices that are not events (MAN-7): sent on the live stream
 * only, never written to the history, so they stay out of EVENT_TYPES and
 * the activity pages. `poll` is the stream's synthetic "refetch everything
 * once" (server/utils/live/hub.ts, after LISTEN failed); the client's
 * reconnect sends it too. `seating_images_ready` says the cached images of
 * the room view arrived (server/utils/seating/images.ts).
 */
export const LIVE_ONLY_TYPES = ["poll", "seating_images_ready"] as const;
export type LiveOnlyType = (typeof LIVE_ONLY_TYPES)[number];

/** What a live notice's `type` may be: an event, or a live-only notice. */
export type LiveType = EventType | LiveOnlyType;

/** Why an impersonation ended (impersonations.end_reason). */
export const IMPERSONATION_END_REASONS = [
  /** The Admin chose "Volver a mi cuenta". */
  "stopped",
  /** IMPERSONATION_TTL_MINUTES passed (or the Admin's session expired). */
  "expired",
  /** The Admin signed out. */
  "signed_out",
  /**
   * It stopped applying: the Admin lost the role, the target became Admin,
   * was deleted or lost access to the platform (user.access_revoked).
   */
  "revoked",
] as const;
export type ImpersonationEndReason = (typeof IMPERSONATION_END_REASONS)[number];

/**
 * Why an account lost access to the platform (users.access_revoked_reason):
 * - `intranet_deleted`: the Intranet no longer has the account (an
 *   authenticated role lookup answered 404 {"error":"not_found"}). It comes
 *   back only when the Intranet knows the account again on a later sign-in;
 *   there is no manual restore.
 */
export const ACCESS_REVOKED_REASONS = ["intranet_deleted"] as const;
export type AccessRevokedReason = (typeof ACCESS_REVOKED_REASONS)[number];

/** The audit action that records each end reason. */
export function impersonationEndAction(
  reason: ImpersonationEndReason,
): AuditAction {
  switch (reason) {
    case "expired":
      return AUDIT_ACTIONS.IMPERSONATION_EXPIRE;
    case "revoked":
      return AUDIT_ACTIONS.IMPERSONATION_REVOKE;
    default:
      return AUDIT_ACTIONS.IMPERSONATION_STOP;
  }
}

/** The audit source of each end reason: the Admin, the auth layer or the platform. */
export function impersonationEndSource(
  reason: ImpersonationEndReason,
): AuditSource {
  switch (reason) {
    case "stopped":
      return "user";
    case "signed_out":
      return "auth";
    default:
      return "system";
  }
}

/**
 * Which table an activity item comes from: `event` (the domain history,
 * events), `audit` (audit_log) or `impersonation` (one impersonations row,
 * shown as a session window).
 */
export const ACTIVITY_KINDS = ["event", "audit", "impersonation"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** The `action` of an item of kind `impersonation` (the whole session window). */
export const IMPERSONATION_SESSION_ACTION = "impersonation.session";

/** Groups for filters, icons and i18n (`activity.categories.<category>`). */
export const ACTIVITY_CATEGORIES = [
  "assembly",
  "agenda",
  "document",
  "amendment",
  "session",
  "account",
  "access",
  "member",
  "roles",
  "export",
  "notifications",
  "other",
] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

const EVENT_CATEGORIES: Record<EventType, ActivityCategory> = {
  assembly_created: "assembly",
  assembly_updated: "assembly",
  assembly_status_changed: "assembly",
  assembly_deleted: "assembly",
  calendar_updated: "assembly",
  agenda_finalized: "assembly",
  agenda_reopened: "assembly",
  convocation_uploaded: "assembly",
  convocation_removed: "assembly",
  convocation_version_deleted: "assembly",
  agenda_item_created: "agenda",
  agenda_item_updated: "agenda",
  agenda_item_deleted: "agenda",
  agenda_reordered: "agenda",
  live_changed: "session",
  projection_control_changed: "session",
  speakers_visibility_changed: "session",
  speaking_turn_added: "session",
  speaking_turn_started: "session",
  speaking_turn_finished: "session",
  speaking_turn_resumed: "session",
  speaking_turn_cancelled: "session",
  speaking_turn_restored: "session",
  speaking_turn_moved: "session",
  speaking_turn_updated: "session",
  speaking_turn_noted: "session",
  speaking_turn_unnoted: "session",
  headcount_recorded: "session",
  headcount_corrected: "session",
  vote_recorded: "session",
  vote_voided: "session",
  vote_unanimity_changed: "session",
  decision_recorded: "session",
  control_sheet_observations_updated: "session",
  control_sheet_treated_changed: "session",
  control_sheet_result_changed: "session",
  control_sheet_listed_changed: "session",
  seating_synced: "session",
  seating_layout_updated: "session",
  seating_assignments_changed: "session",
  seating_group_created: "session",
  seating_group_updated: "session",
  seating_group_deleted: "session",
  seating_person_created: "session",
  seating_person_updated: "session",
  seating_person_deleted: "session",
  seating_source_changed: "session",
  seating_photos_removed: "session",
  document_created: "document",
  document_updated: "document",
  document_status_changed: "document",
  document_late_treated: "document",
  document_late_not_treated: "document",
  document_content_updated: "document",
  document_file_uploaded: "document",
  document_image_uploaded: "document",
  document_images_imported: "document",
  document_submitted: "document",
  document_correction_requested: "document",
  document_published: "document",
  document_positions_published: "document",
  document_positions_unpublished: "document",
  document_positions_debate_started: "document",
  document_deleted: "document",
  document_voted: "document",
  final_vote_annulled: "document",
  document_form_corrected: "document",
  document_form_correction_proposed: "document",
  document_form_correction_rejected: "document",
  document_form_correction_withdrawn: "document",
  agreements_record_corrected: "document",
  agreements_record_regenerated: "document",
  agreements_record_updated: "document",
  agreements_record_prepared: "document",
  agreements_record_signed: "document",
  agreements_record_signature_removed: "document",
  document_signing_prepared: "document",
  document_signed: "document",
  document_signature_removed: "document",
  document_signature_voided: "document",
  passage_conciliated: "document",
  passage_conciliation_proposed: "document",
  passage_worded: "document",
  passage_wording_removed: "document",
  amendment_created: "amendment",
  amendment_updated: "amendment",
  amendment_deleted: "amendment",
  amendment_submitted: "amendment",
  amendment_withdrawn: "amendment",
  amendment_correction_requested: "amendment",
  amendment_reclassified: "amendment",
  amendment_authors_changed: "amendment",
  amendment_validated: "amendment",
  amendment_validation_undone: "amendment",
  amendment_published: "amendment",
  amendment_admitted: "amendment",
  amendment_inadmissible: "amendment",
  amendment_late_cleared: "amendment",
  amendment_approved: "amendment",
  amendment_rejected: "amendment",
  amendment_reopened: "amendment",
  amendment_vote_without_effect: "amendment",
  amendment_transacted: "amendment",
  amendment_lapsed: "amendment",
  transactional_source_dropped: "amendment",
  transactional_revision_proposed: "amendment",
  transactional_revision_answered: "amendment",
  transactional_revision_ready: "amendment",
  transactional_revision_applied: "amendment",
  transactional_revision_rejected: "amendment",
  transactional_revision_cancelled: "amendment",
  position_changed: "amendment",
  acceptance_recorded: "amendment",
  relation_created: "amendment",
  relation_deleted: "amendment",
};

const AUDIT_CATEGORIES: Record<AuditAction, ActivityCategory> = {
  "role.assign": "account",
  "user.permissions_set": "account",
  "user.member_link": "account",
  "permissions.set": "roles",
  "member.create": "member",
  "member.update": "member",
  "members.sync": "member",
  "members.sync_blocked": "member",
  "member.sync_create": "member",
  "member.sync_update": "member",
  "member.sync_deactivate": "member",
  "assembly.delete": "assembly",
  "assembly.import": "assembly",
  "document.import": "document",
  "document_images.cleanup": "document",
  "documents.reslug": "document",
  "amendments.recode": "document",
  "drive.bind": "assembly",
  "drive.folder_create": "assembly",
  "drive.unbind": "assembly",
  "drive.sync": "assembly",
  "drive.sync_request": "assembly",
  "calendar_rules.update": "assembly",
  "calendar_rules.seed": "assembly",
  "notifications.update": "notifications",
  "notifications.test": "notifications",
  "user.created": "account",
  "user.role_sync": "account",
  "user.initial_admin": "account",
  "user.access_revoked": "access",
  "user.access_restored": "access",
  "user.intranet_missing": "account",
  "user.identity_conflict": "access",
  "user.identity_relinked": "access",
  "user.identity_retired": "account",
  "user.identity_released": "access",
  "user.identity_dismissed": "access",
  "user.sessions_revoked": "access",
  "users.access_recheck_blocked": "access",
  "user.onboarding_seen": "account",
  "auth.sign_in": "access",
  "auth.sign_out": "access",
  "auth.session_ended": "access",
  "export.request": "export",
  "export.download": "export",
  "read_marks.set": "document",
  "document_note.created": "document",
  "document_note.updated": "document",
  "document_note.deleted": "document",
  "amendment_note.created": "document",
  "amendment_note.updated": "document",
  "amendment_note.deleted": "document",
  "rbac.seed": "roles",
  "impersonation.start": "access",
  "impersonation.stop": "access",
  "impersonation.expire": "access",
  "impersonation.revoke": "access",
  "impersonation.request": "access",
};

/** The event types and audit actions of each category, for SQL filters. */
export function actionsOfCategory(category: ActivityCategory): {
  eventTypes: EventType[];
  auditActions: AuditAction[];
} {
  return {
    eventTypes: EVENT_TYPES.filter(
      (type) => EVENT_CATEGORIES[type] === category,
    ),
    auditActions: AUDIT_ACTION_VALUES.filter(
      (action) => AUDIT_CATEGORIES[action] === category,
    ),
  };
}

/** The category of an activity item; `other` for an action not in the catalogs. */
export function activityCategory(
  kind: ActivityKind,
  action: string,
): ActivityCategory {
  if (kind === "impersonation") return "access";
  const categories: Record<string, ActivityCategory> =
    kind === "event" ? EVENT_CATEGORIES : AUDIT_CATEGORIES;
  // Own keys only: "constructor" and friends are not actions.
  return Object.hasOwn(categories, action)
    ? (categories[action] ?? "other")
    : "other";
}

// Field changes ---------------------------------------------------------------

/**
 * What an edit event says it changed (`payload.changes`, written with
 * diffChanges: `{ field: { from, to } }`) is shown field by field, and only
 * for the fields listed here:
 * - `values`: the field with its old and new value (titles, dates, flags,
 *   kinds, settings);
 * - `changed`: only that it changed, never the values (ids of members and
 *   agenda items, long formatted texts).
 * Anything else in `changes` never reaches a non-Admin. The events these
 * entities come from are in CHANGE_EVENT_ENTITIES.
 */
export type ChangeExposure = "values" | "changed";
export const CHANGE_ENTITIES = [
  "assembly",
  "calendar",
  "agenda_item",
  "document",
  "headcount",
  "control_sheet",
] as const;
export type ChangeEntity = (typeof CHANGE_ENTITIES)[number];

/** The edit events whose `payload.changes` is shown, and what they edit. */
export const CHANGE_EVENT_ENTITIES = {
  assembly_updated: "assembly",
  calendar_updated: "calendar",
  agenda_item_updated: "agenda_item",
  document_updated: "document",
  headcount_corrected: "headcount",
  control_sheet_result_changed: "control_sheet",
} as const satisfies Partial<Record<EventType, ChangeEntity>>;

export const CHANGE_FIELDS: Record<
  ChangeEntity,
  Readonly<Record<string, ChangeExposure>>
> = {
  assembly: {
    number: "values",
    type: "values",
    startDate: "values",
    endDate: "values",
    location: "values",
    convocationIntro: "changed",
    // A policy now gone, kept so its old changes still read.
    "settings.positionVisibility": "values",
    "settings.tieRule": "values",
    "settings.denominator": "values",
  },
  // A milestone's date ("convocation") and its note ("convocation.note").
  calendar: Object.fromEntries(
    MILESTONE_KEYS.flatMap((key) => [
      [key, "values"],
      [`${key}.note`, "values"],
    ]),
  ) as Record<string, ChangeExposure>,
  agenda_item: {
    title: "values",
    description: "values",
    acceptsSubmissions: "values",
    // A list of kinds: shown as changed, without its values.
    submissionKinds: "changed",
    voted: "values",
    parentId: "changed",
  },
  document: {
    title: "values",
    summary: "values",
    kind: "values",
    format: "values",
    amendable: "values",
    voted: "values",
    signed: "values",
    majority: "values",
    acceptedAmendments: "values",
    amendmentsOpenAt: "values",
    amendmentsCloseAt: "values",
    agendaItemId: "changed",
    // Presenters see it too (their home page); document_updated values
    // only reach presenters and the Secretaría (redactDocumentChanges).
    dueAt: "values",
    proponentMemberId: "changed",
    coProponentMemberIds: "changed",
  },
  headcount: {
    call: "changed",
    inRoom: "values",
    delegated: "values",
    present: "values",
    required: "values",
    note: "values",
  },
  // Shown only to the control sheet's readers (activity.ts, eventTarget).
  control_sheet: {
    result: "values",
  },
};

/** The entity an edit event's `changes` are about, or null when none is shown. */
export function changeEntityOf(action: string): ChangeEntity | null {
  return Object.hasOwn(CHANGE_EVENT_ENTITIES, action)
    ? CHANGE_EVENT_ENTITIES[action as keyof typeof CHANGE_EVENT_ENTITIES]
    : null;
}

/** How a changed field is shown (CHANGE_FIELDS), or null when it is not. */
export function changeFieldExposure(
  entity: ChangeEntity,
  field: string,
): ChangeExposure | null {
  const fields = CHANGE_FIELDS[entity];
  return Object.hasOwn(fields, field) ? (fields[field] ?? null) : null;
}

/**
 * Tabs of GET /api/me/activity:
 * - `by`: what the account did (events and audit rows it is the actor of,
 *   including what an Admin did while acting as it);
 * - `to`: what was done to the account (role, grants, member link, role
 *   sync, creation, its role's permissions, impersonations of it);
 * - `access`: its sign-ins and sign-outs (with its own IP and user agent)
 *   and the impersonation sessions on it;
 * - `member`: what other accounts did for the same member (only when linked).
 */
export const ME_ACTIVITY_TABS = ["by", "to", "access", "member"] as const;
export type MeActivityTab = (typeof ME_ACTIVITY_TABS)[number];

/** Default page size of the activity lists. */
export const ACTIVITY_PAGE_DEFAULT_LIMIT = 50;
/** Largest page of GET /api/me/activity. */
export const ME_ACTIVITY_MAX_LIMIT = 100;
/** Largest page of GET /api/admin/activity and GET /api/admin/impersonations. */
export const ADMIN_ACTIVITY_MAX_LIMIT = 200;
/** Largest page of GET .../control-sheet/activity. */
export const CONTROL_SHEET_ACTIVITY_MAX_LIMIT = 100;

/**
 * What the control sheet's «Historial» lists, by group (user's decision of
 * 2026-11-17): what the sheet notes, the main presenters' answers, and the
 * votes and decisions that settle items, documents and amendments.
 */
export const CONTROL_SHEET_ACTIVITY_GROUPS = {
  sheet: [
    "control_sheet_observations_updated",
    "control_sheet_treated_changed",
    "control_sheet_result_changed",
    "control_sheet_listed_changed",
  ],
  answers: ["position_changed"],
  votes: [
    "vote_recorded",
    "vote_voided",
    "vote_unanimity_changed",
    "decision_recorded",
    "document_voted",
    "final_vote_annulled",
    "passage_worded",
    "passage_wording_removed",
    "document_status_changed",
    "document_late_treated",
    "document_late_not_treated",
    "amendment_admitted",
    "amendment_inadmissible",
    "amendment_approved",
    "amendment_rejected",
    "amendment_lapsed",
    "amendment_withdrawn",
    "amendment_transacted",
    "amendment_reopened",
  ],
} as const satisfies Record<string, readonly EventType[]>;
export type ControlSheetActivityGroup =
  keyof typeof CONTROL_SHEET_ACTIVITY_GROUPS;
export const CONTROL_SHEET_ACTIVITY_GROUP_KEYS = Object.keys(
  CONTROL_SHEET_ACTIVITY_GROUPS,
) as ControlSheetActivityGroup[];

/** "Mi actividad" warns when an Admin acted as the account within this many days. */
export const IMPERSONATION_NOTICE_DAYS = 30;
/** Length of the reason an Admin gives to start an impersonation. */
export const IMPERSONATION_REASON_MAX_LENGTH = 200;

/** Longest search text the activity lists take. */
export const ACTIVITY_SEARCH_MAX_LENGTH = 100;
/** Most values one list filter takes. */
export const ACTIVITY_FILTER_MAX_VALUES = 50;
