import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  createInvoiceMerchants,
  createMerchantSettings,
  STORE_CREDENTIALS,
  TEST_INVOICE_CREDENTIALS,
} from '../../test/ecpay-merchants.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { GetIssueListEcpayInvoice } from '../ecpay/dto/get-issue-list-ecpay.dto.js';
import type { EcpayGetIssueListService } from '../ecpay/services/ecpay-get-issue-list.service.js';
import { EcpayRejectedError } from '../ecpay/utils/ecpay.js';

import { InvoicePeriodReportService } from './invoice-period-report.service.js';
import { InvoiceReconciliationService } from './invoice-reconciliation.service.js';

describe('InvoiceReconciliationService.reconcile', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: InvoiceReconciliationService;
  let report: InvoicePeriodReportService;
  const listIssued = vi.fn<EcpayGetIssueListService['listIssued']>();
  const logged = vi.spyOn(Logger.prototype, 'error');
  const warned = vi.spyOn(Logger.prototype, 'warn');
  // 台灣時間 2026-12-10 05:35
  const now = new Date('2026-12-09T21:35:00Z');

  const listed = (
    number: string,
    createdAt: string,
    overrides: Partial<GetIssueListEcpayInvoice> = {},
  ): GetIssueListEcpayInvoice => ({
    IIS_Create_Date: createdAt,
    IIS_Invalid_Status: '0',
    IIS_Issue_Status: '1',
    IIS_Number: number,
    IIS_Relate_Number: `relate-${number}`,
    IIS_Sales_Amount: 105,
    ...overrides,
  });

  const addInvoice = async (
    number: string | null,
    issuedAt: string | null,
    {
      status = 'issued',
      store = 'org',
      subtotal = 105,
      relateNumber = `relate-${number}`,
    } = {},
  ) => {
    const id = number ?? relateNumber;
    await client.query(
      `insert into "order" (id, customer, mode, order_number, confirmation_number, payment_method, seller_id, subtotal) values ($1, '{"name":"客人"}', 'counter', '1', $2, 'Cash', $3, $4)`,
      [id, `BIRU-${id}`, store, subtotal],
    );
    await client.query(
      `insert into invoice (id, order_id, type, status, invoice_number, relate_number, invoice_date) values ($1, $1, 'personal', $2, $3, $4, $5)`,
      [id, status, number, relateNumber, issuedAt],
    );
  };

  const listOnce = (
    current: GetIssueListEcpayInvoice[],
    previous: GetIssueListEcpayInvoice[] = [],
  ) =>
    listIssued.mockResolvedValueOnce(current).mockResolvedValueOnce(previous);

  const reconciliationOf = async (store = 'org', period = '2026-11') =>
    (
      await report.getInvoicePeriodReport(
        [{ id: store, name: store, slug: store }],
        period,
      )
    ).reconciliation;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new InvoiceReconciliationService(
      db,
      {
        listIssued,
      } as unknown as EcpayGetIssueListService,
      createInvoiceMerchants(db, 'Test'),
    );
    report = new InvoicePeriodReportService(db);

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('quiet', 'Quiet', 'quiet', now(), 'TW', '桃園市', '大園區', '中正東路一段');`,
    );
  }, 60_000);

  afterAll(async () => {
    logged.mockRestore();
    warned.mockRestore();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate invoice_reconciliation, "order" cascade');
    listIssued.mockReset().mockResolvedValue([]);
    logged.mockReset();
    warned.mockReset();
  });

  it('查本期到昨天與整個前一期，前後各多一天；兩邊一致時只存張數與金額', async () => {
    await addInvoice('AB1', '2026-11-05T02:00:00', { subtotal: 104.6 });
    await addInvoice('AB2', '2026-11-06T02:00:00', { status: 'voided' });
    listOnce([
      listed('AB1', '2026-11-05 10:00:00'),
      listed('AB2', '2026-11-06 10:00:00', { IIS_Invalid_Status: '1' }),
    ]);

    expect(await service.reconcile(now)).toBe(0);

    expect(listIssued.mock.calls).toEqual([
      [TEST_INVOICE_CREDENTIALS, '2026-10-31', '2026-12-10'],
      [TEST_INVOICE_CREDENTIALS, '2026-08-31', '2026-11-01'],
    ]);
    expect(await reconciliationOf()).toEqual({
      checkedThrough: '2026-12-09',
      checkedAt: now,
      biruCount: 1,
      biruAmount: 105,
      ecpayCount: 1,
      ecpayAmount: 105,
      differences: [],
    });
    const nothingIssued = { biruCount: 0, ecpayCount: 0, differences: [] };
    expect(await reconciliationOf('org', '2026-09')).toMatchObject(
      nothingIssued,
    );
    expect(await reconciliationOf('quiet')).toMatchObject(nothingIssued);
    expect(logged).not.toHaveBeenCalled();
  });

  it('期別第一天只核對前一期，核對到期末', async () => {
    await addInvoice('AB1', '2026-12-31T15:59:59');
    listOnce([listed('AB1', '2026-12-31 23:59:59')]);

    await service.reconcile(new Date('2026-12-31T21:35:00Z'));

    expect(listIssued.mock.calls).toEqual([
      [TEST_INVOICE_CREDENTIALS, '2026-10-31', '2027-01-01'],
    ]);
    expect(await reconciliationOf()).toMatchObject({
      checkedThrough: '2026-12-31',
      biruCount: 1,
      ecpayCount: 1,
    });
  });

  it('列出四種差異，同一張可以同時金額與狀態不同', async () => {
    await addInvoice('AB1', '2026-11-05T02:00:00');
    await addInvoice('AB2', '2026-11-05T02:00:00', { status: 'voided' });
    await addInvoice('AB3', '2026-11-05T02:00:00');
    await addInvoice(null, null, { status: 'issuing', relateNumber: 'stuck' });
    listOnce([
      listed('AB2', '2026-11-05 10:00:00', { IIS_Sales_Amount: 100 }),
      listed('AB3', '2026-11-05 10:00:00', { IIS_Issue_Status: '0' }),
      listed('AB4', '2026-11-05 10:00:00', { IIS_Relate_Number: 'stuck' }),
      listed('AB5', '2026-11-05 10:00:00', { IIS_Issue_Status: '0' }),
    ]);

    expect(await service.reconcile(now)).toBe(5);

    const ab2 = {
      invoiceNumber: 'AB2',
      orderId: 'AB2',
      confirmationNumber: 'BIRU-AB2',
      biruAmount: 105,
      ecpayAmount: 100,
      biruVoided: true,
      ecpayVoided: false,
    };
    expect(await reconciliationOf()).toMatchObject({
      biruCount: 2,
      biruAmount: 210,
      ecpayCount: 2,
      ecpayAmount: 205,
      differences: [
        {
          kind: 'missingInEcpay',
          invoiceNumber: 'AB1',
          orderId: 'AB1',
          confirmationNumber: 'BIRU-AB1',
          biruAmount: 105,
          ecpayAmount: null,
          biruVoided: false,
          ecpayVoided: null,
        },
        { kind: 'amountMismatch', ...ab2 },
        { kind: 'statusMismatch', ...ab2 },
        {
          kind: 'statusMismatch',
          invoiceNumber: 'AB3',
          biruVoided: false,
          ecpayVoided: true,
        },
        {
          kind: 'missingInBiru',
          invoiceNumber: 'AB4',
          orderId: 'stuck',
          confirmationNumber: 'BIRU-stuck',
          biruAmount: null,
          ecpayAmount: 105,
          biruVoided: null,
          ecpayVoided: false,
        },
      ],
    });
  });

  it('註銷後以同號重開時以重開的為準', async () => {
    await addInvoice('AB1', '2026-11-05T02:00:00');
    listOnce([
      listed('AB1', '2026-11-05 11:00:00'),
      listed('AB1', '2026-11-05 10:00:00', { IIS_Issue_Status: '0' }),
    ]);

    expect(await service.reconcile(now)).toBe(0);
  });

  it('兩邊開立時間跨日時不誤報，以 Biru 的開立日歸期', async () => {
    await addInvoice('AB1', '2026-10-31T15:59:59');
    await addInvoice('AB2', '2026-10-31T16:00:00');
    await addInvoice('AB3', '2026-12-09T15:59:59');
    await addInvoice('AB4', '2026-12-09T16:00:00');
    const previousEnd = listed('AB2', '2026-10-31 23:59:59');
    const currentStart = listed('AB1', '2026-11-01 00:00:00');
    listOnce(
      [
        listed('AB3', '2026-12-10 00:00:00'),
        listed('AB4', '2026-12-09 23:59:59'),
        listed('AB5', '2026-12-10 00:00:00'),
        currentStart,
        previousEnd,
      ],
      [currentStart, previousEnd],
    );

    expect(await service.reconcile(now)).toBe(0);
    expect(await reconciliationOf()).toMatchObject({
      biruCount: 2,
      ecpayCount: 2,
    });
    expect(await reconciliationOf('org', '2026-09')).toMatchObject({
      checkedThrough: '2026-10-31',
      biruCount: 1,
      ecpayCount: 1,
    });
  });

  it('依訂單歸到各門市；對不到訂單的列在每間門市，不計入張數', async () => {
    await addInvoice('AB1', '2026-11-05T02:00:00');
    await addInvoice('AB2', '2026-11-05T02:00:00', { store: 'other' });
    await addInvoice(null, null, { status: 'pending', relateNumber: 'none' });
    await client.exec('update invoice set relate_number = null');
    listOnce([
      listed('AB1', '2026-11-05 10:00:00'),
      listed('AB2', '2026-11-05 10:00:00', { IIS_Sales_Amount: 90 }),
      listed('AB3', '2026-11-05 10:00:00', {
        IIS_Relate_Number: null as unknown as string,
      }),
    ]);

    await service.reconcile(now);

    const unmatched = { kind: 'missingInBiru', orderId: null };
    expect(await reconciliationOf()).toMatchObject({
      ecpayCount: 1,
      ecpayAmount: 105,
      differences: [unmatched],
    });
    expect(await reconciliationOf('other')).toMatchObject({
      ecpayCount: 1,
      ecpayAmount: 90,
      differences: [{ kind: 'amountMismatch' }, unmatched],
    });
    expect(await reconciliationOf('quiet')).toMatchObject({
      biruCount: 0,
      ecpayCount: 0,
      differences: [unmatched],
    });
  });

  it('重跑時覆蓋上一次的結果，差異消失的門市也會清掉', async () => {
    listOnce([listed('AB1', '2026-11-05 10:00:00')]);
    expect(await service.reconcile(now)).toBe(3);

    await addInvoice('AB1', '2026-11-05T02:00:00');
    listOnce([listed('AB1', '2026-11-05 10:00:00')]);
    const later = new Date('2026-12-10T21:35:00Z');
    expect(await service.reconcile(later)).toBe(0);

    for (const store of ['org', 'quiet'])
      expect(await reconciliationOf(store)).toMatchObject({
        checkedThrough: '2026-12-10',
        checkedAt: later,
        differences: [],
      });
  });

  it('查詢失敗時保留上一次的結果，另一期照常核對', async () => {
    await addInvoice('AB1', '2026-11-05T02:00:00');
    await addInvoice('AA1', '2026-10-05T02:00:00');
    listOnce([listed('AB1', '2026-11-05 10:00:00')]);
    await service.reconcile(now);
    const before = await reconciliationOf();
    logged.mockReset();

    const error = new EcpayRejectedError('系統忙碌');
    listIssued
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce([listed('AA1', '2026-10-05 10:00:00')]);
    await service.reconcile(new Date('2026-12-10T21:35:00Z'));

    expect(await reconciliationOf()).toEqual(before);
    expect(await reconciliationOf('org', '2026-09')).toMatchObject({
      ecpayCount: 1,
      differences: [],
    });
    expect(logged.mock.calls).toEqual([
      [
        `和綠界核對特店 ${TEST_INVOICE_CREDENTIALS.merchantId} 2026-11 期發票失敗`,
        error,
      ],
    ]);
  });

  describe('門市用自己的特店', () => {
    const NEW_MERCHANT = { ...STORE_CREDENTIALS, merchantId: '3085340' };
    let production: InvoiceReconciliationService;

    beforeAll(async () => {
      vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
      vi.stubEnv(
        'FIELD_ENCRYPTION_KEYS',
        `v2:${Buffer.alloc(32, 2).toString('base64')}`,
      );
      production = new InvoiceReconciliationService(
        db,
        { listIssued } as unknown as EcpayGetIssueListService,
        createInvoiceMerchants(db),
      );
      const settings = createMerchantSettings(db);
      await settings.setMerchant('org', 'invoice', STORE_CREDENTIALS);
      await settings.setMerchant('org', 'invoice', NEW_MERCHANT);
      await settings.setMerchant('other', 'invoice', STORE_CREDENTIALS);
    });

    afterAll(() => {
      vi.unstubAllEnvs();
    });

    beforeEach(async () => {
      await addInvoice('AB1', '2026-11-05T02:00:00');
      await addInvoice('AB2', '2026-11-06T02:00:00');
      await addInvoice('AB3', '2026-11-06T02:00:00', { store: 'other' });
      await client.query(
        `update invoice set merchant_id = case id when 'AB2' then $1 else $2 end`,
        [NEW_MERCHANT.merchantId, STORE_CREDENTIALS.merchantId],
      );
    });

    const respond = (
      lists: Record<string, GetIssueListEcpayInvoice[] | null>,
    ) =>
      listIssued.mockImplementation(({ merchantId }, begin) => {
        const list = begin === '2026-10-31' ? lists[merchantId] : [];

        return list ? Promise.resolve(list) : Promise.reject(new Error('500'));
      });

    it('各特店分開核對，期中換過特店的門市合併計算，對不到的只列給用那個特店的門市', async () => {
      respond({
        [NEW_MERCHANT.merchantId]: [
          listed('AB2', '2026-11-06 10:00:00'),
          listed('ZZ9', '2026-11-06 10:00:00'),
        ],
        [STORE_CREDENTIALS.merchantId]: [
          listed('AB1', '2026-11-05 10:00:00'),
          listed('AB3', '2026-11-06 10:00:00'),
        ],
      });

      expect(await production.reconcile(now)).toBe(1);

      expect(await reconciliationOf()).toMatchObject({
        biruCount: 2,
        ecpayCount: 2,
        differences: [{ kind: 'missingInBiru', invoiceNumber: 'ZZ9' }],
      });
      expect(await reconciliationOf('other')).toMatchObject({
        biruCount: 1,
        ecpayCount: 1,
        differences: [],
      });
      expect(await reconciliationOf('quiet')).toBeNull();
    });

    it('一個特店查詢失敗時，只存沒用到它的門市', async () => {
      respond({
        [NEW_MERCHANT.merchantId]: null,
        [STORE_CREDENTIALS.merchantId]: [
          listed('AB1', '2026-11-05 10:00:00'),
          listed('AB3', '2026-11-06 10:00:00'),
        ],
      });

      await production.reconcile(now);

      expect(await reconciliationOf()).toBeNull();
      expect(await reconciliationOf('other')).toMatchObject({ ecpayCount: 1 });
      expect(logged).toHaveBeenCalledTimes(1);
    });
  });

  it('綠界拒絕且期內 Biru 沒有發票時視為沒有資料，只記警告', async () => {
    listIssued.mockRejectedValue(new EcpayRejectedError('查無資料'));

    expect(await service.reconcile(now)).toBe(0);

    expect(await reconciliationOf()).toBeNull();
    expect(warned).toHaveBeenCalledTimes(2);
    expect(logged).not.toHaveBeenCalled();
  });
});
