import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';

import { QUERY_INTERVAL_MS, sleep, toPaidResult } from '../utils/ecpay.js';

import { OrdersService } from '../../orders/orders.service.js';

import { EcpayCallbackLogService } from './ecpay-callback-log.service.js';
import { EcpayEmbeddedService } from './ecpay-embedded.service.js';
import { EcpayPaymentMerchantService } from './ecpay-payment-merchant.service.js';
import { EcpayQueryTradeInfoService } from './ecpay-query-trade-info.service.js';

import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class EcpayPreviousPaymentService {
  private readonly logger = new Logger(EcpayPreviousPaymentService.name);

  constructor(
    private readonly ordersService: OrdersService,
    private readonly ecpayQueryTradeInfoService: EcpayQueryTradeInfoService,
    private readonly ecpayEmbeddedService: EcpayEmbeddedService,
    private readonly ecpayCallbackLogService: EcpayCallbackLogService,
    private readonly ecpayPaymentMerchantService: EcpayPaymentMerchantService,
  ) {}

  async recoverPreviousPayment(
    orderId: string,
    { rethrow = false }: { rethrow?: boolean } = {},
  ): Promise<boolean> {
    const attempts =
      await this.ordersService.findPaymentAttemptsToRecheck(orderId);

    for (const [
      index,
      { integration, merchantId, merchantTradeNo },
    ] of attempts.entries())
      try {
        if (index > 0) await sleep(QUERY_INTERVAL_MS);

        const credentials =
          await this.ecpayPaymentMerchantService.get(merchantId);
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

        if (result.TradeStatus !== ECPAY_TRADE_STATUS.Paid) continue;

        const logId = await this.ecpayCallbackLogService.record({
          endpoint: 'query',
          macValid: true,
          merchantTradeNo,
          rawBody: result,
        });

        const outcome = await this.ordersService.recordPaymentResult(
          toPaidResult(result),
        );

        if (outcome === 'refundPending')
          await this.ecpayCallbackLogService.markHandled(logId);

        if (outcome !== 'handled') continue;

        await this.ecpayCallbackLogService.markHandled(logId);
        this.logger.warn(
          `訂單 ${merchantTradeNo} 重新付款前查到前一筆已付款，已改以那筆認列`,
        );

        return true;
      } catch (error) {
        if (rethrow) throw error;

        const message = error instanceof Error ? error.message : String(error);

        this.logger.warn(
          `重新付款前查證前一筆付款 ${merchantTradeNo} 失敗，照常讓顧客付款：${message}`,
        );

        return false;
      }

    return false;
  }
}
