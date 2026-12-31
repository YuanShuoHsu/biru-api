import type { OrdersService } from '../../orders/orders.service.js';
import { ECPAY_TRADE_STATUS } from '../dto/query-trade-info-ecpay.dto.js';

import type { EcpayCallbackLogService } from './ecpay-callback-log.service.js';
import type { EcpayEmbeddedService } from './ecpay-embedded.service.js';
import type { EcpayPaymentMerchantService } from './ecpay-payment-merchant.service.js';
import type { EcpayQueryTradeInfoService } from './ecpay-query-trade-info.service.js';
import { EcpayUnpaidOrderReconcileService } from './ecpay-unpaid-order-reconcile.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

const LONG_AGO = new Date('2026-01-01T00:00:00Z');

const candidateOf = (
  id: string,
  attempts: number,
  paymentDeadline = LONG_AGO,
  integration: 'aio' | 'embedded' = 'aio',
) => ({
  attempts: Array.from({ length: attempts }, (_, i) => ({
    createdAt: LONG_AGO,
    failedAt: null as Date | null,
    integration,
    merchantId: null as string | null,
    merchantTradeNo: `${id}-${i}`,
    paymentRequestedAt: integration === 'embedded' ? LONG_AGO : null,
  })),
  confirmationNumber: `c-${id}`,
  id,
  isHeld: false,
  orderStatus: 'OrderPaymentDue' as const,
  paymentDeadline,
  paymentMethod: 'Credit' as const,
});

const setup = (
  candidates: ReturnType<typeof candidateOf>[],
  paidTradeNos: string[] = [],
  defaultStatus: string = ECPAY_TRADE_STATUS.NotFound,
) => {
  const ordersService = {
    cancelOrders: vi.fn(),
    findOrdersToReconcile: vi.fn().mockResolvedValue(candidates),
    markReconciled: vi.fn(),
    recordPaymentResult: vi.fn().mockResolvedValue('unmatched'),
  };
  const queryTradeInfo = vi.fn(
    (merchantTradeNo: string, _credentials?: unknown) =>
      Promise.resolve({
        MerchantTradeNo: merchantTradeNo,
        PaymentDate: '',
        PaymentTypeChargeFee: '3',
        TradeAmt: '100',
        TradeNo: 't',
        TradeStatus: paidTradeNos.includes(merchantTradeNo)
          ? ECPAY_TRADE_STATUS.Paid
          : defaultStatus,
      }),
  );

  const queryTrade = vi.fn((merchantTradeNo: string, _credentials?: unknown) =>
    Promise.resolve({
      MerchantTradeNo: merchantTradeNo,
      PaymentDate: paidTradeNos.includes(merchantTradeNo)
        ? '2026/01/01 12:00:00'
        : '',
      PaymentTypeChargeFee: paidTradeNos.includes(merchantTradeNo) ? '3.3' : '',
      TradeAmt: '100',
      TradeNo: 'e',
      TradeStatus: (paidTradeNos.includes(merchantTradeNo)
        ? ECPAY_TRADE_STATUS.Paid
        : ECPAY_TRADE_STATUS.Unpaid) as string,
    }),
  );

  const service = new EcpayUnpaidOrderReconcileService(
    ordersService as unknown as OrdersService,
    { queryTradeInfo } as unknown as EcpayQueryTradeInfoService,
    { queryTrade } as unknown as EcpayEmbeddedService,
    {
      markHandled: vi.fn(),
      record: vi.fn().mockResolvedValue('log'),
    } as unknown as EcpayCallbackLogService,
    {
      get: vi.fn((merchantId: string | null) =>
        Promise.resolve({ merchantId: merchantId ?? 'brand' }),
      ),
    } as unknown as EcpayPaymentMerchantService,
  );

  const queriedOrders = () =>
    new Set(queryTradeInfo.mock.calls.map(([no]) => no.split('-')[0]));
  const cancelled = (call: number) =>
    ordersService.cancelOrders.mock.calls[call][0] as string[];

  return {
    cancelled,
    ordersService,
    queriedOrders,
    queryTrade,
    queryTradeInfo,
    service,
  };
};

