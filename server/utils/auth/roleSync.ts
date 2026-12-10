import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db";
import { auditLog, users, roles, sessions, userAvatars } from "../../db/schema";
import {
  AUDIT_ACTIONS,
  type AccessRevokedReason,
  type AuditAction,
} from "~~/shared/constants/activity";
import { PROTECTED_ROLES, SYSTEM_ROLES } from "~~/shared/constants/roles";
import { logInfo, logWarn } from "../core/logger";
import { recordAudit } from "../domain/audit";
import {
  emailFingerprint,
  isRoleLookupAuthenticated,
  lookupIntranetRole,
  type IntranetAccount,
  type IntranetRoleLookup,
} from "../members/intranet";
import {
  INTRANET_MEMBER_TYPES,
  linkUserToIntranetMember,
} from "../members/link";
import { endImpersonations } from "./impersonation";
import { removeAvatarFiles } from "./avatarFiles";

/**
 * How the intranet role lookup went, recorded on the `auth.sign_in` audit
 * row:
 * - `ok`: the intranet answered with the account;
 * - `not_found`: an authenticated lookup said the intranet has no such
 *   account (lookupIntranetRole `notFound`). An account it knew before
 *   loses access (applyIntranetNotFound); one it never knew stays as it is;
 * - `failed`: an error, any other non-2xx answer or an invalid payload;
 *   sign-in goes on without the intranet data;
 * - `unconfigured`: no usable role lookup URL.
 */
export type RoleSyncOutcome = "ok" | "not_found" | "failed" | "unconfigured";

/** The sign-in outcome of a lookup. */
export function roleSyncOutcome(lookup: IntranetRoleLookup): RoleSyncOutcome {
  switch (lookup.outcome) {
    case "ok":
      return "ok";
    case "notFound":
      return "not_found";
    case "failed":
      return "failed";
    case "unconfigured":
      return "unconfigured";
  }
}

/** The reason role sync writes when the intranet deleted an account. */
const INTRANET_DELETED: AccessRevokedReason = "intranet_deleted";

function getInitialAdminEmail(): string {
  return (process.env.INITIAL_ADMIN_EMAIL || "").trim().toLowerCase();
}

/**
 * Logs what lookupIntranetRole leaves to its caller (`ok`, `notFound`,
 * `unconfigured`; it logs failures itself), with the account's `accountRef`
 * and never its email.
 */
function logLookup(
  lookup: IntranetRoleLookup,
  account: { userId: string; accountRef: string | null },
): void {
  switch (lookup.outcome) {
    case "ok":
      logInfo("roleSync", { action: "lookup", outcome: "ok", ...account });
      return;
    case "notFound":
      logInfo("roleSync", {
        action: "lookup",
        outcome: "not_found",
        ...account,
      });
      return;
    case "unconfigured":
      logWarn("roleSync", {
        reason: "NUXT_ROLE_API_URL and NUXT_INTRANET_API_URL not configured",
        ...account,
      });
      return;
    case "failed":
      return;
  }
}

/**
 * Intranet types (`users.type`) that grant a platform role; any other gives
 * Otro. "CAS" is no Intranet type: the role lookup answers it for the
 * Coordinación del CAS, a CEA account there.
 */
const EXTERNAL_ROLES: ReadonlyMap<string, string> = new Map<string, string>([
  ["Asociado", SYSTEM_ROLES.ASOCIADO],
  ["Sectorial", SYSTEM_ROLES.SECTORIAL],
  ["CEA", SYSTEM_ROLES.CEA],
  ["CAS", SYSTEM_ROLES.CAS],
  ["CAI", SYSTEM_ROLES.CAI],
  ["CdG", SYSTEM_ROLES.CDG],
]);

/**
 * Platform roles that follow the intranet type on every sign-in, unless an
 * administrator gave the current one by hand (keepsHandRole). Admin,
 * Secretaría, Presidencia, Moderador and custom roles are assigned here and
 * kept (PROTECTED_ROLES).
 */
const SYNCED_ROLES: ReadonlySet<string> = new Set([
  SYSTEM_ROLES.OTRO,
  SYSTEM_ROLES.ASOCIADO,
  SYSTEM_ROLES.SECTORIAL,
  SYSTEM_ROLES.CEA,
  SYSTEM_ROLES.CAS,
  SYSTEM_ROLES.CAI,
  SYSTEM_ROLES.CDG,
]);

