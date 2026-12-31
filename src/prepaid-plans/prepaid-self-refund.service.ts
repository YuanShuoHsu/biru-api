import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';

import { and, count, eq, gte, isNull, sql } from 'drizzle-orm';

import { platformMidnight } from '../common/constants/timezone.js';
import { order } from '../db/schema/orders.js';
import { prepaidPurchase } from '../db/schema/prepaid-plans.js';
import { refund } from '../db/schema/refunds.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  badRequestError,
  conflictError,
  type RefundErrorCode,
  serviceUnavailableError,
} from '../ecpay/refund-errors.js';
import { notFoundError } from '../orders/order-errors.js';

import type {
  CreateMyPrepaidRefundDto,
  MyPrepaidRefundDto,
  PrepaidRefundPreviewDto,
} from './dto/prepaid-refund.dto.js';
import { PrepaidTicketRefundService } from './prepaid-ticket-refund.service.js';

const SELF_REFUNDS_PER_DAY = 3;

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

// 綠界發不出券而退整筆的不是客人反悔，不計入次數
const isSelfRefundOf = (userId: string) =>
  and(
    eq(order.userId, userId),
    eq(refund.reasonCode, 'customerSelfCancelled'),
    isNull(prepaidPurchase.refundId),
  );

@Injectable()
export class PrepaidSelfRefundService {
  private readonly logger = new Logger(PrepaidSelfRefundService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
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

    try {
      const refunds = await this.prepaidTicketRefundService.refund(
        orderId,
        { reasonCode: 'customerSelfCancelled', setNumbers },
        userId,
        async (tx, channels) => {
          if (channels.includes('manual'))
            throw conflictError('prepaidRefundManual');
          await this.assertWithinDailyLimit(tx, userId);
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
          isSelfRefundOf(userId),
          gte(refund.createdAt, new Date(platformMidnight(Date.now()))),
        ),
      );
    if (today >= SELF_REFUNDS_PER_DAY)
      throw badRequestError('prepaidRefundLimitReached', {
        max: SELF_REFUNDS_PER_DAY,
      });
  }
}
