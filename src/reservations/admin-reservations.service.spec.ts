import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { AdminReservationsService } from './admin-reservations.service.js';
import { ReservationSlipsService } from './reservation-slips.service.js';

const DATE = '2026-12-20';
const at = (time: string, date = DATE) => new Date(`${date}T${time}:00+08:00`);

describe('AdminReservationsService（PGlite）', () => {
  let client: PGlite;
  let service: AdminReservationsService;
  let slips: ReservationSlipsService;

  const emit = vi.fn();
  const book = async (
    id: string,
    from: string,
    to: string,
    tableNumbers: number[],
    { date = DATE, status = 'booked', userId = 'u1' } = {},
  ) => {
    const startAt = at(from, date);
    const endAt = at(to, date);
    await client.query(
      `insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, name, phone_number, status, ended_at)
       values ($1, 'org', $2, $3, $4, $5, 2, '王小明', '+886912345678', $6, null)`,
      [id, userId, date, startAt, endAt, status],
    );
    for (const tableNumber of tableNumbers)
      await client.query(
        `insert into reservation_table (id, reservation_id, organization_id, table_number, start_at, end_at, status)
         values ($1, $2, 'org', $3, $4, $5, $6)`,
        [`${id}-${tableNumber}`, id, tableNumber, startAt, endAt, status],
      );
  };
  const order = (id: string, tableNumber: number, userId: string | null) =>
    client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, user_id, table_number, created_at)
       values ($1, '{}', 'dineIn', $1, 'Cash', 'org', 100, $2, $3, $4::timestamptz at time zone 'utc')`,
      [id, userId, tableNumber, new Date(Date.now() - 30 * 60_000)],
    );
  const day = async () =>
    new Map(
      (await service.findDay('org')).reservations.map((found) => [
        found.id,
        found,
      ]),
    );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    slips = new ReservationSlipsService(
      db as unknown as DrizzleDB,
      { registerSource: vi.fn() } as never,
    );
    service = new AdminReservationsService(
      db as unknown as DrizzleDB,
      { emit } as never,
      slips,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: at('11:40'), toFake: ['Date'] });
    emit.mockClear();
    await client.exec(`
      truncate organization, "user", "order", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-18:00'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段', null);
      insert into "user" (id, name, first_name, email) values
        ('u1', '王小明', '小明', 'u1@example.com'),
        ('u2', '陳小華', '小華', 'u2@example.com');
      insert into dining_table (id, organization_id, table_number, min_party_size, max_party_size) values
        ('t1', 'org', 1, 1, 4), ('t2', 'org', 2, 1, 4), ('t3', 'org', 3, 1, 4), ('t4', 'org', 4, 1, 4), ('t5', 'org', 5, 1, 4);
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('列出當天的訂位，標示逾時與臨時公休', async () => {
    await book('late', '11:00', '13:00', [1]);
    await book('next', '12:00', '14:00', [2, 3]);
    await client.exec(`
      insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours)
      values ('short', 'org', '${DATE}', '${DATE}', 'Mo-Su 09:00-13:00');
    `);

    await expect(service.findDay('org')).resolves.toMatchObject({
      date: DATE,
      reservations: [
        {
          availableTransitions: ['seated', 'noShow', 'cancelled'],
          closedBy: null,
          id: 'late',
          overdue: true,
        },
        {
          availableTransitions: ['seated', 'cancelled'],
          closedBy: 'specialHours',
          id: 'next',
          name: '王小明',
          overdue: false,
          tableNumbers: [2, 3],
        },
      ],
    });
    await expect(service.findDay('org', '2026-12-21')).resolves.toEqual({
      date: '2026-12-21',
      reservations: [],
    });
    await expect(service.findDay('other')).resolves.toMatchObject({
      reservations: [],
    });
  });

  describe('前幾天沒處理的訂位', () => {
    it('依營業日列出逾時的筆數，已處理、今天與別間門市的不算', async () => {
      await book('r1', '11:00', '13:00', [1], { date: '2026-12-17' });
      await book('r2', '11:00', '13:00', [1], { date: '2026-12-19' });
      await book('r3', '12:00', '14:00', [2], { date: '2026-12-19' });
      await book('seated', '11:00', '13:00', [3], {
        date: '2026-12-19',
        status: 'seated',
      });
      await book('noShow', '11:00', '13:00', [4], {
        date: '2026-12-18',
        status: 'noShow',
      });
      await book('today', '11:00', '13:00', [1]);

      await expect(service.findOverdueDays('org')).resolves.toEqual([
        { count: 1, date: '2026-12-17' },
        { count: 2, date: '2026-12-19' },
      ]);
      await expect(service.findOverdueDays('other')).resolves.toEqual([]);

      await service.transition('org', 'r1', 'noShow');
      await service.transition('org', 'r2', 'seated');
      await expect(service.findOverdueDays('org')).resolves.toEqual([
        { count: 1, date: '2026-12-19' },
      ]);
    });

    it('門市那天不營業的不算，因為不能標記未到', async () => {
      await book('r1', '11:00', '13:00', [1], { date: '2026-12-18' });
      await book('r2', '11:00', '13:00', [1], { date: '2026-12-19' });
      await client.exec(`
        insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours)
        values ('closed', 'org', '2026-12-18', '2026-12-18', null);
      `);

      await expect(service.findOverdueDays('org')).resolves.toEqual([
        { count: 1, date: '2026-12-19' },
      ]);
    });

    it('剛過午夜、還在遲到保留時間內的不算', async () => {
      await client.exec(
        `update organization set opening_hours = 'Mo-Su 00:00-00:00' where id = 'org'`,
      );
      await book('r1', '23:55', '23:59', [1], { date: '2026-12-19' });

      vi.setSystemTime(at('00:04'));
      await expect(service.findOverdueDays('org')).resolves.toEqual([]);
      vi.setSystemTime(at('00:05'));
      await expect(service.findOverdueDays('org')).resolves.toEqual([
        { count: 1, date: '2026-12-19' },
      ]);
    });
  });

  it('依下一筆訂位的時間說明每張桌能不能安排現場客人', async () => {
    await book('soon', '12:30', '14:30', [1]);
    await book('later', '13:40', '15:40', [2]);
    await book('eating', '11:00', '13:00', [5, 3], { status: 'seated' });
    await book('gone', '12:00', '14:00', [4], { status: 'noShow' });

    await expect(service.findTables('org')).resolves.toEqual(
      [
        {
          nextStartAt: at('12:30'),
          seatedReservation: null,
          seatedUntil: null,
          walkIn: 'unavailable',
        },
        {
          nextStartAt: at('13:40'),
          seatedReservation: null,
          seatedUntil: null,
          walkIn: 'group',
        },
        {
          nextStartAt: null,
          seatedReservation: {
            id: 'eating',
            name: '王小明',
            startAt: at('11:00'),
            tableNumbers: [3, 5],
          },
          seatedUntil: at('13:00'),
          walkIn: 'unavailable',
        },
        {
          nextStartAt: null,
          seatedReservation: null,
          seatedUntil: null,
          walkIn: 'any',
        },
        {
          nextStartAt: null,
          seatedReservation: {
            id: 'eating',
            name: '王小明',
            startAt: at('11:00'),
            tableNumbers: [3, 5],
          },
          seatedUntil: at('13:00'),
          walkIn: 'unavailable',
        },
      ].map((table, index) => ({
        ...table,
        maxPartySize: 4,
        minPartySize: 1,
        tableNumber: index + 1,
      })),
    );
  });

  describe('狀態', () => {
    it('標記未到、補入座、退回已訂位，桌位狀態跟著變', async () => {
      await book('r1', '11:00', '13:00', [1]);

      await service.transition('org', 'r1', 'noShow');
      expect((await day()).get('r1')).toMatchObject({ status: 'noShow' });
      await service.transition('org', 'r1', 'seated');
      expect((await day()).get('r1')).toMatchObject({
        seatedAt: at('11:40'),
        status: 'seated',
      });
      await service.transition('org', 'r1', 'booked');
      expect((await day()).get('r1')).toMatchObject({
        seatedAt: null,
        status: 'booked',
      });

      const { rows } = await client.query(
        'select r.ended_at, t.status from reservation r join reservation_table t on t.reservation_id = r.id',
      );
      expect(rows).toEqual([{ ended_at: null, status: 'booked' }]);
      expect(emit.mock.calls.map(([, { change }]) => change)).toEqual([
        'noShow',
        'noShowCorrected',
        'restored',
      ]);
    });

    it('結束後仍可以把誤標的未到改成已入座，入座時間記為訂位時間', async () => {
      await book('r1', '09:00', '11:00', [1], { status: 'noShow' });

      await service.transition('org', 'r1', 'seated');

      expect((await day()).get('r1')).toMatchObject({
        availableTransitions: [],
        seatedAt: at('09:00'),
        status: 'seated',
      });
    });

    it('店員取消記為門市取消', async () => {
      await book('r1', '12:00', '14:00', [1]);

      await service.transition('org', 'r1', 'cancelled');

      expect((await day()).get('r1')).toMatchObject({
        availableTransitions: [],
        cancelReason: 'staff',
        status: 'cancelled',
      });
    });

    it.each([
      [
        'specialHours',
        `insert into organization_special_hours (id, organization_id, valid_from, valid_through, opening_hours)
         values ('closed', 'org', '${DATE}', '${DATE}', null)`,
      ],
      [
        'openingHours',
        `update organization set opening_hours = 'Mo-Sa 09:00-18:00' where id = 'org'`,
      ],
    ])(
      '門市不營業（%s）時不能標記未到，店員取消記為門市不營業',
      async (closedBy, close) => {
        await book('r1', '11:00', '13:00', [1]);
        await client.exec(close);

        expect((await day()).get('r1')).toMatchObject({
          availableTransitions: ['seated', 'cancelled'],
          closedBy,
          overdue: false,
        });
        await expect(
          service.transition('org', 'r1', 'noShow'),
        ).rejects.toMatchObject({
          response: { code: 'reservationTransitionInvalid' },
        });
        expect(emit).not.toHaveBeenCalled();

        await service.transition('org', 'r1', 'cancelled');
        expect((await day()).get('r1')).toMatchObject({
          cancelReason: 'storeClosed',
          status: 'cancelled',
        });
      },
    );

    it('還沒逾時不能標記未到；別間門市找不到', async () => {
      await book('r1', '12:00', '14:00', [1]);

      await expect(
        service.transition('org', 'r1', 'noShow'),
      ).rejects.toMatchObject({
        response: { code: 'reservationTransitionInvalid' },
      });
      await expect(
        service.transition('other', 'r1', 'cancelled'),
      ).rejects.toMatchObject({ response: { code: 'reservationNotFound' } });
      expect(emit).not.toHaveBeenCalled();
    });

    it('未到後桌位已被別人訂走時，不能直接補入座', async () => {
      await book('r1', '11:00', '13:00', [1], { status: 'noShow' });
      await book('r2', '11:30', '13:30', [1], { userId: 'u2' });

      await expect(
        service.transition('org', 'r1', 'seated'),
      ).rejects.toMatchObject({
        response: { code: 'reservationTableTaken' },
        status: 409,
      });
    });

    const heldUntil = async (id: string) =>
      (
        await client.query<{ end_at: Date }>(
          'select end_at from reservation_table where reservation_id = $1 order by table_number',
          [id],
        )
      ).rows.map(({ end_at }) => end_at);

    it('誤標未到的桌位之後被訂走時，改成已入座後只占用到下一組開始', async () => {
      await book('r1', '11:00', '18:00', [1, 2], { status: 'noShow' });
      await book('r2', '15:00', '17:00', [1], { userId: 'u2' });

      await service.transition('org', 'r1', 'seated');

      expect((await day()).get('r1')).toMatchObject({
        status: 'seated',
        tableNumbers: [1, 2],
      });
      expect(await heldUntil('r1')).toEqual([at('15:00'), at('18:00')]);
      expect(await heldUntil('r2')).toEqual([at('17:00')]);
    });

    it('下一組已經用餐結束時，還沒到原本結束時間也能改成已入座', async () => {
      await book('r1', '11:00', '18:00', [1], { status: 'noShow' });
      await book('r2', '13:30', '15:30', [1], { status: 'seated' });
      vi.setSystemTime(at('16:00'));

      await service.transition('org', 'r1', 'seated');

      expect((await day()).get('r1')?.status).toBe('seated');
      expect(await heldUntil('r1')).toEqual([at('13:30')]);
    });

    it('結束後才更正時，同桌有更早開始的訂位也能改成已入座', async () => {
      await book('r1', '11:00', '13:00', [1], { status: 'noShow' });
      await book('r2', '10:30', '12:30', [1], { status: 'seated' });
      vi.setSystemTime(at('20:00'));

      await service.transition('org', 'r1', 'seated');

      expect((await day()).get('r1')?.tableNumbers).toEqual([1]);
      expect(await heldUntil('r1')).toEqual([at('11:00')]);
    });
  });

  describe('提早離席', () => {
    const tableOne = async () => (await service.findTables('org'))[0];

    it('立刻釋出桌位，等位的訂位可以換過來，不寄信也不影響入座紀錄', async () => {
      await book('r1', '10:00', '18:00', [1], { status: 'seated' });
      await book('waiting', '11:30', '13:30', [2], { userId: 'u2' });
      expect((await day()).get('r1')).toMatchObject({
        canDepart: true,
        departedAt: null,
      });

      await service.depart('org', 'r1');

      expect((await day()).get('r1')).toMatchObject({
        availableTransitions: ['seated'],
        canDepart: false,
        departedAt: at('11:40'),
        endAt: at('18:00'),
        status: 'seated',
        tableNumbers: [1],
      });
      await expect(tableOne()).resolves.toMatchObject({
        seatedUntil: null,
        walkIn: 'any',
      });
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'reservation.updated',
        expect.objectContaining({ change: 'departed', reservationId: 'r1' }),
      );

      await service.move('org', 'waiting', [1]);
      expect((await day()).get('waiting')?.tableNumbers).toEqual([1]);
    });

    it('訂位開始前就離席也能釋出', async () => {
      await book('r1', '12:00', '14:00', [1], { status: 'seated' });

      await service.depart('org', 'r1');

      await expect(tableOne()).resolves.toMatchObject({ walkIn: 'any' });
    });

    it('按錯可以退回入座，保留原本的入座時間與占用時間', async () => {
      await book('r1', '11:00', '13:00', [1, 2]);
      await service.transition('org', 'r1', 'seated');
      vi.setSystemTime(at('12:00'));
      await service.depart('org', 'r1');
      vi.setSystemTime(at('12:05'));

      await service.transition('org', 'r1', 'seated');

      expect((await day()).get('r1')).toMatchObject({
        availableTransitions: ['booked'],
        canDepart: true,
        departedAt: null,
        seatedAt: at('11:40'),
      });
      await expect(tableOne()).resolves.toMatchObject({
        seatedUntil: at('13:00'),
        walkIn: 'unavailable',
      });
    });

    it('退回入座時，桌子之後被訂走就只占用到下一組開始', async () => {
      await book('r1', '10:00', '18:00', [1], { status: 'seated' });
      await service.depart('org', 'r1');
      await book('r2', '15:00', '17:00', [1], { userId: 'u2' });

      await service.transition('org', 'r1', 'seated');

      await expect(tableOne()).resolves.toMatchObject({
        nextStartAt: at('15:00'),
        seatedUntil: at('15:00'),
      });
    });

    it('退回入座時，另一組正在用這張桌就拒絕', async () => {
      await book('r1', '10:00', '18:00', [1], { status: 'seated' });
      await service.depart('org', 'r1');
      await book('r2', '11:30', '13:30', [1], {
        status: 'seated',
        userId: 'u2',
      });

      await expect(
        service.transition('org', 'r1', 'seated'),
      ).rejects.toMatchObject({ response: { code: 'reservationTableTaken' } });
      expect((await day()).get('r1')?.departedAt).toEqual(at('11:40'));
    });

    it('還沒入座、已離席、已結束或別間門市的都拒絕，已離席的不能換桌', async () => {
      await book('booked', '11:00', '13:00', [1]);
      await book('ended', '09:00', '11:00', [2], { status: 'seated' });
      await book('left', '11:00', '13:00', [3], { status: 'seated' });
      await service.depart('org', 'left');

      for (const id of ['booked', 'ended', 'left'])
        await expect(service.depart('org', id)).rejects.toMatchObject({
          response: { code: 'reservationTransitionInvalid' },
        });
      await expect(service.depart('other', 'booked')).rejects.toMatchObject({
        response: { code: 'reservationNotFound' },
      });
      await expect(service.move('org', 'left', [4])).rejects.toMatchObject({
        response: { code: 'reservationTransitionInvalid' },
      });
    });
  });

  describe('換桌', () => {
    it('換到空桌，可以併桌', async () => {
      await book('r1', '12:00', '14:00', [1]);

      await service.move('org', 'r1', [3, 2]);

      expect((await day()).get('r1')?.tableNumbers).toEqual([2, 3]);
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'reservation.updated',
        expect.objectContaining({ change: 'moved', reservationId: 'r1' }),
      );
    });

    it('桌號不存在、同時段有其他訂位、已結束的都拒絕並保留原桌', async () => {
      await book('r1', '12:00', '14:00', [1]);
      await book('r2', '13:00', '15:00', [2], { userId: 'u2' });
      await book('gone', '12:00', '14:00', [3], { status: 'noShow' });

      for (const [id, tables, code] of [
        ['r1', [9], 'reservationTableUnknown'],
        ['r1', [2, 3], 'reservationTableTaken'],
        ['gone', [4], 'reservationTransitionInvalid'],
      ] as const)
        await expect(
          service.move('org', id, [...tables]),
        ).rejects.toMatchObject({ response: { code } });
      expect((await day()).get('r1')?.tableNumbers).toEqual([1]);
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('預約小單', () => {
    const slipJobs = async () =>
      (
        await client.query<{ status: string }>(
          'select status from reservation_print_job order by created_at',
        )
      ).rows.map(({ status }) => status);
    const print = (id: string, status: string) =>
      client.query(
        `insert into reservation_print_job (id, organization_id, reservation_id, status) values ($1, 'org', $2, $3)`,
        [`job-${id}`, id, status],
      );
    const voided = () =>
      emit.mock.calls
        .filter(([event]) => event === 'reservation.slipVoided')
        .map(([, payload]) => payload);

    it('列出小單狀態，不是已訂位的不顯示', async () => {
      await book('r1', '12:00', '14:00', [1]);
      await book('r2', '12:00', '14:00', [2], { userId: 'u2' });
      await book('r3', '11:00', '13:00', [3], { status: 'seated' });
      await print('r1', 'queued');
      await print('r3', 'printed');

      const found = await day();
      expect(found.get('r1')?.slipStatus).toBe('pending');
      expect(found.get('r2')?.slipStatus).toBeNull();
      expect(found.get('r3')?.slipStatus).toBeNull();
    });

    it('印過的訂位換桌、取消、標記未到時請店員收掉原桌的牌子', async () => {
      await book('moved', '12:00', '14:00', [1, 2]);
      await book('cancelled', '12:00', '14:00', [3], { userId: 'u2' });
      await book('late', '11:00', '13:00', [4]);
      for (const id of ['moved', 'cancelled', 'late'])
        await print(id, 'printed');

      await service.move('org', 'moved', [5]);
      await service.transition('org', 'cancelled', 'cancelled');
      await service.transition('org', 'late', 'noShow');

      expect(voided()).toEqual([
        {
          organizationId: 'org',
          reservationId: 'moved',
          startAt: at('12:00'),
          tableNumbers: [1, 2],
        },
        expect.objectContaining({ reservationId: 'cancelled' }),
        expect.objectContaining({ reservationId: 'late', tableNumbers: [4] }),
      ]);
      expect(await slipJobs()).toEqual(Array(3).fill('cancelled'));
    });

    it('臨時公休取消時也請店員收牌', async () => {
      await book('r1', '12:00', '14:00', [1]);
      await print('r1', 'printed');

      await expect(service.cancelForStoreClosed('org', 'r1')).resolves.toBe(
        true,
      );

      expect(voided()).toEqual([
        expect.objectContaining({ reservationId: 'r1', tableNumbers: [1] }),
      ]);
    });

    it('換桌沒有改桌號時不通知，也不作廢小單', async () => {
      await book('r1', '12:00', '14:00', [1, 2]);
      await print('r1', 'printed');

      await service.move('org', 'r1', [2, 1]);

      expect(emit).not.toHaveBeenCalled();
      expect(await slipJobs()).toEqual(['printed']);
    });

    it('還沒印出的只取消列印，不用收牌', async () => {
      await book('r1', '12:00', '14:00', [1]);
      await print('r1', 'queued');

      await service.transition('org', 'r1', 'cancelled');

      expect(voided()).toEqual([]);
      expect(await slipJobs()).toEqual(['cancelled']);
    });
  });

  it('剛過遲到保留時間的才推送一次', async () => {
    await book('r1', '11:30', '13:30', [1]);
    await book('r2', '11:20', '13:20', [2], { userId: 'u2' });

    await service.emitNewlyOverdue(at('11:39'));

    expect(emit).toHaveBeenCalledExactlyOnceWith(
      'reservation.updated',
      expect.objectContaining({ change: 'overdue', reservationId: 'r1' }),
    );
  });

  describe('訂位桌還有其他客人', () => {
    it('開始前 30 分鐘內有其他客人點餐時通知一次，換桌後重新判斷', async () => {
      await book('soon', '12:10', '14:10', [1, 2]);
      await book('later', '12:30', '14:30', [3], { userId: 'u2' });
      await order('walk-in', 2, null);
      await order('early', 3, 'u1');

      await expect(service.claimTablesInUse()).resolves.toEqual([
        {
          id: 'soon',
          organizationId: 'org',
          startAt: at('12:10'),
          tableNumbers: [1, 2],
        },
      ]);
      expect((await day()).get('soon')?.tableInUse).toBe(true);
      expect((await day()).get('later')?.tableInUse).toBe(false);
      await expect(service.claimTablesInUse()).resolves.toEqual([]);

      await service.move('org', 'soon', [1]);
      await expect(service.claimTablesInUse()).resolves.toEqual([]);
      expect((await day()).get('soon')?.tableInUse).toBe(false);
    });

    it('訂位人自己先到、上一組訂位還在用餐時間內都不算', async () => {
      await book('own', '12:00', '14:00', [1]);
      await order('own-order', 1, 'u1');
      await book('eating', '10:00', '12:00', [2], { status: 'seated' });
      await book('after', '12:00', '14:00', [2], { userId: 'u2' });
      await order('eating-order', 2, 'u1');

      await expect(service.claimTablesInUse()).resolves.toEqual([]);

      vi.setSystemTime(at('12:05'));
      await expect(service.claimTablesInUse()).resolves.toMatchObject([
        { id: 'after' },
      ]);
    });

    it('上一組離席前的點餐不算，離席後的才算', async () => {
      await book('left', '10:00', '12:00', [1], { status: 'seated' });
      await order('left-order', 1, 'u1');
      await book('next', '12:00', '14:00', [1], { userId: 'u2' });
      await service.depart('org', 'left');

      await expect(service.claimTablesInUse()).resolves.toEqual([]);

      vi.setSystemTime(at('12:15'));
      await order('walk-in', 1, null);
      await expect(service.claimTablesInUse()).resolves.toMatchObject([
        { id: 'next' },
      ]);
    });

    it('共享點餐中只要有訂位人就不算其他客人', async () => {
      await book('r1', '12:00', '14:00', [1]);
      await client.exec(`
        insert into shared_cart (id, organization_id, code, mode, table_number, last_activity_at) values
          ('cart', 'org', 'CART', 'dineIn', 1, '${at('11:30').toISOString()}');
        insert into shared_cart_participant (id, shared_cart_id, device_key, user_id, avatar, nickname, member_profile, status) values
          ('p1', 'cart', 'd1', 'u1', 'cat', 'A', true, 'active'),
          ('p2', 'cart', 'd2', null, 'dog', 'B', false, 'active');
      `);
      await expect(service.claimTablesInUse()).resolves.toEqual([]);

      await client.exec(`delete from shared_cart_participant where id = 'p1'`);
      await expect(service.claimTablesInUse()).resolves.toMatchObject([
        { id: 'r1' },
      ]);
    });
  });
});