/**
 * Roles given here by hand that role sync only raises: a guest (Invitado)
 * whose intranet type becomes one with a role (Asociado, Sectorial, CEA,
 * CAS, CAI, CdG) takes that role, and keeps Invitado otherwise. Sync never
 * gives one.
 */
const RAISED_ONLY_ROLES: ReadonlySet<string> = new Set([SYSTEM_ROLES.INVITADO]);

/**
 * Whether the intranet type is news since the previous sync stored one
 * (`users.external_role`). An account the intranet never typed (null: its
 * lookups failed until now) changes only with a type that gives a role:
 * Otro is what it had already.
 */
export function intranetTypeChanged(
  previousExternalRole: string | null,
  externalRole: string,
): boolean {
  if (previousExternalRole === null) return EXTERNAL_ROLES.has(externalRole);
  return previousExternalRole !== externalRole;
}

/**
 * Whether a synced role an administrator gave by hand in place of another
 * synced role (PUT /api/admin/users/[id]/role, its `role.assign` being the
 * account's last role change: currentRoleGivenByHand, roleGivenByHand)
 * stays although the intranet type
 * points elsewhere: it does while that type is the one the previous sync
 * stored, so the fix of a relevo (a council's new representative whose
 * Gmail the Intranet has as Invitado or Otros, given Asociado; the former
 * one, still Asociado there, given Otro) is not undone at the next sign-in.
 * Once the Intranet changes the type, the role follows it again, and an
 * account the Intranet deletes still loses access (applyIntranetNotFound).
 */
export function keepsHandRole(input: {
  roleGivenByHand: boolean;
  previousExternalRole: string | null;
  externalRole: string;
}): boolean {
  return (
    input.roleGivenByHand &&
    !intranetTypeChanged(input.previousExternalRole, input.externalRole)
  );
}

/**
 * Role to assign after a successful sync, or null to keep the current one:
 * a new user gets the role of their intranet type (EXTERNAL_ROLES) or Otro;
 * a user with a synced role (SYNCED_ROLES) follows their type, unless an
 * administrator gave that role by hand and the type is unchanged
 * (keepsHandRole: `hand`); an Invitado takes the role of a type with one
 * and keeps Invitado otherwise (RAISED_ONLY_ROLES); everyone else keeps
 * their role.
 */
export function resolveTargetRole(
  externalRole: string,
  currentRoleName: string | null,
  isNewUser: boolean,
  hand: { roleGivenByHand: boolean; previousExternalRole: string | null } = {
    roleGivenByHand: false,
    previousExternalRole: null,
  },
): string | null {
  const memberRole = EXTERNAL_ROLES.get(externalRole) ?? null;
  const target = memberRole ?? SYSTEM_ROLES.OTRO;
  if (isNewUser) return target;
  if (currentRoleName && RAISED_ONLY_ROLES.has(currentRoleName)) {
    return memberRole;
  }
  if (!currentRoleName || !SYNCED_ROLES.has(currentRoleName)) return null;
  if (currentRoleName === target) return null;
  if (keepsHandRole({ ...hand, externalRole })) return null;
  return target;
}

/**
 * Whether the sync would move a synced role, so whether it is worth asking
 * the audit log if an administrator gave it by hand.
 */
export function syncWouldMoveRole(
  externalRole: string,
  currentRoleName: string | null,
): boolean {
  return (
    currentRoleName !== null &&
    SYNCED_ROLES.has(currentRoleName) &&
    resolveTargetRole(externalRole, currentRoleName, false) !== null
  );
}

/**
 * Audit actions that write an account's role, as loadRoleTenure reads
 * them (activity.ts).
 */
const ROLE_WRITING_ACTIONS: readonly AuditAction[] = [
  AUDIT_ACTIONS.USER_CREATED,
  AUDIT_ACTIONS.ROLE_ASSIGN,
  AUDIT_ACTIONS.USER_ROLE_SYNC,
  AUDIT_ACTIONS.USER_INITIAL_ADMIN,
  AUDIT_ACTIONS.USER_ACCESS_REVOKED,
];

/** The `roleName` an audit row's before or after holds, or null. */
function auditRoleName(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const name = (value as { roleName?: unknown }).roleName;
  return typeof name === "string" ? name : null;
}

