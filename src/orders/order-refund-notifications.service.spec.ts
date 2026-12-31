import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { RefundReasonCode } from '../db/schema/refunds.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  REFUND_SETTLED_EVENT,
  type RefundSettledEvent,
} from '../events/refund-settled.event.js';
import { MailsService } from '../mails/mails.service.js';
import { NotificationsService } from '../push/notifications.service.js';

import { OrderCancelNotificationsService } from './order-cancel-notifications.service.js';
import { orderAccessToken } from './order-access-token.js';
import { OrderRefundNotificationsService } from './order-refund-notifications.service.js';

describe('OrderRefundNotificationsService', () => {
  let client: PGlite;
  let module: TestingModule;
  const notify = vi.fn<NotificationsService['notify']>();
  const notifyCancelled =
    vi.fn<OrderCancelNotificationsService['notifyCancelled']>();
  const sendOrderRefund = vi.fn<MailsService['sendOrderRefund']>();

  const settle = (reasonCode: RefundReasonCode | null = 'outOfStock') =>
    module.get(OrderRefundNotificationsService).onRefundSettled({
      orderId: 'o1',
      organizationId: 'org',
      reasonCode,
      refundId: 'r1',
    });

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        OrderRefundNotificationsService,
        { provide: DRIZZLE, useValue: db },
        { provide: I18nService, useValue: { t: (key: string) => key } },
        {
          provide: OrderCancelNotificationsService,
          useValue: { notifyCancelled },
        },
        { provide: MailsService, useValue: { sendOrderRefund } },
        { provide: NotificationsService, useValue: { notify } },
      ],
    }).compile();
    await module.init();
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await module.close();
    await client.close();
  });

  beforeEach(async () => {
    notify.mockReset().mockImplementation(async (_, { email }) => email?.());
    notifyCancelled.mockReset();
    sendOrderRefund.mockReset();
    await client.exec(`
      truncate organization, "user" cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang) values ('member', '會員', '會員', 'member@example.com', 'ko');
      insert into "order" (id, customer, locale, mode, order_number, order_status, payment_date, payment_method, seller_id, subtotal)
        values ('o1', '{"name":"客人","email":"amy@example.com"}', 'ja', 'pickup', '12', 'OrderProcessing', now(), 'Credit', 'org', 300);
      insert into refund (id, order_id, amount, scope, channel, status)
        values ('earlier', 'o1', 60, 'partial', 'ecpay', 'settled'), ('r1', 'o1', 120, 'partial', 'ecpay', 'settled');
    `);
  });

  it('部分退款完成時通知這一筆的金額，不是累計或訂單總額', async () => {
    module.get(EventEmitter2).emit(REFUND_SETTLED_EVENT, {
      orderId: 'o1',
      organizationId: 'org',
      reasonCode: 'outOfStock',
      refundId: 'r1',
    } satisfies RefundSettledEvent);
    await vi.waitFor(() => expect(sendOrderRefund).toHaveBeenCalled());

    const search = new URLSearchParams({
      orderId: 'o1',
      accessToken: orderAccessToken('o1'),
    });
    const path = `/order/pickup/biru/complete?${search}`;
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { orderId: 'o1' },
      {
        push: {
          title: 'push.order_refunded.title',
          body: 'push.order_refunded.body_partial',
          args: { orderNumber: '12', organizationName: 'Biru' },
          localizedArgs: expect.any(Function),
          path,
          tag: 'order-refund:r1',
          ttlSeconds: 604800,
        },
        email: expect.any(Function),
      },
    );
    expect(notify.mock.calls[0][1].push.localizedArgs?.('zh-TW')).toEqual({
      amount: '$120',
      paymentMethod: 'common.reports.paymentMethods.Credit',
    });
    expect(sendOrderRefund).toHaveBeenCalledExactlyOnceWith({
      amount: '120.00',
      currency: 'TWD',
      email: 'amy@example.com',
      lang: 'ja',
      orderNumber: '12',
      organizationName: 'Biru',
      path,
      paymentMethod: 'Credit',
      prepaidChannel: null,
      scope: 'partial',
    });
  });

  it('全額退款改用訂單已全部退款的說法；會員用帳號語言', async () => {
    await client.exec(`
      update "order" set user_id = 'member' where id = 'o1';
      update refund set scope = 'full' where id = 'r1';
    `);

    await settle();

    expect(notify.mock.calls[0][1].push.body).toBe(
      'push.order_refunded.body_full',
    );
    expect(sendOrderRefund).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ lang: 'ko', scope: 'full' }),
    );
  });

  it('退預購券時說明贈送的券失效，信件依款項由銀行或門市退回說明', async () => {
    await client.exec(`
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100);
      update "order" set prepaid_plan_id = 'plan' where id = 'o1';
      update refund set channel = 'manual' where id = 'r1';
    `);
    await settle();

    expect(notify).toHaveBeenCalledWith(
      { orderId: 'o1' },
      expect.objectContaining({
        push: expect.objectContaining({
          body: 'push.order_refunded.body_prepaid',
          path: expect.stringMatching(
            /^\/prepaid\/complete\?orderId=o1&accessToken=.+&seller=biru$/,
          ),
        }),
      }),
    );
    expect(sendOrderRefund).toHaveBeenCalledWith(
      expect.objectContaining({ prepaidChannel: 'manual' }),
    );
    await client.exec(
      `update "order" set prepaid_plan_id = null; delete from prepaid_plan; delete from catalog_item;`,
    );
  });

  it('沒留 email 時只推播', async () => {
    await client.exec(
      `update "order" set customer = '{"name":"客人"}' where id = 'o1'`,
    );

    await settle();

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { orderId: 'o1' },
      expect.objectContaining({ email: null }),
    );
  });

  it('公休退款已有專屬的信，不重複通知；沒留 email 收不到那封信時才推播', async () => {
    await settle('storeClosed');
    expect(notify).not.toHaveBeenCalled();

    await client.exec(
      `update "order" set customer = '{"name":"客人"}' where id = 'o1'`,
    );
    await settle('storeClosed');
    expect(notify).toHaveBeenCalledOnce();
  });

  it('沒有金額可退的整單退款改通知訂單已取消；部分退款不通知', async () => {
    await client.exec(`update refund set amount = 0 where id = 'r1'`);
    await settle();
    expect(notifyCancelled).not.toHaveBeenCalled();

    await client.exec(`update refund set scope = 'full' where id = 'r1'`);
    await settle();
    expect(notifyCancelled).toHaveBeenCalledExactlyOnceWith('o1');
    expect(notify).not.toHaveBeenCalled();
  });

  it('顧客自行取消沒有金額可退的訂單，不再通知店家已取消', async () => {
    await client.exec(
      `update refund set amount = 0, scope = 'full' where id = 'r1'`,
    );
    await settle('customerSelfCancelled');

    expect(notify).not.toHaveBeenCalled();
    expect(notifyCancelled).not.toHaveBeenCalled();
  });
});
