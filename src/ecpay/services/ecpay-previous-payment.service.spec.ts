import type { OrdersService } from '../../orders/orders.service.js';
import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';

import type { EcpayCallbackLogService } from './ecpay-callback-log.service.js';
import type { EcpayEmbeddedService } from './ecpay-embedded.service.js';
import type { EcpayPaymentMerchantService } from './ecpay-payment-merchant.service.js';
import { EcpayPreviousPaymentService } from './ecpay-previous-payment.service.js';
import {
  type EcpayQueryTradeInfoService,
  EcpayRateLimitedError,
} from './ecpay-query-trade-info.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

const tradeOf = (merchantTradeNo: string, paid: boolean) => ({
  MerchantTradeNo: merchantTradeNo,
  PaymentDate: paid ? '2026/12/22 12:00:00' : '',
  PaymentTypeChargeFee: paid ? '3' : '',
  TradeAmt: '100',
  TradeNo: paid ? 't1' : '',
  TradeStatus: paid ? ECPAY_TRADE_STATUS.Paid : ECPAY_TRADE_STATUS.Unpaid,
});

const setup = (
  attempts: {
    integration: 'aio' | 'embedded';
    merchantId?: string;
    merchantTradeNo: string;
  }[],
  paid: string[] = [],
) => {
  const ordersService = {
    findPaymentAttemptsToRecheck: vi.fn().mockResolvedValue(
      attempts.map((attempt) => ({
        merchantId: null,
        paymentRequestedAt: null,
        ...attempt,
      })),
    ),
    recordPaymentResult: vi.fn().mockResolvedValue('handled'),
  };
  const queryTradeInfo = vi.fn(
    (merchantTradeNo: string, _credentials?: unknown) =>
      Promise.resolve(tradeOf(merchantTradeNo, paid.includes(merchantTradeNo))),
  );
  const queryTrade = vi.fn((merchantTradeNo: string, _credentials?: unknown) =>
    Promise.resolve(tradeOf(merchantTradeNo, paid.includes(merchantTradeNo))),
  );
  const paymentMerchants = {
    get: vi.fn((merchantId: string | null) =>
      Promise.resolve({ merchantId: merchantId ?? 'brand' }),
    ),
  };
  const callbackLog = {
    markHandled: vi.fn(),
    record: vi.fn().mockResolvedValue('log'),
  };

  const service = new EcpayPreviousPaymentService(
    ordersService as unknown as OrdersService,
    { queryTradeInfo } as unknown as EcpayQueryTradeInfoService,
    { queryTrade } as unknown as EcpayEmbeddedService,
    callbackLog as unknown as EcpayCallbackLogService,
    paymentMerchants as unknown as EcpayPaymentMerchantService,
  );

  return { callbackLog, ordersService, queryTrade, queryTradeInfo, service };
};

describe('EcpayPreviousPaymentService', () => {
  it('沒有前一筆付款時不查綠界', async () => {
    const { queryTrade, queryTradeInfo, service } = setup([]);

    await expect(service.recoverPreviousPayment('o1')).resolves.toBe(false);
    expect(queryTradeInfo).not.toHaveBeenCalled();
    expect(queryTrade).not.toHaveBeenCalled();
  });

  it('前一筆已付款時以那筆認列，不再查更舊的', async () => {
    const { callbackLog, ordersService, queryTrade, queryTradeInfo, service } =
      setup(
        [
          {
            integration: 'embedded',
            merchantId: '2000132',
            merchantTradeNo: 'new',
          },
          { integration: 'aio', merchantTradeNo: 'old' },
        ],
        ['new'],
      );

    await expect(service.recoverPreviousPayment('o1')).resolves.toBe(true);
    expect(queryTrade).toHaveBeenCalledWith('new', {
      merchantId: '2000132',
    });
    expect(queryTradeInfo).not.toHaveBeenCalled();
    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith({
      MerchantTradeNo: 'new',
      PaymentDate: '2026/12/22 12:00:00',
      PaymentTypeChargeFee: '3',
      RtnCode: '1',
      TradeAmt: '100',
      TradeNo: 't1',
    });
    expect(callbackLog.markHandled).toHaveBeenCalledWith('log');
  });

  it('都沒付款時讓顧客照常付款', async () => {
    const { ordersService, queryTradeInfo, service } = setup([
      { integration: 'aio', merchantTradeNo: 'a' },
      { integration: 'aio', merchantTradeNo: 'b' },
    ]);

    await expect(service.recoverPreviousPayment('o1')).resolves.toBe(false);
    expect(queryTradeInfo).toHaveBeenCalledTimes(2);
    expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
  });

  it('付了款但轉為待退回時繼續查更舊的', async () => {
    const { callbackLog, ordersService, service } = setup(
      [
        { integration: 'aio', merchantTradeNo: 'mismatch' },
        { integration: 'aio', merchantTradeNo: 'old' },
      ],
      ['mismatch', 'old'],
    );
    ordersService.recordPaymentResult
      .mockResolvedValueOnce('refundPending')
      .mockResolvedValueOnce('handled');

    await expect(service.recoverPreviousPayment('o1')).resolves.toBe(true);
    expect(ordersService.recordPaymentResult).toHaveBeenCalledTimes(2);
    expect(callbackLog.markHandled).toHaveBeenCalledTimes(2);
  });

  it('取消前要求確定結果時，查詢失敗就往外丟，不當成沒付款', async () => {
    const { queryTradeInfo, service } = setup([
      { integration: 'aio', merchantTradeNo: 'a1' },
    ]);
    queryTradeInfo.mockRejectedValueOnce(new Error('timeout'));

    await expect(
      service.recoverPreviousPayment('o1', { rethrow: true }),
    ).rejects.toThrow('timeout');
  });

  it('查詢限速或失敗時照常讓顧客付款', async () => {
    const { ordersService, queryTradeInfo, service } = setup([
      { integration: 'aio', merchantTradeNo: 'a' },
      { integration: 'aio', merchantTradeNo: 'b' },
    ]);
    queryTradeInfo.mockRejectedValueOnce(new EcpayRateLimitedError());

    await expect(service.recoverPreviousPayment('o1')).resolves.toBe(false);
    expect(queryTradeInfo).toHaveBeenCalledTimes(1);
    expect(ordersService.recordPaymentResult).not.toHaveBeenCalled();
  });
});