/**
 * Whether the account's last role change (`row`, the latest audit row of
 * ROLE_WRITING_ACTIONS whose roleName changed) is an administrator's
 * `role.assign` that gave the role it holds now in place of another synced
 * role (or of none): the fix of a relevo. One that came down from a role
 * assigned here (Admin, Secretaría, Presidencia, Moderador, a custom role)
 * or from Invitado hands the account back to the intranet, which moves it
 * at the next sign-in as before, so a Moderador of an AGO returned to Otro
 * gets their Asociado back.
 */
export function roleGivenByHand(
  row: { action: string; before?: unknown; after: unknown } | null,
  currentRoleName: string | null,
): boolean {
  if (!row || row.action !== AUDIT_ACTIONS.ROLE_ASSIGN) return false;
  if (currentRoleName === null) return false;
  if (auditRoleName(row.after) !== currentRoleName) return false;
  const replaced = auditRoleName(row.before);
  return replaced === null || SYNCED_ROLES.has(replaced);
}

/**
 * Reads, inside the sync's transaction, whether an administrator gave the
 * account its current role by hand (roleGivenByHand). The audit log is the
 * mark, so hand fixes made before this rule count too and no column is
 * needed: rows of `user.role_sync` that only moved the intranet data are
 * skipped, since they leave the role as it was.
 */
export async function currentRoleGivenByHand(
  tx: Pick<DbTx, "query">,
  userId: string,
  currentRoleName: string,
): Promise<boolean> {
  const last = await tx.query.auditLog.findFirst({
    where: and(
      eq(auditLog.targetType, "user"),
      eq(auditLog.targetId, userId),
      inArray(auditLog.action, [...ROLE_WRITING_ACTIONS]),
      sql`(${auditLog.before} ->> 'roleName') is distinct from (${auditLog.after} ->> 'roleName')`,
    ),
    orderBy: [desc(auditLog.createdAt), desc(auditLog.id)],
    columns: { action: true, before: true, after: true },
  });
  return roleGivenByHand(last ?? null, currentRoleName);
}

interface RoleSyncUpdate {
  /** Only when the lookup succeeded: it dates the last intranet data. */
  lastRoleSyncAt?: Date;
  /** The intranet `users.id`; never cleared by an answer without one. */
  intranetId?: number;
  externalRole?: string;
  externalName?: string | null;
  externalInitials?: string | null;
  university?: string | null;
  universityAcronym?: string | null;
  roleId?: string;
  memberId?: null;
}

interface FreshUserRow {
  id: string;
  email: string;
  roleId: string | null;
  role: { name: string } | null | undefined;
  /** Intranet type stored by the previous sync. */
  externalRole?: string | null;
  /**
   * Whether an administrator gave the current role by hand
   * (currentRoleGivenByHand); false when unknown.
   */
  roleGivenByHand?: boolean;
}

/**
 * Whether the account stops acting for the member it is linked to
 * (users.memberId): an account with a synced role (Otro, Asociado,
 * Sectorial, CEA, CAS, CAI, CdG)
 * whose role changes with its intranet type (say a CEA cargo whose term
 * ended), or whose intranet type stops being one linked to a member. Role
 * sync then links it again by its new type, if any. Accounts with a role
 * assigned here (Admin, Secretaría, Presidencia, Moderador, custom) keep
 * their link, and so does a synced role kept by hand (keepsHandRole: the
 * role stays and the type did not change).
 */
export function stopsActingForMember(input: {
  isNewUser: boolean;
  currentRoleName: string | null;
  assignRoleName: string | null;
  previousExternalRole: string | null;
  externalRole: string;
}): boolean {
  if (input.isNewUser || !input.currentRoleName) return false;
  if (!SYNCED_ROLES.has(input.currentRoleName)) return false;
  const roleChanges =
    input.assignRoleName !== null &&
    input.assignRoleName !== input.currentRoleName;
  const leftMemberType =
    input.previousExternalRole !== null &&
    INTRANET_MEMBER_TYPES.has(input.previousExternalRole) &&
    !INTRANET_MEMBER_TYPES.has(input.externalRole);
  return roleChanges || leftMemberType;
}

/**
 * The role to give instead when the one sync resolved has no row (the
 * database was not seeded after a role was added): a new account gets
 * Otro, so it is never left without a role; an existing one keeps its
 * role (null).
 */
export function fallbackRoleName(
  assignRoleName: string,
  isNewUser: boolean,
): string | null {
  return isNewUser && assignRoleName !== SYSTEM_ROLES.OTRO
    ? SYSTEM_ROLES.OTRO
    : null;
}

