import {
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

import { attendanceEmployee } from './attendance.js';
import { order } from './orders.js';
import { user } from './users.js';

// 員工用免費額度點餐時對就食名單的電子簽章，每張訂單一列
export const staffMealSignature = pgTable(
  'staff_meal_signature',
  {
    orderId: text('order_id')
      .primaryKey()
      .references(() => order.id, { onDelete: 'restrict' }),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'restrict' }),
    ipAddress: text('ip_address'),
    contentHash: text('content_hash').notNull(),
    signedAt: timestamp('signed_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('staffMealSignature_employeeId_signedAt_idx').on(
      table.employeeId,
      table.signedAt,
    ),
  ],
).enableRLS();

export const staffMealLimitReminder = pgTable(
  'staff_meal_limit_reminder',
  {
    id: text('id').primaryKey(),
    employeeId: text('employee_id')
      .notNull()
      .references(() => attendanceEmployee.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    month: text('month').notNull(),
    sentAt: timestamp('sent_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('staffMealLimitReminder_recipient_uidx').on(
      table.employeeId,
      table.month,
      table.userId,
    ),
    index('staffMealLimitReminder_userId_idx').on(table.userId),
  ],
).enableRLS();
