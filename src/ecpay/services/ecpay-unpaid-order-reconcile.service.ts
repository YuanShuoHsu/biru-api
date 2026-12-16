import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';

import { QUERY_INTERVAL_MS, sleep } from '../utils/ecpay.js';

import { OrdersService } from '../../orders/orders.service.js';

import { EcpayCallbackLogService } from './ecpay-callback-log.service.js';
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
    Map<string, { logId: string; tradeStatus: string }>
  >();
  private readonly heldForManualCheck = new Set<string>();

  constructor(
    private readonly ordersService: OrdersService,
    private readonly ecpayQueryTradeInfoService: EcpayQueryTradeInfoService,
    private readonly ecpayCallbackLogService: EcpayCallbackLogService,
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
    for (const id of this.heldForManualCheck)
      if (!candidateIds.has(id)) this.heldForManualCheck.delete(id);

    if (!candidates.length) return;

    const orderIdsToCancel: string[] = [];
    const orderIdsReconciled: string[] = [];
    const pendingQuery: {
      cancellable: boolean;
      confirmationNumber: string;
      hasEmbeddedAttempt: boolean;
      id: string;
      merchantTradeNos: string[];
      paymentDeadline: Date;
    }[] = [];

    for (const {
      confirmationNumber,
      hasEmbeddedAttempt,
      id,
      merchantTradeNos,
      orderStatus,
      paymentDeadline,
      paymentMethod,
    } of candidates) {
      const cancellable = orderStatus === 'OrderPaymentDue';

      if (
        confirmationNumber &&
        hasEmbeddedAttempt &&
        !merchantTradeNos.length
      ) {
        this.holdForManualCheck(id, confirmationNumber);

        continue;
      }

      // 從沒送出過付款的訂單，綠界那邊不會有交易
      if (
        paymentMethod === 'Cash' ||
        !confirmationNumber ||
        !merchantTradeNos.length
      ) {
        if (cancellable) orderIdsToCancel.push(id);

        continue;
      }

      pendingQuery.push({
        cancellable,
        confirmationNumber,
        hasEmbeddedAttempt,
        id,
        merchantTradeNos,
        paymentDeadline,
      });
    }

    pendingQuery.sort(
      (a, b) =>
        (this.failureCounts.get(a.id) ?? 0) -
          (this.failureCounts.get(b.id) ?? 0) ||
        (this.lastQueriedAt.get(a.id) ?? 0) -
          (this.lastQueriedAt.get(b.id) ?? 0),
    );

    let queried = 0;

    for (const {
      cancellable,
      confirmationNumber,
      hasEmbeddedAttempt,
      id,
      merchantTradeNos,
      paymentDeadline,
    } of pendingQuery) {
      const budget = QUERY_LIMIT_PER_RUN - queried;
      if (budget <= 0) break;
      const checked = this.checkedAttempts.get(id) ?? new Map();
      const unchecked = merchantTradeNos.filter((no) => !checked.has(no));
      if (queried > 0 && unchecked.length > budget) continue;

      const tradeNosToQuery = unchecked.slice(0, budget);
      this.checkedAttempts.set(id, checked);
      this.lastQueriedAt.set(id, Date.now());

      try {
        let recovered = false;

        // 新到舊逐筆查，任一次嘗試付了款就以那筆認列
        for (const merchantTradeNo of tradeNosToQuery) {
          if (queried > 0) await sleep(QUERY_INTERVAL_MS);
          queried += 1;

          const result =
            await this.ecpayQueryTradeInfoService.queryTradeInfo(
              merchantTradeNo,
            );

          const logId = await this.ecpayCallbackLogService.record({
            endpoint: 'query',
            macValid: true,
            merchantTradeNo,
            rawBody: result,
          });

          if (result.TradeStatus === ECPAY_TRADE_STATUS.Paid) {
            this.checkedAttempts.delete(id);

            if (await this.recoverPaidOrder(result))
              await this.ecpayCallbackLogService.markHandled(logId);

            recovered = true;

            break;
          }

          checked.set(merchantTradeNo, {
            logId,
            tradeStatus: result.TradeStatus,
          });
        }

        this.failureCounts.delete(id);

        if (recovered || checked.size < merchantTradeNos.length) continue;

        const logIds = [...checked.values()].map(({ logId }) => logId);
        const tradeStatuses = [...checked.values()].map(
          ({ tradeStatus }) => tradeStatus,
        );
        const noneCompleted = tradeStatuses.every((tradeStatus) =>
          this.shouldCancel(tradeStatus, paymentDeadline),
        );

        if (noneCompleted && hasEmbeddedAttempt) {
          this.holdForManualCheck(id, confirmationNumber);

          continue;
        }

        this.checkedAttempts.delete(id);

        if (noneCompleted) {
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

        const failures = (this.failureCounts.get(id) ?? 0) + 1;
        this.failureCounts.set(id, failures);

        if (failures >= ESCALATE_AFTER_FAILURES)
          this.logger.error(
            `訂單 ${confirmationNumber} 已連續 ${failures} 次查證失敗，這筆錢收了沒仍無從得知：${message}`,
          );
        else
          this.logger.warn(`查證訂單 ${confirmationNumber} 失敗：${message}`);
      }
    }

    await this.ordersService.cancelOrders(orderIdsToCancel);
    await this.ordersService.markReconciled(orderIdsReconciled);
  }

  // 站內付的交易用全方位金流的 QueryTradeInfo 查不到，查無不代表沒付款
  private holdForManualCheck(id: string, confirmationNumber: string): void {
    if (this.heldForManualCheck.has(id)) return;
    this.heldForManualCheck.add(id);

    this.logger.error(
      `訂單 ${confirmationNumber} 有站內付付款嘗試，無法自動查證付款結果，不自動取消，需人工到綠界後台確認`,
    );
  }

  private shouldCancel(tradeStatus: string, paymentDeadline: Date): boolean {
    if (
      tradeStatus === ECPAY_TRADE_STATUS.NotFound ||
      tradeStatus === ECPAY_TRADE_STATUS.Failed
    )
      return true;

    if (tradeStatus !== ECPAY_TRADE_STATUS.Unpaid) return false;

    return paymentDeadline.getTime() < Date.now() - UNPAID_GRACE_MS;
  }

  private async recoverPaidOrder(result: {
    MerchantTradeNo: string;
    PaymentDate: string;
    PaymentTypeChargeFee: string;
    TradeAmt: string;
    TradeNo: string;
  }): Promise<boolean> {
    const outcome = await this.ordersService.recordPaymentResult({
      MerchantTradeNo: result.MerchantTradeNo,
      PaymentDate: result.PaymentDate,
      PaymentTypeChargeFee: result.PaymentTypeChargeFee,
      RtnCode: '1',
      TradeAmt: result.TradeAmt,
      TradeNo: result.TradeNo,
    });

    const recovered = outcome === 'handled';

    if (recovered)
      this.logger.warn(
        `訂單 ${result.MerchantTradeNo} 在綠界已付款但未收到通知，已自動補正`,
      );

    return recovered;
  }
}
