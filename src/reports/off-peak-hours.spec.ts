import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  isValidOpeningHours,
  openingCalendar,
} from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { createPGlite } from '../../test/pglite.js';
import { offPeakHoursOf } from './off-peak-hours.js';
import { OffPeakHoursService } from './off-peak-hours.service.js';

// 1970-01-05 是星期一
const MONDAY = 4;
const WEEKS = 8;
const THROUGH = MONDAY + WEEKS * 7;

const hourly = (
  ordersAt: (weekday: number, hour: number) => number,
  weeks = WEEKS,
) =>
  Array.from({ length: weeks * 7 * 24 }, (_, index) => {
    const hour = THROUGH * 24 - weeks * 7 * 24 + index;
    return {
      hour,
      orders: ordersAt((Math.floor(hour / 24) - MONDAY) % 7, hour % 24),
    };
  }).filter(({ orders }) => orders > 0);

const suggest = (
  rows: ReturnType<typeof hourly>,
  openingHours: string,
  specials: Parameters<typeof openingCalendar>[1] = [],
) =>
  offPeakHoursOf(
    rows,
    openingCalendar(openingHours, specials),
    MONDAY,
    THROUGH,
  );

describe('offPeakHoursOf', () => {
  it('把單量不到平均一半的連續時段整理成促銷用的時段文字，同時段的星期合併', () => {
    const result = suggest(
      hourly((weekday, hour) =>
        weekday < 2 && hour >= 14 && hour < 17 ? 1 : 10,
      ),
      'Mo-Fr 09:00-18:00',
    );

    expect(result.suggestedHours).toBe('Mo,Tu 14:00-17:00');
    expect(isValidOpeningHours(result.suggestedHours!)).toBe(true);
    expect(result.hours).toHaveLength(45);
    expect(result.hours.filter(({ isOffPeak }) => isOffPeak)).toHaveLength(6);
    expect(result.averageOrders).toBe(8.8);
  });

  it('只有 1 小時偏低時不建議', () => {
    const result = suggest(
      hourly((_weekday, hour) => (hour === 14 ? 1 : 10)),
      'Mo-Su 09:00-18:00',
    );

    expect(result).toMatchObject({ hasEnoughData: true, suggestedHours: null });
  });

  it('營業到午夜時，結束時間寫成 00:00', () => {
    const result = suggest(
      hourly((_weekday, hour) => (hour >= 22 ? 1 : 10)),
      'Mo 10:00-00:00',
    );

    expect(result.suggestedHours).toBe('Mo 22:00-00:00');
  });

  it('打烊與只營業半小時的時段不列入，公休日不會拉低平均', () => {
    const result = suggest(
      hourly((_weekday, hour) => (hour === 8 ? 1 : 10)),
      'Mo 08:30-12:00',
      [
        {
          openingHours: null,
          validFrom: '1970-01-05',
          validThrough: '1970-01-05',
        },
      ],
    );

    expect(
      result.hours.map(({ averageOrders, hour }) => [hour, averageOrders]),
    ).toEqual([
      [9, 10],
      [10, 10],
      [11, 10],
    ]);
  });

  it('單量太少或開店不到 4 週時不建議', () => {
    const quiet = suggest(
      hourly((_weekday, hour) => (hour < 12 ? 1 : 0)),
      'Mo-Su 09:00-18:00',
    );
    expect(quiet).toMatchObject({ hasEnoughData: false, suggestedHours: null });
    expect(quiet.hours.some(({ isOffPeak }) => isOffPeak)).toBe(false);

    expect(
      suggest(
        hourly(() => 10, 3),
        'Mo-Su 09:00-18:00',
      ),
    ).toEqual({
      averageOrders: null,
      hasEnoughData: false,
      hours: [],
      suggestedHours: null,
    });
    expect(suggest([], 'Mo-Su 09:00-18:00').hours).toEqual([]);
  });
});

describe('OffPeakHoursService', () => {
  let client: PGlite;
  let service: OffPeakHoursService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new OffPeakHoursService(db as unknown as DrizzleDB);

    // 2026-10-05 起的 8 個星期一，台灣時間 10 點 9 單、14 與 15 點各 1 單，另有不該計入的未付款訂單
    await client.exec(
      `insert into organization (id, name, slug, created_at, opening_hours, address_country, address_locality, address_region, street_address) values
         ('org', 'Biru', 'biru', now(), 'Mo 10:00-16:00', 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, created_at)
       select week || '-' || hour || '-' || n || '-' || status, '{"name":"客人"}', 'counter', '1', status::order_status, 'Cash', 'org', 100,
         timestamp '2026-10-05 02:30' + week * interval '7 days' + (hour - 10) * interval '1 hour'
       from generate_series(0, 7) week,
         generate_series(10, 15) hour,
         generate_series(1, 9) n,
         unnest(array['OrderDelivered', 'OrderPaymentDue']) status
       where hour < 14 or n = 1 or status = 'OrderPaymentDue';`,
    );
  }, 60_000);

  afterAll(() => client.close());

  it('以最近 8 週的計入訂單、依台灣時間的下單時間算出離峰，不含今天', async () => {
    const result = await service.getOffPeakHours(
      'org',
      new Date('2026-11-30T12:00:00+08:00'),
    );

    expect(result).toMatchObject({
      since: '2026-10-05',
      until: '2026-11-29',
      hasEnoughData: true,
      suggestedHours: 'Mo 14:00-16:00',
    });
    expect(
      result.hours.map(({ averageOrders, day, hour }) => [
        day,
        hour,
        averageOrders,
      ]),
    ).toEqual([
      ['Mo', 10, 9],
      ['Mo', 11, 9],
      ['Mo', 12, 9],
      ['Mo', 13, 9],
      ['Mo', 14, 1],
      ['Mo', 15, 1],
    ]);
  });
});
