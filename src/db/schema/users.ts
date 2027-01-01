// https://orm.drizzle.team/docs/sql-schema-declaration
// https://www.better-auth.com/docs/concepts/cli
// https://www.better-auth.com/docs/concepts/database
// https://www.better-auth.com/docs/plugins/phone-number
// https://www.better-auth.com/docs/plugins/2fa#schema
// https://www.better-auth.com/docs/plugins/passkey#schema

import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { DEFAULT_LANGUAGE, languagesEnum } from './enums.js';
import { invitation, member, teamMember } from './organizations.js';

export const userRoles = ['admin', 'user'] as const;
export type UserRole = (typeof userRoles)[number];

export const loginMethods = [
  'password',
  'trustedDevice',
  'twoFactor',
  'emailOtp',
  'passkey',
  'social',
  'emailVerification',
] as const;
export type LoginMethod = (typeof loginMethods)[number];

export const leaderboardDisplayEnum = pgEnum('leaderboard_display', [
  'anonymous',
  'name',
  'nickname',
]);
export type LeaderboardDisplay =
  (typeof leaderboardDisplayEnum.enumValues)[number];

export const moderationStatusEnum = pgEnum('moderation_status', [
  'pending',
  'passed',
  'rejected',
]);
export type ModerationStatus = (typeof moderationStatusEnum.enumValues)[number];

export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').default(false).notNull(),
    image: text('image'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    role: text('role', { enum: userRoles }),
    banned: boolean('banned').default(false),
    banReason: text('ban_reason'),
    banExpires: timestamp('ban_expires'),
    // additional fields
    bio: text('bio'),
    birthDate: timestamp('birth_date'),
    vouchersViewedAt: timestamp('vouchers_viewed_at'),
    emailSubscribed: boolean('email_subscribed').default(false).notNull(),
    firstName: text('first_name').notNull(),
    // gender: gendersEnum().default(DEFAULT_GENDER).notNull(),
    lang: languagesEnum().default(DEFAULT_LANGUAGE).notNull(),
    lastName: text('last_name'),
    leaderboardConsentAt: timestamp('leaderboard_consent_at'),
    leaderboardDisplay: leaderboardDisplayEnum('leaderboard_display')
      .default('anonymous')
      .notNull(),
    leaderboardNickname: text('leaderboard_nickname'),
    leaderboardNicknameMemberAvatar: boolean(
      'leaderboard_nickname_member_avatar',
    )
      .default(false)
      .notNull(),
    leaderboardNicknameModerationStatus: moderationStatusEnum(
      'leaderboard_nickname_moderation_status',
    )
      .default('pending')
      .notNull(),
    nameModerationStatus: moderationStatusEnum('name_moderation_status')
      .default('pending')
      .notNull(),
    nameRejectionNotifiedAt: timestamp('name_rejection_notified_at'),
    phoneNumber: text('phone_number'),
    phoneNumberVerified: boolean('phone_number_verified')
      .default(false)
      .notNull(),
    twoFactorEnabled: boolean('two_factor_enabled').default(false),
  },
  (table) => [
    check(
      'user_name_phone_not_blank',
      sql`btrim(${table.firstName}) <> '' and btrim(${table.lastName}) <> '' and btrim(${table.phoneNumber}) <> ''`,
    ),
    index('user_createdAt_idx').on(table.createdAt),
    uniqueIndex('user_verified_phone_number_unique')
      .on(table.phoneNumber)
      .where(sql`${table.phoneNumberVerified}`),
  ],
).enableRLS();

export type User = typeof user.$inferSelect;

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by'),
    activeOrganizationId: text('active_organization_id'),
    activeTeamId: text('active_team_id'),
    loginMethod: text('login_method', { enum: loginMethods }),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
).enableRLS();

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('account_userId_idx').on(table.userId)],
).enableRLS();

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
).enableRLS();

export const twoFactor = pgTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: timestamp('locked_until'),
  },
  (table) => [
    index('twoFactor_secret_idx').on(table.secret),
    index('twoFactor_userId_idx').on(table.userId),
  ],
).enableRLS();

export const passkey = pgTable(
  'passkey',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    publicKey: text('public_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    credentialID: text('credential_id').notNull(),
    counter: integer('counter').notNull(),
    deviceType: text('device_type').notNull(),
    backedUp: boolean('backed_up').notNull(),
    transports: text('transports'),
    createdAt: timestamp('created_at'),
    aaguid: text('aaguid'),
  },
  (table) => [
    index('passkey_userId_idx').on(table.userId),
    index('passkey_credentialID_idx').on(table.credentialID),
  ],
).enableRLS();

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  teamMembers: many(teamMember),
  members: many(member),
  invitations: many(invitation),
  twoFactors: many(twoFactor),
  passkeys: many(passkey),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const twoFactorRelations = relations(twoFactor, ({ one }) => ({
  user: one(user, {
    fields: [twoFactor.userId],
    references: [user.id],
  }),
}));
export const passkeyRelations = relations(passkey, ({ one }) => ({
  user: one(user, {
    fields: [passkey.userId],
    references: [user.id],
  }),
}));
