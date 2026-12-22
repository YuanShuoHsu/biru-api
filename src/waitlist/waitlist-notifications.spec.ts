import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { MailsService } from '../mails/mails.service.js';
import type { NotificationsService } from '../push/notifications.service.js';

import { WaitlistNotificationsService } from './waitlist-notifications.service.js';

describe('WaitlistNotificationsService.onUpdated', () => {
  let client: PGlite;
  let service: WaitlistNotificationsService;
  const sendWaitlistNotification = vi.fn();
  const notify = vi.fn<NotificationsService['notify']>(
    async (_recipient, { email }) => email?.(),
  );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistNotificationsService(
      db as unknown as DrizzleDB,
      { sendWaitlistNotification } as unknown as MailsService,
      { notify } as unknown as NotificationsService,
    );
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email, lang, email_verified) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'ja', true), ('bob', 'Bob', 'Bob', 'bob@example.com', 'ko', true), ('eve', 'Eve', 'Eve', 'taken@example.com', 'ja', false);
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, email, user_id)
        values ('member', 'org', '2026-11-19', 'A', 1, 2, 'zh-TW', 'waiting', 'Amy@Example.com', 'amy'),
               ('guest', 'org', '2026-11-19', 'A', 2, 2, 'en', 'waiting', 'guest@example.com', null),
               ('companion', 'org', '2026-11-19', 'A', 3, 2, 'zh-CN', 'waiting', 'friend@example.com', 'amy'),
               ('staff', 'org', '2026-11-19', 'A', 4, 2, 'zh-TW', 'waiting', 'Bob@Example.com', null),
               ('unverified', 'org', '2026-11-19', 'A', 5, 2, 'ko', 'waiting', 'taken@example.com', null);
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    sendWaitlistNotification.mockReset();
    notify.mockClear();
  });

  it('會員的取號用會員的語言寄信，不用取號時的頁面語言', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'member', status: 'waiting' },
    });

    expect(sendWaitlistNotification).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'Amy@Example.com', lang: 'ja' }),
    );
  });

  it('email 不是任何會員的取號用取號時的語言寄信', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'guest', status: 'waiting' },
    });

    expect(sendWaitlistNotification).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'guest@example.com', lang: 'en' }),
    );
  });

  it('會員替非會員的同行者取號時用取號時的語言寄信', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'companion', status: 'waiting' },
    });

    expect(sendWaitlistNotification).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'friend@example.com', lang: 'zh-CN' }),
    );
  });

  it('店員代客登記時，email 是會員的就用該會員的語言寄信', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'staff', status: 'waiting' },
    });

    expect(sendWaitlistNotification).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'Bob@Example.com', lang: 'ko' }),
    );
  });

  it('email 對應的帳號沒驗證時用取號時的語言寄信', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'unverified', status: 'waiting' },
    });

    expect(sendWaitlistNotification).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'taken@example.com', lang: 'ko' }),
    );
  });

  it('因特殊營業日公休取消的號碼寄取消信並附上公休說明，客人自己取消的不寄', async () => {
    await client.exec(`
      insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours, note)
        values ('closed', 'org', '2026-11-19', '2026-11-19', null, '颱風停業');
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, email, cancel_reason)
        values ('closed', 'org', '2026-11-19', 'A', 6, 2, 'en', 'cancelled', 'closed@example.com', 'storeClosed'),
               ('left', 'org', '2026-11-19', 'A', 7, 2, 'en', 'cancelled', 'left@example.com', null);
    `);

    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'left', status: 'cancelled' },
    });
    expect(sendWaitlistNotification).not.toHaveBeenCalled();

    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'closed', status: 'cancelled' },
    });
    expect(notify).not.toHaveBeenCalled();
    expect(sendWaitlistNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        email: 'closed@example.com',
        kind: 'cancelled',
        note: '颱風停業',
        ticketNumber: 'A006',
      }),
    );
  });

  it('叫號交給通知服務推播號碼與門市名稱，沒有訂閱時才寄叫號信', async () => {
    await client.exec(`
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, email, called_at)
        values ('called', 'org', '2026-11-19', 'A', 8, 2, 'en', 'called', 'called@example.com', '2026-11-19T04:00:00Z');
    `);

    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'called', status: 'called' },
    });

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { waitlistTicketId: 'called' },
      {
        push: {
          title: 'push.waitlist_called.title',
          body: 'push.waitlist_called.body',
          args: { organizationName: 'Biru', ticketNumber: 'A008' },
          path: '/waitlist/biru/called',
          tag: 'called:2026-11-19T04:00:00.000Z',
          ttlSeconds: 10 * 60,
          actions: [
            {
              action: 'confirm',
              title: 'push.waitlist_actions.confirm',
              path: '/waitlist/biru/called?action=confirm',
            },
            {
              action: 'cancel',
              title: 'push.waitlist_actions.cancel',
              path: '/waitlist/biru/called?action=cancel',
            },
          ],
        },
        email: expect.any(Function),
      },
    );
    expect(sendWaitlistNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ email: 'called@example.com', kind: 'called' }),
    );
  });

  it('取號、換號與改 email 一律寄確認信，不因已訂閱推播而略過', async () => {
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'guest', status: 'waiting' },
    });

    expect(notify).not.toHaveBeenCalled();
    expect(sendWaitlistNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ email: 'guest@example.com', kind: 'joined' }),
    );
  });

  it('沒留 email 的號碼仍交給通知服務推播叫號，但店休取消不寄也不推', async () => {
    await client.exec(`
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, called_at, cancel_reason)
        values ('no-email', 'org', '2026-11-19', 'A', 9, 2, 'en', 'called', now(), null),
               ('no-email-closed', 'org', '2026-11-19', 'A', 10, 2, 'en', 'cancelled', null, 'storeClosed');
    `);

    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'no-email', status: 'called' },
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { waitlistTicketId: 'no-email' },
      expect.objectContaining({
        push: expect.objectContaining({ path: '/waitlist/biru/no-email' }),
        email: null,
      }),
    );

    notify.mockClear();
    await service.onUpdated({
      organizationId: 'org',
      ticket: { id: 'no-email-closed', status: 'cancelled' },
    });
    expect(notify).not.toHaveBeenCalled();
    expect(sendWaitlistNotification).not.toHaveBeenCalled();
  });
});

