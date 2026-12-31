import type { EcpayIntegration } from '../../db/schema/ecpay-payment-attempts.js';
import { BANK_PENDING_MS, isChargedInSdk } from '../ecpay-payment-routes.js';

import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';

import { QUERY_INTERVAL_MS, sleep, toPaidResult } from '../utils/ecpay.js';

import {
  OrdersService,
  type PaymentResultOutcome,
  type ReconcilableAttempt,
} from '../../orders/orders.service.js';

import { EcpayCallbackLogService } from './ecpay-callback-log.service.js';
import { EcpayEmbeddedService } from './ecpay-embedded.service.js';
import { EcpayPaymentMerchantService } from './ecpay-payment-merchant.service.js';
import {
  EcpayQueryTradeInfoService,
  EcpayRateLimitedError,
} from './ecpay-query-trade-info.service.js';

import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CRON_ENABLED } from '../../common/constants/cron.js';

const CANDIDATE_LIMIT_PER_RUN = 100;
const QUERY_LIMIT_PER_RUN = 20;

const RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;

const UNPAID_GRACE_MS = 15 * 60 * 1000;

// https://developers.ecpay.com.tw/9040/
const EMBEDDED_TOKEN_TTL_MS = 30 * 60 * 1000;

const QUERY_API_LABELS: Record<EcpayIntegration, string> = {
  aio: '全方位金流 QueryTradeInfo',
  embedded: '站內付查詢訂單',
};

interface TradeCheck {
  hasPayment: boolean;
  tradeStatus: string;
  unpaidSettlesAt: number;
}

const ESCALATE_AFTER_FAILURES = 3;

@Injectable()
export class EcpayUnpaidOrderReconcileService {
  private readonly logger = new Logger(EcpayUnpaidOrderReconcileService.name);

  private running = false;
  private rateLimitedUntil = 0;
  private readonly failureCounts = new Map<string, number>();
  private readonly lastQueriedAt = new Map<string, number>();
  private readonly checkedAttempts = new Map<
    string,
    Map<string, TradeCheck & { logId: string }>
  >();

  constructor(
    private readonly ordersService: OrdersService,
    private readonly ecpayQueryTradeInfoService: EcpayQueryTradeInfoService,
    private readonly ecpayEmbeddedService: EcpayEmbeddedService,
    private readonly ecpayCallbackLogService: EcpayCallbackLogService,
    private readonly ecpayPaymentMerchantService: EcpayPaymentMerchantService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES, { disabled: !CRON_ENABLED })
  async reconcileExpiredUnpaidOrders(): Promise<void> {
    if (this.running) return;
    if (Date.now() < this.rateLimitedUntil) return;

    this.running = true;
    try {
      await this.reconcile();
    } finally {
      this.running = false;
    }
  }

