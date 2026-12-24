import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import * as schema from '../db/schema/index.js';
import { pushSubscription, pushSubscriptionTarget } from '../db/schema/push.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import type { OrdersService } from '../orders/orders.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

import type { CreatePushSubscriptionDto } from './dto/push-subscription.dto.js';
import { PushService } from './push.service.js';

const AMY = { id: 'amy', role: 'user', hasTwoFactorSession: false };
const ENDPOINT = 'https://push.example.com/send/abc';

const subscription = (
  overrides: Partial<CreatePushSubscriptionDto> = {},
): CreatePushSubscriptionDto => ({
  endpoint: ENDPOINT,
  keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
  app: 'storefront',
  ...overrides,
});

describe('PushService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PushService;
  const canReadOrderById = vi.fn<OrdersService['canReadOrderById']>();

  const rows = () => db.select().from(pushSubscription);
  const targets = async () =>
    (
      await db
        .select({
          subscriptionId: pushSubscriptionTarget.subscriptionId,
          orderId: pushSubscriptionTarget.orderId,
          waitlistTicketId: pushSubscriptionTarget.waitlistTicketId,
        })
        .from(pushSubscriptionTarget)
    ).sort((a, b) =>
      `${a.subscriptionId}${a.orderId}${a.waitlistTicketId}`.localeCompare(
        `${b.subscriptionId}${b.orderId}${b.waitlistTicketId}`,
      ),
    );

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PushService(
      db as unknown as DrizzleDB,
      { canReadOrderById } as unknown as OrdersService,
      new WaitlistService(
        db as unknown as DrizzleDB,
        {} as EventEmitter2,
        new OrderQrService(db as unknown as DrizzleDB),
      ),
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'), ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW');
       insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status) values ('o1', '{"name":"客人"}', 'pickup', '1', 'Cash', 'org', 100, 'OrderPaymentDue');
       insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale) values ('t1', 'org', current_date, 'A', 1, 2, 'zh-TW');
       insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status) values ('seated', 'org', current_date, 'A', 2, 2, 'zh-TW', 'seated');`,
    );
  }, 120_000);

  afterEach(async () => {
    canReadOrderById.mockReset();
    await db.delete(pushSubscription);
  });

  afterAll(async () => {
    await client.close();
  });

  it('binds a signed-in caller to their user', async () => {
    await service.subscribe(subscription({ lang: 'ja' }), AMY);

    expect(await rows()).toEqual([
      expect.objectContaining({
        endpoint: ENDPOINT,
        p256dh: 'p256dh-key',
        auth: 'auth-key',
        app: 'storefront',
        lang: 'ja',
        userId: 'amy',
      }),
    ]);
    expect(await targets()).toEqual([]);
  });

  it('binds an anonymous caller to an order its access token can read', async () => {
    canReadOrderById.mockResolvedValue(true);

    await service.subscribe(
      subscription({ orderId: 'o1', accessToken: 'token' }),
      null,
    );

    expect(canReadOrderById).toHaveBeenCalledWith('o1', null, 'token');
    expect(await rows()).toEqual([
      expect.objectContaining({ lang: DEFAULT_LANGUAGE, userId: null }),
    ]);
    expect(await targets()).toEqual([
      expect.objectContaining({ orderId: 'o1', waitlistTicketId: null }),
    ]);
  });

  it('rejects an order the caller cannot read', async () => {
    canReadOrderById.mockResolvedValue(false);

    await expect(
      service.subscribe(
        subscription({ orderId: 'o1', accessToken: 'wrong' }),
        null,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.subscribe(subscription({ orderId: 'o1' }), AMY),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rows()).toEqual([]);
  });

  it('binds an anonymous caller to a waitlist ticket of the store', async () => {
    await service.subscribe(
      subscription({ organizationSlug: 'biru', waitlistTicketId: 't1' }),
      null,
    );

    expect(await rows()).toEqual([expect.objectContaining({ userId: null })]);
    expect(await targets()).toEqual([
      expect.objectContaining({ orderId: null, waitlistTicketId: 't1' }),
    ]);
  });

  it.each([
    ['an unknown ticket', 'biru', 'nope', NotFoundException],
    ['a ticket of another store', 'other', 't1', NotFoundException],
    ['a ticket that has ended', 'biru', 'seated', BadRequestException],
  ])('rejects %s', async (_, organizationSlug, waitlistTicketId, error) => {
    await expect(
      service.subscribe(
        subscription({ organizationSlug, waitlistTicketId }),
        null,
      ),
    ).rejects.toBeInstanceOf(error);
    expect(await rows()).toEqual([]);
  });

  it('rejects an anonymous caller without a target', async () => {
    await expect(
      service.subscribe(subscription(), null),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.subscribe(subscription({ accessToken: 'token' }), null),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(canReadOrderById).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it('only lets a signed-in caller subscribe the admin app', async () => {
    canReadOrderById.mockResolvedValue(true);

    await expect(
      service.subscribe(
        subscription({ app: 'admin', orderId: 'o1', accessToken: 'token' }),
        null,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rows()).toEqual([]);

    await service.subscribe(subscription({ app: 'admin' }), AMY);
    expect(await rows()).toEqual([
      expect.objectContaining({ app: 'admin', userId: 'amy' }),
    ]);
  });

  it('updates the row when the same endpoint subscribes again and keeps every target it was bound to', async () => {
    canReadOrderById.mockResolvedValue(true);
    await service.subscribe(
      subscription({ organizationSlug: 'biru', waitlistTicketId: 't1' }),
      AMY,
    );
    const [first] = await rows();

    await service.subscribe(
      subscription({
        keys: { p256dh: 'new-p256dh', auth: 'new-auth' },
        orderId: 'o1',
        accessToken: 'token',
      }),
      null,
    );
    await service.subscribe(
      subscription({ orderId: 'o1', accessToken: 'token' }),
      null,
    );

    const [updated, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(updated).toMatchObject({
      id: first.id,
      p256dh: 'p256dh-key',
      auth: 'auth-key',
      userId: null,
    });
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(
      first.updatedAt.getTime(),
    );
    expect(await targets()).toEqual([
      { subscriptionId: first.id, orderId: null, waitlistTicketId: 't1' },
      { subscriptionId: first.id, orderId: 'o1', waitlistTicketId: null },
    ]);
  });

  it('deletes by endpoint and ignores an unknown one', async () => {
    await service.subscribe(
      subscription({ organizationSlug: 'biru', waitlistTicketId: 't1' }),
      AMY,
    );

    await service.unsubscribe({ endpoint: ENDPOINT });
    await service.unsubscribe({ endpoint: ENDPOINT });

    expect(await rows()).toEqual([]);
    expect(await targets()).toEqual([]);
  });

  it('drops orders and tickets that ended a day ago from their subscriptions and deletes the anonymous ones left with nothing that were not just subscribed', async () => {
    await client.exec(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status, updated_at) values
         ('done', '{"name":"客人"}', 'pickup', '2', 'Cash', 'org', 100, 'OrderDelivered', now() - interval '2 days'),
         ('just-done', '{"name":"客人"}', 'pickup', '3', 'Cash', 'org', 100, 'OrderDelivered', now()),
         ('rechecking', '{"name":"客人"}', 'pickup', '4', 'Cash', 'org', 100, 'OrderProblem', now() - interval '2 days');
       insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status, created_at, updated_at) values
         ('never-delivered', '{"name":"客人"}', 'counter', '5', 'Cash', 'org', 100, 'OrderPickupAvailable', now() - interval '31 days', now() - interval '31 days');
       insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, ended_at) values
         ('left', 'org', current_date, 'A', 3, 2, 'zh-TW', 'cancelled', now() - interval '2 days');
       insert into push_subscription (id, endpoint, p256dh, auth, lang, app, user_id, updated_at) values
         ('guest-done', 'https://push.example.com/1', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-never-delivered', 'https://push.example.com/10', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-left', 'https://push.example.com/2', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-just-done', 'https://push.example.com/6', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-just-seated', 'https://push.example.com/7', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-rechecking', 'https://push.example.com/8', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-open', 'https://push.example.com/3', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('guest-mixed', 'https://push.example.com/4', 'k', 'a', 'zh-TW', 'storefront', null, now() - interval '2 days'),
         ('member-done', 'https://push.example.com/5', 'k', 'a', 'zh-TW', 'storefront', 'amy', now() - interval '2 days'),
         ('guest-just-subscribed', 'https://push.example.com/9', 'k', 'a', 'zh-TW', 'storefront', null, now());
       insert into push_subscription_target (id, subscription_id, order_id, waitlist_ticket_id) values
         ('1', 'guest-done', 'done', null),
         ('2', 'guest-left', null, 'left'),
         ('12', 'guest-never-delivered', 'never-delivered', null),
         ('3', 'guest-just-done', 'just-done', null),
         ('4', 'guest-just-seated', null, 'seated'),
         ('5', 'guest-rechecking', 'rechecking', null),
         ('6', 'guest-open', 'o1', null),
         ('7', 'guest-mixed', 'done', null),
         ('8', 'guest-mixed', null, 't1'),
         ('9', 'member-done', 'done', null),
         ('10', 'member-done', null, 'left'),
         ('11', 'guest-just-subscribed', 'done', null);`,
    );

    expect(await service.purgeEnded()).toBe(3);
    expect((await rows()).map(({ id }) => id).sort()).toEqual([
      'guest-just-done',
      'guest-just-seated',
      'guest-just-subscribed',
      'guest-mixed',
      'guest-open',
      'guest-rechecking',
      'member-done',
    ]);
    expect(await targets()).toEqual([
      {
        subscriptionId: 'guest-just-done',
        orderId: 'just-done',
        waitlistTicketId: null,
      },
      {
        subscriptionId: 'guest-just-seated',
        orderId: null,
        waitlistTicketId: 'seated',
      },
      { subscriptionId: 'guest-mixed', orderId: null, waitlistTicketId: 't1' },
      { subscriptionId: 'guest-open', orderId: 'o1', waitlistTicketId: null },
      {
        subscriptionId: 'guest-rechecking',
        orderId: 'rechecking',
        waitlistTicketId: null,
      },
    ]);
  });
});
