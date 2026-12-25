import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  BRAND_CREDENTIALS,
  createPaymentMerchants,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import {
  EcpayResultUnknownError,
  type EcpayDoActionService,
} from './ecpay-do-action.service.js';
import type { EcpayQueryCreditDetailService } from './ecpay-query-credit-detail.service.js';
import { EcpayUnmatchedPaymentRefundService } from './ecpay-unmatched-payment-refund.service.js';

vi.mock('../utils/ecpay.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/ecpay.js')>()),
  sleep: () => Promise.resolve(),
}));

describe('EcpayUnmatchedPaymentRefundService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  const execute = vi.fn();
  const queryCreditDetail = vi.fn();
  const doAction = { isAvailable: true, execute };
  const creditDetail = { isAvailable: vi.fn(() => true), queryCreditDetail };

  const service = () =>
    new EcpayUnmatchedPaymentRefundService(
      db,
      doAction as unknown as EcpayDoActionService,
      creditDetail as unknown as EcpayQueryCreditDetailService,
      createPaymentMerchants(db),
    );

  const stateOf = async (merchantTradeNo: string) =>
    (
      await client.query<{
        refund_error: string | null;
        refund_status: string | null;
        refunded_at: Date | null;
      }>(
        'select refund_status, refund_error, refunded_at from ecpay_payment_attempt where merchant_trade_no = $1',
        [merchantTradeNo],
      )
    ).rows[0];

  const insertPending = async (
    merchantTradeNo: string,
    paymentMethod: string,
    {
      authorizationNo = 'g1' as string | null,
      paidAt = '2026-12-01T04:00:00Z',
      refundError = null as string | null,
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', $1, 'OrderProcessing', $2, 'org', 100)`,
      [merchantTradeNo, paymentMethod],
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, trade_no, authorization_no, paid_amount, paid_at, refund_status, refund_reason, refund_error)
       values ($1, $1, 'aio', $2, $3, 100, $4, 'pending', 'duplicate', $5)`,
      [
        merchantTradeNo,
        `t-${merchantTradeNo}`,
        authorizationNo,
        paidAt,
        refundError,
      ],
    );
  };

  const detail = (status: string, clsamt: string) => ({
    RtnMsg: '',
    RtnValue: { amount: '100', close_data: null, clsamt, status },
  });
  const captured = detail('已關帳', '100');
  const refunded = detail('已關帳', '0');

  const actions = () => execute.mock.calls.map(([action]: unknown[]) => action);

  beforeAll(async () => {
    client = createPGlite();
    const drizzleDb = drizzle(client, { schema });
    await migrate(drizzleDb, { migrationsFolder: './drizzle' });
    db = drizzleDb as unknown as DrizzleDB;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({
      now: new Date('2026-12-22T04:00:00Z'),
      toFake: ['Date'],
    });
    await client.exec('truncate "order" cascade');
    execute.mockReset().mockResolvedValue({ RtnCode: '1', RtnMsg: '成功' });
    queryCreditDetail.mockReset().mockResolvedValue(captured);
    creditDetail.isAvailable.mockReturnValue(true);
    doAction.isAvailable = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('已關帳的信用卡款項全額退刷並記下退回時間', async () => {
    await insertPending('card', 'Credit');

    await service().refundPending();

    expect(queryCreditDetail).toHaveBeenCalledWith(
      { amount: 100, authorizationNo: 'g1' },
      BRAND_CREDENTIALS,
    );
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      'R',
      { amount: 100, merchantTradeNo: 'card', tradeNo: 't-card' },
      BRAND_CREDENTIALS,
    );
    expect(await stateOf('card')).toEqual({
      refund_error: null,
      refund_status: 'refunded',
      refunded_at: expect.any(Date),
    });
  });

  it('當天還沒關帳的款項先取消關帳再放棄，不送退刷', async () => {
    await insertPending('same-day', 'Credit');
    queryCreditDetail.mockResolvedValue(detail('要關帳', '100'));

    await service().refundPending();

    expect(actions()).toEqual(['E', 'N']);
    expect(await stateOf('same-day')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('只有授權的款項直接放棄', async () => {
    await insertPending('authorized', 'Credit');
    queryCreditDetail.mockResolvedValue(detail('已授權', '0'));

    await service().refundPending();

    expect(actions()).toEqual(['N']);
    expect(await stateOf('authorized')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('送出前查到綠界已經退了就直接結案，不再送出', async () => {
    await insertPending('already', 'Credit');
    queryCreditDetail.mockResolvedValue(detail('已取消', '0'));

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(await stateOf('already')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('查到的狀態無法判斷時不送出，維持待退回', async () => {
    await insertPending('unclear', 'Credit');
    queryCreditDetail.mockResolvedValue(detail('已關帳', '40'));

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(await stateOf('unclear')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });
  });

  it('沒有退款 API 的付款方式改為手動退款，不送退刷', async () => {
    await insertPending('jko', 'Jkopay');

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(await stateOf('jko')).toMatchObject({ refund_status: 'manual' });
  });

  it('綠界拒絕且查證仍未退時記為失敗與原因，不重試', async () => {
    await insertPending('rejected', 'ApplePay');
    execute.mockRejectedValue(new Error('餘額不足'));

    await service().refundPending();
    await service().refundPending();

    expect(execute).toHaveBeenCalledOnce();
    expect(queryCreditDetail).toHaveBeenCalledTimes(2);
    expect(await stateOf('rejected')).toMatchObject({
      refund_error: '餘額不足',
      refund_status: 'failed',
    });
  });

  it('綠界拒絕但查證已退時結案，不交給店長', async () => {
    await insertPending('rejected-refunded', 'Credit');
    execute.mockRejectedValue(new Error('已退刷'));
    queryCreditDetail
      .mockResolvedValueOnce(captured)
      .mockResolvedValueOnce(refunded);

    await service().refundPending();

    expect(await stateOf('rejected-refunded')).toMatchObject({
      refund_error: null,
      refund_status: 'refunded',
    });
  });

  it('關帳已取消但放棄被拒時，下一輪只再放棄一次，仍被拒才記失敗', async () => {
    await insertPending('half-done', 'Credit');
    execute.mockImplementation((action: string) =>
      action === 'E'
        ? Promise.resolve({ RtnCode: '1' })
        : Promise.reject(new Error('放棄失敗')),
    );
    queryCreditDetail
      .mockResolvedValueOnce(detail('要關帳', '100'))
      .mockResolvedValue(detail('操作取消', '0'));

    const instance = service();
    await instance.refundPending();
    expect(await stateOf('half-done')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });

    await instance.refundPending();
    expect(actions()).toEqual(['E', 'N', 'N']);
    expect(await stateOf('half-done')).toMatchObject({
      refund_error: '放棄失敗',
      refund_status: 'failed',
    });
  });

  it('結果不明時維持待退回，下一輪只查證、不重送', async () => {
    await insertPending('unknown', 'Credit');
    execute.mockRejectedValue(
      new EcpayResultUnknownError(new Error('timeout')),
    );
    queryCreditDetail
      .mockResolvedValueOnce(captured)
      .mockResolvedValueOnce(refunded);

    const instance = service();
    await instance.refundPending();
    expect(await stateOf('unknown')).toMatchObject({
      refund_error: expect.any(String),
      refund_status: 'pending',
    });
    await instance.refundPending();

    expect(execute).toHaveBeenCalledOnce();
    expect(await stateOf('unknown')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('查證確定沒退成時清掉送出標記，下一輪才重送', async () => {
    await insertPending('not-refunded', 'Credit', {
      refundError: '退刷已送出，等待綠界回覆',
    });

    const instance = service();
    await instance.refundPending();
    expect(execute).not.toHaveBeenCalled();
    expect(await stateOf('not-refunded')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });

    await instance.refundPending();
    expect(execute).toHaveBeenCalledOnce();
    expect(await stateOf('not-refunded')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('無法查證（沒有授權碼）時不重送，改成失敗請店長到綠界後台確認', async () => {
    await insertPending('no-gwsr', 'Credit', {
      authorizationNo: null,
      refundError: '退刷已送出，等待綠界回覆',
    });

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(queryCreditDetail).not.toHaveBeenCalled();
    expect(await stateOf('no-gwsr')).toMatchObject({
      refund_error: '退刷已送出，但查不到結果，請到綠界後台確認有沒有退',
      refund_status: 'failed',
    });
  });

  it('查不到交易狀態時等付款隔日 06:00 關帳後才退刷', async () => {
    creditDetail.isAvailable.mockReturnValue(false);
    await insertPending('blind', 'Credit', { paidAt: '2026-12-21T10:00:00Z' });

    vi.setSystemTime(new Date('2026-12-21T21:59:00Z'));
    await service().refundPending();
    expect(execute).not.toHaveBeenCalled();

    vi.setSystemTime(new Date('2026-12-21T22:00:00Z'));
    await service().refundPending();
    expect(actions()).toEqual(['R']);
    expect(await stateOf('blind')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('綠界自動關帳時段（20:15~20:30）不送出也不查詢', async () => {
    vi.setSystemTime(new Date('2026-12-22T12:20:00Z'));
    await insertPending('capture-window', 'Credit');

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(queryCreditDetail).not.toHaveBeenCalled();
    expect(await stateOf('capture-window')).toMatchObject({
      refund_status: 'pending',
    });
  });

  it('綠界測試環境不能退刷時維持待退回', async () => {
    await insertPending('test-mode', 'Credit');
    doAction.isAvailable = false;

    await service().refundPending();

    expect(execute).not.toHaveBeenCalled();
    expect(await stateOf('test-mode')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });
  });
});
