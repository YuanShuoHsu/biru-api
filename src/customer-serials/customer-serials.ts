import { randomUUID } from 'crypto';

import { and, asc, eq, isNull, max, sql } from 'drizzle-orm';

import { notBanned } from '../common/utils/users.js';
import { customerSerial } from '../db/schema/customer-serials.js';
import { order, type Order } from '../db/schema/orders.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { isNotFullyRefunded } from '../orders/counted-orders.js';

type Tx = Pick<DrizzleDB, 'execute' | 'insert' | 'select' | 'update'>;

// 線上買預購券不算來店，到店兌換那筆才算；員工折扣的訂單和排行榜一樣不算
const isServedVisit = and(
  eq(order.orderStatus, 'OrderDelivered'),
  isNotFullyRefunded,
  isNull(order.prepaidPlanId),
  isNull(order.staffEmployeeId),
);

export const inSerialScope = (organizationId: string | null) =>
  organizationId === null
    ? isNull(customerSerial.organizationId)
    : eq(customerSerial.organizationId, organizationId);

const issueSerial = async (
  tx: Tx,
  organizationId: string | null,
  userId: string,
): Promise<void> => {
  const [member] = await tx
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), notBanned(new Date())));
  if (!member) return;

  const issuedAt = new Date();
  const [vacant] = await tx
    .select({ id: customerSerial.id })
    .from(customerSerial)
    .where(and(inSerialScope(organizationId), isNull(customerSerial.userId)))
    .orderBy(asc(customerSerial.serial))
    .limit(1);
  if (vacant) {
    await tx
      .update(customerSerial)
      .set({ issuedAt, userId })
      .where(eq(customerSerial.id, vacant.id));
    return;
  }

  const [{ last }] = await tx
    .select({ last: max(customerSerial.serial) })
    .from(customerSerial)
    .where(inSerialScope(organizationId));
  await tx.insert(customerSerial).values({
    id: randomUUID(),
    issuedAt,
    organizationId,
    serial: (last ?? 0) + 1,
    userId,
  });
};

const syncSerial = async (
  tx: Tx,
  organizationId: string | null,
  userId: string,
): Promise<void> => {
  const [visit] = await tx
    .select({ id: order.id })
    .from(order)
    .where(
      and(
        eq(order.userId, userId),
        organizationId === null
          ? undefined
          : eq(order.sellerId, organizationId),
        isServedVisit,
      ),
    )
    .limit(1);
  const [held] = await tx
    .select({ id: customerSerial.id })
    .from(customerSerial)
    .where(
      and(inSerialScope(organizationId), eq(customerSerial.userId, userId)),
    );

  if (visit && !held) await issueSerial(tx, organizationId, userId);
  if (!visit && held)
    await tx
      .update(customerSerial)
      .set({ userId: null })
      .where(eq(customerSerial.id, held.id));
};

// 所有門市共用一把鎖，並在 transaction 最後才呼叫：拿到鎖之後不再等訂單或庫存的鎖，才不會互相卡死
export const syncCustomerSerials = async (
  tx: Tx,
  orders: Pick<Order, 'sellerId' | 'userId'>[],
): Promise<void> => {
  const visits = orders.flatMap(({ sellerId, userId }) =>
    userId ? [{ sellerId, userId }] : [],
  );
  if (!visits.length) return;

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('customer_serial', 0))`,
  );
  for (const { sellerId, userId } of visits)
    for (const organizationId of [null, sellerId])
      await syncSerial(tx, organizationId, userId);
};