/**
 * The columns a role sync writes. `external` is the intranet account when
 * the lookup succeeded, null otherwise: only a successful lookup writes the
 * intranet data and `lastRoleSyncAt`, so a failed one may write nothing.
 * `keptByHand` says the intranet type would have moved a role an
 * administrator gave by hand, and the role stays (keepsHandRole): the
 * member link is then left as it is too.
 */
export function computeRoleSyncUpdate(
  freshUser: FreshUserRow,
  external: IntranetAccount | null,
  isInitialAdmin: boolean,
  now: Date = new Date(),
): {
  fields: RoleSyncUpdate;
  assignRoleName: string | null;
  clearMember: boolean;
  keptByHand: boolean;
} {
  const isNewUser = !freshUser.roleId;
  const fields: RoleSyncUpdate = {};

  let assignRoleName: string | null = null;
  let keptByHand = false;
  const currentRoleName = freshUser.role?.name ?? null;

  if (external) {
    fields.lastRoleSyncAt = now;
    if (typeof external.id === "number") fields.intranetId = external.id;
    fields.externalRole = external.role;
    fields.externalName = external.name;
    fields.externalInitials = external.initials;
    fields.university = external.university;
    // An acronym means nothing without its university.
    fields.universityAcronym = external.university
      ? external.university_acronym
      : null;

    const target = resolveTargetRole(
      external.role,
      currentRoleName,
      isNewUser,
      {
        roleGivenByHand: freshUser.roleGivenByHand ?? false,
        previousExternalRole: freshUser.externalRole ?? null,
      },
    );
    if (target) {
      assignRoleName = target;
    } else if (
      !isNewUser &&
      syncWouldMoveRole(external.role, currentRoleName)
    ) {
      keptByHand = true;
    }
  } else if (isNewUser) {
    assignRoleName = SYSTEM_ROLES.OTRO;
  }

  if (isInitialAdmin) {
    assignRoleName = SYSTEM_ROLES.ADMIN;
    keptByHand = false;
  }

  const clearMember =
    external !== null &&
    !isInitialAdmin &&
    !keptByHand &&
    stopsActingForMember({
      isNewUser,
      currentRoleName,
      assignRoleName,
      previousExternalRole: freshUser.externalRole ?? null,
      externalRole: external.role,
    });

  return { fields, assignRoleName, clearMember, keptByHand };
}

/**
 * What `user.role_sync` records of an account: its role and member link and
 * the intranet data role sync stores. `lastRoleSyncAt` is left out, so a
 * sync that changes nothing else writes no row.
 */
export interface RoleSyncAuditState {
  roleName: string | null;
  intranetId: number | null;
  externalRole: string | null;
  externalName: string | null;
  externalInitials: string | null;
  university: string | null;
  universityAcronym: string | null;
  memberId: string | null;
}

/**
 * The account before and after a role sync update, for its audit row.
 * `writtenRoleName` is the role really written (after the fallback), or
 * null when the role stays.
 */
