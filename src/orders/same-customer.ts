import { eq, or, sql, type SQL } from 'drizzle-orm';

import { order, type Order } from '../db/schema/orders.js';

export const isSameCustomer = ({
  customer: { email, telephone },
  userId,
}: Pick<Order, 'customer' | 'userId'>): SQL =>
  or(
    userId ? eq(order.userId, userId) : undefined,
    telephone
      ? eq(sql`${order.customer} ->> 'telephone'`, telephone)
      : undefined,
    email
      ? eq(sql`lower(${order.customer} ->> 'email')`, email.toLowerCase())
      : undefined,
    sql`false`,
  )!;
