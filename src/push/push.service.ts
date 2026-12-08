import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import type { UserSession } from '@thallesp/nestjs-better-auth';
import { and, eq, inArray, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import { I18nContext } from 'nestjs-i18n';

import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { toLanguage } from '../common/utils/language.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { ORDER_ENDED_STATUSES, order } from '../db/schema/orders.js';
import { pushSubscription, pushSubscriptionTarget } from '../db/schema/push.js';
import {
  WAITLIST_ENDED_STATUSES,
  waitlistTicket,
} from '../db/schema/waitlist.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { OrdersService } from '../orders/orders.service.js';
import { isProblemAwaitingRecheck } from '../orders/problem-recheck.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

import type {
  CreatePushSubscriptionDto,
  DeletePushSubscriptionDto,
} from './dto/push-subscription.dto.js';

const ENDED_REOPEN_GRACE_MS = 24 * 60 * 60 * 1000;

type PushViewer = Pick<UserSession['user'], 'id' | 'role'>;

@Injectable()
export class PushService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ordersService: OrdersService,
    private readonly waitlistService: WaitlistService,
  ) {}

  async subscribe(
    {
      endpoint,
      keys: { p256dh, auth },
      app,
      lang,
      orderId,
      accessToken,
      organizationSlug,
      waitlistTicketId,
    }: CreatePushSubscriptionDto,
    viewer: PushViewer | null,
  ): Promise<void> {
    if (!viewer && (app === 'admin' || (!orderId && !waitlistTicketId)))
      throw accessForbiddenError();

    if (
      orderId &&
      !(await this.ordersService.canReadOrderById(
        orderId,
        viewer,
        accessToken ?? null,
      ))
    )
      throw accessForbiddenError();

    if (organizationSlug && waitlistTicketId)
      await this.waitlistService.findActiveTicket(
        organizationSlug,
        waitlistTicketId,
      );

    const values = {
      endpoint,
      p256dh,
      auth,
      lang: lang ?? toLanguage(I18nContext.current()?.lang),
      app,
      userId: viewer?.id ?? null,
    };

    await this.db.transaction(async (tx) => {
      const [{ id: subscriptionId }] = await tx
        .insert(pushSubscription)
        .values({ id: randomUUID(), ...values })
        .onConflictDoUpdate({
          target: pushSubscription.endpoint,
          set: { ...values, updatedAt: new Date() },
        })
        .returning({ id: pushSubscription.id });

      if (orderId || waitlistTicketId)
        await tx
          .insert(pushSubscriptionTarget)
          .values({
            id: randomUUID(),
            subscriptionId,
            orderId: orderId ?? null,
            waitlistTicketId: waitlistTicketId ?? null,
          })
          .onConflictDoNothing();
    });
  }

  async unsubscribe({ endpoint }: DeletePushSubscriptionDto): Promise<void> {
    await this.db
      .delete(pushSubscription)
      .where(eq(pushSubscription.endpoint, endpoint));
  }

  async purgeEnded(): Promise<number> {
    const now = Date.now();
    const settled = new Date(now - ENDED_REOPEN_GRACE_MS);

    return this.db.transaction(async (tx) => {
      await tx.delete(pushSubscriptionTarget).where(
        or(
          inArray(
            pushSubscriptionTarget.orderId,
            tx
              .select({ id: order.id })
              .from(order)
              .where(
                and(
                  inArray(order.orderStatus, [...ORDER_ENDED_STATUSES]),
                  lt(order.updatedAt, settled),
                  sql`NOT (${isProblemAwaitingRecheck(now)})`,
                ),
              ),
          ),
          inArray(
            pushSubscriptionTarget.waitlistTicketId,
            tx
              .select({ id: waitlistTicket.id })
              .from(waitlistTicket)
              .where(
                and(
                  inArray(waitlistTicket.status, [...WAITLIST_ENDED_STATUSES]),
                  lt(
                    sql`COALESCE(${waitlistTicket.endedAt}, ${waitlistTicket.createdAt})`,
                    utcTimestampParam(settled),
                  ),
                ),
              ),
          ),
        ),
      );

      const deleted = await tx
        .delete(pushSubscription)
        .where(
          and(
            isNull(pushSubscription.userId),
            lt(pushSubscription.updatedAt, settled),
            notExists(
              tx
                .select({ id: pushSubscriptionTarget.id })
                .from(pushSubscriptionTarget)
                .where(
                  eq(
                    pushSubscriptionTarget.subscriptionId,
                    pushSubscription.id,
                  ),
                ),
            ),
          ),
        )
        .returning({ id: pushSubscription.id });

      return deleted.length;
    });
  }
}
