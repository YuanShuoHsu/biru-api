import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { ORDER_UPDATED_EVENT } from '../../events/order-updated.event.js';
import type { MailsService } from '../../mails/mails.service.js';

import { EcpayPaymentRefundNotificationsService } from './ecpay-payment-refund-notifications.service.js';

describe('EcpayPaymentRefundNotificationsService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  const emit = vi.fn();
  const sendOrderPaymentRefund = vi.fn();

  const service = () =>
    new EcpayPaymentRefundNotificationsService(
      db,
      { emit } as unknown as EventEmitter2,
      { sendOrderPaymentRefund } as unknown as MailsService,
    );

  const kinds = () =>
    sendOrderPaymentRefund.mock.calls.map(
      ([{ kind }]: { kind: string }[]) => kind,
    );

  const insertAttempt = async (
    merchantTradeNo: string,
    refundStatus: string | null,
    {
      email = 'amy@example.com' as string | null,
      userId = null as string | null,
    } = {},
  ) => {
    await client.query(
      `insert into "order" (id, customer, locale, mode, order_number, order_status, payment_method, seller_id, subtotal, user_id)
       values ($1, $2, 'ja', 'dineIn', $1, 'OrderCancelled', 'Credit', 'org', 100, $3)`,
      [merchantTradeNo, JSON.stringify({ email, name: '客人' }), userId],
    );
    await client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, paid_amount, refund_status, refund_reason)
       values ($1, $1, 'aio', 120, $2, 'cancelled')`,
      [merchantTradeNo, refundStatus],
    );
  };

  const setStatus = (merchantTradeNo: string, refundStatus: string) =>
    client.query(
      'update ecpay_payment_attempt set refund_status = $2 where merchant_trade_no = $1',
      [merchantTradeNo, refundStatus],
    );

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const drizzleDb = drizzle(client, { schema });
    await migrate(drizzleDb, { migrationsFolder: './drizzle' });
    db = drizzleDb as unknown as DrizzleDB;
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values ('member', '會員', '會員', 'member@example.com', 'ko');`,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate "order" cascade');
    emit.mockReset();
    sendOrderPaymentRefund.mockReset().mockResolvedValue(undefined);
  });

  it('開始退回時寄一次原因與訂單連結，並更新訂單頁', async () => {
    await insertAttempt('late', 'pending');

    await service().notifyCustomers();
    await service().notifyCustomers();

    expect(sendOrderPaymentRefund).toHaveBeenCalledExactlyOnceWith({
      amount: '120.00',
      currency: 'TWD',
      email: 'amy@example.com',
      kind: 'refunding',
      lang: 'ja',
      orderNumber: 'late',
      organizationName: 'Biru',
      path: expect.stringMatching(
        /^\/order\/dine-in\/biru\/complete\?orderId=late&accessToken=.+$/,
      ),
      paymentMethod: 'Credit',
      reason: 'cancelled',
    });
    expect(emit).toHaveBeenCalledExactlyOnceWith(ORDER_UPDATED_EVENT, {
      orderId: 'late',
      organizationId: 'org',
    });
  });

  it('買預購券的訂單以品牌名義通知，連到預購券的完成頁', async () => {
    await insertAttempt('voucher', 'pending');
    await client.exec(`
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100);
      update "order" set prepaid_plan_id = 'plan' where id = 'voucher';
    `);

    await service().notifyCustomers();

    expect(sendOrderPaymentRefund).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        organizationName: 'Biru Coffee',
        path: expect.stringMatching(
          /^\/prepaid\/complete\?orderId=voucher&accessToken=.+&seller=biru$/,
        ),
      }),
    );
  });

  it.each(['manual', 'failed'])(
    '轉給店長處理（%s）時不重寄，也不告訴顧客失敗',
    async (status) => {
      await insertAttempt('handed-over', 'pending');
      await service().notifyCustomers();

      await setStatus('handed-over', status);
      await service().notifyCustomers();

      expect(kinds()).toEqual(['refunding']);
    },
  );

  it('退回完成後再寄一次完成通知', async () => {
    await insertAttempt('done', 'manual');
    await service().notifyCustomers();

    await setStatus('done', 'refunded');
    await service().notifyCustomers();
    await service().notifyCustomers();

    expect(kinds()).toEqual(['refunding', 'refunded']);
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('還沒通知就已經退回時只寄完成通知', async () => {
    await insertAttempt('fast', 'refunded');

    await service().notifyCustomers();

    expect(kinds()).toEqual(['refunded']);
  });

  it('會員用帳號語言；沒有 email 的訂單只更新訂單頁', async () => {
    await insertAttempt('member-order', 'pending', { userId: 'member' });
    await insertAttempt('no-email', 'pending', { email: null });

    await service().notifyCustomers();

    expect(sendOrderPaymentRefund).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ lang: 'ko', orderNumber: 'member-order' }),
    );
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('已認列的付款不通知', async () => {
    await insertAttempt('recognized', null);

    await service().notifyCustomers();

    expect(sendOrderPaymentRefund).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});
