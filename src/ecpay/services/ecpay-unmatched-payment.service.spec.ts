import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import type { MailsService } from '../../mails/mails.service.js';
import type { NotificationsService } from '../../push/notifications.service.js';

import { EcpayUnmatchedPaymentService } from './ecpay-unmatched-payment.service.js';

describe('EcpayUnmatchedPaymentService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  const pushToAdminUsers = vi.fn();
  const sendUnmatchedPaymentRefund = vi.fn();
  const i18n = { t: (key: string) => key };

  const service = () =>
    new EcpayUnmatchedPaymentService(
      db,
      { sendUnmatchedPaymentRefund } as unknown as MailsService,
      { pushToAdminUsers } as unknown as NotificationsService,
      i18n as unknown as I18nService,
    );

  const stateOf = async (merchantTradeNo: string) =>
    (
      await client.query<{
        refund_alerted_at: Date | null;
        refund_operator_id: string | null;
        refund_status: string | null;
        refunded_at: Date | null;
      }>(
        'select refund_status, refunded_at, refund_operator_id, refund_alerted_at from ecpay_payment_attempt where merchant_trade_no = $1',
        [merchantTradeNo],
      )
    ).rows[0];

  const insertAttempt = async (
    merchantTradeNo: string,
    paymentMethod: string,
    refundStatus: string | null,
    sellerId = 'org',
  ) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal)
       values ($1, '{"name":"客人"}', 'pickup', $1, 'OrderProcessing', $2, $3, 100)`,
      [merchantTradeNo, paymentMethod, sellerId],
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, trade_no, paid_amount, refund_status, refund_reason, refund_error)
       values ($1, $1, 'aio', $2, 120, $3, 'duplicate', $4)`,
      [
        merchantTradeNo,
        `t-${merchantTradeNo}`,
        refundStatus,
        refundStatus === 'failed' ? '綠界拒絕' : null,
      ],
    );
  };

  beforeAll(async () => {
    client = createPGlite();
    const drizzleDb = drizzle(client, { schema });
    await migrate(drizzleDb, { migrationsFolder: './drizzle' });
    db = drizzleDb as unknown as DrizzleDB;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
         ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang, role) values
         ('owner', '店長', '店長', 'owner@example.com', 'zh-TW', null),
         ('staff', '店員', '店員', 'staff@example.com', 'zh-TW', null),
         ('other-owner', '別店店長', '別店店長', 'other@example.com', 'zh-TW', null),
         ('platform', '平台', '平台', 'platform@example.com', 'en', 'admin');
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
    await client.exec('truncate "order" cascade');
    pushToAdminUsers.mockReset().mockResolvedValue(true);
    sendUnmatchedPaymentRefund.mockReset().mockResolvedValue(undefined);
  });

  describe('通知店長', () => {
    it('只通知該店店長與平台管理員，同一筆只通知一次', async () => {
      await insertAttempt('jko', 'Jkopay', 'manual');

      await service().alertOwners();
      await service().alertOwners();

      expect(pushToAdminUsers).toHaveBeenCalledTimes(2);
      expect(pushToAdminUsers).toHaveBeenCalledWith(
        ['platform'],
        expect.anything(),
      );
      expect(pushToAdminUsers).toHaveBeenCalledWith(
        ['owner'],
        expect.objectContaining({
          body: 'push.staff_unmatched_payment.body_manual',
          path: '/orders/list?organization=biru&quickFilterValue=jko',
          tag: 'unmatched-payment:jko',
        }),
      );
      expect(sendUnmatchedPaymentRefund).not.toHaveBeenCalled();
      expect((await stateOf('jko')).refund_alerted_at).not.toBeNull();
    });

    it('沒有推播訂閱的人改寄 email，帶上要退的交易', async () => {
      await insertAttempt('card', 'Credit', 'failed');
      pushToAdminUsers.mockResolvedValue(false);

      await service().alertOwners();

      expect(sendUnmatchedPaymentRefund).toHaveBeenCalledTimes(2);
      expect(sendUnmatchedPaymentRefund).toHaveBeenCalledWith({
        alert: expect.objectContaining({
          amount: '120.00',
          merchantTradeNo: 'card',
          orderNumber: 'card',
          paymentMethod: 'Credit',
          refundError: '綠界拒絕',
          refundReason: 'duplicate',
          refundStatus: 'failed',
          tradeNo: 't-card',
        }),
        path: '/orders/list?organization=biru&quickFilterValue=card',
        recipient: { email: 'owner@example.com', id: 'owner', lang: 'zh-TW' },
      });
    });

    it('訂單有訂單編號時，文案與連結都用它，不用每天重編的取餐號碼', async () => {
      await insertAttempt('7', 'Jkopay', 'manual');
      await client.exec(
        `update "order" set confirmation_number = 'ORD123' where id = '7'`,
      );

      await service().alertOwners();

      expect(pushToAdminUsers).toHaveBeenCalledWith(
        ['owner'],
        expect.objectContaining({
          args: { orderNumber: 'ORD123', organizationName: 'Biru' },
          path: '/orders/list?organization=biru&quickFilterValue=ORD123',
        }),
      );
    });

    it('還在自動退刷或已退回的款項不通知', async () => {
      await insertAttempt('pending', 'Credit', 'pending');
      await insertAttempt('done', 'Credit', 'refunded');

      await service().alertOwners();

      expect(pushToAdminUsers).not.toHaveBeenCalled();
      expect((await stateOf('pending')).refund_alerted_at).toBeNull();
    });
  });

  describe('標記為已退款', () => {
    it('記下退款時間與操作人，只能結案一次', async () => {
      await insertAttempt('jko', 'Jkopay', 'manual');

      await service().confirmRefunded('biru', 'jko', 'owner');

      expect(await stateOf('jko')).toMatchObject({
        refund_operator_id: 'owner',
        refund_status: 'refunded',
        refunded_at: expect.any(Date),
      });
      await expect(
        service().confirmRefunded('biru', 'jko', 'owner'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'paymentNotAwaitingRefund' },
      });
    });

    it('自動退刷失敗的款項也能在綠界後台退完後結案', async () => {
      await insertAttempt('card', 'Credit', 'failed');

      await service().confirmRefunded('biru', 'card', 'owner');

      expect((await stateOf('card')).refund_status).toBe('refunded');
    });

    it('還在自動處理或已認列的付款不能結案', async () => {
      await insertAttempt('pending', 'Credit', 'pending');
      await insertAttempt('paid', 'Credit', null);

      for (const merchantTradeNo of ['pending', 'paid'])
        await expect(
          service().confirmRefunded('biru', merchantTradeNo, 'owner'),
        ).rejects.toMatchObject({ status: 409 });
      expect((await stateOf('pending')).refund_status).toBe('pending');
      expect((await stateOf('paid')).refund_status).toBeNull();
    });

    it('別家店的款項回找不到', async () => {
      await insertAttempt('elsewhere', 'Jkopay', 'manual', 'other');

      await expect(
        service().confirmRefunded('biru', 'elsewhere', 'owner'),
      ).rejects.toMatchObject({ status: 404 });
      expect((await stateOf('elsewhere')).refund_status).toBe('manual');
    });
  });
});