  private async reconcile(): Promise<void> {
    const candidates = await this.ordersService.findOrdersToReconcile(
      CANDIDATE_LIMIT_PER_RUN,
    );

    const candidateIds = new Set(candidates.map(({ id }) => id));
    for (const id of this.failureCounts.keys())
      if (!candidateIds.has(id)) this.failureCounts.delete(id);
    for (const id of this.lastQueriedAt.keys())
      if (!candidateIds.has(id)) this.lastQueriedAt.delete(id);
    for (const id of this.checkedAttempts.keys())
      if (!candidateIds.has(id)) this.checkedAttempts.delete(id);

    if (!candidates.length) return;

    const orderIdsToCancel: string[] = [];
    const orderIdsReconciled: string[] = [];
    const pendingQuery: {
      attempts: ReconcilableAttempt[];
      cancellable: boolean;
      cancelled: boolean;
      confirmationNumber: string;
      id: string;
      isHeld: boolean;
      paymentDeadline: Date;
      unpaidSettlesAfterMs: number;
      unqueriedChecks: TradeCheck[];
    }[] = [];

    for (const {
      attempts,
      confirmationNumber,
      id,
      isHeld,
      orderStatus,
      paymentDeadline,
      paymentMethod,
    } of candidates) {
      const cancellable = orderStatus === 'OrderPaymentDue';

      // 從沒送出過付款的訂單，綠界那邊不會有交易
      if (paymentMethod === 'Cash' || !confirmationNumber || !attempts.length) {
        if (cancellable) orderIdsToCancel.push(id);

        continue;
      }

      // 沒送出建立交易的站內付嘗試，綠界不會扣款
      const queryable = attempts.filter(
        ({ failedAt, integration, paymentRequestedAt }) =>
          (integration === 'aio' || paymentRequestedAt) &&
          !(isHeld && failedAt),
      );
      const unqueriedCheck: TradeCheck = {
        hasPayment: false,
        tradeStatus: ECPAY_TRADE_STATUS.NotFound,
        unpaidSettlesAt: 0,
      };
      const unqueriedChecks =
        queryable.length < attempts.length ? [unqueriedCheck] : [];

      if (!queryable.length) {
        if (this.shouldCancel(unqueriedCheck, paymentDeadline, isHeld))
          (cancellable ? orderIdsToCancel : orderIdsReconciled).push(id);

        continue;
      }

      pendingQuery.push({
        attempts: queryable,
        cancellable,
        cancelled: orderStatus === 'OrderCancelled',
        confirmationNumber,
        id,
        isHeld,
        paymentDeadline,
        unpaidSettlesAfterMs:
          BANK_PENDING_MS +
          (isChargedInSdk(paymentMethod) ? EMBEDDED_TOKEN_TTL_MS : 0),
        unqueriedChecks,
      });
    }

    pendingQuery.sort(
      (a, b) =>
        Number(a.cancelled) - Number(b.cancelled) ||
        (this.failureCounts.get(a.id) ?? 0) -
          (this.failureCounts.get(b.id) ?? 0) ||
        (this.lastQueriedAt.get(a.id) ?? 0) -
          (this.lastQueriedAt.get(b.id) ?? 0),
    );

    let queried = 0;

    for (const {
      attempts,
      cancellable,
      confirmationNumber,
      id,
      isHeld,
      paymentDeadline,
      unpaidSettlesAfterMs,
      unqueriedChecks,
    } of pendingQuery) {
      const budget = QUERY_LIMIT_PER_RUN - queried;
      if (budget <= 0) break;
      const checked = this.checkedAttempts.get(id) ?? new Map();
      const unchecked = attempts.filter(
        ({ merchantTradeNo }) => !checked.has(merchantTradeNo),
      );
      if (queried > 0 && unchecked.length > budget) continue;

      const attemptsToQuery = unchecked.slice(0, budget);
      this.checkedAttempts.set(id, checked);
      this.lastQueriedAt.set(id, Date.now());

      let querying: EcpayIntegration | undefined;

      try {
        let recovered = false;

        // 新到舊逐筆查，任一次嘗試付了款就以那筆認列
        for (const {
          createdAt,
          integration,
          merchantId,
          merchantTradeNo,
          paymentRequestedAt,
        } of attemptsToQuery) {
          querying = integration;
          const credentials =
            await this.ecpayPaymentMerchantService.get(merchantId);
          if (queried > 0) await sleep(QUERY_INTERVAL_MS);
          queried += 1;

          const result =
            integration === 'embedded'
              ? await this.ecpayEmbeddedService.queryTrade(
                  merchantTradeNo,
                  credentials,
                )
              : await this.ecpayQueryTradeInfoService.queryTradeInfo(
                  merchantTradeNo,
                  credentials,
                );

          const logId = await this.ecpayCallbackLogService.record({
            endpoint: 'query',
            macValid: true,
            merchantTradeNo,
            rawBody: result,
          });

          if (result.TradeStatus === ECPAY_TRADE_STATUS.Paid) {
            const outcome = await this.recoverPaidOrder(result);

            if (outcome === 'refundPending') {
              await this.ecpayCallbackLogService.markHandled(logId);

              continue;
            }

            this.checkedAttempts.delete(id);

            if (outcome === 'handled')
              await this.ecpayCallbackLogService.markHandled(logId);

            recovered = true;

            break;
          }

          checked.set(merchantTradeNo, {
            hasPayment:
              result.TradeStatus === ECPAY_TRADE_STATUS.Paid ||
              !!result.PaymentDate,
            logId,
            tradeStatus: result.TradeStatus,
            unpaidSettlesAt:
              integration === 'embedded' && paymentRequestedAt
                ? paymentRequestedAt.getTime() + unpaidSettlesAfterMs
                : isHeld
                  ? createdAt.getTime() + BANK_PENDING_MS
                  : 0,
          });
        }

        this.failureCounts.delete(id);

        if (recovered || checked.size < attempts.length) continue;

        this.checkedAttempts.delete(id);
        const logIds = [...checked.values()].map(({ logId }) => logId);
        const checks = [...checked.values(), ...unqueriedChecks];
        const tradeStatuses = checks.map(({ tradeStatus }) => tradeStatus);

        if (
          checks.every((check) =>
            this.shouldCancel(check, paymentDeadline, isHeld),
          )
        ) {
          if (cancellable) orderIdsToCancel.push(id);
          else orderIdsReconciled.push(id);

          for (const logId of logIds)
            await this.ecpayCallbackLogService.markHandled(logId);

          continue;
        }

        this.logger.warn(
          `訂單 ${confirmationNumber} 回傳交易狀態 ${tradeStatuses.join('、')}，本輪不取消`,
        );
      } catch (error) {
        if (error instanceof EcpayRateLimitedError) {
          this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          this.logger.error(
            `綠界查詢訂單 API 已限速，暫停查證 ${RATE_LIMIT_COOLDOWN_MS / 60000} 分鐘`,
          );

          break;
        }

        const message = error instanceof Error ? error.message : String(error);

        const queryApi = querying ? QUERY_API_LABELS[querying] : '綠界';
        const failures = (this.failureCounts.get(id) ?? 0) + 1;
        this.failureCounts.set(id, failures);

        if (failures >= ESCALATE_AFTER_FAILURES)
          this.logger.error(
            `訂單 ${confirmationNumber} 已連續 ${failures} 次以${queryApi}查證失敗，這筆錢收了沒仍無從得知：${message}`,
          );
        else
          this.logger.warn(
            `以${queryApi}查證訂單 ${confirmationNumber} 失敗：${message}`,
          );
      }
    }

    await this.ordersService.cancelOrders(orderIdsToCancel);
    await this.ordersService.markReconciled(orderIdsReconciled);
  }

