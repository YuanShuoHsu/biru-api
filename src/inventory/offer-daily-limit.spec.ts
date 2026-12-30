import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { platformDayNumber } from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import type { HourlyOrders } from '../orders/hourly-orders.js';

import {
  businessDayOf,
  loadBusinessDay,
  loadBusinessDayInfo,
  mergeInventoryLevel,
  quietestHourStartMinutes,
  weekStartOf,
} from './offer-daily-limit.js';

const at = (local: string) => new Date(`${local}+08:00`).getTime();

describe('businessDayOf', () => {
  it('belongs to the day before until halfway through the closing gap', () => {
    const businessDay = businessDayOf(openingCalendar('Mo-Su 07:00-22:00', []));

    expect(businessDay.of(at('2026-09-01T02:29'))).toBe('2026-08-31');
    expect(businessDay.startOf(at('2026-09-01T02:29'))).toEqual(
      new Date(at('2026-08-31T02:30')),
    );
    expect(businessDay.of(at('2026-09-01T02:30'))).toBe('2026-09-01');
    expect(businessDay.startOf(at('2026-09-01T23:59'))).toEqual(
      new Date(at('2026-09-01T02:30')),
    );
  });

  it('starts the next day before midnight when the store closes early', () => {
    const businessDay = businessDayOf(
      openingCalendar('Mo-Su 07:00-22:00', [
        {
          openingHours: 'Mo-Su 11:00-15:00',
          validFrom: '2026-09-01',
          validThrough: '2026-09-01',
        },
      ]),
    );

    expect(businessDay.of(at('2026-09-01T22:59'))).toBe('2026-09-01');
    expect(businessDay.of(at('2026-09-01T23:00'))).toBe('2026-09-02');
    expect(businessDay.startOf(at('2026-09-02T01:00'))).toEqual(
      new Date(at('2026-09-01T23:00')),
    );
  });

  it('starts at 04:00 for a store without opening hours', () => {
    const businessDay = businessDayOf(openingCalendar(null, []));

    expect(businessDay.of(at('2026-09-01T03:59'))).toBe('2026-08-31');
    expect(businessDay.of(at('2026-09-01T04:00'))).toBe('2026-09-01');
  });
});

describe('quietestHourStartMinutes', () => {
  const weekStart = weekStartOf(platformDayNumber(at('2026-09-07T12:00')));
  const everyHour = (
    days: number,
    ordersAt: (hourOfDay: number) => number,
  ): HourlyOrders[] =>
    Array.from({ length: days * 24 }, (_, index) => {
      const hour = (weekStart - days) * 24 + index;
      return { hour, orders: ordersAt(hour % 24) };
    });

  it('takes the hour with the fewest orders per open day', () => {
    expect(
      quietestHourStartMinutes(
        everyHour(90, (hour) => (hour === 3 ? 1 : 5)),
        weekStart,
        () => true,
      ),
    ).toBe(3 * 60);
  });

  it('prefers the hour closest after 04:00 on a tie', () => {
    expect(
      quietestHourStartMinutes(
        everyHour(90, (hour) => (hour === 2 || hour === 6 ? 0 : 5)),
        weekStart,
        () => true,
      ),
    ).toBe(6 * 60);
  });

  it('ignores hours the store was closed', () => {
    const closedAtTwo = (time: number) =>
      new Date(time + 8 * 60 * 60 * 1000).getUTCHours() !== 2;

    expect(
      quietestHourStartMinutes(
        everyHour(90, (hour) => (hour === 2 ? 0 : hour === 5 ? 1 : 5)),
        weekStart,
        closedAtTwo,
      ),
    ).toBe(5 * 60);
  });

  it('needs 28 days since the first order in the window', () => {
    expect(
      quietestHourStartMinutes(
        everyHour(27, () => 1),
        weekStart,
        () => true,
      ),
    ).toBeNull();
    expect(
      quietestHourStartMinutes(
        everyHour(28, () => 1),
        weekStart,
        () => true,
      ),
    ).toBe(4 * 60);
  });

  it('only reads the 90 days before the week', () => {
    const lateOrders = everyHour(90, (hour) => (hour === 3 ? 0 : 5)).map(
      (row) => ({ ...row, hour: row.hour + 7 * 24 }),
    );

    expect(
      quietestHourStartMinutes(
        [
          ...everyHour(90, (hour) => (hour === 9 ? 0 : 5)),
          ...lateOrders.slice(-7 * 24),
        ],
        weekStart,
        () => true,
      ),
    ).toBe(9 * 60);
  });
});

