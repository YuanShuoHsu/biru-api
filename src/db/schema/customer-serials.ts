import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
import { order } from './orders.js';
import { organization } from './organizations.js';
import { user } from './users.js';

export const customerSerial = pgTable(
  'customer_serial',
  {
    id: text('id').primaryKey(),
    // null＝全品牌
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    serial: integer('serial').notNull(),
    // null＝號碼空出來，給下一位新顧客
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    issuedAt: timestamp('issued_at').notNull(),
    ...timestamps,
  },
  (table) => [
    check('customer_serial_serial_positive', sql`${table.serial} > 0`),
    uniqueIndex('customerSerial_organizationId_serial_idx').on(
      sql`COALESCE(${table.organizationId}, '')`,
      table.serial,
    ),
    uniqueIndex('customerSerial_userId_organizationId_idx').on(
      table.userId,
      sql`COALESCE(${table.organizationId}, '')`,
    ),
  ],
).enableRLS();

export const customerSerialRelations = relations(customerSerial, ({ one }) => ({
  organization: one(organization, {
    fields: [customerSerial.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [customerSerial.userId],
    references: [user.id],
  }),
}));

export const customerMilestone = pgTable(
  'customer_milestone',
  {
    id: text('id').primaryKey(),
    // null＝全品牌
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    serial: integer('serial').notNull(),
    userId: text('user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    orderId: text('order_id')
      .notNull()
      .references(() => order.id, { onDelete: 'restrict' }),
    reachedAt: timestamp('reached_at').notNull(),
    // 有值＝得獎的消費全額退款，號碼已讓給下一位
    revokedAt: timestamp('revoked_at'),
    ...timestamps,
  },
  (table) => [
    check(
      'customer_milestone_serial_power_of_ten',
      sql`${table.serial}::text ~ '^10*$'`,
    ),
    uniqueIndex('customerMilestone_organizationId_serial_idx')
      .on(sql`COALESCE(${table.organizationId}, '')`, table.serial)
      .where(sql`${table.revokedAt} is null`),
    index('customerMilestone_orderId_idx').on(table.orderId),
    index('customerMilestone_userId_idx').on(table.userId),
  ],
).enableRLS();

export type CustomerMilestone = typeof customerMilestone.$inferSelect;

export const customerMilestoneRelations = relations(
  customerMilestone,
  ({ one }) => ({
    order: one(order, {
      fields: [customerMilestone.orderId],
      references: [order.id],
    }),
    organization: one(organization, {
      fields: [customerMilestone.organizationId],
      references: [organization.id],
    }),
    user: one(user, {
      fields: [customerMilestone.userId],
      references: [user.id],
    }),
  }),
);
