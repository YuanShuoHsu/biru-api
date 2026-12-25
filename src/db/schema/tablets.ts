import {
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { organization } from './organizations.js';
import { user } from './users.js';

export const tabletPurposeEnum = pgEnum('tablet_purpose', [
  'order',
  'waitlist',
]);
export type TabletPurpose = (typeof tabletPurposeEnum.enumValues)[number];

export const tabletDevice = pgTable(
  'tablet_device',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    purpose: tabletPurposeEnum('purpose').notNull(),
    name: text('name').notNull(),
    credentialHash: text('credential_hash'),
    lastSeenAt: timestamp('last_seen_at'),
    revokedAt: timestamp('revoked_at'),
    createdBy: text('created_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('tabletDevice_credentialHash_idx').on(table.credentialHash),
    index('tabletDevice_organizationId_idx').on(table.organizationId),
    index('tabletDevice_createdBy_idx').on(table.createdBy),
  ],
).enableRLS();

export type TabletDevice = typeof tabletDevice.$inferSelect;

export const tabletPairing = pgTable(
  'tablet_pairing',
  {
    id: text('id').primaryKey(),
    codeHash: text('code_hash').notNull(),
    pollSecretHash: text('poll_secret_hash').notNull(),
    tabletDeviceId: text('tablet_device_id').references(() => tabletDevice.id, {
      onDelete: 'cascade',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('tabletPairing_codeHash_idx').on(table.codeHash),
    index('tabletPairing_tabletDeviceId_idx').on(table.tabletDeviceId),
  ],
).enableRLS();

export type TabletPairing = typeof tabletPairing.$inferSelect;
