import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const memberRoleEnum = pgEnum('member_role', [
  'admin',
  'member',
  'owner',
]);
export type MemberRole = (typeof memberRoleEnum.enumValues)[number];

export const organizationOperatingTypeEnum = pgEnum('operating_type', [
  'direct',
  'franchise',
  'unclassified',
]);
export type OrganizationOperatingType =
  (typeof organizationOperatingTypeEnum.enumValues)[number];

import { timestamps } from './columns.helpers.js';
import { user } from './users.js';

export const organization = pgTable(
  'organization',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    logo: text('logo'),
    createdAt: timestamp('created_at').notNull(),
    metadata: text('metadata'),
    // additional fields
    // https://schema.org/PostalAddress
    addressCountry: text('address_country').notNull(),
    addressLocality: text('address_locality').notNull(),
    addressRegion: text('address_region').notNull(),
    extendedAddress: text('extended_address'),
    postalCode: text('postal_code'),
    streetAddress: text('street_address').notNull(),

    // https://schema.org/LocalBusiness
    hasMap: text('has_map'),
    openingHours: text('opening_hours'),
    telephone: text('telephone'),

    currency: text('currency').notNull().default('TWD'),

    pickupLeadMinutes: integer('pickup_lead_minutes').notNull().default(15),
    pickupMaxAdvanceDays: integer('pickup_max_advance_days')
      .notNull()
      .default(7),
    pickupCutoffMinutes: integer('pickup_cutoff_minutes').notNull().default(15),
    dineInTableCount: integer('dine_in_table_count'),
    closedAt: timestamp('closed_at'),
    allowLocalMenuItems: boolean('allow_local_menu_items')
      .notNull()
      .default(false),
    allowLocalPricing: boolean('allow_local_pricing').notNull().default(false),
    googleReviewUrl: text('google_review_url'),
  },
  (table) => [
    check(
      'organization_name_slug_not_blank',
      sql`btrim(${table.name}) <> '' and btrim(${table.slug}) <> ''`,
    ),
    check(
      'organization_address_not_blank',
      sql`btrim(${table.addressCountry}) <> '' and btrim(${table.addressLocality}) <> '' and btrim(${table.addressRegion}) <> '' and btrim(${table.streetAddress}) <> ''`,
    ),
  ],
);

export type Organization = typeof organization.$inferSelect;

export const organizationSlugHistory = pgTable(
  'organization_slug_history',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('organization_slug_history_slug_uidx').on(table.slug),
    index('organization_slug_history_organization_id_idx').on(
      table.organizationId,
    ),
  ],
);

// 不放進 organization：那張表整列會被公開查詢回傳。secret 為 NULL 表示沿用 BETTER_AUTH_SECRET 推導的舊金鑰
export const organizationQrSecret = pgTable('organization_qr_secret', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  secret: text('secret'),
  previousSecret: text('previous_secret'),
  rotatedAt: timestamp('rotated_at').notNull().defaultNow(),
});

// 不放進 organization：那張表整列會被公開查詢回傳。沒有資料列的門市視為 unclassified
export const organizationOperatingType = pgTable(
  'organization_operating_type',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    operatingType: organizationOperatingTypeEnum('operating_type').notNull(),
    ...timestamps,
  },
);

// 不放進 organization：那張表整列會被公開查詢回傳
export const organizationWifi = pgTable('organization_wifi', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  ssid: text('ssid').notNull(),
  password: text('password').notNull(),
  ...timestamps,
});

// 同一門市的區間不可重疊：EXCLUDE 約束手寫在 migration，drizzle schema 表達不出來
export const organizationSpecialHours = pgTable(
  'organization_special_hours',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    validFrom: date('valid_from').notNull(),
    validThrough: date('valid_through').notNull(),
    openingHours: text('opening_hours'),
    note: text('note'),
    ...timestamps,
  },
  (table) => [
    check(
      'organization_special_hours_valid_range',
      sql`${table.validFrom} <= ${table.validThrough}`,
    ),
  ],
);

export type OrganizationSpecialHours =
  typeof organizationSpecialHours.$inferSelect;

export const team = pgTable(
  'team',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    memberCount: integer('member_count').notNull().default(0),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').$onUpdate(() => new Date()),
  },
  (table) => [
    index('team_organizationId_idx').on(table.organizationId),
    check('team_name_not_blank', sql`btrim(${table.name}) <> ''`),
  ],
);

export type Team = typeof team.$inferSelect;

export const teamMember = pgTable(
  'team_member',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => team.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    membershipKey: text('membership_key'),
    createdAt: timestamp('created_at'),
  },
  (table) => [
    index('teamMember_teamId_idx').on(table.teamId),
    index('teamMember_userId_idx').on(table.userId),
    uniqueIndex('teamMember_teamId_userId_unique').on(
      table.teamId,
      table.userId,
    ),
    uniqueIndex('teamMember_membershipKey_uidx').on(table.membershipKey),
  ],
);

export type TeamMember = typeof teamMember.$inferSelect;

export const member = pgTable(
  'member',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: memberRoleEnum('role').default('member').notNull(),
    showcase: boolean('showcase').default(false).notNull(),
    joinedAsPlatformAdmin: boolean('joined_as_platform_admin')
      .default(false)
      .notNull(),
    createdAt: timestamp('created_at').notNull(),
  },
  (table) => [
    index('member_organizationId_idx').on(table.organizationId),
    index('member_userId_idx').on(table.userId),
    uniqueIndex('member_organizationId_userId_unique').on(
      table.organizationId,
      table.userId,
    ),
  ],
);

export type Member = typeof member.$inferSelect;

export const invitation = pgTable(
  'invitation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role'),
    teamId: text('team_id'),
    status: text('status').default('pending').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    inviterId: text('inviter_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('invitation_organizationId_idx').on(table.organizationId),
    index('invitation_email_idx').on(table.email),
    uniqueIndex('invitation_pending_email_unique')
      .on(table.organizationId, sql`lower(${table.email})`)
      .where(sql`${table.status} = 'pending'`),
  ],
);

export type Invitation = typeof invitation.$inferSelect;

export const organizationRelations = relations(organization, ({ many }) => ({
  teams: many(team),
  members: many(member),
  invitations: many(invitation),
}));

export const teamRelations = relations(team, ({ one, many }) => ({
  organization: one(organization, {
    fields: [team.organizationId],
    references: [organization.id],
  }),
  teamMembers: many(teamMember),
}));

export const teamMemberRelations = relations(teamMember, ({ one }) => ({
  team: one(team, {
    fields: [teamMember.teamId],
    references: [team.id],
  }),
  user: one(user, {
    fields: [teamMember.userId],
    references: [user.id],
  }),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));
