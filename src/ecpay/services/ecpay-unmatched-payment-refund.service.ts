import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import { ecpayPaymentAttempt } from '../../db/schema/ecpay-payment-attempts.js';
import { order } from '../../db/schema/orders.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';
import { getRefundChannel } from '../../orders/order-transitions.js';

import { ECPAY_DO_ACTION } from '../dto/do-action-ecpay.dto.js';

import { QUERY_INTERVAL_MS, sleep } from '../utils/ecpay.js';
import {
  type EcpayDoAction,
  type FullCardRefundPlan,
  isAutoCaptureWindow,
  planFullCardRefund,
  refundableWithoutQueryAt,
} from '../utils/full-card-refund.js';

import {
  type DoActionParams,
  EcpayDoActionService,
  EcpayResultUnknownError,
} from './ecpay-do-action.service.js';
import {
  type EcpayCredentials,
  EcpayPaymentMerchantService,
} from './ecpay-payment-merchant.service.js';
import { EcpayQueryCreditDetailService } from './ecpay-query-credit-detail.service.js';
import { EcpayRateLimitedError } from './ecpay-query-trade-info.service.js';

const REFUND_LIMIT_PER_RUN = 20;
const RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;

// 待退回且帶著這段訊息＝退刷已送出、還沒拿到綠界結果：之後只能查證，絕不重送
const SUBMITTED = '退刷已送出，等待綠界回覆';
const RESULT_UNKNOWN = '退刷已送出，但查不到結果，請到綠界後台確認有沒有退';