describe('WaitlistNotificationsService.askNearTurn', () => {
  let client: PGlite;
  let service: WaitlistNotificationsService;
  const sendWaitlistNotification = vi.fn();
  const notify = vi.fn<NotificationsService['notify']>(
    async (_recipient, { email }) => email?.(),
  );

  const leave = (id: string) =>
    client.exec(
      `update waitlist_ticket set status = 'called', called_at = now() where id = '${id}'`,
    );
  const ask = () =>
    service.askNearTurn({ organizationId: 'org', ticket: null });

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistNotificationsService(
      db as unknown as DrizzleDB,
      { sendWaitlistNotification } as unknown as MailsService,
      { notify } as unknown as NotificationsService,
    );
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, email, created_at, asked_at)
        values ('a1', 'org', '2026-11-19', 'A', 1, 2, 'en', 'waiting', 'a1@example.com', '2026-11-19T04:01:00Z', '2026-11-19T04:01:00Z'),
               ('a2', 'org', '2026-11-19', 'A', 2, 2, 'en', 'waiting', 'a2@example.com', '2026-11-19T04:02:00Z', '2026-11-19T04:02:00Z'),
               ('a3', 'org', '2026-11-19', 'A', 3, 2, 'en', 'waiting', 'a3@example.com', '2026-11-19T04:03:00Z', '2026-11-19T04:03:00Z'),
               ('a4', 'org', '2026-11-19', 'A', 4, 2, 'ja', 'waiting', 'a4@example.com', '2026-11-19T04:04:00Z', null),
               ('a5', 'org', '2026-11-19', 'A', 5, 2, 'en', 'waiting', null, '2026-11-19T04:05:00Z', null),
               ('a6', 'org', '2026-11-19', 'A', 6, 2, 'en', 'waiting', null, '2026-11-19T04:06:00Z', null),
               ('b1', 'org', '2026-11-19', 'B', 1, 4, 'en', 'waiting', 'b1@example.com', '2026-11-19T04:01:00Z', '2026-11-19T04:01:00Z'),
               ('b2', 'org', '2026-11-19', 'B', 2, 4, 'en', 'waiting', 'b2@example.com', '2026-11-19T04:02:00Z', '2026-11-19T04:02:00Z'),
               ('b3', 'org', '2026-11-19', 'B', 3, 4, 'en', 'waiting', 'b3@example.com', '2026-11-19T04:03:00Z', '2026-11-19T04:03:00Z'),
               ('b4', 'org', '2026-11-19', 'B', 4, 4, 'en', 'waiting', 'b4@example.com', '2026-11-19T04:04:00Z', null);
      insert into push_subscription (id, endpoint, p256dh, auth, lang, app)
        values ('sub', 'https://push.example.com/sub', 'key', 'auth', 'en', 'storefront'),
               ('admin-sub', 'https://push.example.com/admin-sub', 'key', 'auth', 'en', 'admin');
      insert into push_subscription_target (id, subscription_id, waitlist_ticket_id)
        values ('target', 'sub', 'a5'),
               ('admin-target', 'admin-sub', 'a6');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    sendWaitlistNotification.mockReset();
    notify.mockClear();
  });

  const askedAt = async (id: string) =>
    (
      await client.query<{ asked_at: Date | null }>(
        `select asked_at from waitlist_ticket where id = '${id}'`,
      )
    ).rows[0].asked_at;

  it('前面還有超過 2 組時不詢問', async () => {
    await ask();

    expect(notify).not.toHaveBeenCalled();
    expect(await askedAt('a4')).toBeNull();
  });

  it('同組前面減到 2 組時詢問一次，並發的檢查也只送一次，其他組不受影響', async () => {
    await leave('a1');
    await Promise.all([ask(), ask()]);

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { waitlistTicketId: 'a4' },
      {
        push: {
          title: 'push.waitlist_asked.title',
          body: 'push.waitlist_asked.body',
          args: { organizationName: 'Biru', ticketNumber: 'A004' },
          path: '/waitlist/biru/a4',
          tag: 'a4:asked',
          ttlSeconds: 30 * 60,
          actions: [
            {
              action: 'confirm',
              title: 'push.waitlist_actions.confirm',
              path: '/waitlist/biru/a4?action=confirm',
            },
            {
              action: 'cancel',
              title: 'push.waitlist_actions.cancel',
              path: '/waitlist/biru/a4?action=cancel',
            },
          ],
        },
        email: expect.any(Function),
      },
    );
    expect(sendWaitlistNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        email: 'a4@example.com',
        kind: 'asked',
        lang: 'ja',
        ticketNumber: 'A004',
      }),
    );
    expect(await askedAt('a4')).not.toBeNull();
    expect(await askedAt('b4')).toBeNull();
  });

  it('已詢問過的號碼牌不再詢問', async () => {
    await ask();

    expect(notify).not.toHaveBeenCalled();
  });

  it('沒有 email 但有推播訂閱的號碼牌只推播', async () => {
    await leave('a2');
    await ask();

    expect(notify).toHaveBeenCalledExactlyOnceWith(
      { waitlistTicketId: 'a5' },
      expect.objectContaining({
        push: expect.objectContaining({ path: '/waitlist/biru/a5' }),
        email: null,
      }),
    );
  });

  it('沒有前台推播訂閱也沒有 email 的號碼牌不詢問', async () => {
    await leave('a3');
    await ask();

    expect(notify).not.toHaveBeenCalled();
    expect(await askedAt('a6')).toBeNull();
  });

  it('已按過保留的號碼牌不再詢問', async () => {
    await client.exec(`
      insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, locale, status, email, created_at, confirmed_at)
        values ('c1', 'org', '2026-11-19', 'C', 1, 6, 'en', 'waiting', 'c1@example.com', '2026-11-19T04:01:00Z', '2026-11-19T04:02:00Z');
    `);
    await ask();

    expect(notify).not.toHaveBeenCalled();
    expect(await askedAt('c1')).toBeNull();
  });
});
