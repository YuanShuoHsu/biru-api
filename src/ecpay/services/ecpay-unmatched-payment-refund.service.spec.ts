import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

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
  const refund = vi.fn();
  const queryCreditDetail = vi.fn();
  const doAction = { isAvailable: true, refund };
  const creditDetail = { isAvailable: true, queryCreditDetail };

  const service = () =>
    new EcpayUnmatchedPaymentRefundService(
      db,
      doAction as unknown as EcpayDoActionService,
      creditDetail as unknown as EcpayQueryCreditDetailService,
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
    { authorizationNo = 'g1', refundError = null as string | null } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', $1, 'OrderProcessing', $2, 'org', 100)`,
      [merchantTradeNo, paymentMethod],
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, trade_no, authorization_no, paid_amount, refund_status, refund_reason, refund_error)
       values ($1, $1, 'aio', $2, $3, 100, 'pending', 'duplicate', $4)`,
      [merchantTradeNo, `t-${merchantTradeNo}`, authorizationNo, refundError],
    );
  };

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
    await client.exec('truncate "order" cascade');
    refund.mockReset().mockResolvedValue({ RtnCode: '1', RtnMsg: '成功' });
    queryCreditDetail.mockReset();
    doAction.isAvailable = true;
  });

  it('信用卡款項全額退刷並記下退回時間', async () => {
    await insertPending('card', 'Credit');

    await service().refundPending();

    expect(refund).toHaveBeenCalledWith({
      amount: 100,
      merchantTradeNo: 'card',
      tradeNo: 't-card',
    });
    expect(await stateOf('card')).toEqual({
      refund_error: null,
      refund_status: 'refunded',
      refunded_at: expect.any(Date),
    });
  });

  it('沒有退款 API 的付款方式改為手動退款，不送退刷', async () => {
    await insertPending('jko', 'Jkopay');

    await service().refundPending();

    expect(refund).not.toHaveBeenCalled();
    expect(await stateOf('jko')).toMatchObject({ refund_status: 'manual' });
  });

  it('綠界拒絕時記為失敗與原因，不重試', async () => {
    await insertPending('rejected', 'ApplePay');
    refund.mockRejectedValue(new Error('交易已關帳無法退刷'));

    await service().refundPending();
    await service().refundPending();

    expect(refund).toHaveBeenCalledOnce();
    expect(await stateOf('rejected')).toMatchObject({
      refund_error: '交易已關帳無法退刷',
      refund_status: 'failed',
    });
  });

  it('結果不明時維持待退回，下一輪只查證、不重送', async () => {
    await insertPending('unknown', 'Credit');
    refund.mockRejectedValue(new EcpayResultUnknownError(new Error('timeout')));
    queryCreditDetail.mockResolvedValue({
      RtnMsg: '',
      RtnValue: { amount: '100', clsamt: '0', status: '已關帳' },
    });

    const instance = service();
    await instance.refundPending();
    await instance.refundPending();

    expect(refund).toHaveBeenCalledOnce();
    expect(queryCreditDetail).toHaveBeenCalledWith({
      amount: 100,
      authorizationNo: 'g1',
    });
    expect(await stateOf('unknown')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('查證確定沒退成時清掉送出標記，下一輪才重送', async () => {
    await insertPending('not-refunded', 'Credit', {
      refundError: '退刷已送出，等待綠界回覆',
    });
    queryCreditDetail.mockResolvedValue({
      RtnMsg: '',
      RtnValue: { amount: '100', clsamt: '100', status: '已關帳' },
    });

    const instance = service();
    await instance.refundPending();
    expect(refund).not.toHaveBeenCalled();
    expect(await stateOf('not-refunded')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });

    await instance.refundPending();
    expect(refund).toHaveBeenCalledOnce();
    expect(await stateOf('not-refunded')).toMatchObject({
      refund_status: 'refunded',
    });
  });

  it('無法查證（沒有授權碼）時保持原狀，不重送', async () => {
    await insertPending('no-gwsr', 'Credit', {
      authorizationNo: null as unknown as string,
      refundError: '退刷已送出，等待綠界回覆',
    });

    await service().refundPending();

    expect(refund).not.toHaveBeenCalled();
    expect(queryCreditDetail).not.toHaveBeenCalled();
    expect(await stateOf('no-gwsr')).toMatchObject({
      refund_status: 'pending',
    });
  });

  it('綠界測試環境不能退刷時維持待退回', async () => {
    await insertPending('test-mode', 'Credit');
    doAction.isAvailable = false;

    await service().refundPending();

    expect(refund).not.toHaveBeenCalled();
    expect(await stateOf('test-mode')).toMatchObject({
      refund_error: null,
      refund_status: 'pending',
    });
  });
});
