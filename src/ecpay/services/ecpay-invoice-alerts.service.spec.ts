import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  STORE_CREDENTIALS,
  TEST_INVOICE_CREDENTIALS,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import type { MailsService } from '../../mails/mails.service.js';
import type { NotificationsService } from '../../push/notifications.service.js';

import { EcpayInvoiceAlertsService } from './ecpay-invoice-alerts.service.js';

const NOON = new Date('2026-12-22T04:00:00Z');
const MINUTE_MS = 60_000;

describe('EcpayInvoiceAlertsService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: EcpayInvoiceAlertsService;
  const pushToAdminUsers = vi.fn<NotificationsService['pushToAdminUsers']>();
  const sendInvoiceIssueFailed = vi.fn();
  const sendInvoiceNumberRangeAlert = vi.fn();

  const insertInvoice = async (
    id: string,
    {
      minutesAgo = 0,
      orderStatus = 'OrderProcessing',
      relateNumber = id,
      sellerId = 'org',
      status = 'pending',
    }: {
      minutesAgo?: number;
      orderStatus?: string;
      relateNumber?: string | null;
      sellerId?: string;
      status?: string;
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, payment_date, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', $1, $2, 'Credit', now(), $3, 100)`,
      [id, orderStatus, sellerId],
    );
    await client.query(
      `insert into invoice (id, order_id, type, status, relate_number, updated_at) values ($1, $1, 'personal', $2, $3, $4)`,
      [
        id,
        status,
        relateNumber,
        new Date(Date.now() - minutesAgo * MINUTE_MS)
          .toISOString()
          .replace('Z', ''),
      ],
    );
  };

  const fail = (
    orderId: string,
    previousAttemptAt: Date | null = null,
    rejection: string | null = '5070350 字軌號碼已用完',
    merchantMissing = false,
  ) =>
    service.onIssueFailed({
      merchantMissing,
      orderId,
      previousAttemptAt,
      rejection,
    });

  beforeAll(async () => {
    client = createPGlite();
    const drizzleDb = drizzle(client, { schema });
    await migrate(drizzleDb, { migrationsFolder: './drizzle' });
    db = drizzleDb as unknown as DrizzleDB;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang, role, banned) values
         ('owner', '店長', '店長', 'owner@example.com', 'zh-TW', null, false),
         ('staff', '店員', '店員', 'staff@example.com', 'zh-TW', null, false),
         ('other-owner', '別店店長', '別店店長', 'other@example.com', 'zh-TW', null, false),
         ('banned', '停權', '停權', 'banned@example.com', 'zh-TW', 'admin', true),
         ('platform', '平台', '平台', 'platform@example.com', 'en', 'admin', false);
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-owner', 'org', 'owner', 'owner', now()),
         ('m-staff', 'org', 'staff', 'admin', now()),
         ('m-other', 'other', 'other-owner', 'owner', now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOON, toFake: ['Date'] });
    await client.exec('truncate "order" cascade');
    pushToAdminUsers.mockReset().mockResolvedValue(true);
    sendInvoiceIssueFailed.mockReset().mockResolvedValue(undefined);
    sendInvoiceNumberRangeAlert.mockReset().mockResolvedValue(undefined);
    service = new EcpayInvoiceAlertsService(
      db,
      {
        sendInvoiceIssueFailed,
        sendInvoiceNumberRangeAlert,
      } as unknown as MailsService,
      { pushToAdminUsers } as unknown as NotificationsService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('第一次開立失敗就推播給該店店長與平台管理員，店員、別店店長與停權帳號不會收到', async () => {
    await insertInvoice('A-001');

    await fail('A-001');

    expect(pushToAdminUsers.mock.calls.flatMap(([ids]) => ids).sort()).toEqual([
      'owner',
      'platform',
    ]);
    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['owner'],
      expect.objectContaining({
        args: {
          orderNumber: 'A-001',
          organizationName: 'Biru',
          rejection: '5070350 字軌號碼已用完',
          unissued: '1',
        },
        body: 'push.staff_invoice_failed.body_rejected',
        path: '/orders/list?organization=biru&quickFilterValue=A-001',
        tag: 'invoice-failed:org',
      }),
    );
    expect(sendInvoiceIssueFailed).not.toHaveBeenCalled();
  });

  it('沒有推播訂閱的人改寄 email，其中一人寄失敗不影響其他人', async () => {
    await insertInvoice('A-001', { status: 'issuing' });
    pushToAdminUsers.mockResolvedValue(false);
    sendInvoiceIssueFailed.mockRejectedValueOnce(new Error('smtp'));

    await fail('A-001', null, null);

    expect(pushToAdminUsers.mock.calls[0][1].body).toBe(
      'push.staff_invoice_failed.body',
    );
    expect(sendInvoiceIssueFailed).toHaveBeenCalledTimes(2);
    expect(sendInvoiceIssueFailed).toHaveBeenCalledWith({
      alert: {
        merchantMissing: false,
        orderNumber: 'A-001',
        organizationName: 'Biru',
        rejection: null,
        unissued: 1,
      },
      path: '/orders/list?organization=biru&quickFilterValue=A-001',
      recipient: { email: 'owner@example.com', id: 'owner', lang: 'zh-TW' },
    });
  });

  it('同一間店一小時內連續失敗只通知一次，下一則帶上累計張數；別家店不受影響', async () => {
    await insertInvoice('A-001');
    await insertInvoice('A-002');
    await insertInvoice('B-001', { sellerId: 'other' });

    await Promise.all([fail('A-001'), fail('A-002'), fail('B-001')]);
    expect(
      pushToAdminUsers.mock.calls.filter(([[id]]) => id === 'owner'),
    ).toHaveLength(1);
    expect(
      pushToAdminUsers.mock.calls.filter(([[id]]) => id === 'other-owner'),
    ).toHaveLength(1);

    vi.setSystemTime(NOON.getTime() + 60 * MINUTE_MS);
    await insertInvoice('A-003');
    pushToAdminUsers.mockClear();
    await fail('A-003');

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['owner'],
      expect.objectContaining({
        args: expect.objectContaining({ unissued: '3' }),
        path: '/orders/list?organization=biru',
      }),
    );
  });

  it('累計張數不含還沒試過、正在開立、已全額退款與已開立的發票', async () => {
    await insertInvoice('failed');
    await insertInvoice('stuck', { minutesAgo: 30, status: 'issuing' });
    await insertInvoice('in-flight', { status: 'issuing' });
    await insertInvoice('untried', { relateNumber: null });
    await insertInvoice('returned', { orderStatus: 'OrderReturned' });
    await insertInvoice('issued', { status: 'issued' });

    await fail('failed');

    expect(pushToAdminUsers.mock.calls[0][1].args.unissued).toBe('2');
  });

  it('自動重試又失敗時不再通知，直到跨過隔天早上 9 點才提醒一次', async () => {
    await insertInvoice('A-001');
    const attempt = async (at: string, previous: string) => {
      vi.setSystemTime(new Date(at));
      await fail('A-001', new Date(previous));
    };

    await attempt('2026-12-22T04:10:00Z', '2026-12-22T04:00:00Z');
    await attempt('2026-12-22T16:10:00Z', '2026-12-22T16:00:00Z');
    await attempt('2026-12-23T00:55:00Z', '2026-12-23T00:45:00Z');
    expect(pushToAdminUsers).not.toHaveBeenCalled();

    await attempt('2026-12-23T01:05:00Z', '2026-12-23T00:55:00Z');
    expect(pushToAdminUsers).toHaveBeenCalledTimes(2);

    await attempt('2026-12-23T02:10:00Z', '2026-12-23T02:00:00Z');
    expect(pushToAdminUsers).toHaveBeenCalledTimes(2);
  });

  it('門市沒有設定發票特店時請店長去設定', async () => {
    await insertInvoice('A-001');

    await fail('A-001', null, null, true);

    expect(pushToAdminUsers.mock.calls[0][1].body).toBe(
      'push.staff_invoice_failed.body_merchant_missing',
    );
  });

  it('沒有發票或發票已經開出來的訂單不通知', async () => {
    await insertInvoice('issued', { status: 'issued' });

    await fail('issued');
    await fail('missing');

    expect(pushToAdminUsers).not.toHaveBeenCalled();
  });

  describe('字軌異常', () => {
    const issue = {
      kind: 'low',
      period: '2026/11-12',
      reason: null,
      remaining: 120,
    } as const;

    const store = (id: string, name: string) => ({ closedAt: null, id, name });
    const stores = [store('org', 'Biru'), store('other', 'Other')];
    const storeMerchant = {
      credentials: STORE_CREDENTIALS,
      storeMerchantId: STORE_CREDENTIALS.merchantId,
      stores: [store('org', 'Biru')],
    };

    it('門市自己的特店通知用它的每間門市的店長與平台管理員，各特店分開計算每天一次', async () => {
      const otherMerchant = {
        credentials: { ...STORE_CREDENTIALS, merchantId: '3085340' },
        storeMerchantId: '3085340',
        stores,
      };

      await service.alertNumberRange(storeMerchant, issue, NOON);
      await service.alertNumberRange(storeMerchant, issue, NOON);
      expect(
        pushToAdminUsers.mock.calls.flatMap(([ids]) => ids).sort(),
      ).toEqual(['owner', 'platform']);
      expect(pushToAdminUsers.mock.calls[0][1].args.organizationName).toBe(
        'Biru',
      );

      pushToAdminUsers.mockClear();
      await service.alertNumberRange(otherMerchant, issue, NOON);
      expect(
        pushToAdminUsers.mock.calls.flatMap(([ids]) => ids).sort(),
      ).toEqual(['other-owner', 'owner', 'platform']);
      expect(pushToAdminUsers.mock.calls[0][1]).toMatchObject({
        args: { organizationName: 'Biru、Other' },
        tag: 'invoice-numbers:3085340:low',
      });
    });

    it('同一種情況每天一次，不同情況各自通知', async () => {
      const tags = () =>
        new Set(pushToAdminUsers.mock.calls.map(([, { tag }]) => tag));

      await service.alertNumberRange(storeMerchant, issue, NOON);
      pushToAdminUsers.mockClear();

      await service.alertNumberRange(
        storeMerchant,
        { ...issue, kind: 'exhausted' },
        NOON,
      );
      expect(tags()).toEqual(
        new Set([`invoice-numbers:${STORE_CREDENTIALS.merchantId}:exhausted`]),
      );

      pushToAdminUsers.mockClear();
      await service.alertNumberRange(
        storeMerchant,
        issue,
        new Date(NOON.getTime() + 24 * 60 * MINUTE_MS),
      );
      expect(tags()).toEqual(
        new Set([`invoice-numbers:${STORE_CREDENTIALS.merchantId}:low`]),
      );
    });

    it.each(['exhausted', 'low', 'nextTermMissing', 'syncFailed'] as const)(
      '共用的測試特店不推播也不寄信（%s）',
      async (kind) => {
        pushToAdminUsers.mockResolvedValue(false);

        await service.alertNumberRange(
          {
            credentials: TEST_INVOICE_CREDENTIALS,
            storeMerchantId: null,
            stores,
          },
          { ...issue, kind },
          NOON,
        );

        expect(pushToAdminUsers).not.toHaveBeenCalled();
        expect(sendInvoiceNumberRangeAlert).not.toHaveBeenCalled();
      },
    );

    it('早上 9 點前不通知，沒有推播訂閱時改寄 email', async () => {
      pushToAdminUsers.mockResolvedValue(false);

      await service.alertNumberRange(
        storeMerchant,
        issue,
        new Date('2026-12-22T00:59:00Z'),
      );
      expect(pushToAdminUsers).not.toHaveBeenCalled();

      await service.alertNumberRange(
        storeMerchant,
        issue,
        new Date('2026-12-22T01:00:00Z'),
      );
      expect(sendInvoiceNumberRangeAlert).toHaveBeenCalledTimes(2);
      expect(sendInvoiceNumberRangeAlert).toHaveBeenCalledWith({
        issue: { ...issue, organizationName: 'Biru' },
        path: '/organizations',
        recipient: {
          email: 'platform@example.com',
          id: 'platform',
          lang: 'en',
        },
      });
    });
  });
});
