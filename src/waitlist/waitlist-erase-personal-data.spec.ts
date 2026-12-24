import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderQrService } from '../orders/order-qr.service.js';

import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService.erasePersonalData', () => {
  let client: PGlite;
  let service: WaitlistService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      {} as OrderQrService,
    );

    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
         ('store', 'Biru', 'biru', now(), 'TW', '臺北市', '中正區', '忠孝西路一段 1 號');
       insert into waitlist_ticket (id, organization_id, service_date, prefix, number, party_size, name, phone_number, email, locale, status, idempotency_fingerprint, created_at, ended_at) values
         ('old-seated', 'store', '2026-01-01', 'A', 1, 2, 'Amy', '+886912345678', 'amy@example.com', 'zh-TW', 'seated', 'hash', now() - interval '40 days', now() - interval '31 days'),
         ('old-cancelled', 'store', '2026-01-01', 'A', 2, 2, 'Bo', null, null, 'zh-TW', 'cancelled', null, now() - interval '31 days', null),
         ('recently-ended', 'store', '2026-01-01', 'A', 3, 2, 'Cy', '+886912345679', null, 'zh-TW', 'noShow', null, now() - interval '40 days', now() - interval '29 days'),
         ('old-waiting', 'store', '2026-01-01', 'A', 4, 2, 'Dee', '+886912345670', null, 'zh-TW', 'waiting', null, now() - interval '40 days', null);
       insert into audit_log (id, actor_name, actor_email, organization_id, resource, resource_id, action, changes, created_at) values
         ('audit-old', 'Owner', 'owner@example.com', 'store', 'waitlistTicket', 'old-seated', 'update', '{"name":{"before":"Amy","after":"Amy Lee"},"partySize":{"before":2,"after":3}}', now()),
         ('audit-recent', 'Owner', 'owner@example.com', 'store', 'waitlistTicket', 'recently-ended', 'update', '{"name":{"before":"Cy","after":"Cyd"}}', now()),
         ('audit-recent-created', 'Owner', 'owner@example.com', 'store', 'waitlistTicket', 'recently-ended', 'create', '{"idempotencyFingerprint":{"before":null,"after":"hash"},"partySize":{"before":null,"after":2}}', now());`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('清除結束超過 30 天的號碼牌個資與其異動紀錄中的同欄位，未結束或結束未滿 30 天的不動', async () => {
    expect(await service.erasePersonalData()).toBe(2);

    const { rows: tickets } = await client.query(
      'select id, name, phone_number, email, idempotency_fingerprint from waitlist_ticket order by number',
    );
    expect(tickets).toEqual([
      {
        id: 'old-seated',
        name: null,
        phone_number: null,
        email: null,
        idempotency_fingerprint: null,
      },
      {
        id: 'old-cancelled',
        name: null,
        phone_number: null,
        email: null,
        idempotency_fingerprint: null,
      },
      {
        id: 'recently-ended',
        name: 'Cy',
        phone_number: '+886912345679',
        email: null,
        idempotency_fingerprint: null,
      },
      {
        id: 'old-waiting',
        name: 'Dee',
        phone_number: '+886912345670',
        email: null,
        idempotency_fingerprint: null,
      },
    ]);

    const { rows: audits } = await client.query(
      'select id, changes from audit_log order by id',
    );
    expect(audits).toEqual([
      { id: 'audit-old', changes: { partySize: { before: 2, after: 3 } } },
      {
        id: 'audit-recent',
        changes: { name: { before: 'Cy', after: 'Cyd' } },
      },
      {
        id: 'audit-recent-created',
        changes: { partySize: { before: null, after: 2 } },
      },
    ]);

    expect(await service.erasePersonalData()).toBe(0);
  });
});
