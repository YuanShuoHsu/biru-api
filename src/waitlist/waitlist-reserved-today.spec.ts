import type { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { OrderQrService } from '../orders/order-qr.service.js';

import { issueWaitlistQrSession } from './waitlist-qr-token.js';
import { WaitlistService } from './waitlist.service.js';

const QR_SECRET = 'qr-secret';
const at = (time: string) => new Date(`${time}:00+08:00`);

describe('同一天已有訂位時不能取號（PGlite）', () => {
  let client: PGlite;
  let service: WaitlistService;

  const reserve = (
    startAt: string,
    {
      serviceDate = startAt.slice(0, 10),
      status = 'booked',
      store = 'org',
    } = {},
  ) =>
    client.query(
      `insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, status, cancel_reason, cancelled_at)
       values ('r1', $1, 'u1', $2, $3::timestamptz, $3::timestamptz + interval '2 hours', 2, $4, $5, $6)`,
      [
        store,
        serviceDate,
        at(startAt),
        status,
        status === 'cancelled' ? 'customer' : null,
        status === 'cancelled' ? at(startAt) : null,
      ],
    );
  const take = (userId: string | null = 'u1') =>
    service.createTicket(
      'biru',
      { name: '王小明', partySize: 2, phoneNumber: '+886912345678' },
      userId,
      'zh-TW',
      null,
      issueWaitlistQrSession('org', QR_SECRET).value,
    );

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      new OrderQrService(db as unknown as DrizzleDB),
    );
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: at('2026-12-20T11:00'), toFake: ['Date'] });
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into organization_qr_secret (organization_id, secret) values ('org', '${QR_SECRET}');
      insert into "user" (id, name, first_name, email) values ('u1', '王小明', '小明', 'u1@example.com');
      ${diningTablesSql('org', 4)}
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('提示直接到訂位的桌位報到；訪客不受影響', async () => {
    await reserve('2026-12-20T18:00');

    await expect(take()).rejects.toMatchObject({
      response: { code: 'waitlistReservedToday' },
      status: 409,
    });
    await expect(take(null)).resolves.toMatchObject({ ticketNumber: 'A001' });
  });

  it('前一個營業日跨過午夜的訂位也算', async () => {
    vi.setSystemTime(at('2026-12-21T00:10'));
    await reserve('2026-12-21T00:30', { serviceDate: '2026-12-20' });

    await expect(take()).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    ['明天', '2026-12-21T11:30', {}],
    ['別間門市', '2026-12-20T18:00', { store: 'other' }],
    ['已取消', '2026-12-20T18:00', { status: 'cancelled' }],
    ['已入座', '2026-12-20T10:00', { status: 'seated' }],
    ['超過遲到保留時間', '2026-12-20T10:50', {}],
  ])('%s的訂位不影響取號', async (_, startAt, options) => {
    await reserve(startAt, options);

    await expect(take()).resolves.toMatchObject({ ticketNumber: 'A001' });
  });
});
