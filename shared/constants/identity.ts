/**
 * How an identity conflict is settled (POST
 * /api/admin/identity-conflicts/[id]/resolve): an address whose Google
 * account is not the one its user signs in with.
 * - `same_account`: the account was deleted and created again in Google; the
 *   user keeps everything and signs in with the new one («Volver a
 *   vincular»);
 * - `other_account`: the address passed to somebody else; the user gives it
 *   up and the new account starts from nothing;
 * - `release_address`: the user only gives up the address, and takes the one
 *   it has in Google at its next sign-in. For two accounts that are both users
 *   here, as when they swap their addresses («Liberar la dirección»);
 * - `dismissed`: nothing changes; another attempt brings the notice back.
 */
export const IDENTITY_RESOLUTIONS = [
  "same_account",
  "other_account",
  "release_address",
  "dismissed",
] as const;
export type IdentityResolution = (typeof IDENTITY_RESOLUTIONS)[number];

/**
 * Ending of the address left to an account that gave its own up
 * (`retirado+<id>@invalid`). No mail reaches it, so none is sent.
 */
export const RETIRED_EMAIL_SUFFIX = "@invalid";

/** At most this many open conflicts are listed; there is rarely one. */
export const IDENTITY_CONFLICTS_MAX = 50;
