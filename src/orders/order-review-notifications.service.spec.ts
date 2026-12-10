import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  ORDER_REVIEW_REPLIED_EVENT,
  type OrderReviewRepliedEvent,
} from '../events/order-review-replied.event.js';
import { MailsService } from '../mails/mails.service.js';

import { orderAccessToken } from './order-access-token.js';
import { OrderReviewNotificationsService } from './order-review-notifications.service.js';

describe('OrderReviewNotificationsService', () => {
  let client: PGlite;
  let module: TestingModule;
  let eventEmitter: EventEmitter2;
  let service: OrderReviewNotificationsService;
  const sendOrderReviewReply = vi.fn();

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        OrderReviewNotificationsService,
        { provide: DRIZZLE, useValue: db },
        { provide: MailsService, useValue: { sendOrderReviewReply } },
      ],
    }).compile();
    await module.init();
    eventEmitter = module.get(EventEmitter2);
    service = module.get(OrderReviewNotificationsService);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await module.close();
    await client.close();
  });

  beforeEach(async () => {
    sendOrderReviewReply.mockReset();
    await client.exec(`
      truncate organization, "user" cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
      values ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang, email_verified)
      values ('amy', 'Amy', 'Amy', 'amy@example.com', 'ja', true);
      insert into "order" (id, customer, mode, order_number, payment_method, order_status, seller_id, subtotal, user_id, locale)
      values ('o1', '{"name":"Amy","email":"amy@example.com"}', 'pickup', '12', 'Cash', 'OrderDelivered', 'biru', 100, 'amy', 'en');
      insert into order_review (id, order_id, organization_id, user_id, rating, reply, replied_at)
      values ('r1', 'o1', 'biru', 'amy', 2, '謝謝指教，下次會調整甜度', now());
    `);
  });

  it('店家回覆後寄信給訂購人，連到訂單頁', async () => {
    eventEmitter.emit(ORDER_REVIEW_REPLIED_EVENT, {
      reviewId: 'r1',
    } satisfies OrderReviewRepliedEvent);

    await vi.waitFor(() => expect(sendOrderReviewReply).toHaveBeenCalled());
    const search = new URLSearchParams({
      orderId: 'o1',
      accessToken: orderAccessToken('o1'),
    });
    expect(sendOrderReviewReply).toHaveBeenCalledExactlyOnceWith({
      email: 'amy@example.com',
      lang: 'ja',
      orderNumber: '12',
      organizationName: 'Biru',
      path: `/order/pickup/biru/complete?${search}`,
      reply: '謝謝指教，下次會調整甜度',
    });
  });

  it('訪客訂單用下單時的語系寄信', async () => {
    await client.exec(`update "order" set user_id = null where id = 'o1'`);

    await service.onReplied({ reviewId: 'r1' });

    expect(sendOrderReviewReply).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ lang: 'en' }),
    );
  });

  it('訂單沒有 email 或回覆已刪除時不寄信', async () => {
    await client.exec(
      `update "order" set customer = '{"name":"Amy"}' where id = 'o1'`,
    );
    await service.onReplied({ reviewId: 'r1' });
    await client.exec(`
      update "order" set customer = '{"name":"Amy","email":"amy@example.com"}' where id = 'o1';
      update order_review set reply = null where id = 'r1';
    `);
    await service.onReplied({ reviewId: 'r1' });

    expect(sendOrderReviewReply).not.toHaveBeenCalled();
  });
});