describe('EcpayUnpaidOrderReconcileService', () => {
  it('站內付的付款嘗試改用站內付查詢，已付款就以查到的手續費認列', async () => {
    const { cancelled, ordersService, queryTrade, queryTradeInfo, service } =
      setup([candidateOf('a', 2, LONG_AGO, 'embedded')], ['a-1']);
    ordersService.recordPaymentResult.mockResolvedValue('handled');

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo).not.toHaveBeenCalled();
    expect(queryTrade.mock.calls.map(([no]) => no)).toEqual(['a-0', 'a-1']);
    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith({
      MerchantTradeNo: 'a-1',
      PaymentDate: '2026/01/01 12:00:00',
      PaymentTypeChargeFee: '3.3',
      RtnCode: '1',
      TradeAmt: '100',
      TradeNo: 'e',
    });
    expect(cancelled(0)).toEqual([]);
  });

  it('查到已付款但訂單不能認列時記為已處理，接著查其他付款嘗試，這輪不取消', async () => {
    const { cancelled, ordersService, queryTradeInfo, service } = setup(
      [candidateOf('a', 2)],
      ['a-0'],
    );
    ordersService.recordPaymentResult.mockResolvedValue('refundPending');

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual(['a-0', 'a-1']);
    expect(cancelled(0)).toEqual([]);
  });

  it('站內付查到未付款且過了付款期限的寬限才取消', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { cancelled, service } = setup([
      candidateOf('a', 1, LONG_AGO, 'embedded'),
      candidateOf('b', 1, new Date(), 'embedded'),
    ]);

    await service.reconcileExpiredUnpaidOrders();
    vi.useRealTimers();

    expect(cancelled(0)).toEqual(['a']);
  });

  it.each([
    { paymentDate: '', settled: true, expected: ['a'] },
    { paymentDate: '', settled: false, expected: [] },
    { paymentDate: '2026/01/01 12:00:00', settled: true, expected: [] },
  ])(
    '綠界回傳未知狀態時，沒有付款時間且等候期已過才取消：付款時間「$paymentDate」、等候期已過 $settled',
    async ({ paymentDate, settled, expected }) => {
      const { cancelled, ordersService, queryTrade, service } = setup([]);
      ordersService.findOrdersToReconcile.mockResolvedValue([
        {
          ...candidateOf('a', 0),
          attempts: [
            {
              integration: 'embedded',
              merchantTradeNo: 'a-0',
              paymentRequestedAt: new Date(
                Date.now() - (settled ? 41 : 10) * 60_000,
              ),
            },
          ],
        },
      ]);
      queryTrade.mockResolvedValue({
        MerchantTradeNo: 'a-0',
        PaymentDate: paymentDate,
        PaymentTypeChargeFee: '2.1025',
        TradeAmt: '45',
        TradeNo: 'e',
        TradeStatus: '10100284',
      });

      await service.reconcileExpiredUnpaidOrders();

      expect(cancelled(0)).toEqual(expected);
    },
  );

  it('站內付送出交易未滿 40 分鐘時查到未付款不取消，即使已過付款期限', async () => {
    const { cancelled, ordersService, queryTrade, service } = setup([]);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      {
        ...candidateOf('a', 0),
        attempts: [
          {
            integration: 'embedded',
            merchantTradeNo: 'a-0',
            paymentRequestedAt: new Date(Date.now() - 10 * 60_000),
          },
        ],
      },
      {
        ...candidateOf('b', 0),
        attempts: [
          {
            integration: 'embedded',
            merchantTradeNo: 'b-0',
            paymentRequestedAt: new Date(Date.now() - 41 * 60_000),
          },
        ],
      },
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTrade).toHaveBeenCalledTimes(2);
    expect(cancelled(0)).toEqual(['b']);
  });

  it('Apple Pay 在 Token 有效期內都可能扣款，查到未付款要多等 30 分鐘才取消', async () => {
    const { cancelled, ordersService, service } = setup([]);
    const requested = (id: string, minutesAgo: number) => ({
      ...candidateOf(id, 0),
      attempts: [
        {
          integration: 'embedded',
          merchantTradeNo: `${id}-0`,
          paymentRequestedAt: new Date(Date.now() - minutesAgo * 60_000),
        },
      ],
      paymentMethod: 'ApplePay',
    });
    ordersService.findOrdersToReconcile.mockResolvedValue([
      requested('a', 69),
      requested('b', 71),
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(cancelled(0)).toEqual(['b']);
  });

  it('連續查證失敗的錯誤紀錄註明用的是哪個查詢 API', async () => {
    const { queryTrade, queryTradeInfo, service } = setup([
      candidateOf('a', 1, LONG_AGO, 'embedded'),
      candidateOf('b', 1),
    ]);
    queryTrade.mockRejectedValue(new Error('down'));
    queryTradeInfo.mockRejectedValue(new Error('down'));
    const error = vi
      .spyOn(service['logger'], 'error')
      .mockImplementation(() => undefined);
    vi.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

    for (let i = 0; i < 3; i++) await service.reconcileExpiredUnpaidOrders();

    expect(error.mock.calls.map(([message]) => message)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/c-a .*站內付查詢訂單/),
        expect.stringMatching(/c-b .*全方位金流 QueryTradeInfo/),
      ]),
    );
  });

  it('站內付查詢失敗時不取消也不結案，下一輪再查', async () => {
    const { cancelled, ordersService, queryTrade, service } = setup([
      candidateOf('a', 1, LONG_AGO, 'embedded'),
      candidateOf('b', 1),
    ]);
    queryTrade.mockRejectedValueOnce(new Error('找不到對應的訂單'));

    await service.reconcileExpiredUnpaidOrders();

    expect(cancelled(0)).toEqual(['b']);
    expect(ordersService.markReconciled.mock.calls[0][0]).toEqual([]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTrade).toHaveBeenCalledTimes(2);
    expect(cancelled(1)).toEqual(['b', 'a']);
  });

  it('沒送出建立交易的站內付嘗試不查詢，視為未付款，過了付款期限的寬限才取消', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const unrequested = (id: string, paymentDeadline: Date) => ({
      ...candidateOf(id, 0, paymentDeadline),
      attempts: [
        {
          integration: 'embedded' as const,
          merchantId: null,
          merchantTradeNo: `${id}-0`,
          paymentRequestedAt: null,
        },
      ],
    });
    const { cancelled, queryTrade, queryTradeInfo, service, ordersService } =
      setup([]);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      unrequested('a', LONG_AGO),
      unrequested('b', new Date()),
      {
        ...unrequested('c', LONG_AGO),
        orderStatus: 'OrderProblem',
      },
    ]);

    await service.reconcileExpiredUnpaidOrders();
    vi.useRealTimers();

    expect(queryTrade).not.toHaveBeenCalled();
    expect(queryTradeInfo).not.toHaveBeenCalled();
    expect(cancelled(0)).toEqual(['a']);
    expect(ordersService.markReconciled.mock.calls[0][0]).toEqual(['c']);
  });

  it('同一張訂單有沒送出的站內付嘗試時，只查其他嘗試，全部未付款才取消', async () => {
    const { cancelled, queryTrade, queryTradeInfo, service, ordersService } =
      setup([]);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      {
        ...candidateOf('a', 0),
        attempts: [
          {
            integration: 'embedded',
            merchantTradeNo: 'a-0',
            paymentRequestedAt: null,
          },
          {
            integration: 'aio',
            merchantTradeNo: 'a-1',
            paymentRequestedAt: null,
          },
        ],
      },
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTrade).not.toHaveBeenCalled();
    expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual(['a-1']);
    expect(cancelled(0)).toEqual(['a']);
  });

  it('同一張訂單的兩種付款嘗試各用自己的查詢 API', async () => {
    const { queryTrade, queryTradeInfo, service, ordersService } = setup([]);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      {
        ...candidateOf('a', 0),
        attempts: [
          {
            integration: 'embedded',
            merchantTradeNo: 'a-0',
            paymentRequestedAt: LONG_AGO,
          },
          {
            integration: 'aio',
            merchantTradeNo: 'a-1',
            paymentRequestedAt: null,
          },
        ],
      },
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTrade.mock.calls.map(([no]) => no)).toEqual(['a-0']);
    expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual(['a-1']);
  });

  it('每輪查詢綠界的次數有上限，不論每張訂單有幾次付款嘗試', async () => {
    const { cancelled, queryTradeInfo, service } = setup([
      candidateOf('a', 10),
      candidateOf('b', 10),
      candidateOf('c', 10),
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo).toHaveBeenCalledTimes(20);
    expect(cancelled(0)).toEqual(['a', 'b']);
  });

  it('剩餘額度查不完一張訂單的嘗試時跳過，下一輪優先查它', async () => {
    const { cancelled, ordersService, queriedOrders, queryTradeInfo, service } =
      setup([candidateOf('a', 15), candidateOf('b', 10), candidateOf('c', 5)]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queriedOrders()).toEqual(new Set(['a', 'c']));
    expect(cancelled(0)).toEqual(['a', 'c']);

    ordersService.findOrdersToReconcile.mockResolvedValue([
      candidateOf('b', 10),
      candidateOf('d', 15),
    ]);
    queryTradeInfo.mockClear();

    await service.reconcileExpiredUnpaidOrders();

    expect(queriedOrders()).toEqual(new Set(['b']));
    expect(cancelled(1)).toEqual(['b']);
  });

  it('沒結案的訂單輪流查，不會讓排在前面的訂單一直佔掉額度', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { cancelled, queriedOrders, queryTradeInfo, service } = setup(
      ['a', 'b', 'c'].map((id) => candidateOf(id, 10, new Date())),
      [],
      ECPAY_TRADE_STATUS.Unpaid,
    );

    await service.reconcileExpiredUnpaidOrders();
    expect(queriedOrders()).toEqual(new Set(['a', 'b']));

    queryTradeInfo.mockClear();
    vi.advanceTimersByTime(5 * 60_000);
    await service.reconcileExpiredUnpaidOrders();
    vi.useRealTimers();

    expect(queryTradeInfo.mock.calls[0][0]).toBe('c-0');
    expect(queriedOrders()).toEqual(new Set(['a', 'c']));
    expect(cancelled(1)).toEqual([]);
  });

  it('付款嘗試超過每輪額度的訂單分輪接著查較舊的，查到最舊那筆付了款', async () => {
    const { cancelled, ordersService, queryTradeInfo, service } = setup(
      [candidateOf('a', 25)],
      ['a-24'],
    );

    await service.reconcileExpiredUnpaidOrders();
    expect(queryTradeInfo).toHaveBeenCalledTimes(20);
    expect(cancelled(0)).toEqual([]);

    queryTradeInfo.mockClear();
    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual([
      'a-20',
      'a-21',
      'a-22',
      'a-23',
      'a-24',
    ]);
    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith(
      expect.objectContaining({
        MerchantTradeNo: 'a-24',
        PaymentTypeChargeFee: '3',
      }),
    );
    expect(cancelled(1)).toEqual([]);
  });

  it('付款嘗試超過每輪額度的訂單全部查過都沒付款才取消', async () => {
    const { cancelled, queryTradeInfo, service } = setup([
      candidateOf('a', 25),
    ]);

    await service.reconcileExpiredUnpaidOrders();
    expect(cancelled(0)).toEqual([]);

    await service.reconcileExpiredUnpaidOrders();
    expect(cancelled(1)).toEqual(['a']);
    expect(new Set(queryTradeInfo.mock.calls.map(([no]) => no)).size).toBe(25);
    expect(queryTradeInfo).toHaveBeenCalledTimes(25);
  });

  it('付款嘗試從新到舊查，查到已付款就停', async () => {
    const { queryTradeInfo, service } = setup([candidateOf('a', 5)], ['a-0']);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo).toHaveBeenCalledTimes(1);
  });

  it('綠界已付款但無法自動認列的訂單不取消', async () => {
    const { cancelled, ordersService, service } = setup(
      [candidateOf('a', 3)],
      ['a-1'],
    );

    await service.reconcileExpiredUnpaidOrders();

    expect(ordersService.recordPaymentResult).toHaveBeenCalledOnce();
    expect(cancelled(0)).toEqual([]);
    expect(ordersService.markReconciled).toHaveBeenCalledWith([]);
  });

  it('已取消的訂單在待付款訂單之後查，查完沒付款就結案、不再取消一次', async () => {
    const { cancelled, ordersService, queryTradeInfo, service } = setup([]);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      { ...candidateOf('x', 1), orderStatus: 'OrderCancelled' },
      candidateOf('a', 1),
    ]);

    await service.reconcileExpiredUnpaidOrders();

    expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual(['a-0', 'x-0']);
    expect(cancelled(0)).toEqual(['a']);
    expect(ordersService.markReconciled).toHaveBeenCalledWith(['x']);
  });

  it('已取消的訂單查到已付款時交給認列，標記待退回後不結案', async () => {
    const { ordersService, service } = setup([], ['x-0']);
    ordersService.findOrdersToReconcile.mockResolvedValue([
      { ...candidateOf('x', 1), orderStatus: 'OrderCancelled' },
    ]);
    ordersService.recordPaymentResult.mockResolvedValue('refundPending');

    await service.reconcileExpiredUnpaidOrders();

    expect(ordersService.recordPaymentResult).toHaveBeenCalledWith(
      expect.objectContaining({ MerchantTradeNo: 'x-0', RtnCode: '1' }),
    );
    expect(ordersService.markReconciled).toHaveBeenCalledWith([]);
  });

  it.each([
    ['剛送出、還查不到交易', 5, ECPAY_TRADE_STATUS.NotFound, []],
    ['綠界確定交易失敗', 5, ECPAY_TRADE_STATUS.Failed, ['a']],
    ['超過 40 分鐘仍未付款', 41, ECPAY_TRADE_STATUS.Unpaid, ['a']],
  ])(
    '共享點餐先保留的訂單，另一筆付款%s',
    async (_, minutes, status, cancelledIds) => {
      const held = candidateOf('a', 2, new Date(Date.now() + 60 * 60 * 1000));
      held.isHeld = true;
      held.attempts[0].failedAt = new Date();
      held.attempts[1].createdAt = new Date(Date.now() - minutes * 60 * 1000);
      const { cancelled, queryTradeInfo, service } = setup([held], [], status);

      await service.reconcileExpiredUnpaidOrders();

      expect(queryTradeInfo.mock.calls.map(([no]) => no)).toEqual(['a-1']);
      expect(cancelled(0)).toEqual(cancelledIds);
    },
  );
});
