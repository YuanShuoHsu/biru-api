import { relations, sql } from 'drizzle-orm';
import {
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { timestamps } from './columns.helpers.js';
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
