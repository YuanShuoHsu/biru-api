import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { Printer } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  PRINTER_OFFLINE_AFTER_MS,
  PrintersService,
} from '../printers/printers.service.js';

import { ReservationSlipsService } from './reservation-slips.service.js';

const DATE = '2026-12-20';
const at = (time: string, date = DATE) => new Date(`${date}T${time}:00+08:00`);
const PRINTER = { organizationId: 'org' } as Printer;

describe('ReservationSlipsService（PGlite）', () => {
  let client: PGlite;
  let service: ReservationSlipsService;

  const book = async (
    id: string,
    startAt: Date,
    { date = DATE, status = 'booked', tables = [1] } = {},
  ) => {
    const endAt = new Date(startAt.getTime() + 2 * 60 * 60_000);
    await client.query(
      `insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, name, phone_number, status)
       values ($1, 'org', 'u1', $2, $3, $4, 2, '王小明', '+886912345678', $5)`,
      [id, date, startAt, endAt, status],
    );
    for (const tableNumber of tables)
      await client.query(
        `insert into reservation_table (id, reservation_id, organization_id, table_number, start_at, end_at, status)
         values ($1, $2, 'org', $3, $4, $5, $6)`,
        [`${id}-${tableNumber}`, id, tableNumber, startAt, endAt, status],
      );
  };
  const addPrinter = (lastSeenAt = new Date()) =>
    client.query(
      `insert into printer (id, organization_id, purpose, username, digest_ha1, last_seen_at) values ('p', 'org', 'invoice', 'p', 'x', $1::timestamptz at time zone 'utc')`,
      [lastSeenAt],
    );
  const jobs = async () =>
    (
      await client.query<{ reservation_id: string; status: string }>(
        'select reservation_id, status from reservation_print_job order by created_at',
      )
    ).rows.map((row) => [row.reservation_id, row.status]);

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ReservationSlipsService(
      db as unknown as DrizzleDB,
      new PrintersService(
        db as unknown as DrizzleDB,
        {
          getOrThrow: () => 'https://api.example.com',
        } as unknown as ConfigService,
      ),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: at('09:00'), toFake: ['Date'] });
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-18:00');
      insert into "user" (id, name, first_name, email) values ('u1', '王小明', '小明', 'u1@example.com');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('排印', () => {
    it('開店後依時間排進當天所有已訂位的，明天的與已入座的不印，也不重複', async () => {
      await addPrinter();
      await book('late', at('16:00'));
      await book('early', at('10:00'), { tables: [2] });
      await book('seated', at('09:00'), { status: 'seated', tables: [3] });
      await book('tomorrow', at('10:00', '2026-12-21'), {
        date: '2026-12-21',
      });

      await expect(service.enqueueDue(at('08:59'))).resolves.toBe(0);
      await expect(service.enqueueDue()).resolves.toBe(2);
      await expect(service.enqueueDue()).resolves.toBe(0);
      expect(await jobs()).toEqual([
        ['early', 'queued'],
        ['late', 'queued'],
      ]);
    });

    it('沒有發票機、已超過遲到保留、臨時公休的不印', async () => {
      await book('r1', at('10:00'));
      await expect(service.enqueueDue()).resolves.toBe(0);

      await addPrinter();
      await expect(service.enqueueDue(at('10:10'))).resolves.toBe(0);

      await client.query(
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through) values ('s', 'org', $1, $1)`,
        [DATE],
      );
      await expect(service.enqueueDue()).resolves.toBe(0);
    });

    it('跨過午夜的訂位隔天凌晨營業中仍會印', async () => {
      await client.query(
        `update organization set opening_hours = 'Mo-Su 18:00-04:00'`,
      );
      await addPrinter();
      await book('r1', at('01:00', '2026-12-21'));

      await expect(service.enqueueDue(at('00:30', '2026-12-21'))).resolves.toBe(
        1,
      );
    });

    it('跨過午夜還在營業時，不會提早印出當天晚上的', async () => {
      await client.query(
        `update organization set opening_hours = 'Mo-Su 18:00-02:00'`,
      );
      await addPrinter();
      await book('tonight', at('20:00', '2026-12-21'), { date: '2026-12-21' });

      await expect(service.enqueueDue(at('00:30', '2026-12-21'))).resolves.toBe(
        0,
      );
      await expect(service.enqueueDue(at('18:00', '2026-12-21'))).resolves.toBe(
        1,
      );
    });

    it('臨時提早打烊時，只印打烊前的', async () => {
      await addPrinter();
      await book('kept', at('10:00'));
      await book('closed', at('16:00'), { tables: [2] });
      await client.query(
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours) values ('s', 'org', $1, $1, 'Mo-Su 09:00-13:00')`,
        [DATE],
      );

      await expect(service.enqueueDue()).resolves.toBe(1);
      expect(await jobs()).toEqual([['kept', 'queued']]);
    });

    it('小單作廢後重新排印', async () => {
      await addPrinter();
      await book('r1', at('12:00'));
      await service.enqueueDue();
      await client.exec(
        `update reservation_print_job set status = 'cancelled'`,
      );

      await expect(service.enqueueDue()).resolves.toBe(1);
      expect(await jobs()).toEqual([
        ['r1', 'cancelled'],
        ['r1', 'queued'],
      ]);
    });
  });

  describe('列印', () => {
    it('交給印表機、記下結果，後台看得到狀態', async () => {
      await addPrinter();
      await book('r1', at('12:00'), { tables: [2, 1] });
      await service.enqueueDue();
      await expect(service.findStatuses(['r1'])).resolves.toEqual(
        new Map([['r1', 'pending']]),
      );

      const [entry, ...rest] = await service.poll(PRINTER);
      expect(rest).toEqual([]);
      expect(entry.receipt).toContain('<image width="416"');

      const results = [
        { code: '', printJobId: entry.id, success: true },
        { code: '', printJobId: 'other', success: true },
      ];
      await expect(service.report(PRINTER, results)).resolves.toEqual([
        results[1],
      ]);
      await expect(service.findStatuses(['r1'])).resolves.toEqual(
        new Map([['r1', 'printed']]),
      );
    });

    it('等印表機恢復連線時已入座或已結束的取消，不印', async () => {
      await addPrinter();
      await book('seated', at('10:00'));
      await book('ended', at('10:00'), { tables: [2] });
      await service.enqueueDue();
      await client.exec(
        `update reservation set status = 'seated' where id = 'seated'`,
      );

      vi.setSystemTime(at('12:00'));
      await expect(service.poll(PRINTER)).resolves.toEqual([]);
      expect((await jobs()).map(([, status]) => status)).toEqual([
        'cancelled',
        'cancelled',
      ]);
    });
  });

  it('排印後改到別天的不印，當天再重新排印', async () => {
    await addPrinter();
    await book('r1', at('12:00', '2026-12-21'), { date: '2026-12-21' });
    await client.exec(
      `insert into reservation_print_job (id, organization_id, reservation_id) values ('stale', 'org', 'r1')`,
    );

    await expect(service.poll(PRINTER)).resolves.toEqual([]);
    expect(await jobs()).toEqual([['r1', 'cancelled']]);
    await expect(service.enqueueDue(at('09:00', '2026-12-21'))).resolves.toBe(
      1,
    );
  });

  describe('補印', () => {
    it('再排一張；還在排隊時不重複', async () => {
      await addPrinter();
      await book('r1', at('12:00'));
      await service.enqueueDue();
      await service.reprint('org', 'r1');
      expect(await jobs()).toEqual([['r1', 'queued']]);

      await client.exec(`update reservation_print_job set status = 'unknown'`);
      vi.setSystemTime(at('09:01'));
      await client.query(
        `update printer set last_seen_at = $1::timestamptz at time zone 'utc'`,
        [new Date()],
      );
      await service.reprint('org', 'r1');
      expect(await jobs()).toEqual([
        ['r1', 'unknown'],
        ['r1', 'queued'],
      ]);
      await expect(service.findStatuses(['r1'])).resolves.toEqual(
        new Map([['r1', 'pending']]),
      );
    });

    it('明天的、已經結束的都拒絕', async () => {
      await addPrinter();
      await book('tomorrow', at('12:00', '2026-12-21'), { date: '2026-12-21' });
      await book('ended', at('06:00'), { tables: [2] });

      for (const id of ['tomorrow', 'ended'])
        await expect(service.reprint('org', id)).rejects.toMatchObject({
          response: { code: 'reservationTransitionInvalid' },
        });
    });

    it('發票機離線、別間門市或已取消的訂位都拒絕', async () => {
      await addPrinter(new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS * 2));
      await book('r1', at('12:00'));
      await client.exec(`
        insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, status, cancel_reason, cancelled_at)
        select 'gone', organization_id, user_id, service_date, start_at, end_at, party_size, 'cancelled', 'customer', now() from reservation where id = 'r1'
      `);

      for (const [organizationId, id, status] of [
        ['org', 'r1', 409],
        ['org', 'gone', 409],
        ['other', 'r1', 404],
      ] as const)
        await expect(service.reprint(organizationId, id)).rejects.toMatchObject(
          { status },
        );
    });
  });
});