describe('24 小時營業門市的換日點', () => {
  let client: PGlite;
  let sequence = 0;

  const addOrders = async (
    sellerId: string,
    days: number,
    ordersAt: (hourOfDay: number) => number,
    before = at('2026-09-07T00:00'),
  ) => {
    for (let index = 0; index < days * 24; index++) {
      const time = before - (days * 24 - index) * 60 * 60 * 1000;
      const count = ordersAt(new Date(time + 8 * 60 * 60 * 1000).getUTCHours());
      if (!count) continue;

      await client.query(
        `insert into "order" (id, created_at, customer, mode, order_number, payment_method, seller_id, subtotal)
         select 'o-' || $1 || '-' || n, $2::timestamp, '{}'::jsonb, 'pickup', 'o-' || $1 || '-' || n, 'Cash', $3, 100
         from generate_series(1, $4) n`,
        [++sequence, new Date(time).toISOString(), sellerId, count],
      );
    }
  };

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });

    for (const [id, openingHours] of [
      ['steady', 'Mo-Su 00:00-00:00'],
      ['prepaid', 'Mo-Su 00:00-00:00'],
      ['new', 'Mo-Su 00:00-00:00'],
      ['first', 'Mo-Su 00:00-00:00'],
      ['regular', 'Mo-Su 07:00-22:00'],
      ['brand', 'Mo-Su 06:00-04:00'],
    ])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段', $2)`,
        [id, openingHours],
      );
  });

  afterAll(async () => {
    await client.close();
  });

  const startOf = async (organizationId: string, local: string) =>
    (
      await loadBusinessDay(
        drizzle(client, { schema }),
        organizationId,
        at(local),
      )
    ).startOf(at(local));

  const infoOf = (organizationId: string, local: string) =>
    loadBusinessDayInfo(drizzle(client, { schema }), organizationId, at(local));

  it('starts at 04:00 before any store has 28 days of orders', async () => {
    await addOrders('first', 10, (hour) => (hour === 6 ? 0 : 1));

    expect(await startOf('first', '2026-09-08T12:00')).toEqual(
      new Date(at('2026-09-08T04:00')),
    );
    expect(await infoOf('first', '2026-09-08T12:00')).toEqual({
      basis: 'default',
      date: '2026-09-08',
      startsAt: new Date(at('2026-09-08T04:00')),
    });
  });

  it('starts at the quietest hour of the 90 days before the week', async () => {
    await addOrders('steady', 40, (hour) => (hour === 5 ? 0 : 2));

    expect(await startOf('steady', '2026-09-08T12:00')).toEqual(
      new Date(at('2026-09-08T05:00')),
    );
    expect(await startOf('steady', '2026-09-08T04:59')).toEqual(
      new Date(at('2026-09-07T05:00')),
    );
    expect(await infoOf('steady', '2026-09-08T04:59')).toEqual({
      basis: 'storeOrders',
      date: '2026-09-07',
      startsAt: new Date(at('2026-09-07T05:00')),
    });
  });

  it('ignores prepaid plan purchases when finding the quietest hour', async () => {
    await addOrders('prepaid', 40, (hour) => (hour === 5 ? 0 : 2));
    await client.exec(`
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into prepaid_plan (id, name, catalog_item_id, paid_quantity, unit_price) values ('plan', '{"zh-TW":"寄杯"}', 'latte', 5, 100);
      insert into "order" (id, created_at, customer, mode, order_number, payment_method, prepaid_plan_id, seller_id, subtotal)
        select 'plan-' || n, '2026-09-06T21:30:00Z'::timestamp - make_interval(days => n % 30 + 1), '{}'::jsonb, 'pickup', 'plan-' || n, 'Credit', 'plan', 'prepaid', 100
        from generate_series(1, 200) n;
    `);

    expect(await startOf('prepaid', '2026-09-08T12:00')).toEqual(
      new Date(at('2026-09-08T05:00')),
    );
  });

  it('follows the whole brand until the store has 28 days of orders', async () => {
    await addOrders('brand', 40, (hour) => (hour === 5 ? 0 : 3));
    await addOrders(
      'new',
      7,
      (hour) => (hour === 2 ? 0 : 1),
      at('2026-09-14T00:00'),
    );

    expect(await startOf('new', '2026-09-15T12:00')).toEqual(
      new Date(at('2026-09-15T05:00')),
    );
    expect((await infoOf('new', '2026-09-15T12:00')).basis).toBe('brandOrders');
  });

  it('keeps the closing gap for a store that closes overnight', async () => {
    expect(await startOf('regular', '2026-09-08T12:00')).toEqual(
      new Date(at('2026-09-08T02:30')),
    );
    expect(await infoOf('regular', '2026-09-08T12:00')).toEqual({
      basis: 'closingGap',
      date: '2026-09-08',
      startsAt: new Date(at('2026-09-08T02:30')),
    });
  });
});

describe('mergeInventoryLevel', () => {
  const current = { unitText: '杯', value: 5 };

  it('keeps fields the patch leaves out', () => {
    expect(mergeInventoryLevel(current, { value: 3 })).toEqual({
      unitText: '杯',
      value: 3,
    });
    expect(mergeInventoryLevel(current, {})).toEqual(current);
  });

  it('removes a field set to null and clears when nothing is left', () => {
    expect(mergeInventoryLevel(current, { value: null })).toEqual({
      unitText: '杯',
    });
    expect(
      mergeInventoryLevel(current, { unitText: null, value: null }),
    ).toBeNull();
    expect(mergeInventoryLevel(current, null)).toBeNull();
  });

  it('starts from nothing when there is no current value', () => {
    expect(mergeInventoryLevel(null, { unitText: null, value: 2 })).toEqual({
      value: 2,
    });
  });
});
