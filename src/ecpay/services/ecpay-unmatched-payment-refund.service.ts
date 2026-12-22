// https://developers.ecpay.com.tw/2885.md
// https://developers.ecpay.com.tw/2894.md

import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import { order } from '../../db/schema/orders.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import { getRefundChannel } from '../../orders/order-transitions.js';

import { QUERY_INTERVAL_MS, sleep } from '../utils/ecpay.js';

import {
  EcpayDoActionService,
  EcpayResultUnknownError,
} from './ecpay-do-action.service.js';
import { EcpayQueryCreditDetailService } from './ecpay-query-credit-detail.service.js';
import { EcpayRateLimitedError } from './ecpay-query-trade-info.service.js';

const REFUND_LIMIT_PER_RUN = 20;
const RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;
const CLOSED_TRADE_STATUSES = ['已關帳', '已取消'];

// 待退回且帶著這段訊息＝退刷已送出、還沒拿到綠界結果：之後只能查證，絕不重送
const SUBMITTED = '退刷已送出，等待綠界回覆';

type PendingAttempt = {
  authorizationNo: string | null;
  merchantTradeNo: string;
  paidAmount: string | null;
  refundError: string | null;
  tradeNo: string | null;
};

@Injectable()
export class EcpayUnmatchedPaymentRefundService {
  private readonly logger = new Logger(EcpayUnmatchedPaymentRefundService.name);

  private running = false;
  private rateLimitedUntil = 0;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayDoActionService: EcpayDoActionService,
    private readonly ecpayQueryCreditDetailService: EcpayQueryCreditDetailService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async refundPending(): Promise<void> {
    if (this.running) return;

    this.running = true;
    try {
      await this.markManual();
      await this.refund();
    } catch (error) {
      this.logger.error('收款未認列的自動退回失敗', error);
    } finally {
      this.running = false;
    }
  }

  // 綠界只有信用卡（含 Apple Pay）能以 API 退刷，其他付款方式要到各自平台退款
  private async markManual(): Promise<void> {
    const pending = await this.db
      .select({
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        paymentMethod: order.paymentMethod,
      })
      .from(ecpayPaymentAttempt)
      .innerJoin(order, eq(order.id, ecpayPaymentAttempt.orderId))
      .where(eq(ecpayPaymentAttempt.refundStatus, 'pending'));

    for (const { merchantTradeNo, paymentMethod } of pending)
      if (getRefundChannel(paymentMethod) === 'manual')
        await this.settle(merchantTradeNo, { refundStatus: 'manual' });
  }

  private async refund(): Promise<void> {
    if (!this.ecpayDoActionService.isAvailable) return;

    const pending = await this.db
      .select({
        authorizationNo: ecpayPaymentAttempt.authorizationNo,
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        paidAmount: ecpayPaymentAttempt.paidAmount,
        refundError: ecpayPaymentAttempt.refundError,
        tradeNo: ecpayPaymentAttempt.tradeNo,
      })
      .from(ecpayPaymentAttempt)
      .where(eq(ecpayPaymentAttempt.refundStatus, 'pending'))
      .orderBy(asc(ecpayPaymentAttempt.updatedAt))
      .limit(REFUND_LIMIT_PER_RUN);

    for (const [index, attempt] of pending.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        if (attempt.refundError) await this.verify(attempt);
        else await this.submit(attempt);
      } catch (error) {
        if (error instanceof EcpayRateLimitedError) {
          this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          this.logger.error(
            `綠界信用卡明細查詢已限速，暫停查證 ${RATE_LIMIT_COOLDOWN_MS / 60000} 分鐘`,
          );

          continue;
        }

        this.logger.error(
          `收款未認列的退回處理失敗：${attempt.merchantTradeNo}`,
          error,
        );
      }
    }
  }

  private async submit(attempt: PendingAttempt): Promise<void> {
    const amount = Math.round(Number(attempt.paidAmount));
    if (!attempt.tradeNo || !(amount > 0)) {
      await this.settle(attempt.merchantTradeNo, {
        refundError: '沒有綠界交易編號或實付金額，無法自動退刷',
        refundStatus: 'failed',
      });

      return;
    }

    const [claimed] = await this.db
      .update(ecpayPaymentAttempt)
      .set({ refundError: SUBMITTED, updatedAt: new Date() })
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, attempt.merchantTradeNo),
          eq(ecpayPaymentAttempt.refundStatus, 'pending'),
          isNull(ecpayPaymentAttempt.refundError),
        ),
      )
      .returning({ merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo });
    if (!claimed) return;

    try {
      await this.ecpayDoActionService.refund({
        amount,
        merchantTradeNo: attempt.merchantTradeNo,
        tradeNo: attempt.tradeNo,
      });
    } catch (error) {
      if (error instanceof EcpayResultUnknownError) {
        this.logger.error(
          `收款未認列的退刷 ${attempt.merchantTradeNo} 送出後未取得綠界回覆，下一輪查證`,
          error,
        );

        return;
      }

      await this.settle(attempt.merchantTradeNo, {
        refundError: error instanceof Error ? error.message : String(error),
        refundStatus: 'failed',
      });

      return;
    }

    await this.settle(attempt.merchantTradeNo, {
      refundedAt: new Date(),
      refundStatus: 'refunded',
    });
    this.logger.warn(
      `收款未認列的款項已自動退刷：${attempt.merchantTradeNo}（綠界交易 ${attempt.tradeNo}，金額 ${amount}）`,
    );
  }

  private async verify(attempt: PendingAttempt): Promise<void> {
    if (
      !attempt.authorizationNo ||
      !this.ecpayQueryCreditDetailService.isAvailable ||
      Date.now() < this.rateLimitedUntil
    )
      return;

    const amount = Math.round(Number(attempt.paidAmount));
    const { RtnValue: value } =
      await this.ecpayQueryCreditDetailService.queryCreditDetail({
        amount,
        authorizationNo: attempt.authorizationNo,
      });
    if (!value || !CLOSED_TRADE_STATUSES.includes(value.status)) return;

    const refundedAtEcpay = Number(value.amount) - Number(value.clsamt);
    if (!Number.isFinite(refundedAtEcpay)) return;

    if (refundedAtEcpay >= amount) {
      await this.settle(attempt.merchantTradeNo, {
        refundedAt: new Date(),
        refundStatus: 'refunded',
      });
      this.logger.warn(
        `收款未認列的退刷 ${attempt.merchantTradeNo} 經查證已退刷`,
      );

      return;
    }

    if (refundedAtEcpay <= 0) {
      await this.db
        .update(ecpayPaymentAttempt)
        .set({ refundError: null, updatedAt: new Date() })
        .where(
          and(
            eq(ecpayPaymentAttempt.merchantTradeNo, attempt.merchantTradeNo),
            eq(ecpayPaymentAttempt.refundStatus, 'pending'),
            isNotNull(ecpayPaymentAttempt.refundError),
          ),
        );
      this.logger.warn(
        `收款未認列的退刷 ${attempt.merchantTradeNo} 經查證未退刷，下一輪重送`,
      );
    }
  }

  private async settle(
    merchantTradeNo: string,
    set: Partial<
      Pick<
        typeof ecpayPaymentAttempt.$inferInsert,
        'refundError' | 'refundStatus' | 'refundedAt'
      >
    >,
  ): Promise<void> {
    await this.db
      .update(ecpayPaymentAttempt)
      .set({ refundError: null, ...set, updatedAt: new Date() })
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          eq(ecpayPaymentAttempt.refundStatus, 'pending'),
        ),
      );
  }
}
