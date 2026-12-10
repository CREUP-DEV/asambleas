import { SYSTEM_ROLES } from "../constants/roles";

/**
 * The pure rules by which role sync (server/utils/auth/roleSync.ts) moves an
 * account's role at each sign-in, shared so the Usuarios page can tell an
 * administrator, before a role is saved, whether it stays or what the next
 * sign-in turns it into (SEG-8).
 */

/**
 * Intranet types (`users.type`) that grant a platform role; any other gives
 * Otro. "CAS" is no Intranet type: the role lookup answers it for the
 * Coordinación del CAS, a CEA account there.
 */
export const INTRANET_TYPE_ROLES: ReadonlyMap<string, string> = new Map<
  string,
  string
>([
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
export const SYNCED_ROLES: ReadonlySet<string> = new Set([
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
export const RAISED_ONLY_ROLES: ReadonlySet<string> = new Set([
  SYSTEM_ROLES.INVITADO,
]);

/** The platform role an intranet type gives: its own, or Otro. */
export function intranetTypeRole(externalRole: string): string {
  return INTRANET_TYPE_ROLES.get(externalRole) ?? SYSTEM_ROLES.OTRO;
}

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
  if (previousExternalRole === null) {
    return INTRANET_TYPE_ROLES.has(externalRole);
  }
  return previousExternalRole !== externalRole;
}

/**
 * Whether a role an administrator gives by hand in place of `replaced` (the
 * role the account had, null for none) counts as a hand fix that sync
 * keeps: only in place of another synced role (or of none). One that came
 * from a role assigned here (Admin, Secretaría, Presidencia, Moderador, a
 * custom role) or from Invitado hands the account back to the intranet,
 * which moves it at the next sign-in, so a Moderador of an AGO returned to
 * Otro gets their Asociado back.
 */
export function handRoleReplaces(replaced: string | null): boolean {
  return replaced === null || SYNCED_ROLES.has(replaced);
}

/**
 * Whether a synced role an administrator gave by hand in place of another
 * synced role (PUT /api/admin/users/[id]/role, its `role.assign` being the
 * account's last role change) stays although the intranet type points
 * elsewhere: it does while that type is the one the previous sync stored,
 * so the fix of a relevo (a council's new representative whose Gmail the
 * Intranet has as Invitado or Otros, given Asociado; the former one, still
 * Asociado there, given Otro) is not undone at the next sign-in. Once the
 * Intranet changes the type, the role follows it again, and an account the
 * Intranet deletes still loses access (applyIntranetNotFound).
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
 * a new user gets the role of their intranet type (INTRANET_TYPE_ROLES) or
 * Otro; a user with a synced role (SYNCED_ROLES) follows their type, unless
 * an administrator gave that role by hand and the type is unchanged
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
  const memberRole = INTRANET_TYPE_ROLES.get(externalRole) ?? null;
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
 * What an administrator giving `newRoleName` by hand to an account whose
 * role is `currentRoleName` and whose stored intranet type is
 * `externalRole` should know before saving, as the next sign-in will read
 * it while the Intranet keeps that type:
 * - `moves`: the next sign-in gives it `role` instead (the type's role, or
 *   an Invitado raised to it);
 * - `kept`: it differs from what the type gives (`role`) and stays, a hand
 *   fix (keepsHandRole), until the Intranet changes the type;
 * - null: it is what the type gives, or a role sync never touches, or the
 *   account has no stored type (nothing to compare with).
 */
export type HandRoleOutlook =
  | { kind: "moves"; role: string }
  | { kind: "kept"; role: string }
  | null;

export function handRoleOutlook(input: {
  externalRole: string | null;
  currentRoleName: string | null;
  newRoleName: string;
}): HandRoleOutlook {
  const { externalRole, currentRoleName, newRoleName } = input;
  if (externalRole === null) return null;
  const next = resolveTargetRole(externalRole, newRoleName, false, {
    roleGivenByHand: handRoleReplaces(currentRoleName),
    previousExternalRole: externalRole,
  });
  if (next !== null && next !== newRoleName) {
    return { kind: "moves", role: next };
  }
  if (!SYNCED_ROLES.has(newRoleName)) return null;
  const typeRole = intranetTypeRole(externalRole);
  return typeRole === newRoleName ? null : { kind: "kept", role: typeRole };
}