  private shouldCancel(
    { hasPayment, tradeStatus, unpaidSettlesAt }: TradeCheck,
    paymentDeadline: Date,
    isHeld: boolean,
  ): boolean {
    // 剛送出的付款可能還查不到，不能當成沒付而放回餐點
    if (isHeld)
      return (
        tradeStatus === ECPAY_TRADE_STATUS.Failed ||
        (!hasPayment && unpaidSettlesAt < Date.now())
      );

    if (
      tradeStatus === ECPAY_TRADE_STATUS.NotFound ||
      tradeStatus === ECPAY_TRADE_STATUS.Failed
    )
      return true;

    // 刷卡失敗會回文件沒列的代碼，不能只認「未付款」，否則訂單永遠不會取消
    if (hasPayment) return false;

    return (
      paymentDeadline.getTime() < Date.now() - UNPAID_GRACE_MS &&
      unpaidSettlesAt < Date.now()
    );
  }

  private async recoverPaidOrder(result: {
    MerchantTradeNo: string;
    PaymentDate: string;
    PaymentTypeChargeFee: string;
    TradeAmt: string;
    TradeNo: string;
  }): Promise<PaymentResultOutcome> {
    const outcome = await this.ordersService.recordPaymentResult(
      toPaidResult(result),
    );

    if (outcome === 'handled')
      this.logger.warn(
        `訂單 ${result.MerchantTradeNo} 在綠界已付款但未收到通知，已自動補正`,
      );

    return outcome;
  }
}
