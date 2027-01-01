import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { issueWaitlistQrSession } from '../waitlist/waitlist-qr-token.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

import { OrganizationsService } from './organizations.service.js';

const QR_SECRET = 'qr-secret';
const at = (time: string) => new Date(`${time}:00+08:00`);

describe('門市開幕前後（PGlite）', () => {
  let client: PGlite;
  let organizations: OrganizationsService;
  let reservations: ReservationsService;
  let waitlist: WaitlistService;

  const book = (time: string, slug = 'biru') =>
    reservations.create(
      slug,
      'u1',
      {
        name: '王小明',
        partySize: 2,
        phoneNumber: '+886912345678',
        startAt: at(time).toISOString(),
      },
      null,
    );
  const takeNumber = () =>
    waitlist.createTicket(
      'biru',
      { name: '王小明', partySize: 2, phoneNumber: '+886912345678' },
      null,
      'zh-TW',
      null,
      issueWaitlistQrSession('org', QR_SECRET).value,
    );

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    const db = pglite as unknown as DrizzleDB;
    const orderQrService = new OrderQrService(db);
    organizations = new OrganizationsService(db, new FakeImageStorageService());
    reservations = new ReservationsService(
      db,
      new EventEmitter2(),
      orderQrService,
    );
    waitlist = new WaitlistService(db, new EventEmitter2(), orderQrService);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: at('2026-12-20T11:00'), toFake: ['Date'] });
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 18:00-02:00'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-18:00');
      insert into organization_qr_secret (organization_id, secret) values ('org', '${QR_SECRET}');
      insert into "user" (id, name, first_name, email) values ('u1', '王小明', '小明', 'u1@example.com');
      ${diningTablesSql('org', 4)}
      ${diningTablesSql('other', 4)}
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('既有門市維持營業中', async () => {
    expect(await organizations.organizationBySlug('biru')).toMatchObject({
      comingSoon: false,
      openingDate: null,
    });
  });

  it('開幕日未定：不能取號與訂位，仍列在門市列表', async () => {
    await organizations.setOpening('org', {
      comingSoon: true,
      openingDate: null,
    });

    expect(
      (await organizations.organizations()).map(({ comingSoon, id }) => [
        id,
        comingSoon,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['org', true],
        ['other', false],
      ]),
    );
    expect(await waitlist.getPublicStatus('biru')).toMatchObject({
      open: false,
    });
    await expect(takeNumber()).rejects.toMatchObject({
      response: { code: 'organizationComingSoon' },
      status: 409,
    });
    expect((await reservations.findDates('biru')).dates).toEqual([]);
    await expect(book('2026-12-25T19:00')).rejects.toMatchObject({
      response: { code: 'organizationComingSoon' },
    });
  });

  it('只開放開幕日以後的訂位，其他門市不受影響', async () => {
    await organizations.setOpening('org', {
      comingSoon: true,
      openingDate: '2026-12-25',
    });

    expect((await reservations.findDates('biru')).dates[0]).toBe('2026-12-25');
    expect((await reservations.findDates('other')).dates[0]).toBe('2026-12-20');
    await expect(book('2026-12-24T19:00')).rejects.toMatchObject({
      response: { code: 'reservationSlotUnavailable' },
    });
    await expect(book('2026-12-25T19:00')).resolves.toMatchObject({
      status: 'booked',
    });
  });

  it('台灣時間開幕日當天自動開放，前一晚的跨夜時段不算', async () => {
    await organizations.setOpening('org', {
      comingSoon: true,
      openingDate: '2026-12-25',
    });

    vi.setSystemTime(at('2026-12-24T23:59'));
    expect(await organizations.organizationBySlug('biru')).toMatchObject({
      comingSoon: true,
    });

    vi.setSystemTime(at('2026-12-25T00:30'));
    expect(await organizations.organizationBySlug('biru')).toMatchObject({
      comingSoon: false,
    });
    await expect(takeNumber()).rejects.toMatchObject({
      response: { code: 'waitlistClosed' },
    });

    vi.setSystemTime(at('2026-12-25T18:00'));
    await expect(takeNumber()).resolves.toMatchObject({ ticketNumber: 'A001' });
  });

  it('延後開幕時，新開幕日前還有訂位就擋下', async () => {
    await organizations.setOpening('org', {
      comingSoon: true,
      openingDate: '2026-12-25',
    });
    await book('2026-12-26T19:00');

    for (const openingDate of ['2026-12-27', null])
      await expect(
        organizations.setOpening('org', { comingSoon: true, openingDate }),
      ).rejects.toMatchObject({
        response: { code: 'openingHasReservations' },
        status: 409,
      });
    await expect(
      organizations.setOpening('org', {
        comingSoon: true,
        openingDate: '2026-12-26',
      }),
    ).resolves.toMatchObject({ openingDate: '2026-12-26' });
  });

  it('營業中改成尚未開幕時，開幕日前還有沒完成的自取單就擋下', async () => {
    await client.exec(`
      insert into "order" (id, customer, mode, order_number, payment_method, order_status, payment_date, seller_id, subtotal, pickup_time, is_trial) values
        ('paid', '{"name":"客人"}', 'pickup', '1', 'Credit', 'OrderProcessing', now(), 'org', 100, '2026-12-21 10:00+00', false),
        ('done', '{"name":"客人"}', 'pickup', '2', 'Credit', 'OrderDelivered', now(), 'org', 100, '2026-12-22 10:00+00', false),
        ('trial', '{"name":"員工"}', 'pickup', '3', 'Cash', 'OrderPaymentDue', null, 'org', 100, '2026-12-23 10:00+00', true),
        ('other', '{"name":"客人"}', 'pickup', '4', 'Credit', 'OrderProcessing', now(), 'other', 100, '2026-12-23 10:00+00', false);
    `);
    const close = (openingDate: string | null) =>
      organizations.setOpening('org', { comingSoon: true, openingDate });

    for (const openingDate of ['2026-12-22', null])
      await expect(close(openingDate)).rejects.toMatchObject({
        response: { code: 'openingHasPickupOrders' },
        status: 409,
      });
    expect(await organizations.organizationBySlug('biru')).toMatchObject({
      comingSoon: false,
    });

    await expect(close('2026-12-21')).resolves.toMatchObject({
      openingDate: '2026-12-21',
    });
    await client.exec(
      `update "order" set order_status = 'OrderDelivered' where id = 'paid'`,
    );
    await expect(close(null)).resolves.toMatchObject({ comingSoon: true });
  });

  it('已在營業的門市不能有開幕日', async () => {
    await expect(
      organizations.setOpening('org', {
        comingSoon: false,
        openingDate: '2026-12-25',
      }),
    ).rejects.toMatchObject({
      response: { code: 'openingDateRequiresComingSoon' },
      status: 400,
    });
  });
});
