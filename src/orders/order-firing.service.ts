import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Interval } from '@nestjs/schedule';

import { and, eq, inArray, isNull, lte, notExists, or } from 'drizzle-orm';

import type { Order } from '../db/schema/orders.js';
import { order } from '../db/schema/orders.js';
import type { RefundStatus } from '../db/schema/refunds.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  ORDER_FIRED_EVENT,
  type OrderFiredEvent,
} from '../events/order-fired.event.js';
import {
  ORDER_UPDATED_EVENT,
  type OrderUpdatedEvent,
} from '../events/order-updated.event.js';

import { awaitingFire, fireAtOf, firingSet } from './order-firing.js';
import { PrepEstimateService } from './prep-estimate.service.js';

const FIRE_DUE_MS = 30_000;

const IN_FLIGHT_REFUND_STATUSES = [
  'pending',
  'refunded',
  'settling',
] satisfies RefundStatus[];

@Injectable()
export class OrderFiringService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
    private readonly prepEstimateService: PrepEstimateService,
  ) {}

  async schedule<T extends Pick<Order, 'id' | 'pickupTime' | 'sellerId'>>(
    tx: Pick<DrizzleDB, 'query' | 'select' | 'update'>,
    paid: T[],
    now = new Date(),
  ): Promise<T[]> {
    const scheduled: T[] = [];
    for (const found of paid) {
      const prepMinutes = found.pickupTime
        ? await this.prepEstimateService.orderPrepMinutesWith(
            tx,
            found.sellerId,
            found.id,
          )
        : 0;
      const [firing] = await tx
        .update(order)
        .set(firingSet(fireAtOf(found.pickupTime, prepMinutes, now), now))
        .where(eq(order.id, found.id))
        .returning({ fireAt: order.fireAt, firedAt: order.firedAt });
      scheduled.push({ ...found, ...firing });
    }

    return scheduled;
  }

  // 多個環境共用資料庫同時跑也只會開火一次，所以不受 CRON_ENABLED 限制
  @Interval(FIRE_DUE_MS)
  async fireDueOrders(): Promise<void> {
    await this.fireDue();
  }

  async fireDue(organizationId?: string, now = new Date()): Promise<void> {
    const fired = await this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: order.id })
        .from(order)
        .where(
          and(
            awaitingFire(),
            or(isNull(order.fireAt), lte(order.fireAt, now)),
            organizationId ? eq(order.sellerId, organizationId) : undefined,
            notExists(
              tx
                .select({ id: refund.id })
                .from(refund)
                .where(
                  and(
                    eq(refund.orderId, order.id),
                    inArray(refund.status, IN_FLIGHT_REFUND_STATUSES),
                  ),
                ),
            ),
          ),
        )
        .for('update', { skipLocked: true });
      if (!due.length) return [];

      return tx
        .update(order)
        .set({ firedAt: now })
        .where(
          and(
            inArray(
              order.id,
              due.map(({ id }) => id),
            ),
            isNull(order.firedAt),
          ),
        )
        .returning({ orderId: order.id, organizationId: order.sellerId });
    });

    for (const event of fired) {
      this.eventEmitter.emit(
        ORDER_UPDATED_EVENT,
        event satisfies OrderUpdatedEvent,
      );
      this.eventEmitter.emit(
        ORDER_FIRED_EVENT,
        event satisfies OrderFiredEvent,
      );
    }
  }
}
