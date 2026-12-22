import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderQrService } from '../orders/order-qr.service.js';

import { WaitlistService } from './waitlist.service.js';

const taipei = (value: string) => new Date(`${value}:00+08:00`);

describe('WaitlistService.expireStaleTickets', () => {
  let client: PGlite;
  let service: WaitlistService;
  const emit = vi.fn();

  const insertTicket = (
    id: string,
    organizationId: string,
    createdAt: string,
    status = 'waiting',
  ) =>
    client.query(
      `insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, name, phone_number, locale, status, created_at)
       values ($1, $2, $3, 'A', (select count(*) + 1 from waitlist_ticket), 2, 'Amy', '+88691234' || lpad((select count(*) from waitlist_ticket)::text, 4, '0'), 'zh-TW', $4, $5)`,
      [
        id,
        organizationId,
        createdAt.slice(0, 10),
        status,
        taipei(createdAt).toISOString().replace('Z', ''),
      ],
    );

  const expiredIds = async () =>
    (
      await client.query<{ id: string }>(
        `select id from waitlist_ticket where status = 'expired' order by id`,
      )
    ).rows.map(({ id }) => id);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      { emit } as unknown as EventEmitter2,
      {} as OrderQrService,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
         ('day', 'Day', 'day', now(), 'TW', '臺北市', '中正區', '忠孝西路一段 1 號', 'Mo-Su 10:00-21:00'),
         ('night', 'Night', 'night', now(), 'TW', '臺北市', '中正區', '忠孝西路一段 1 號', 'Mo-Su 18:00-02:00'),
         ('always', 'Always', 'always', now(), 'TW', '臺北市', '中正區', '忠孝西路一段 1 號', null);`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      'delete from waitlist_ticket; delete from organization_special_hours',
    );
    emit.mockReset();
  });

  it('前一天沒處理的號碼牌在隔天開店前作廢，每間門市通知看板一次', async () => {
    await insertTicket('d1', 'day', '2026-12-21T20:30');
    await insertTicket('d2', 'day', '2026-12-21T20:40', 'called');
    await insertTicket('d3', 'day', '2026-12-21T20:50', 'seated');
    await insertTicket('n1', 'night', '2026-12-21T01:30');

    await expect(
      service.expireStaleTickets(taipei('2026-12-21T22:00')),
    ).resolves.toBe(1);
    await insertTicket('n2', 'night', '2026-12-22T01:30');
    emit.mockReset();
    await expect(
      service.expireStaleTickets(taipei('2026-12-22T11:00')),
    ).resolves.toBe(3);
    expect(await expiredIds()).toEqual(['d1', 'd2', 'n1', 'n2']);
    expect(emit).toHaveBeenCalledTimes(2);
    for (const organizationId of ['day', 'night'])
      expect(emit).toHaveBeenCalledWith('waitlist.updated', {
        organizationId,
        ticket: null,
      });
  });

  it('跨午夜營業的門市，營業中不作廢午夜前取的號碼牌，打烊後才作廢', async () => {
    await insertTicket('n1', 'night', '2026-12-21T23:50');
    await insertTicket('n2', 'night', '2026-12-22T00:30');

    await expect(
      service.expireStaleTickets(taipei('2026-12-22T01:00')),
    ).resolves.toBe(0);
    await expect(
      service.expireStaleTickets(taipei('2026-12-22T17:00')),
    ).resolves.toBe(2);
  });

  it('全天營業的門市維持 24 小時', async () => {
    await insertTicket('a1', 'always', '2026-12-21T20:00');

    await expect(
      service.expireStaleTickets(taipei('2026-12-22T19:00')),
    ).resolves.toBe(0);
    await expect(
      service.expireStaleTickets(taipei('2026-12-22T21:00')),
    ).resolves.toBe(1);
  });

  it('當天臨時改為公休時，不搶先作廢當天取的號碼牌', async () => {
    await client.exec(
      `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours) values ('s1', 'day', '2026-12-22', '2026-12-22', null)`,
    );
    await insertTicket('d1', 'day', '2026-12-22T10:05');

    await expect(
      service.expireStaleTickets(taipei('2026-12-22T14:00')),
    ).resolves.toBe(0);
  });

  it('沒有進行中的號碼牌時不更新', async () => {
    await expect(service.expireStaleTickets()).resolves.toBe(0);
    expect(emit).not.toHaveBeenCalled();
  });
});
