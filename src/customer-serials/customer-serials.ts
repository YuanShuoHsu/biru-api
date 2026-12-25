import { randomUUID } from 'crypto';

import {
  and,
  asc,
  count,
  eq,
  isNull,
  max,
  notExists,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { notBanned } from '../common/utils/users.js';
import {
  milestoneNoticeRemaining,
  recordMilestoneReward,
} from '../customer-rewards/customer-reward-grants.js';
import {
  customerMilestone,
  customerSerial,
} from '../db/schema/customer-serials.js';
import { order, type Order } from '../db/schema/orders.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { CustomerMilestoneNotice } from '../events/customer-milestone.event.js';
import {
  isEffectiveOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';

type Tx = Pick<DrizzleDB, 'execute' | 'insert' | 'select' | 'update'>;
type Visit = Pick<Order, 'id' | 'sellerId' | 'userId'>;

const inScope = (column: PgColumn, organizationId: string | null): SQL =>
  organizationId === null ? isNull(column) : eq(column, organizationId);

export const inSerialScope = (organizationId: string | null) =>
  inScope(customerSerial.organizationId, organizationId);

export const inMilestoneScope = (organizationId: string | null) =>
  inScope(customerMilestone.organizationId, organizationId);

const isMilestone = (serial: number) => /^10*$/.test(String(serial));

const nextMilestone = (serial: number) => 10 ** String(serial).length;

const issueSerial = async (
  tx: Tx,
  organizationId: string | null,
  { id: orderId, sellerId, userId }: Visit & { userId: string },
): Promise<CustomerMilestoneNotice[]> => {
  const [member] = await tx
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), notBanned(new Date())));
  if (!member) return [];

  const issuedAt = new Date();
  const [vacant] = await tx
    .select({ id: customerSerial.id, serial: customerSerial.serial })
    .from(customerSerial)
    .where(
      and(
        inSerialScope(organizationId),
        isNull(customerSerial.userId),
        // 得主刪除帳號後，里程碑號碼不再給別人
        notExists(
          tx
            .select({ id: customerMilestone.id })
            .from(customerMilestone)
            .where(
              and(
                inMilestoneScope(organizationId),
                eq(customerMilestone.serial, customerSerial.serial),
                isNull(customerMilestone.revokedAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(customerSerial.serial))
    .limit(1);
  let serial: number;
  if (vacant) {
    serial = vacant.serial;
    await tx
      .update(customerSerial)
      .set({ issuedAt, userId })
      .where(eq(customerSerial.id, vacant.id));
  } else {
    const [{ last }] = await tx
      .select({ last: max(customerSerial.serial) })
      .from(customerSerial)
      .where(inSerialScope(organizationId));
    serial = (last ?? 0) + 1;
    await tx.insert(customerSerial).values({
      id: randomUUID(),
      issuedAt,
      organizationId,
      serial,
      userId,
    });
  }

  if (isMilestone(serial)) {
    const milestoneId = randomUUID();
    await tx.insert(customerMilestone).values({
      id: milestoneId,
      orderId,
      organizationId,
      reachedAt: issuedAt,
      serial,
      userId,
    });
    await recordMilestoneReward(tx, {
      milestoneId,
      organizationId,
      serial,
      userId,
    });
    return [{ kind: 'reached', orderId, organizationId, sellerId, serial }];
  }

  if (vacant) return [];

  const next = nextMilestone(serial);
  return next - serial === (await milestoneNoticeRemaining(tx, organizationId))
    ? [
        {
          kind: 'approaching',
          organizationId,
          remaining: next - serial,
          serial: next,
        },
      ]
    : [];
};

const syncSerial = async (
  tx: Tx,
  organizationId: string | null,
  visit: Visit & { userId: string },
): Promise<CustomerMilestoneNotice[]> => {
  const { userId } = visit;
  const [{ served, visits }] = await tx
    .select({
      served: sql<boolean>`COALESCE(BOOL_OR(${eq(order.orderStatus, 'OrderDelivered')}), false)`,
      visits: count(),
    })
    .from(order)
    .where(
      and(
        eq(order.userId, userId),
        organizationId === null
          ? undefined
          : eq(order.sellerId, organizationId),
        isEffectiveOrder,
        isNotFullyRefunded,
        // 線上買預購券不算來店，到店兌換那筆才算；員工折扣的訂單和排行榜一樣不算
        isNull(order.prepaidPlanId),
        isNull(order.staffEmployeeId),
      ),
    );
  const [held] = await tx
    .select({ id: customerSerial.id, serial: customerSerial.serial })
    .from(customerSerial)
    .where(
      and(inSerialScope(organizationId), eq(customerSerial.userId, userId)),
    );

  if (!held) return served ? issueSerial(tx, organizationId, visit) : [];
  // 里程碑可能已當場頒獎，只是退回可取餐時不收回
  if (isMilestone(held.serial) ? visits : served) return [];

  await tx
    .update(customerSerial)
    .set({ userId: null })
    .where(eq(customerSerial.id, held.id));
  const revoked = await tx
    .update(customerMilestone)
    .set({ revokedAt: new Date() })
    .where(
      and(
        inMilestoneScope(organizationId),
        eq(customerMilestone.serial, held.serial),
        isNull(customerMilestone.revokedAt),
      ),
    )
    .returning({ serial: customerMilestone.serial });
  return revoked.map(({ serial }) => ({
    kind: 'revoked',
    organizationId,
    serial,
  }));
};

// 所有門市共用一把鎖，並在 transaction 最後才呼叫：拿到鎖之後不再等訂單或庫存的鎖，才不會互相卡死
export const syncCustomerSerials = async (
  tx: Tx,
  orders: Visit[],
): Promise<CustomerMilestoneNotice[]> => {
  const visits = orders.flatMap(({ id, sellerId, userId }) =>
    userId ? [{ id, sellerId, userId }] : [],
  );
  if (!visits.length) return [];

  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('customer_serial', 0))`,
  );
  const notices: CustomerMilestoneNotice[] = [];
  for (const visit of visits)
    for (const organizationId of [null, visit.sellerId])
      notices.push(...(await syncSerial(tx, organizationId, visit)));

  return notices;
};
