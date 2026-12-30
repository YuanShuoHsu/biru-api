import { and, eq, gt, inArray, notInArray, or } from 'drizzle-orm';

import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { order } from '../db/schema/orders.js';
import { reservation, reservationTable } from '../db/schema/reservations.js';
import {
  sharedCart,
  sharedCartParticipant,
} from '../db/schema/shared-carts.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  GROUP_DINING_MINUTES,
  TABLE_IN_USE_NOTICE_MINUTES,
} from './reservation-rules.js';

const MINUTE_MS = 60_000;

type UpcomingReservation = {
  organizationId: string;
  startAt: Date;
  status: string;
  tableNumbers: number[];
  userId: string;
};

const keyOf = (organizationId: string, tableNumber: number | null) =>
  `${organizationId}:${tableNumber}`;

/** 快開始的訂位，桌上是否有其他客人近 2 小時內點餐；上一組訂位還在自己的時間內，或離席前的點餐都不算 */
export const findTablesInUse = async (
  db: DrizzleDB,
  organizationIds: string[],
  now: Date,
): Promise<(upcoming: UpcomingReservation) => boolean> => {
  if (!organizationIds.length) return () => false;

  const since = new Date(now.getTime() - GROUP_DINING_MINUTES * MINUTE_MS);
  const [orders, carts, seated] = await Promise.all([
    db
      .select({
        activeAt: order.createdAt,
        orderId: order.id,
        organizationId: order.sellerId,
        tableNumber: order.tableNumber,
        userId: order.userId,
      })
      .from(order)
      .where(
        and(
          inArray(order.sellerId, organizationIds),
          eq(order.mode, 'dineIn'),
          gt(order.createdAt, utcTimestampParam(since)),
          notInArray(order.orderStatus, ['OrderCancelled', 'OrderReturned']),
        ),
      ),
    db
      .select({
        activeAt: sharedCart.lastActivityAt,
        cartId: sharedCart.id,
        organizationId: sharedCart.organizationId,
        tableNumber: sharedCart.tableNumber,
        userId: sharedCartParticipant.userId,
      })
      .from(sharedCart)
      .innerJoin(
        sharedCartParticipant,
        and(
          eq(sharedCartParticipant.sharedCartId, sharedCart.id),
          eq(sharedCartParticipant.status, 'active'),
        ),
      )
      .where(
        and(
          inArray(sharedCart.organizationId, organizationIds),
          eq(sharedCart.mode, 'dineIn'),
          gt(sharedCart.lastActivityAt, since),
        ),
      ),
    db
      .select({
        departedAt: reservation.endedAt,
        organizationId: reservationTable.organizationId,
        tableNumber: reservationTable.tableNumber,
      })
      .from(reservationTable)
      .innerJoin(
        reservation,
        eq(reservation.id, reservationTable.reservationId),
      )
      .where(
        and(
          inArray(reservationTable.organizationId, organizationIds),
          eq(reservationTable.status, 'seated'),
          or(gt(reservationTable.endAt, now), gt(reservation.endedAt, since)),
        ),
      ),
  ]);

  const reserved = new Set<string>();
  const departures = new Map<string, Date>();
  for (const { departedAt, organizationId, tableNumber } of seated) {
    const key = keyOf(organizationId, tableNumber);
    const latest = departures.get(key);

    if (!departedAt) reserved.add(key);
    else if (!latest || departedAt > latest) departures.set(key, departedAt);
  }

  const parties = new Map<string, Map<string, Set<string | null>>>();
  const addGuest = (
    {
      activeAt,
      organizationId,
      tableNumber,
      userId,
    }: {
      activeAt: Date;
      organizationId: string;
      tableNumber: number | null;
      userId: string | null;
    },
    partyId: string,
  ) => {
    const key = keyOf(organizationId, tableNumber);
    const departedAt = departures.get(key);
    if (departedAt && activeAt <= departedAt) return;

    const byParty = parties.get(key) ?? new Map<string, Set<string | null>>();
    byParty.set(partyId, (byParty.get(partyId) ?? new Set()).add(userId));
    parties.set(key, byParty);
  };
  for (const found of orders) addGuest(found, `order:${found.orderId}`);
  for (const found of carts) addGuest(found, `cart:${found.cartId}`);

  return ({ organizationId, startAt, status, tableNumbers, userId }) =>
    status === 'booked' &&
    startAt.getTime() - now.getTime() <=
      TABLE_IN_USE_NOTICE_MINUTES * MINUTE_MS &&
    tableNumbers.some((tableNumber) => {
      const key = keyOf(organizationId, tableNumber);

      return (
        !reserved.has(key) &&
        [...(parties.get(key)?.values() ?? [])].some(
          (userIds) => !userIds.has(userId),
        )
      );
    });
};