export function roleSyncAuditStates(input: {
  current: RoleSyncAuditState;
  update: Omit<RoleSyncUpdate, "lastRoleSyncAt" | "roleId">;
  writtenRoleName: string | null;
}): { before: RoleSyncAuditState; after: RoleSyncAuditState } {
  const { current, update } = input;
  const next = <K extends keyof RoleSyncAuditState>(
    key: K,
    value: RoleSyncAuditState[K] | undefined,
  ): RoleSyncAuditState[K] => (value === undefined ? current[key] : value);
  return {
    before: { ...current },
    after: {
      roleName: input.writtenRoleName ?? current.roleName,
      intranetId: next("intranetId", update.intranetId),
      externalRole: next("externalRole", update.externalRole),
      externalName: next("externalName", update.externalName),
      externalInitials: next("externalInitials", update.externalInitials),
      university: next("university", update.university),
      universityAcronym: next("universityAcronym", update.universityAcronym),
      memberId: next("memberId", update.memberId),
    },
  };
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function getRoleIdByNameTx(
  tx: DbTx,
  roleName: string,
): Promise<string | null> {
  const role = await tx.query.roles.findFirst({
    where: eq(roles.name, roleName),
    columns: { id: true },
  });
  return role?.id ?? null;
}

// Access: an account the intranet deleted -----------------------------------

/**
 * Whether the intranet knew the account before: an earlier successful
 * lookup stored its type or its id. A Google account the intranet never
 * knew keeps today's behaviour when the intranet says it does not exist.
 */
export function knownToIntranet(account: {
  externalRole: string | null;
  intranetId: number | null;
}): boolean {
  return account.externalRole !== null || account.intranetId !== null;
}

/** Whether a role is never changed by the intranet (PROTECTED_ROLES). */
export function isProtectedRole(roleName: string | null | undefined): boolean {
  return (
    roleName !== null &&
    roleName !== undefined &&
    (PROTECTED_ROLES as readonly string[]).includes(roleName)
  );
}

/**
 * What an authenticated `not_found` answer does to an account:
 * - `already_revoked`: nothing, it has no access already (idempotent);
 * - `unknown`: nothing, the intranet never knew it (a Google account it never had);
 * - `protected`: nothing but a `user.intranet_missing` row and a warning,
 *   since Admin, Secretaría, Presidencia and Moderador are assigned here;
 * - `revoke`: it loses access to the platform.
 */
export type IntranetNotFoundDecision =
  | "already_revoked"
  | "unknown"
  | "protected"
  | "revoke";

export function decideIntranetNotFound(account: {
  accessRevokedAt: Date | null;
  externalRole: string | null;
  intranetId: number | null;
  roleName: string | null;
}): IntranetNotFoundDecision {
  if (account.accessRevokedAt) return "already_revoked";
  if (!knownToIntranet(account)) return "unknown";
  if (isProtectedRole(account.roleName)) return "protected";
  return "revoke";
}

/** What applyIntranetNotFound did. */
export type IntranetNotFoundResult =
  | { kind: "missing" }
  | { kind: "already_revoked" }
  | { kind: "unknown" }
  | { kind: "protected"; roleName: string | null }
  | { kind: "revoked"; sessionsEnded: number; impersonationsEnded: number };

/** Whether the account has no access after applyIntranetNotFound. */
export function lostAccess(result: IntranetNotFoundResult): boolean {
  return result.kind === "revoked" || result.kind === "already_revoked";
}

/**
 * Applies an authenticated `not_found` answer of the intranet to an account
 * (decideIntranetNotFound), in one transaction over the locked account row.
 * When it revokes: `access_revoked_at` and `access_revoked_reason`
 * ("intranet_deleted") are set together, the role becomes Otro (or none
 * when that row is missing), the member link is cleared, every session of
 * the account is deleted (signed out everywhere), the open impersonations
 * of it are closed (`revoked`), its stored photo goes (user_avatars, the
 * file once committed), and `user.access_revoked` records it (source
 * intranet, no actor). Its intranet data stay as the last lookup left
 * them. Calling it again changes nothing.
 */
export async function applyIntranetNotFound(
  userId: string,
  log: { accountRef: string | null } = { accountRef: null },
  now: Date = new Date(),
): Promise<IntranetNotFoundResult> {
  let avatarFile: string | null = null;
  const result = await db.transaction(
    async (tx): Promise<IntranetNotFoundResult> => {
      await tx.execute(
        sql`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`,
      );
      const account = await tx.query.users.findFirst({
        where: eq(users.id, userId),
        columns: {
          id: true,
          memberId: true,
          externalRole: true,
          intranetId: true,
          accessRevokedAt: true,
        },
        with: { role: { columns: { name: true } } },
      });
      if (!account) return { kind: "missing" };
      const roleName = account.role?.name ?? null;

      const decision = decideIntranetNotFound({
        accessRevokedAt: account.accessRevokedAt,
        externalRole: account.externalRole,
        intranetId: account.intranetId,
        roleName,
      });
      if (decision === "already_revoked") return { kind: "already_revoked" };
      if (decision === "unknown") return { kind: "unknown" };
      if (decision === "protected") {
        await recordAudit(tx, {
          actor: null,
          source: "intranet",
          action: AUDIT_ACTIONS.USER_INTRANET_MISSING,
          targetType: "user",
          targetId: userId,
          after: { roleName },
        });
        return { kind: "protected", roleName };
      }

      const otroId = await getRoleIdByNameTx(tx, SYSTEM_ROLES.OTRO);
      if (!otroId) {
        logWarn("roleSync.access", {
          reason: "role not found; run pnpm db:seed",
          role: SYSTEM_ROLES.OTRO,
          userId,
        });
      }
      await tx
        .update(users)
        .set({
          accessRevokedAt: now,
          accessRevokedReason: INTRANET_DELETED,
          memberId: null,
          roleId: otroId,
        })
        .where(eq(users.id, userId));
      const ended = await tx
        .delete(sessions)
        .where(eq(sessions.userId, userId))
        .returning({ id: sessions.id });
      const closed = await endImpersonations(tx, { userId }, "revoked");
      // Its photo goes with its access (the file once committed).
      const [avatar] = await tx
        .delete(userAvatars)
        .where(eq(userAvatars.userId, userId))
        .returning({ file: userAvatars.file });
      avatarFile = avatar?.file ?? null;

      const outcome = {
        kind: "revoked" as const,
        sessionsEnded: ended.length,
        impersonationsEnded: closed.length,
      };
      await recordAudit(tx, {
        actor: null,
        source: "intranet",
        action: AUDIT_ACTIONS.USER_ACCESS_REVOKED,
        targetType: "user",
        targetId: userId,
        before: {
          roleName,
          memberId: account.memberId,
          accessRevokedReason: null,
        },
        after: {
          roleName: otroId ? SYSTEM_ROLES.OTRO : null,
          memberId: null,
          accessRevokedReason: INTRANET_DELETED,
          sessionsEnded: outcome.sessionsEnded,
          impersonationsEnded: outcome.impersonationsEnded,
        },
      });
      return outcome;
    },
  );

  if (result.kind === "revoked") {
    if (avatarFile) await removeAvatarFiles([avatarFile]);
    logWarn("roleSync.access", {
      action: "access revoked",
      reason: INTRANET_DELETED,
      userId,
      accountRef: log.accountRef,
      sessionsEnded: result.sessionsEnded,
      impersonationsEnded: result.impersonationsEnded,
    });
  } else if (result.kind === "protected") {
    logWarn("roleSync.access", {
      reason: "the intranet has no account for a protected role; kept",
      roleName: result.roleName,
      userId,
      accountRef: log.accountRef,
    });
  }
  return result;
}

/**
 * Gives back access to an account that lost it, once the intranet knows it
 * again: clears `access_revoked_at` and `access_revoked_reason` together
 * and records `user.access_restored` (source intranet, no actor), in one
 * transaction. The role and the member come back with the role sync that
 * follows. Returns whether it restored anything (false when the account
 * had access already).
 */
export async function restoreIntranetAccess(userId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`,
    );
    const account = await tx.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { accessRevokedAt: true, accessRevokedReason: true },
    });
    if (!account?.accessRevokedAt) return false;
    await tx
      .update(users)
      .set({ accessRevokedAt: null, accessRevokedReason: null })
      .where(eq(users.id, userId));
    await recordAudit(tx, {
      actor: null,
      source: "intranet",
      action: AUDIT_ACTIONS.USER_ACCESS_RESTORED,
      targetType: "user",
      targetId: userId,
      before: { accessRevokedReason: account.accessRevokedReason },
      after: { accessRevokedReason: null },
    });
    return true;
  });
}

/** What checkSignInAccess decided; `lookup` goes on to syncUserRole. */
export type SignInAccess =
  | { allowed: true; lookup: IntranetRoleLookup | null }
  | { allowed: false };

/**
 * Whether an account may sign in, decided before its session exists
 * (better-auth session.create.before), with one intranet lookup:
 * - an account that lost access signs in only when the authenticated
 *   lookup returns it (200): access is restored (restoreIntranetAccess);
 *   anything else (still not found, unreachable, unauthenticated) refuses;
 * - an account the intranet deleted (authenticated `notFound` for an
 *   account it knew) loses access now (applyIntranetNotFound) and is
 *   refused; protected roles and accounts it never knew go on;
 * - any other answer, failures included, never blocks signing in.
 * `lookup` is handed to syncUserRole, so the intranet is asked once. Throws
 * only on a database error.
 */
export async function checkSignInAccess(userId: string): Promise<SignInAccess> {
  const account = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { email: true, accessRevokedAt: true },
  });
  // No account: better-auth cannot create the session either.
  if (!account) return { allowed: true, lookup: null };

  const accountRef = emailFingerprint(account.email);
  const lookup = await lookupIntranetRole(account.email);
  logLookup(lookup, { userId, accountRef });

  if (account.accessRevokedAt) {
    if (lookup.outcome === "ok" && isRoleLookupAuthenticated()) {
      if (await restoreIntranetAccess(userId)) {
        logInfo("roleSync.access", {
          action: "access restored",
          userId,
          accountRef,
        });
      }
      return { allowed: true, lookup };
    }
    logWarn("roleSync.access", {
      action: "sign-in refused",
      reason: "access revoked",
      outcome: roleSyncOutcome(lookup),
      userId,
      accountRef,
    });
    return { allowed: false };
  }

  if (lookup.outcome === "notFound") {
    const result = await applyIntranetNotFound(userId, { accountRef });
    if (lostAccess(result)) return { allowed: false };
  }
  return { allowed: true, lookup };
}

// Role sync ---------------------------------------------------------------

/**
 * Syncs the account with the intranet on sign-in: role, member link and the
 * intranet data. `options.lookup` is the answer checkSignInAccess already
 * got (and applied); without it the intranet is asked here, and a
 * `notFound` for an account it knew revokes it (applyIntranetNotFound)
 * instead of syncing.
 *
 * Only a successful lookup writes the intranet data, `intranetId` and
 * `lastRoleSyncAt`; a failed one leaves an existing account as it was (a
 * new one gets Otro). Changes are recorded with source `intranet` and
 * no actor, in the transaction of the update: `user.role_sync`
 * (before/after, RoleSyncAuditState) whenever anything but
 * `lastRoleSyncAt` changes, and `user.initial_admin` when
 * INITIAL_ADMIN_EMAIL receives Admin. The member link writes its own rows
 * (linkUserToIntranetMember); it is skipped when a role given by hand is
 * kept (keepsHandRole), so the link stays as the administrator left it.
 * Returns how the intranet call went, for the sign-in row.
 */
export async function syncUserRole(
  userId: string,
  options: { lookup?: IntranetRoleLookup } = {},
): Promise<RoleSyncOutcome> {
  const preview = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { email: true },
  });

  if (!preview) {
    logWarn("roleSync", { reason: "user not found", userId });
    return "failed";
  }
  const accountRef = emailFingerprint(preview.email);

  let lookup = options.lookup;
  if (!lookup) {
    lookup = await lookupIntranetRole(preview.email);
    logLookup(lookup, { userId, accountRef });
    if (lookup.outcome === "notFound") {
      const result = await applyIntranetNotFound(userId, { accountRef });
      if (lostAccess(result)) return "not_found";
    }
  }
  const outcome = roleSyncOutcome(lookup);
  const external = lookup.outcome === "ok" ? lookup.account : null;

  // Initials stored by the previous sync: a CEA account keeps the member it
  // is linked to until they change (linkUserToIntranetMember).
  let previousInitials: string | null = null;
  let revoked = false;
  // A role given by hand that the sync kept: its member link stays as the
  // administrator left it, so the intranet type does not link it again.
  let keptByHand = false;

  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM "users" WHERE id = ${userId} FOR UPDATE`,
    );

    const freshUser = await tx.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        id: true,
        email: true,
        roleId: true,
        memberId: true,
        intranetId: true,
        externalRole: true,
        externalName: true,
        externalInitials: true,
        university: true,
        universityAcronym: true,
        accessRevokedAt: true,
      },
      with: { role: { columns: { name: true } } },
    });

    if (!freshUser) {
      return;
    }
    // An account without access is synced only once checkSignInAccess
    // restored it: nothing here gives a role or a member back.
    if (freshUser.accessRevokedAt) {
      revoked = true;
      return;
    }
    previousInitials = freshUser.externalInitials;

    const isNewUser = !freshUser.roleId;
    const isInitialAdmin =
      isNewUser && freshUser.email.toLowerCase() === getInitialAdminEmail();

    // The audit log is read only when the intranet type, unchanged since
    // the previous sync, would move a synced role (a changed type moves it
    // whoever gave it, keepsHandRole): whether an administrator gave it by
    // hand.
    const currentRoleName = freshUser.role?.name ?? null;
    const givenByHand =
      external !== null &&
      !isNewUser &&
      currentRoleName !== null &&
      !intranetTypeChanged(freshUser.externalRole ?? null, external.role) &&
      syncWouldMoveRole(external.role, currentRoleName) &&
      (await currentRoleGivenByHand(tx, userId, currentRoleName));

    const {
      fields: updateFields,
      assignRoleName,
      clearMember,
      keptByHand: kept,
    } = computeRoleSyncUpdate(
      { ...freshUser, roleGivenByHand: givenByHand },
      external,
      isInitialAdmin,
    );
    if (kept) {
      keptByHand = true;
      logInfo("roleSync", {
        action: "role given by hand kept",
        role: currentRoleName,
        intranetType: external?.role ?? null,
        userId,
        accountRef,
      });
    }

    let roleName = assignRoleName;
    let roleWritten = false;
    if (roleName) {
      let targetRoleId = await getRoleIdByNameTx(tx, roleName);
      if (!targetRoleId) {
        const fallback = fallbackRoleName(roleName, isNewUser);
        logWarn("roleSync", {
          reason: "role not found; run pnpm db:seed",
          role: roleName,
          fallback,
          userId,
          accountRef,
        });
        if (fallback) {
          roleName = fallback;
          targetRoleId = await getRoleIdByNameTx(tx, fallback);
        }
      }
      if (targetRoleId) {
        updateFields.roleId = targetRoleId;
        roleWritten = true;
        // The logger redacts emails: the user id and the accountRef name
        // the account. The initial admin may have fallen back to Otro
        // (no Admin row).
        if (isInitialAdmin && roleName === SYSTEM_ROLES.ADMIN) {
          logInfo("roleSync", {
            action: "initial admin assigned",
            userId,
            accountRef,
          });
        } else {
          logInfo("roleSync", {
            action: "role changed",
            from: freshUser.role?.name ?? null,
            to: roleName,
            userId,
            accountRef,
          });
        }
      }
    }

    // A role change only unlinks when the new role was really written: an
    // account whose role stays (its row is missing) keeps its member too.
    if (
      clearMember &&
      freshUser.memberId !== null &&
      (assignRoleName === null || roleWritten)
    ) {
      updateFields.memberId = null;
      logInfo("roleSync", {
        action: "member unlinked",
        memberId: freshUser.memberId,
        userId,
      });
    }

    // A failed lookup for an existing account writes nothing at all.
    if (Object.keys(updateFields).length > 0) {
      await tx.update(users).set(updateFields).where(eq(users.id, userId));
    }

    const writtenRoleName = roleWritten ? roleName : null;
    const { before, after } = roleSyncAuditStates({
      current: {
        roleName: freshUser.role?.name ?? null,
        intranetId: freshUser.intranetId,
        externalRole: freshUser.externalRole,
        externalName: freshUser.externalName,
        externalInitials: freshUser.externalInitials,
        university: freshUser.university,
        universityAcronym: freshUser.universityAcronym,
        memberId: freshUser.memberId,
      },
      update: updateFields,
      writtenRoleName,
    });
    // Only when Admin was really written, not its Otro fallback.
    if (isInitialAdmin && writtenRoleName === SYSTEM_ROLES.ADMIN) {
      await recordAudit(tx, {
        actor: null,
        source: "intranet",
        action: AUDIT_ACTIONS.USER_INITIAL_ADMIN,
        targetType: "user",
        targetId: userId,
        before: { roleName: before.roleName },
        after: { roleName: writtenRoleName },
      });
    }
    // No row when only lastRoleSyncAt moved (recordAudit skips the no-op).
    await recordAudit(tx, {
      actor: null,
      source: "intranet",
      action: AUDIT_ACTIONS.USER_ROLE_SYNC,
      targetType: "user",
      targetId: userId,
      before: { ...before },
      after: { ...after },
    });
  });

  if (revoked) {
    logWarn("roleSync", {
      reason: "account without access; not synced",
      userId,
      accountRef,
    });
    return outcome;
  }
  if (external && !keptByHand) {
    await linkMember(userId, external, previousInitials);
  }
  return outcome;
}

/**
 * Links the account to its member: Asociado and Sectorial accounts are the
 * member in the intranet (by intranet id, then initials), and a CEA account
 * acts for its executive area (by initials). Runs after the role
 * transaction has committed, so a failure here never undoes the role
 * update nor blocks sign-in.
 */
async function linkMember(
  userId: string,
  external: IntranetAccount,
  previousInitials: string | null,
): Promise<void> {
  try {
    const memberId = await linkUserToIntranetMember(userId, external, {
      previousInitials,
    });
    if (memberId) {
      logInfo("roleSync", { action: "member linked", userId, memberId });
    }
  } catch (error) {
    logWarn("roleSync", {
      reason: "member link failed",
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
