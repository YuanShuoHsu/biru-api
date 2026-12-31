import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, count, desc, eq, gte, sql } from 'drizzle-orm';

import { platformMidnight } from '../common/constants/timezone.js';
import { notBanned } from '../common/utils/users.js';
import { order } from '../db/schema/orders.js';
import { prepaidPurchase } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  badRequestError,
  conflictError,
  type RefundErrorCode,
  serviceUnavailableError,
} from '../ecpay/refund-errors.js';
import { MailsService } from '../mails/mails.service.js';
import { notFoundError } from '../orders/order-errors.js';

import type {
  CreateMyPrepaidRefundDto,
  MyPrepaidRefundDto,
  PrepaidRefundPreviewDto,
} from './dto/prepaid-refund.dto.js';
import { TICKET_CURRENCY } from './prepaid-redemptions.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';
import { IS_SELF_REFUND } from './self-refunds.js';

const SELF_REFUNDS_PER_DAY = 3;
const ALERT_SELF_REFUNDS_PER_DAY = 10;

const startOfToday = () => new Date(platformMidnight(Date.now()));

const CUSTOMER_ERROR_CODES: readonly unknown[] = [
  'autoCaptureInProgress',
  'nothingToRefund',
  'prepaidRefundLimitReached',
  'prepaidRefundManual',
  'prepaidTicketsIssuing',
] satisfies RefundErrorCode[];

const codeOf = (error: HttpException): unknown => {
  const response = error.getResponse();

  return typeof response === 'object' && 'code' in response
    ? response.code
    : undefined;
};

@Injectable()
export class PrepaidSelfRefundService {
  private readonly logger = new Logger(PrepaidSelfRefundService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly prepaidTicketRefundService: PrepaidTicketRefundService,
  ) {}

  async preview(
    orderId: string,
    userId: string,
    setNumbers?: number[],
  ): Promise<PrepaidRefundPreviewDto> {
    await this.assertBuyer(orderId, userId);

    return this.prepaidTicketRefundService.preview(orderId, setNumbers);
  }

  async refund(
    orderId: string,
    userId: string,
    { setNumbers }: CreateMyPrepaidRefundDto,
  ): Promise<MyPrepaidRefundDto> {
    await this.assertBuyer(orderId, userId);

    let reachesAlert = false;

    try {
      const refunds = await this.prepaidTicketRefundService.refund(
        orderId,
        { reasonCode: 'customerSelfCancelled', setNumbers },
        userId,
        async (tx, channels) => {
          if (channels.includes('manual'))
            throw conflictError('prepaidRefundManual');
          await this.assertWithinDailyLimit(tx, userId);
          reachesAlert = await this.isAlertRefund(tx);
        },
      );
      return {
        amount: refunds.reduce((sum, { amount }) => sum + Number(amount), 0),
        isPending: refunds.some(({ status }) => status === 'pending'),
      };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;

      const code = codeOf(error);
      if (code === 'resultUnknown') return { amount: null, isPending: true };
      if (CUSTOMER_ERROR_CODES.includes(code)) throw error;

      this.logger.error(`會員自行退掉購買 ${orderId} 的預購券失敗`, error);

      throw serviceUnavailableError('prepaidRefundFailed');
    } finally {
      if (reachesAlert)
        void this.alertManyRefunds().catch((error: unknown) =>
          this.logger.error('寄送自行退款次數通知失敗', error),
        );
    }
  }

  private async assertBuyer(orderId: string, userId: string): Promise<void> {
    const [found] = await this.db
      .select({ id: order.id })
      .from(order)
      .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
      .where(and(eq(order.id, orderId), eq(order.userId, userId)));
    if (!found) throw notFoundError('orderNotFound');
  }

  private async assertWithinDailyLimit(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
    userId: string,
  ): Promise<void> {
    // 同時退不同筆購買時鎖的訂單不同，要另外排隊才不會一起通過
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`prepaid_self_refund:${userId}`}, 0))`,
    );
    const [{ today }] = await tx
      .select({ today: count() })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
      .where(
        and(
          IS_SELF_REFUND,
          eq(order.userId, userId),
          gte(refund.createdAt, startOfToday()),
        ),
      );
    if (today >= SELF_REFUNDS_PER_DAY)
      throw badRequestError('prepaidRefundLimitReached', {
        max: SELF_REFUNDS_PER_DAY,
      });
  }

  // 在建立退款的 transaction 裡算次數，同時退款才不會跳過通知的那一次
  private async isAlertRefund(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
  ): Promise<boolean> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('prepaid_self_refund', 0))`,
    );
    const [{ today }] = await tx
      .select({ today: count() })
      .from(refund)
      .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, refund.orderId))
      .where(and(IS_SELF_REFUND, gte(refund.createdAt, startOfToday())));

    return today === ALERT_SELF_REFUNDS_PER_DAY - 1;
  }

  private async alertManyRefunds(): Promise<void> {
    const refunds = await this.db
      .select({
        amount: sql<number>`SUM(${refund.amount})`.mapWith(Number),
        email: user.email,
        name: user.name,
        refunds: count(),
      })
      .from(refund)
      .innerJoin(order, eq(order.id, refund.orderId))
      .innerJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
      .innerJoin(user, eq(user.id, order.userId))
      .where(and(IS_SELF_REFUND, gte(refund.createdAt, startOfToday())))
      .groupBy(user.id)
      .orderBy(desc(count()), asc(user.email));
    const total = refunds.reduce((sum, member) => sum + member.refunds, 0);

    const admins = await this.db
      .select({ email: user.email, lang: user.lang })
      .from(user)
      .where(and(eq(user.role, 'admin'), notBanned(new Date())));
    for (const recipient of admins)
      try {
        await this.mails.sendPrepaidSelfRefundAlert({
          currency: TICKET_CURRENCY,
          members: refunds,
          recipient,
          total,
        });
      } catch (error) {
        this.logger.error(error);
      }
  }
}
