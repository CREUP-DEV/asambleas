import {
  pgTable,
  text,
  boolean,
  integer,
  timestamp,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { cuid } from "./common";
import { roles } from "./rbac";
import { members } from "./member";
import type { AccessRevokedReason } from "../../../shared/constants/activity";
import {
  LOCALE_CODES,
  type LocaleCode,
} from "../../../shared/constants/locales";

/** The supported codes as SQL literals, for the CHECK of `users.locale`. */
const LOCALE_SQL_LIST = sql.raw(
  LOCALE_CODES.map((code) => `'${code}'`).join(", "),
);

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    roleId: text("role_id").references(() => roles.id, {
      onDelete: "set null",
    }),
    externalRole: text("external_role"),
    externalName: text("external_name"),
    externalInitials: text("external_initials"),
    university: text("university"),
    /**
     * Its university's acronym (UGR, UVa) from the Intranet, not the
     * account's initials: the avatar draws it. Null without a university.
     */
    universityAcronym: text("university_acronym"),
    /** The member this account acts for (an Asociado account is its member). */
    memberId: text("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    lastRoleSyncAt: timestamp("last_role_sync_at", {
      withTimezone: true,
      mode: "date",
    }),
    /**
     * The account's id in the Intranet (its `users.id`), from the role
     * lookup. Not unique: it only helps to link the account to its member.
     */
    intranetId: integer("intranet_id"),
    /**
     * Set when the account lost access to the platform (the Intranet deleted
     * it): sign-in is refused until the Intranet knows it again. Set and
     * cleared together with `accessRevokedReason` (CHECK
     * users_access_revoked_consistent).
     */
    accessRevokedAt: timestamp("access_revoked_at", {
      withTimezone: true,
      mode: "date",
    }),
    /** Why the account lost access (ACCESS_REVOKED_REASONS); null while it has access. */
    accessRevokedReason: text(
      "access_revoked_reason",
    ).$type<AccessRevokedReason>(),
    /**
     * Sessions opened before this moment are refused
     * (getAuthUserWithRole): deleting their rows is not enough, since
     * better-auth's cookie cache keeps them for up to 5 minutes. Null until
     * the account's sessions are closed for the first time.
     */
    sessionsValidFrom: timestamp("sessions_valid_from", {
      withTimezone: true,
      mode: "date",
    }),
    /**
     * The language the account uses the platform in (LOCALE_CODES), which
     * its emails follow: set when it switches language, or the first time it
     * opens the platform signed in. Null until then, read as Spanish
     * (DEFAULT_LOCALE). A new language needs a migration of the CHECK
     * users_locale_supported.
     */
    locale: text("locale").$type<LocaleCode>(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    check(
      "users_access_revoked_consistent",
      sql`(${table.accessRevokedAt} is null) = (${table.accessRevokedReason} is null)`,
    ),
    check(
      "users_locale_supported",
      sql`${table.locale} is null or ${table.locale} in (${LOCALE_SQL_LIST})`,
    ),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("idx_sessions_user_id").on(table.userId),
    index("idx_sessions_expires_at").on(table.expiresAt),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    index("idx_accounts_user_id").on(table.userId),
    // better-auth >= 1.7.3 identifies an account by (provider, account id)
    // again and rejects lookups that match more than one row.
    uniqueIndex("accounts_provider_account_unique").on(
      table.providerId,
      table.accountId,
    ),
    // One Google account per user: its `sub` is who the user is.
    uniqueIndex("accounts_google_user_unique")
      .on(table.userId)
      .where(sql`${table.providerId} = 'google'`),
  ],
);

/**
 * Sign-ins refused because the address belongs here to a user of another
 * Google account (server/utils/auth/googleIdentity.ts), until somebody says
 * in Usuarios who it is (identityConflicts.ts). Only open ones: settling a
 * conflict deletes its row, and `audit_log` keeps who did it.
 */
export const identityConflicts = pgTable(
  "identity_conflicts",
  {
    id: text("id").primaryKey().$defaultFn(cuid),
    /** The user that holds the address. */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The Google account (`sub`) that tried to sign in with it. */
    googleSub: text("google_sub").notNull(),
    /** The address, lowercased. */
    email: text("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("identity_conflicts_user_sub_unique").on(
      table.userId,
      table.googleSub,
    ),
    index("idx_identity_conflicts_google_sub").on(table.googleSub),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [index("idx_verifications_expires_at").on(table.expiresAt)],
);

/**
 * The account's photo as the platform stores it (server/utils/auth/avatars.ts):
 * a 192 × 192 WebP fetched once from `users.image` (the Google picture
 * better-auth stored), so no browser loads it from Google. Apart from
 * `users`, since better-auth selects every column of that row on each
 * request.
 *
 * `sourceUrl` is the `users.image` fetched and `version` a hash of it, which
 * names the file (`<userId>-<version>.webp`). `file` is null when that
 * source gave no usable picture (gone, too large, not an image): the row
 * keeps it from being fetched again until `users.image` changes. The row
 * goes when `users.image` turns null or the account loses access.
 */
export const userAvatars = pgTable("user_avatars", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  sourceUrl: text("source_url").notNull(),
  file: text("file"),
  version: text("version").notNull(),
  fetchedAt: timestamp("fetched_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull()
    .$onUpdate(() => sql`now()`),
});

export const usersRelations = relations(users, ({ one, many }) => ({
  role: one(roles, {
    fields: [users.roleId],
    references: [roles.id],
  }),
  member: one(members, {
    fields: [users.memberId],
    references: [members.id],
  }),
  avatar: one(userAvatars),
  sessions: many(sessions),
  accounts: many(accounts),
}));

export const userAvatarsRelations = relations(userAvatars, ({ one }) => ({
  user: one(users, {
    fields: [userAvatars.userId],
    references: [users.id],
  }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
}));

export const identityConflictsRelations = relations(
  identityConflicts,
  ({ one }) => ({
    user: one(users, {
      fields: [identityConflicts.userId],
      references: [users.id],
    }),
  }),
);
