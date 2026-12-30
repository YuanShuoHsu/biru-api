import { sql } from 'drizzle-orm';
import {
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { diningTable } from './dining-tables.js';
import { organization } from './organizations.js';
import { user } from './users.js';

export const serviceCallTypeEnum = pgEnum('service_call_type', [
  'assistance',
  'cleaning',
]);
export type ServiceCallType = (typeof serviceCallTypeEnum.enumValues)[number];

export const serviceCallStatusEnum = pgEnum('service_call_status', [
  'pending',
  'accepted',
  'completed',
  'expired',
]);
export type ServiceCallStatus =
  (typeof serviceCallStatusEnum.enumValues)[number];

export const SERVICE_CALL_ACTIVE_STATUSES = [
  'pending',
  'accepted',
] as const satisfies ServiceCallStatus[];
export type ServiceCallActiveStatus =
  (typeof SERVICE_CALL_ACTIVE_STATUSES)[number];

export const serviceCall = pgTable(
  'service_call',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    diningTableId: text('dining_table_id')
      .notNull()
      .references(() => diningTable.id, { onDelete: 'cascade' }),
    type: serviceCallTypeEnum('type').notNull(),
    status: serviceCallStatusEnum('status').notNull().default('pending'),
    remindedAt: timestamp('reminded_at'),
    acceptedAt: timestamp('accepted_at'),
    acceptedBy: text('accepted_by').references(() => user.id, {
      onDelete: 'set null',
    }),
    endedAt: timestamp('ended_at'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('serviceCall_diningTableId_type_active_uidx')
      .on(table.diningTableId, table.type)
      .where(sql`${table.status} in ('pending', 'accepted')`),
    index('serviceCall_diningTableId_endedAt_idx').on(
      table.diningTableId,
      table.endedAt,
    ),
    index('serviceCall_organizationId_status_idx').on(
      table.organizationId,
      table.status,
    ),
    index('serviceCall_acceptedBy_idx').on(table.acceptedBy),
  ],
).enableRLS();

export type ServiceCall = typeof serviceCall.$inferSelect;
