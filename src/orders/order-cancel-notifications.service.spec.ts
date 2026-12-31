import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { OrderStatus } from '../db/schema/orders.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import type { NotificationsService } from '../push/notifications.service.js';

import { orderAccessToken } from './order-access-token.js';
import { OrderCancelNotificationsService } from './order-cancel-notifications.service.js';

describe('OrderCancelNotificationsService', () => {
  let client: PGlite;
  let service: OrderCancelNotificationsService;
  const notify = vi.fn<NotificationsService['notify']>();
  const sendOrderCancelled = vi.fn<MailsService['sendOrderCancelled']>();

  const updateStatus = (orderStatus: OrderStatus) =>
    service.onStatusUpdated({
      orderId: 'o1',
      orderStatus,
      organizationId: 'org',
      direction: 'cancel',
    });

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OrderCancelNotificationsService(
      db as unknown as DrizzleDB,
      { sendOrderCancelled } as unknown as MailsService,
      { notify } as unknown as NotificationsService,
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    notify.mockReset().mockImplementation(async (_, { email }) => email?.());
    sendOrderCancelled.mockReset();
    await client.exec(`
      truncate organization, "user" cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang) values ('member', '會員', '會員', 'member@example.com', 'ko');
      insert into "order" (id, customer, locale, mode, order_number, order_status, payment_method, seller_id, subtotal)
        values ('o1', '{"name":"客人","email":"amy@example.com"}', 'ja', 'pickup', '12', 'OrderCancelled', 'Credit', 'org', 300);
    `);
  });

  it('店員取消未付款訂單時通知顧客，點開回到訂單頁', async () => {
    await updateStatus('OrderCancelled');

    const search = new URLSearchParams({
      orderId: 'o1',
      accessToken: orderAccessToken('o1'),
    });
    const path = `/order/pickup/biru/complete?${search}`;
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { orderId: 'o1' },
      {
        push: {
          title: 'push.order_cancelled.title',
          body: 'push.order_cancelled.body',
          args: { orderNumber: '12', organizationName: 'Biru' },
          path,
          tag: 'order-cancelled:o1',
          ttlSeconds: 604800,
        },
        email: expect.any(Function),
      },
    );
    expect(sendOrderCancelled).toHaveBeenCalledExactlyOnceWith({
      awaitingOnlinePayment: true,
      email: 'amy@example.com',
      isPrepaidPurchase: false,
      lang: 'ja',
      orderNumber: '12',
      organizationName: 'Biru',
      path,
    });
  });

  it('公休取消已有專屬的信，不重複通知；沒留 email 收不到那封信時才推播', async () => {
    const cancelForStoreClosed = () =>
      service.onStatusUpdated({
        cancelReason: 'storeClosed',
        orderId: 'o1',
        orderStatus: 'OrderCancelled',
        organizationId: 'org',
      });

    await cancelForStoreClosed();
    expect(notify).not.toHaveBeenCalled();

    await client.exec(
      `update "order" set customer = '{"name":"客人"}' where id = 'o1'`,
    );
    await cancelForStoreClosed();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('顧客自己取消還沒付款的訂單不通知', async () => {
    await service.onStatusUpdated({
      cancelReason: 'customer',
      orderId: 'o1',
      orderStatus: 'OrderCancelled',
      organizationId: 'org',
    });

    expect(notify).not.toHaveBeenCalled();
  });

  it('買預購券的訂單不提取餐', async () => {
    await client.exec(`
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}') on conflict do nothing;
      insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100) on conflict do nothing;
      update "order" set prepaid_plan_id = 'plan' where id = 'o1';
    `);

    await updateStatus('OrderCancelled');

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { orderId: 'o1' },
      expect.objectContaining({
        push: expect.objectContaining({
          args: {
            orderNumber: expect.any(String),
            organizationName: 'Biru Coffee',
          },
          body: 'push.order_cancelled.body_prepaid',
          path: expect.stringMatching(
            /^\/prepaid\/complete\?orderId=o1&accessToken=.+&seller=biru$/,
          ),
        }),
      }),
    );
    expect(sendOrderCancelled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ isPrepaidPurchase: true }),
    );
  });

  it('逾時未付款自動取消的不通知', async () => {
    await client.exec(
      `update "order" set payment_expired_at = now() where id = 'o1'`,
    );

    await updateStatus('OrderCancelled');

    expect(notify).not.toHaveBeenCalled();
  });

  it('其他狀態不通知', async () => {
    await updateStatus('OrderProblem');
    await updateStatus('OrderReturned');

    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ['現金', `payment_method = 'Cash'`],
    ['不需付款', `payment_date = now()`],
  ])('%s訂單不提線上付款；會員用帳號語言', async (_, set) => {
    await client.exec(
      `update "order" set user_id = 'member', ${set} where id = 'o1'`,
    );

    await updateStatus('OrderCancelled');

    expect(sendOrderCancelled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ awaitingOnlinePayment: false, lang: 'ko' }),
    );
  });

  it('沒留 email 時只推播', async () => {
    await client.exec(
      `update "order" set customer = '{"name":"客人"}' where id = 'o1'`,
    );

    await updateStatus('OrderCancelled');

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { orderId: 'o1' },
      expect.objectContaining({ email: null }),
    );
  });
});
