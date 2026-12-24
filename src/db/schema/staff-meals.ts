import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { attendanceEmployee } from './attendance.js';
import { order } from './orders.js';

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
