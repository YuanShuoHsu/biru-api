import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { organization } from './organizations.js';
import { user } from './users.js';

export const HANDOVER_NOTE_RETENTION_MONTHS = 6;

export const announcement = pgTable(
  'announcement',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    content: text('content').notNull(),
    teamIds: text('team_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    requiresRead: boolean('requires_read').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    createdByEmail: text('created_by_email').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('announcement_organization_starts_idx').on(
      t.organizationId,
      t.startsOn,
    ),
    index('announcement_created_by_idx').on(t.createdBy),
    check(
      'announcement_period',
      sql`${t.endsOn} IS NULL OR ${t.startsOn} <= ${t.endsOn}`,
    ),
    check(
      'announcement_ends',
      sql`${t.requiresRead} OR ${t.endsOn} IS NOT NULL`,
    ),
    check(
      'announcement_brand_teams',
      sql`${t.organizationId} IS NOT NULL OR cardinality(${t.teamIds}) = 0`,
    ),
  ],
).enableRLS();

export const handoverNote = pgTable(
  'handover_note',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    createdByEmail: text('created_by_email').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedBy: text('resolved_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    resolvedByName: text('resolved_by_name'),
    resolvedByEmail: text('resolved_by_email'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [
    index('handover_note_organization_created_idx').on(
      t.organizationId,
      t.createdAt,
    ),
    index('handover_note_created_by_idx').on(t.createdBy),
    index('handover_note_resolved_by_idx').on(t.resolvedBy),
  ],
).enableRLS();

export interface HandbookSection {
  id: string;
  title: string;
  content: string;
}

export const handbookDraft = pgTable(
  'handbook_draft',
  {
    id: text('id').primaryKey().default('brand'),
    sections: jsonb('sections').$type<HandbookSection[]>().notNull(),
    updatedBy: text('updated_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    updatedByName: text('updated_by_name').notNull(),
    updatedByEmail: text('updated_by_email').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('handbook_draft_updated_by_idx').on(t.updatedBy),
    check('handbook_draft_single_row', sql`${t.id} = 'brand'`),
  ],
).enableRLS();

export const handbookVersion = pgTable(
  'handbook_version',
  {
    id: text('id').primaryKey(),
    version: integer('version').notNull(),
    sections: jsonb('sections').$type<HandbookSection[]>().notNull(),
    requiresRead: boolean('requires_read').notNull(),
    publishedBy: text('published_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    publishedByName: text('published_by_name').notNull(),
    publishedByEmail: text('published_by_email').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('handbook_version_version_uidx').on(t.version),
    index('handbook_version_published_by_idx').on(t.publishedBy),
  ],
).enableRLS();

export const staffReadReceipt = pgTable(
  'staff_read_receipt',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    userName: text('user_name').notNull(),
    userEmail: text('user_email').notNull(),
    announcementId: text('announcement_id').references(() => announcement.id, {
      onDelete: 'cascade',
    }),
    announcementVersion: integer('announcement_version'),
    handbookVersionId: text('handbook_version_id').references(
      () => handbookVersion.id,
      { onDelete: 'cascade' },
    ),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('staff_read_receipt_announcement_uidx').on(
      t.announcementId,
      t.announcementVersion,
      t.userId,
    ),
    uniqueIndex('staff_read_receipt_handbook_uidx').on(
      t.handbookVersionId,
      t.userId,
    ),
    index('staff_read_receipt_user_idx').on(t.userId),
    check(
      'staff_read_receipt_subject',
      sql`num_nonnulls(${t.announcementId}, ${t.handbookVersionId}) = 1 AND (${t.announcementId} IS NULL) = (${t.announcementVersion} IS NULL)`,
    ),
  ],
).enableRLS();
