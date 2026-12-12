import { SYSTEM_ROLES } from "~~/shared/constants/roles";

/**
 * The names of the system roles, as i18n keys. Out of `ShellRoleBadge` so
 * composables and pages read them without importing a component (ARQ-6).
 */
const ROLE_KEYS: Record<string, string> = {
  [SYSTEM_ROLES.ADMIN]: "shell.roles.admin",
  [SYSTEM_ROLES.SECRETARIA]: "shell.roles.secretaria",
  [SYSTEM_ROLES.PRESIDENCIA]: "shell.roles.presidencia",
  [SYSTEM_ROLES.MODERADOR]: "shell.roles.moderador",
  [SYSTEM_ROLES.CEA]: "shell.roles.cea",
  [SYSTEM_ROLES.ASOCIADO]: "shell.roles.asociado",
  [SYSTEM_ROLES.SECTORIAL]: "shell.roles.sectorial",
  [SYSTEM_ROLES.CAS]: "shell.roles.cas",
  [SYSTEM_ROLES.CAI]: "shell.roles.cai",
  [SYSTEM_ROLES.CDG]: "shell.roles.cdg",
  [SYSTEM_ROLES.OTRO]: "shell.roles.otro",
  [SYSTEM_ROLES.INVITADO]: "shell.roles.invitado",
};

/**
 * i18n key of a system role name ("Secretaría" -> "shell.roles.secretaria"),
 * or null for custom roles, which are shown as stored.
 */
export function roleLabelKey(name: string | null | undefined): string | null {
  return name ? (ROLE_KEYS[name] ?? null) : null;
}