type PendingAttempt = {
  authorizationNo: string | null;
  merchantId: string | null;
  merchantTradeNo: string;
  paidAmount: string | null;
  paidAt: Date | null;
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
    private readonly ecpayPaymentMerchantService: EcpayPaymentMerchantService,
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
    if (isAutoCaptureWindow(new Date())) return;

    const pending = await this.db
      .select({
        authorizationNo: ecpayPaymentAttempt.authorizationNo,
        merchantId: ecpayPaymentAttempt.merchantId,
        merchantTradeNo: ecpayPaymentAttempt.merchantTradeNo,
        paidAmount: ecpayPaymentAttempt.paidAmount,
        paidAt: ecpayPaymentAttempt.paidAt,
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
        const credentials = await this.ecpayPaymentMerchantService.get(
          attempt.merchantId,
        );

        if (attempt.refundError) await this.verify(attempt, credentials);
        else await this.submit(attempt, credentials);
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

  private async submit(
    attempt: PendingAttempt,
    credentials: EcpayCredentials,
  ): Promise<void> {
    const amount = Math.round(Number(attempt.paidAmount));
    if (!attempt.tradeNo || !(amount > 0)) {
      await this.settle(attempt.merchantTradeNo, {
        refundError: '沒有綠界交易編號或實付金額，無法自動退刷',
        refundStatus: 'failed',
      });

      return;
    }

    const plan = await this.plan(attempt, amount, credentials);
    if (plan === 'unclear') return;
    if (plan === 'refunded') {
      await this.settleRefunded(attempt, '經查證已退刷');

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
      await this.execute(
        plan,
        {
          amount,
          merchantTradeNo: attempt.merchantTradeNo,
          tradeNo: attempt.tradeNo,
        },
        credentials,
      );
    } catch (error) {
      if (error instanceof EcpayResultUnknownError) {
        this.logger.error(
          `收款未認列的退刷 ${attempt.merchantTradeNo} 送出後未取得綠界回覆，下一輪查證`,
          error,
        );

        return;
      }

      await this.settleRejected(attempt, {
        amount,
        credentials,
        error,
        plan,
      });

      return;
    }

    await this.settleRefunded(attempt, '已自動退刷');
  }

  private async execute(
    actions: EcpayDoAction[],
    params: DoActionParams,
    credentials: EcpayCredentials,
  ): Promise<void> {
    for (const [index, action] of actions.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      await this.ecpayDoActionService.execute(action, params, credentials);
    }
  }

  private async plan(
    attempt: PendingAttempt,
    amount: number,
    credentials: EcpayCredentials,
  ): Promise<FullCardRefundPlan> {
    if (this.canQuery(attempt, credentials))
      return this.queryPlan(attempt, amount, credentials);

    return attempt.paidAt &&
      Date.now() < refundableWithoutQueryAt(attempt.paidAt)
      ? 'unclear'
      : [ECPAY_DO_ACTION.Refund];
  }

  private canQuery(
    attempt: PendingAttempt,
    credentials: EcpayCredentials,
  ): attempt is PendingAttempt & { authorizationNo: string } {
    return (
      !!attempt.authorizationNo &&
      this.ecpayQueryCreditDetailService.isAvailable(credentials)
    );
  }

  private async queryPlan(
    { authorizationNo }: { authorizationNo: string },
    amount: number,
    credentials: EcpayCredentials,
  ): Promise<FullCardRefundPlan> {
    if (Date.now() < this.rateLimitedUntil) return 'unclear';

    const { RtnValue: value } =
      await this.ecpayQueryCreditDetailService.queryCreditDetail(
        { amount, authorizationNo },
        credentials,
      );

    return value ? planFullCardRefund(value, amount) : 'unclear';
  }

  private async verify(
    attempt: PendingAttempt,
    credentials: EcpayCredentials,
  ): Promise<void> {
    if (!this.canQuery(attempt, credentials)) {
      await this.settle(attempt.merchantTradeNo, {
        refundError: RESULT_UNKNOWN,
        refundStatus: 'failed',
      });

      return;
    }

    const plan = await this.queryPlan(
      attempt,
      Math.round(Number(attempt.paidAmount)),
      credentials,
    );
    if (plan === 'unclear') return;
    if (plan === 'refunded') {
      await this.settleRefunded(attempt, '經查證已退刷');

      return;
    }

    await this.release(attempt);
    this.logger.warn(
      `收款未認列的退刷 ${attempt.merchantTradeNo} 經查證未退刷，下一輪重送`,
    );
  }

  private async settleRejected(
    attempt: PendingAttempt,
    {
      amount,
      credentials,
      error,
      plan,
    }: {
      amount: number;
      credentials: EcpayCredentials;
      error: unknown;
      plan: EcpayDoAction[];
    },
  ): Promise<void> {
    this.logger.error(
      `收款未認列的退刷 ${attempt.merchantTradeNo} 遭綠界拒絕（${plan.join('、')}）`,
      error,
    );

    if (this.canQuery(attempt, credentials)) {
      await sleep(QUERY_INTERVAL_MS);

      const current = await this.queryPlan(attempt, amount, credentials);
      if (current === 'unclear') return;
      if (current === 'refunded') {
        await this.settleRefunded(attempt, '經查證已退刷');

        return;
      }
      if (current.join() !== plan.join()) {
        await this.release(attempt);

        return;
      }
    }

    await this.settle(attempt.merchantTradeNo, {
      refundError: error instanceof Error ? error.message : String(error),
      refundStatus: 'failed',
    });
  }

  private async settleRefunded(
    { merchantTradeNo, paidAmount, tradeNo }: PendingAttempt,
    result: string,
  ): Promise<void> {
    await this.settle(merchantTradeNo, {
      refundedAt: new Date(),
      refundStatus: 'refunded',
    });
    this.logger.warn(
      `收款未認列的款項${result}：${merchantTradeNo}（綠界交易 ${tradeNo}，金額 ${paidAmount}）`,
    );
  }

  private async release({ merchantTradeNo }: PendingAttempt): Promise<void> {
    await this.db
      .update(ecpayPaymentAttempt)
      .set({ refundError: null, updatedAt: new Date() })
      .where(
        and(
          eq(ecpayPaymentAttempt.merchantTradeNo, merchantTradeNo),
          eq(ecpayPaymentAttempt.refundStatus, 'pending'),
          isNotNull(ecpayPaymentAttempt.refundError),
        ),
      );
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
